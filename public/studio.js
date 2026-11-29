const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((node) => [node.id, node]));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const cards = {
  regular: { width: 184, height: 78, gap: 32, stem: 70, margin: 22 },
  compact: { width: 160, height: 78, gap: 19, stem: 67, margin: 15 },
};
const svgNamespace = 'http://www.w3.org/2000/svg';
const running = new Set(['running', 'active', 'in-progress', 'working']);
const completed = new Set(['complete', 'completed', 'finished', 'passed', 'succeeded', 'success', 'verified']);
const failed = new Set(['blocked', 'canceled', 'cancelled', 'error', 'failed', 'interrupted', 'timeout', 'timed-out']);
const graph = {
  nodes: new Map(), edges: new Map(), width: 0, height: 0, zoom: 1, fit: true,
  layoutKey: '', frame: 0, size: cards.regular,
};
const state = {
  run: null, current: false, events: [], pending: new Map(), preSnapshot: new Map(),
  cursor: null, node: null, event: null, tab: 'agent', connection: 'connecting',
  inspectorSignature: '', inspectorIdentity: '', playing: false, playTimeout: 0,
  rows: new Map(), signals: [], paintFrame: 0,
};
let motionAnimate;
let streamSnapshotCount = 0;
import('/vendor/motion.js').then((module) => {
  motionAnimate = module.animate ?? globalThis.Motion?.animate;
}).catch(() => {});

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function words(value) {
  const text = String(value ?? '').replace(/[._-]+/g, ' ').replace(/\bgithub\b/gi, 'GitHub').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function pretty(value) {
  return (typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : String(value ?? '')).slice(0, 28_000);
}

function tone(status) {
  const value = String(status ?? '').toLowerCase().replace(/[_ ]/g, '-');
  if (running.has(value)) return 'running';
  if (completed.has(value)) return 'success';
  if (failed.has(value)) return 'error';
  return 'waiting';
}

function stamp(event) {
  return event?.time ?? event?.at ?? event?.timestamp ?? '';
}

function parseDate(value) {
  return value ? Date.parse(value) : NaN;
}

function elapsed(start, finish) {
  if (!Number.isFinite(start) || !Number.isFinite(finish)) return '—';
  const seconds = Math.max(0, Math.floor((finish - start) / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((unit) => String(unit).padStart(2, '0')).join(':');
}

function eventOffset(event) {
  const start = parseDate(state.run?.startedAt) || parseDate(stamp(state.events[0]?.event));
  const time = elapsed(start, parseDate(stamp(event)));
  return time === '—' ? time : '+' + time;
}

function eventKey(event) {
  if (Number.isFinite(event?.sequence)) return 'sequence:' + event.sequence;
  const data = event?.data || {};
  return JSON.stringify([event?.type, event?.nodeId, stamp(event), data.callId, data.tool ?? data.name,
    data.status ?? data.node?.status, data.turn, data.action, data.childIds]);
}

function entries(events) {
  const occurrences = new Map();
  return (Array.isArray(events) ? events : []).filter((event) => event && typeof event === 'object').map((event) => {
    const base = eventKey(event);
    const already = occurrences.get(base) ?? 0;
    occurrences.set(base, already + 1);
    return { key: already ? base + ':' + already : base, event };
  });
}

function ordered(records) {
  return records.sort((left, right) => {
    if (Number.isFinite(left.event.sequence) && Number.isFinite(right.event.sequence)) {
      return left.event.sequence - right.event.sequence;
    }
    return (parseDate(stamp(left.event)) - parseDate(stamp(right.event))) || 0;
  });
}

function describe(event) {
  const data = event.data || {};
  const type = String(event.type ?? 'activity').toLowerCase();
  const tool = data.tool ?? data.name;
  if (tone(data.status ?? data.node?.status) === 'error' || /failed|error|interrupt/.test(type)) {
    return { kind: 'error', icon: '!', label: words(type) + (tool ? ' · ' + words(tool) : '') };
  }
  if (/verif|check/.test(type) || /verif|check/.test(String(tool ?? ''))) {
    const check = data.output?.passed ? 'Passed' : words(type);
    return { kind: 'verification', icon: '✓', label: words(tool || type) + (tool ? ' · ' + check : '') };
  }
  if (/tool|connector|artifact/.test(type)) {
    return { kind: 'tool', icon: '↗', label: words(tool || type) + (tool ? ' · ' + words(type) : '') };
  }
  if (/model|provider|completion/.test(type)) {
    const activity = { 'model.queued': 'Waiting for model', 'model.started': 'Model started', 'model.finished': 'Model returned' }[type];
    return { kind: 'model', icon: '≈', label: activity ?? words(type) };
  }
  if (/decision/.test(type)) {
    return { kind: 'decision', icon: '◇', label: 'Decision' + (data.action ? ' · ' + words(data.action) : '') };
  }
  if (/delegat/.test(type)) {
    const count = data.childIds?.length;
    const label = count ? 'Delegated · ' + count + (count === 1 ? ' agent' : ' agents') : 'Delegated';
    return { kind: 'delegation', icon: '↳', label };
  }
  return { kind: 'agent', icon: '·', label: type === 'node.updated' && data.node?.status ? words(data.node.status) : words(type) };
}

function phaseOf(node, event, nodes) {
  const runtimeTool = event?.type?.startsWith('tool.') && event.data?.actor === 'runtime';
  const name = words(event?.data?.name ?? event?.data?.tool);
  const checking = /verify|check/i.test(name);
  if (tone(node.status) !== 'running' && !runtimeTool) {
    return { kind: tone(node.status), label: words(node.status) || 'Assigned' };
  }
  switch (event?.type) {
    case 'model.queued': return { kind: 'queued', label: 'Queued for model' };
    case 'model.started': return { kind: 'thinking', label: 'Thinking' };
    case 'model.finished': return { kind: 'returning', label: tone(event.data?.status) === 'error' ? 'Model call failed' : 'Model returned' };
    case 'tool.started': return { kind: 'queued', label: name ? 'Queued · ' + name : 'Tool queued' };
    case 'tool.running': return { kind: checking ? 'checking' : 'tool', label: name || 'Running tool' };
    case 'tool.finished': {
      if (event.data?.output?.passed) return { kind: 'verified', label: 'Verification passed' };
      if (tone(event.data?.status) === 'error') return { kind: 'error', label: name ? 'Failed · ' + name : 'Tool failed' };
      return { kind: 'returning', label: name ? 'Returned · ' + name : 'Tool returned' };
    }
    case 'node.delegated': {
      const children = event.data?.childIds ?? [];
      const pending = children.some((id) => !nodes.has(id) || ['waiting', 'running'].includes(tone(nodes.get(id).status)));
      return { kind: pending ? 'delegated' : 'returning', label: pending ? 'Waiting for children' : 'Children returned' };
    }
    case 'node.decision':
      return { kind: event.data?.action === 'delegate' ? 'delegated' : 'working', label: { delegate: 'Preparing delegation', tool: 'Tool selected',
        finish: 'Finalizing result', invalid: 'Revising decision' }[event.data?.action] || 'Decision recorded' };
    default: return { kind: 'working', label: words(node.status) };
  }
}

function queuePaint() {
  if (!state.paintFrame) state.paintFrame = requestAnimationFrame(paint);
}

function setConnection(value) {
  state.connection = value;
  queuePaint();
}

function applySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  const current = snapshot.current && typeof snapshot.current.id === 'string';
  const run = current ? snapshot.current : snapshot.review;
  const next = run && typeof run.id === 'string' ? run : null;
  const same = state.run?.id === next?.id;
  const known = new Set(state.events.map(({ key }) => key));
  if (!same) {
    stopReplay();
    state.cursor = state.node = state.event = null;
    state.pending.clear();
    state.signals.length = 0;
    graph.fit = true;
  }
  state.run = next;
  state.current = Boolean(current);
  const snapshotEvents = entries(next?.events);
  const authoritative = new Set(snapshotEvents.map(({ key }) => key));
  const earlyEvents = next && state.preSnapshot.get(next.id);
  if (earlyEvents) {
    for (const [key, event] of earlyEvents) state.pending.set(key, event);
    state.preSnapshot.delete(next.id);
  }
  for (const key of authoritative) state.pending.delete(key);
  state.events = ordered([...snapshotEvents, ...[...state.pending].map(([key, event]) => ({ key, event }))]);
  if (same && state.cursor === null) {
    state.signals.push(...state.events.filter(({ key }) => !known.has(key)));
  }
  queuePaint();
}

function applyActivity({ runId, event } = {}) {
  if (typeof runId !== 'string' || !event || typeof event !== 'object') return;
  const key = eventKey(event);
  if (runId !== state.run?.id) {
    const early = state.preSnapshot.get(runId) || new Map();
    if (early.size < 50) early.set(key, event);
    state.preSnapshot.set(runId, early);
    if (state.preSnapshot.size > 3) state.preSnapshot.delete(state.preSnapshot.keys().next().value);
    return;
  }
  if (state.events.some((entry) => entry.key === key)) return;
  state.pending.set(key, event);
  const entry = { key, event };
  state.events = ordered([...state.events, entry]);
  if (state.cursor === null) state.signals.push(entry);
  queuePaint();
}

function cursorIndex() {
  if (state.cursor === null) return state.events.length - 1;
  return state.events.findIndex(({ key }) => key === state.cursor);
}

function nodesAt(visible, followsLatest) {
  const all = Array.isArray(state.run?.nodes) ? state.run.nodes.filter((node) => typeof node?.id === 'string') : [];
  const nodes = new Map(followsLatest ? all.map((node) => [node.id, node]) : []);
  if (followsLatest) {
    for (const event of state.pending.values()) {
      const node = event.data?.node;
      if (typeof node?.id === 'string') nodes.set(node.id, node);
    }
    return nodes;
  }

  const seenIds = new Set(visible.map(({ event }) => event.nodeId));
  const journaledBirths = new Set(state.events.filter(({ event }) => event.type === 'node.created')
    .map(({ event }) => event.data?.node?.id ?? event.nodeId));
  const end = parseDate(stamp(visible.at(-1)?.event));
  for (const node of all) {
    if (journaledBirths.has(node.id)) continue;
    const since = parseDate(node.startedAt);
    if (!seenIds.has(node.id) && !(since <= end)) continue;
    if (parseDate(node.finishedAt) <= end) {
      nodes.set(node.id, node);
    } else {
      const { result: _result, error: _error, finishedAt: _finish, ...snapshot } = node;
      nodes.set(node.id, { ...snapshot, status: since <= end ? 'running' : 'queued' });
    }
  }
  for (const { event } of visible) {
    const node = event.data?.node;
    if (typeof node?.id === 'string') nodes.set(node.id, node);
  }
  return nodes;
}

function placeNodes(nodes, size) {
  const positions = new Map();
  const children = new Map();
  let nextRow = 0;
  let depth = 0;
  for (const node of nodes.values()) {
    const parent = nodes.has(node.parentId) ? node.parentId : null;
    const branch = children.get(parent) ?? [];
    branch.push(node);
    children.set(parent, branch);
  }
  function place(node, level) {
    if (positions.has(node.id)) return null;
    depth = Math.max(depth, level);
    const position = { x: 0, y: 0 };
    positions.set(node.id, position);
    const subordinates = (children.get(node.id) ?? []).map((child) => place(child, level + 1)).filter(Number.isFinite);
    const cross = subordinates.length
      ? (subordinates[0] + subordinates.at(-1)) / 2
      : size.margin + nextRow++ * (size.width + size.gap);
    position.x = cross;
    position.y = level * (size.height + size.stem) + size.margin;
    return cross;
  }
  for (const root of children.get(null) ?? []) place(root, 0);
  for (const node of nodes.values()) place(node, 0);
  return {
    positions,
    width: Math.max(0, nextRow - 1) * (size.width + size.gap) + size.width + size.margin * 2,
    height: depth * (size.height + size.stem) + size.height + size.margin * 2,
  };
}

function setZoom(value, fit = false) {
  if (fit) {
    const windowWidth = ui['graph-viewport'].clientWidth - 10;
    const windowHeight = ui['graph-viewport'].clientHeight - 10;
    value = Math.min(1, windowWidth / (graph.width || 1), windowHeight / (graph.height || 1));
  }
  graph.zoom = Math.min(1.65, Math.max(fit ? .68 : .43, value));
  graph.fit = fit;
  ui['graph-stage'].style.transform = 'scale(' + graph.zoom + ')';
  ui['graph-stage'].style.top = Math.max(0, (ui['graph-viewport'].clientHeight - graph.height * graph.zoom) / 2) + 'px';
  ui['graph-spacer'].style.width = graph.width * graph.zoom + 'px';
  ui['graph-spacer'].style.height = graph.height * graph.zoom + 'px';
  setText(ui['zoom-percent'], graph.nodes.size ? Math.round(graph.zoom * 100) + '%' : '');
}

function edgeView(id) {
  let view = graph.edges.get(id);
  if (view) return view;
  const group = document.createElementNS(svgNamespace, 'g');
  group.classList.add('edge');
  const base = document.createElementNS(svgNamespace, 'path');
  base.classList.add('edge-base');
  base.setAttribute('pathLength', '100');
  const signal = document.createElementNS(svgNamespace, 'path');
  signal.classList.add('edge-signal');
  signal.setAttribute('pathLength', '100');
  const joint = document.createElementNS(svgNamespace, 'circle');
  joint.classList.add('edge-joint');
  joint.setAttribute('r', '3');
  group.append(base, signal, joint);
  ui['graph-edges'].append(group);
  view = { group, base, signal, joint };
  graph.edges.set(id, view);
  return view;
}

function drawPositions() {
  const size = graph.size;
  for (const view of graph.nodes.values()) {
    view.button.style.left = view.x + 'px';
    view.button.style.top = view.y + 'px';
  }
  for (const [id, edge] of graph.edges) {
    const child = graph.nodes.get(id);
    const parent = graph.nodes.get(child?.node.parentId);
    if (!parent || !child) continue;
    const x1 = parent.x + size.width / 2;
    const x2 = child.x + size.width / 2;
    const y1 = parent.y + size.height;
    const y2 = child.y;
    const separation = Math.max(0, y2 - y1);
    const drift = Math.min(.76, .44 + Math.abs(x2 - x1) / 1300);
    const path = `M ${x1} ${y1} C ${x1} ${y1 + separation * drift}, ${x2} ${y2 - separation * drift}, ${x2} ${y2}`;
    edge.base.setAttribute('d', path);
    edge.signal.setAttribute('d', path);
    edge.joint.setAttribute('cx', x2);
    edge.joint.setAttribute('cy', y2);
  }
}

function moveGraph(layout, animate) {
  cancelAnimationFrame(graph.frame);
  const moving = [];
  for (const [id, destination] of layout.positions) {
    const view = graph.nodes.get(id);
    if (!Number.isFinite(view.x)) {
      const parent = graph.nodes.get(view.node.parentId);
      const origin = layout.positions.get(view.node.parentId);
      view.x = animate && origin ? (origin.x + (destination.x - origin.x) * .64) : destination.x;
      view.y = animate && parent ? destination.y - 22 : destination.y;
    }
    if (animate && (view.x !== destination.x || view.y !== destination.y)) {
      moving.push({ view, fromX: view.x, fromY: view.y, destination });
    } else Object.assign(view, destination);
  }
  drawPositions();
  if (!moving.length) { graph.frame = 0; return; }
  const started = performance.now();
  function animatePositions(time) {
    const progress = reducedMotion.matches ? 1 : Math.min((time - started) / 540, 1);
    const easing = 1 - (1 - progress) ** 4;
    for (const { view, fromX, fromY, destination } of moving) {
      view.x = fromX + (destination.x - fromX) * easing;
      view.y = fromY + (destination.y - fromY) * easing;
    }
    drawPositions();
    graph.frame = progress < 1 ? requestAnimationFrame(animatePositions) : 0;
  }
  graph.frame = requestAnimationFrame(animatePositions);
}

function revealGraph(nodes, animate) {
  let index = 0;
  for (const [id, view] of graph.nodes) {
    if (!view.fresh) continue;
    view.fresh = false;
    const edge = graph.edges.get(id);
    if (!animate) continue;
    const delay = Math.min(index++ * 70, 360);
    if (edge && nodes.has(view.node.parentId)) {
      edge.base.animate([
        { strokeDasharray: '0 100', opacity: .6 },
        { strokeDasharray: '100 0', opacity: 1 },
      ], { duration: 500, delay, easing: 'cubic-bezier(.22,.64,.2,1)', fill: 'backwards' });
      edge.joint.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: delay + 280, fill: 'backwards' });
    }
    view.button.animate([
      { opacity: 0, transform: 'translateY(-9px) scale(.91)' },
      { opacity: 1, transform: 'translateY(2px) scale(1.015)', offset: .81 },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ], { duration: 510, delay: delay + (edge ? 95 : 0), easing: 'cubic-bezier(.21,.65,.27,1)', fill: 'backwards' });
  }
}

function selectAgent(id) {
  state.node = id;
  switchTab('agent');
}

function onAgentKey(event, id) {
  const node = graph.nodes.get(id)?.node;
  if (!node) return;
  const siblings = [...graph.nodes.values()].filter((view) => view.node.parentId === node.parentId);
  const index = siblings.findIndex((view) => view.node.id === id);
  const next = {
    ArrowUp: () => graph.nodes.get(node.parentId),
    ArrowDown: () => [...graph.nodes.values()].find((view) => view.node.parentId === id),
    ArrowLeft: () => siblings[index - 1],
    ArrowRight: () => siblings[index + 1],
  }[event.key]?.();
  if (!next) return;
  event.preventDefault();
  selectAgent(next.node.id);
  next.button.focus({ preventScroll: true });
  next.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function syncGraph(nodes, phases, moving) {
  const animate = !reducedMotion.matches && (moving || state.signals.length > 0);
  ui['graph-viewport'].dataset.live = String(moving);
  for (const [id, view] of graph.nodes) {
    if (!nodes.has(id)) {
      view.button.remove();
      graph.nodes.delete(id);
    }
  }
  for (const [id, edge] of graph.edges) {
    if (!nodes.has(id) || !nodes.has(nodes.get(id).parentId)) {
      edge.group.remove();
      graph.edges.delete(id);
    }
  }
  for (const node of nodes.values()) {
    let view = graph.nodes.get(node.id);
    if (!view) {
      const button = element('button', 'branch-card');
      const mark = element('span', 'agent-mark', node.parentId ? '⌬' : '✦');
      mark.setAttribute('aria-hidden', 'true');
      const effect = element('span', 'agent-effect');
      effect.setAttribute('aria-hidden', 'true');
      const name = element('span', 'agent-name');
      const status = element('span', 'agent-status');
      const copy = element('span', 'agent-copy');
      copy.append(name, status);
      button.type = 'button';
      button.append(mark, copy, effect);
      button.addEventListener('click', () => selectAgent(node.id));
      button.addEventListener('keydown', (event) => onAgentKey(event, node.id));
      ui['graph-nodes'].append(button);
      view = { button, name, status, node, fresh: true };
      graph.nodes.set(node.id, view);
    }
    view.node = node;
    setText(view.name, node.title || 'Agent');
    const phase = phaseOf(node, phases.get(node.id), nodes);
    setText(view.status, phase.label);
    view.status.title = phase.label;
    view.button.dataset.tone = tone(node.status);
    view.button.dataset.phase = phase.kind;
    view.button.dataset.root = String(!node.parentId);
    view.button.setAttribute('aria-pressed', String(state.node === node.id));
    if (nodes.has(node.parentId)) {
      const { group } = edgeView(node.id);
      group.dataset.tone = tone(node.status);
      group.dataset.phase = phase.kind;
    }
  }
  ui['graph-empty'].hidden = nodes.size > 0;
  ui['graph-spacer'].hidden = nodes.size === 0;
  graph.size = ui['graph-viewport'].clientWidth < 515 ? cards.compact : cards.regular;
  const layoutKey = JSON.stringify([graph.size.width, ...[...nodes.values()].map(({ id, parentId }) => [id, parentId])]);
  if (layoutKey !== graph.layoutKey) {
    graph.layoutKey = layoutKey;
    const layout = placeNodes(nodes, graph.size);
    graph.width = layout.width;
    graph.height = layout.height;
    ui['graph-stage'].style.width = graph.width + 'px';
    ui['graph-stage'].style.height = graph.height + 'px';
    ui['graph-stage'].style.setProperty('--card-width', graph.size.width + 'px');
    ui['graph-stage'].style.setProperty('--card-height', graph.size.height + 'px');
    ui['graph-edges'].setAttribute('width', graph.width);
    ui['graph-edges'].setAttribute('height', graph.height);
    setZoom(graph.zoom, graph.fit);
    moveGraph(layout, animate);
    revealGraph(nodes, animate);
    const launched = [...state.signals].reverse().find(({ event }) =>
      event.type === 'node.created' && event.data?.node?.parentId);
    const location = launched && layout.positions.get(launched.event.nodeId ?? launched.event.data.node.id);
    if (location && moving && graph.fit) {
      const viewport = ui['graph-viewport'];
      const bottom = ui['graph-stage'].offsetTop + (location.y + graph.size.height + 11) * graph.zoom;
      const top = bottom - viewport.clientHeight;
      const right = ui['graph-spacer'].offsetLeft + (location.x + graph.size.width + 11) * graph.zoom;
      const left = right - viewport.clientWidth;
      if (top > viewport.scrollTop || left > viewport.scrollLeft) {
        viewport.scrollTo({ top: Math.max(viewport.scrollTop, top), left: Math.max(viewport.scrollLeft, left),
          behavior: animate ? 'smooth' : 'instant' });
      }
    }
  }
}

function selectEvent(key) {
  const event = state.events.find((entry) => entry.key === key)?.event;
  if (!event) return;
  state.event = key;
  if (graph.nodes.has(event.nodeId)) state.node = event.nodeId;
  switchTab('event');
}

function syncActivity(visible, nodes, following) {
  const rows = visible.slice(-180);
  const keys = new Set(rows.map(({ key }) => key));
  const feed = ui['activity-feed'];
  const pinned = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 32;
  for (const [key, view] of state.rows) {
    if (!keys.has(key)) {
      view.row.remove();
      state.rows.delete(key);
    }
  }
  for (const [index, { key, event }] of rows.entries()) {
    let view = state.rows.get(key);
    const description = describe(event);
    if (!view) {
      const row = element('li');
      const button = element('button', 'event-button');
      button.type = 'button';
      const icon = element('span', 'event-icon', description.icon);
      icon.setAttribute('aria-hidden', 'true');
      const time = element('span', 'event-time');
      const label = element('span', 'event-label');
      const agent = element('span', 'event-agent');
      button.append(icon, time, label, agent);
      button.addEventListener('click', () => selectEvent(key));
      row.append(button);
      view = { row, button, time, label, agent };
      state.rows.set(key, view);
    }
    view.button.dataset.kind = description.kind;
    view.button.setAttribute('aria-pressed', String(state.event === key && state.tab === 'event'));
    setText(view.time, eventOffset(event));
    setText(view.label, description.label);
    const who = nodes.get(event.nodeId)?.title ?? (event.data?.actor === 'runtime' ? 'Runtime' : '');
    setText(view.agent, who);
    view.button.title = [description.label, who, view.time.textContent].filter(Boolean).join(' · ');
    const at = ui['event-list'].children[index];
    if (at !== view.row) ui['event-list'].insertBefore(view.row, at || null);
  }
  ui['activity-empty'].hidden = rows.length > 0;
  if (pinned && following) feed.scrollTop = feed.scrollHeight;
}

function showLatest(visible, nodes) {
  const last = visible.at(-1);
  ui['latest-activity'].disabled = !last;
  ui['latest-activity'].dataset.key = last?.key ?? '';
  if (!last) {
    setText(ui['latest-icon'], '·');
    setText(ui['latest-action'], 'Waiting for the first event');
    setText(ui['latest-time'], '');
    return;
  }
  const { event } = last;
  const description = describe(event);
  const agent = nodes.get(event.nodeId)?.title;
  ui['latest-activity'].dataset.kind = description.kind;
  setText(ui['latest-icon'], description.icon);
  setText(ui['latest-action'], [agent, description.label].filter(Boolean).join(' · '));
  setText(ui['latest-time'], eventOffset(event));
}

function field(container, label, value, kind = 'p') {
  if (value === undefined || value === null || value === '') return;
  container.append(element('h4', '', label), element(kind, '', pretty(value)));
}

function showResult(container, value) {
  if (!value) return container.append(element('p', 'empty-text', 'No output yet.'));
  if (typeof value === 'string') return container.append(element('p', '', value));
  field(container, 'Summary', value.summary ?? value.description);
  field(container, 'Artifact', value.artifact ?? value.output ?? value.deliverable, 'pre');
  field(container, 'Evidence', value.evidence, 'pre');
}

function linkTo(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {}
  return null;
}

function sourcesOf(events) {
  const sources = new Map();
  for (const { event } of events) {
    const data = event.data ?? {};
    const value = data.output ?? data.result ?? {};
    const href = linkTo(value.sourceUrl ?? value.url);
    if (!href && !value.repository && !value.connector) continue;
    const path = value.path ?? value.repository ?? (href ? href.hostname : value.connector);
    const revision = value.sourceSha ?? value.sha;
    const key = JSON.stringify([path, href?.href, revision]);
    sources.set(key, { path, href, revision, connector: value.connector ?? data.name, offset: eventOffset(event) });
  }
  return [...sources.values()];
}

function switchTab(name) {
  state.tab = name;
  queuePaint();
}

function renderInspector(nodes, visible, followsLatest, phases) {
  const node = nodes.get(state.node);
  const selected = visible.find(({ key }) => key === state.event)?.event;
  const panel = ui['inspector-content'];
  for (const button of document.querySelectorAll('[data-tab]')) {
    const active = button.dataset.tab === state.tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  }
  panel.setAttribute('aria-labelledby', 'tab-' + state.tab);
  setText(ui['inspector-context'], node?.title || '');
  const sources = state.tab === 'sources' ? sourcesOf(visible) : [];
  const artifact = followsLatest || visible.length === state.events.length ? state.run?.artifacts ?? [] : [];
  const final = followsLatest || visible.length === state.events.length ? state.run?.result : null;
  const children = state.tab === 'agent' && node ? [...nodes.values()].filter((item) => item.parentId === node.id) : [];
  const agentEvents = state.tab === 'agent' && node ? visible.filter(({ event }) => event.nodeId === node.id) : [];
  const value = { agent: [node, children, agentEvents.slice(-4)], event: selected, sources, output: [final, artifact] }[state.tab];
  const identity = JSON.stringify([state.tab, state.tab === 'agent' ? node?.id : state.tab === 'event' ? state.event : state.run?.id]);
  const signature = JSON.stringify([identity, value]);
  if (signature === state.inspectorSignature) return;
  const scroll = state.inspectorIdentity === identity ? panel.scrollTop : 0;
  state.inspectorSignature = signature;
  state.inspectorIdentity = identity;
  const body = document.createDocumentFragment();
  const noContent = (message) => body.append(element('p', 'empty-text', message));

  if (state.tab === 'agent') {
    if (node) {
      const phase = phaseOf(node, phases.get(node.id), nodes);
      const badge = element('span', 'state', phase.label);
      badge.dataset.tone = tone(node.status);
      body.append(element('h3', '', node.title || 'Agent'), badge);
      const parent = nodes.get(node.parentId);
      field(body, 'Parent', parent?.title);
      field(body, 'Assignment', node.assignment);
      field(body, 'Error', node.error);
      if (node.result) showResult(body, node.result);
      if (children.length) {
        body.append(element('h4', '', 'Delegated to'));
        for (const child of children) {
          const button = element('button', 'inspector-link', child.title);
          button.type = 'button';
          button.addEventListener('click', () => selectAgent(child.id));
          body.append(button);
        }
      }
      if (agentEvents.length) {
        body.append(element('h4', '', 'Recent activity'));
        for (const { key, event } of agentEvents.slice(-4).reverse()) {
          const button = element('button', 'inspector-link', describe(event).label);
          button.type = 'button';
          button.append(element('span', 'detail-time', eventOffset(event)));
          button.addEventListener('click', () => selectEvent(key));
          body.append(button);
        }
      }
    } else noContent('Select an agent to inspect its assignment and output.');
  } else if (state.tab === 'event') {
    if (selected) {
      const source = nodes.get(selected.nodeId);
      const { node: _node, ...eventDetails } = selected.data ?? {};
      body.append(element('h3', '', describe(selected).label), element('p', 'detail-time',
        [source?.title, eventOffset(selected)].filter(Boolean).join(' · ')));
      const duration = eventDetails.durationMs;
      const facts = element('dl', 'event-facts');
      for (const [label, value] of [
        ['Status', words(eventDetails.status ?? _node?.status)],
        ['Model turn', eventDetails.turn],
        ['Elapsed', Number.isFinite(duration) ? (duration >= 1000 ? (duration / 1000).toFixed(1) + ' s' : duration + ' ms') : null],
        ['Tool', words(eventDetails.name ?? eventDetails.tool)],
        ['Connector', eventDetails.output?.connector],
      ]) {
        if (!value) continue;
        const pair = element('div');
        pair.append(element('dt', '', label), element('dd', '', value));
        facts.append(pair);
      }
      if (facts.childElementCount) body.append(facts);
      for (const id of eventDetails.childIds ?? []) {
        const child = nodes.get(id);
        if (!child) continue;
        const button = element('button', 'inspector-link', 'Open ' + child.title);
        button.type = 'button';
        button.addEventListener('click', () => selectAgent(child.id));
        body.append(button);
      }
      const receipt = eventDetails.output;
      const sourceUrl = linkTo(receipt?.sourceUrl ?? receipt?.url);
      if (sourceUrl) {
        const anchor = element('a', 'source-link', receipt.repository ?? 'Open source');
        anchor.href = sourceUrl.href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        body.append(anchor);
      }
      if (Object.keys(eventDetails).length) {
        const details = element('details', 'journal-details');
        details.append(element('summary', '', 'Raw event'), element('pre', '', pretty(eventDetails)));
        body.append(details);
      }
    } else noContent('Select an event in Activity to see what happened.');
  } else if (state.tab === 'sources') {
    for (const source of sources) {
      const item = element('div', 'source-item');
      if (source.href) {
        const anchor = element('a', 'source-link', source.path);
        anchor.href = source.href.href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        item.append(anchor);
      } else item.append(element('p', '', source.path));
      item.append(element('p', '', [words(source.connector), source.revision, source.offset].filter(Boolean).join(' · ')));
      body.append(item);
    }
    if (!sources.length) noContent('Sources appear after a connector returns evidence.');
  } else {
    if (final) showResult(body, final);
    for (const file of Array.isArray(artifact) ? artifact : []) {
      if (typeof file?.name !== 'string' || typeof file.content !== 'string') continue;
      const item = element('details');
      item.append(element('summary', '', file.name), element('pre', '', pretty(file.content)));
      body.append(item);
    }
    if (!body.childElementCount) noContent('The completed run’s deliverables appear here.');
  }
  panel.replaceChildren(body);
  panel.scrollTop = scroll;
}

const eventColors = {
  model: '#5068c6', tool: '#147f8a', verification: '#20816d', error: '#b04062',
  delegation: '#8063c3', decision: '#9765af', agent: '#5d70b9',
};

function animateEvent({ key, event }, delay = 0) {
  if (reducedMotion.matches) return;
  const row = state.rows.get(key)?.button;
  const cardView = graph.nodes.get(event.nodeId);
  const edge = graph.edges.get(event.nodeId);
  const kind = describe(event).kind;
  const color = eventColors[kind];
  if (row) {
    let animated = false;
    try {
      if (motionAnimate) {
        motionAnimate(row, { opacity: [.48, 1], transform: ['translateX(-7px)', 'translateX(0px)'] },
          { delay: delay / 1000, duration: .48, ease: 'easeOut' });
        animated = true;
      }
    } catch {}
    if (!animated) {
      row.animate([{ opacity: .48, transform: 'translateX(-7px)', backgroundColor: color + '22' },
        { opacity: 1, transform: 'translateX(0px)', backgroundColor: 'transparent' }],
      { delay, duration: 480, easing: 'ease-out' });
    }
  }
  cardView?.button.animate([
    { boxShadow: '0 0 0 1px ' + color + 'a0, 0 0 22px ' + color + '24' },
    { boxShadow: '0 0 0 5px transparent, 0 0 25px transparent' },
  ], { delay, duration: 620, easing: 'ease-out', composite: 'add' });
  const downstream = event.data?.childIds ?? [];
  const returning = event.type?.endsWith('.finished') || (event.type === 'node.updated' && tone(event.data?.node?.status) === 'success');
  for (const signal of [edge, ...downstream.map((child) => graph.edges.get(child))]) {
    const start = returning && signal === edge ? -92 : 13;
    const finish = returning && signal === edge ? 13 : -92;
    signal?.signal.animate([
      { opacity: 0, stroke: color, strokeDasharray: '10 100', strokeDashoffset: start },
      { opacity: .95, offset: .22 },
      { opacity: .95, offset: .82 },
      { opacity: 0, stroke: color, strokeDasharray: '10 100', strokeDashoffset: finish },
    ], { delay, duration: kind === 'delegation' ? 580 : 460, easing: 'linear' });
  }
}

function updateClock() {
  const event = state.events[cursorIndex()]?.event;
  const start = parseDate(state.run?.startedAt);
  const end = state.cursor !== null ? parseDate(stamp(event)) : parseDate(state.run?.finishedAt);
  const fallback = tone(state.run?.status) === 'running' ? Date.now() : parseDate(stamp(event));
  setText(ui.elapsed, elapsed(start, Number.isFinite(end) ? end : fallback));
}

function paint() {
  state.paintFrame = 0;
  if (state.cursor !== null && cursorIndex() < 0) state.cursor = null;
  const following = state.cursor === null;
  const index = cursorIndex();
  const visible = state.events.slice(0, index + 1);
  const nodes = nodesAt(visible, following);
  const phases = new Map(visible.map(({ event }) => [event.nodeId, event]));
  if (!nodes.has(state.node)) state.node = nodes.values().next().value?.id ?? null;
  if (!visible.some(({ key }) => key === state.event)) state.event = null;
  const agentCount = nodes.size + (nodes.size === 1 ? ' agent' : ' agents');
  const status = state.run?.status || 'waiting';
  setText(ui.goal, state.run?.goal || 'Watch the agent tree form as a run unfolds.');
  ui['run-status'].dataset.tone = tone(status);
  setText(ui['run-status'], words(status));
  ui.provider.hidden = !state.run?.provider;
  setText(ui.provider, state.run?.provider || '');
  setText(ui['agent-count'], String(nodes.size));
  setText(ui['active-count'], String([...nodes.values()].filter((node) => tone(node.status) === 'running').length));
  setText(ui['event-count'], String(visible.length));
  setText(ui['graph-count'], agentCount);
  setText(ui['run-id'], state.run?.id ? 'Run ' + state.run.id : '');
  const connection = state.run && tone(status) !== 'running' ? ['recorded', 'Recorded run'] : state.connection === 'open'
    ? state.current && tone(status) === 'running' ? ['live', 'Live stream'] : ['recorded', state.run ? 'Recorded run' : 'Connected']
    : state.connection === 'retrying' ? ['retrying', state.run ? 'Reconnecting' : 'Waiting for stream'] : ['connecting', 'Connecting'];
  ui['connection-dot'].dataset.state = connection[0];
  setText(ui.connection, connection[1]);
  const total = state.events.length;
  setText(ui['timeline-context'], total ? 'Event ' + (index + 1) + ' of ' + total : 'No events');
  setText(ui['cursor-value'], visible.length ? eventOffset(visible.at(-1).event) : '—');
  ui.cursor.max = String(Math.max(0, total - 1));
  ui.cursor.value = String(Math.max(0, index));
  ui.cursor.setAttribute('aria-valuetext', total ? 'Event ' + (index + 1) + ' of ' + total : 'No events');
  ui.cursor.disabled = total < 2;
  ui.play.disabled = total < 2;
  setText(ui.play, state.playing ? 'Ⅱ' : '▶');
  const playLabel = state.playing ? 'Pause timeline' : 'Play timeline';
  ui.play.setAttribute('aria-label', playLabel);
  ui.play.title = playLabel;
  ui['step-back'].disabled = index <= 0;
  ui['step-next'].disabled = index >= total - 1;
  ui.follow.disabled = total === 0;
  ui.follow.setAttribute('aria-pressed', String(following));
  for (const control of ['zoom-out', 'fit', 'zoom-in']) ui[control].disabled = !nodes.size;
  updateClock();
  syncGraph(nodes, phases, state.playing || (following && state.current && tone(status) === 'running'));
  showLatest(visible, nodes);
  syncActivity(visible, nodes, following);
  renderInspector(nodes, visible, following, phases);
  state.signals.splice(0).forEach((entry, index) => animateEvent(entry, Math.min(index * 27, 1350)));
}

function seek(index, pulse = true) {
  const entry = state.events[index];
  if (!entry) return;
  state.cursor = entry.key;
  if (pulse) state.signals.push(entry);
  queuePaint();
}

function stopReplay() {
  state.playing = false;
  clearTimeout(state.playTimeout);
}

function stepReplay() {
  if (!state.playing) return;
  const index = cursorIndex();
  if (index >= state.events.length - 1) {
    stopReplay();
    queuePaint();
  } else {
    seek(index + 1);
    state.playTimeout = setTimeout(stepReplay, 570);
  }
}

ui.cursor.addEventListener('input', (event) => {
  stopReplay();
  seek(Number(event.target.value));
});
ui['latest-activity'].addEventListener('click', () => selectEvent(ui['latest-activity'].dataset.key));
ui['step-back'].addEventListener('click', () => { stopReplay(); seek(cursorIndex() - 1); });
ui['step-next'].addEventListener('click', () => { stopReplay(); seek(cursorIndex() + 1); });
ui.play.addEventListener('click', () => {
  if (state.playing) stopReplay();
  else {
    state.playing = true;
    if (state.cursor === null || cursorIndex() >= state.events.length - 1) seek(0);
    state.playTimeout = setTimeout(stepReplay, 570);
  }
  queuePaint();
});
ui.follow.addEventListener('click', () => {
  stopReplay();
  state.cursor = null;
  queuePaint();
  requestAnimationFrame(() => { ui['activity-feed'].scrollTop = ui['activity-feed'].scrollHeight; });
});
for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => switchTab(button.dataset.tab));
  button.addEventListener('keydown', (event) => {
    const tabs = [...document.querySelectorAll('[data-tab]')];
    const current = tabs.indexOf(button);
    const target = { ArrowLeft: (current + 3) % 4, ArrowRight: (current + 1) % 4, Home: 0, End: 3 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    switchTab(tabs[target].dataset.tab);
    tabs[target].focus();
  });
}
ui['zoom-out'].addEventListener('click', () => setZoom(graph.zoom / 1.19));
ui['zoom-in'].addEventListener('click', () => setZoom(graph.zoom * 1.19));
ui.fit.addEventListener('click', () => {
  setZoom(1, true);
  ui['graph-viewport'].scrollTo(0, 0);
});
new ResizeObserver(() => {
  setZoom(graph.zoom, graph.fit);
  queuePaint();
}).observe(ui['graph-viewport']);

const watchKey = 'axis:watch-run';
const runIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
let watchedRunId = null;
try {
  const stored = sessionStorage.getItem(watchKey);
  if (runIdPattern.test(stored ?? '')) watchedRunId = stored;
} catch {}

function scopedUrl(path) {
  return watchedRunId ? path + '?run=' + encodeURIComponent(watchedRunId) : path;
}

let watchGeneration = 0;
async function fetchSnapshot() {
  const generation = watchGeneration;
  const revision = streamSnapshotCount;
  try {
    const response = await fetch(scopedUrl('/api/studio'), { cache: 'no-store' });
    if (generation !== watchGeneration) return;
    if (watchedRunId && [401, 403, 404].includes(response.status)) {
      window.dispatchEvent(new CustomEvent(watchKey, { detail: { id: null } }));
      return;
    }
    if (!response.ok) throw new Error();
    const results = await response.json();
    if (generation === watchGeneration && streamSnapshotCount === revision &&
        (!watchedRunId || results.current?.id === watchedRunId)) applySnapshot(results);
  } catch {
    if (generation !== watchGeneration || watchedRunId || state.run || streamSnapshotCount !== revision) return;
    try {
      const fallback = await fetch('/api/review', { cache: 'no-store' });
      if (!fallback.ok) return;
      const { run } = await fallback.json();
      if (generation === watchGeneration && streamSnapshotCount === revision) applySnapshot({ review: run, current: null });
    } catch {}
  }
}

let stream;
function connectStream() {
  if (stream || document.hidden) return;
  const connection = new EventSource(scopedUrl('/api/studio/events'));
  stream = connection;
  connection.addEventListener('open', () => { if (connection === stream) setConnection('open'); });
  connection.addEventListener('error', () => {
    if (connection !== stream) return;
    setConnection('retrying');
    if (connection.readyState === EventSource.CLOSED && watchedRunId) fetchSnapshot();
  });
  connection.addEventListener('snapshot', (message) => {
    if (connection !== stream) return;
    try {
      const snapshot = JSON.parse(message.data);
      if (watchedRunId && snapshot.current?.id !== watchedRunId) return;
      streamSnapshotCount += 1;
      applySnapshot(snapshot);
    } catch {}
  });
  connection.addEventListener('activity', (message) => {
    if (connection !== stream) return;
    try {
      const activity = JSON.parse(message.data);
      if (!watchedRunId || activity.runId === watchedRunId) applyActivity(activity);
    } catch {}
  });
}
window.addEventListener(watchKey, (event) => {
  const id = event.detail?.id;
  if (id !== null && (typeof id !== 'string' || !runIdPattern.test(id))) return;
  if (watchedRunId === id) return;
  watchedRunId = id;
  try {
    if (id) sessionStorage.setItem(watchKey, id);
    else sessionStorage.removeItem(watchKey);
  } catch {}
  watchGeneration += 1;
  stream?.close();
  stream = null;
  state.preSnapshot.clear();
  applySnapshot({ current: null, review: null });
  setConnection('connecting');
  connectStream();
  fetchSnapshot();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stream?.close();
    stream = null;
  } else {
    setConnection('connecting');
    connectStream();
    fetchSnapshot();
  }
});
connectStream();
fetchSnapshot();
setInterval(() => {
  if (state.connection !== 'open' && !document.hidden) fetchSnapshot();
}, 5500);
setInterval(updateClock, 1000);
queuePaint();
