import { renderStudioFiles } from '/studio-files.js';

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
  layoutKey: '', frame: 0, size: cards.regular, packets: new Set(), packetFrame: 0,
};
const state = {
  run: null, current: false, events: [], pending: new Map(), preSnapshot: new Map(),
  cursor: null, node: null, event: null, tab: 'agent', connection: 'connecting',
  inspectorSignature: '', inspectorIdentity: '', playing: false, playTimeout: 0,
  rows: new Map(), signals: [], paintFrame: 0, visibleNodes: new Map(),
};
let axisSpace;
let motionAnimate;
let motionSpring;
let streamSnapshotCount = 0;
import('/vendor/motion.js').then((module) => {
  motionAnimate = module.animate ?? globalThis.Motion?.animate;
  motionSpring = module.spring ?? globalThis.Motion?.spring;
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
  if (type === 'tool.finished' && tool === 'read_attachment' && data.output?.fileId) {
    return { kind: 'tool', icon: '↗', label: ['Read attachment', data.output.name, data.output.sectionLabel].filter(Boolean).join(' · ') };
  }
  if (tone(data.status ?? data.node?.status) === 'error' || /failed|error|interrupt/.test(type)) {
    return { kind: 'error', icon: '!', label: words(type) + (tool ? ' · ' + words(tool) : '') };
  }
  if (/verif|check/.test(type) || /verif|check/.test(String(tool ?? ''))) {
    if (data.output?.passed === false) return { kind: 'error', icon: '!', label: 'Verification did not pass' };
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
      if (event.data?.output?.passed === false) return { kind: 'error', label: 'Verification did not pass' };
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
    clearPackets();
    state.cursor = state.node = state.event = null;
    state.pending.clear();
    state.signals.length = 0;
    graph.fit = true;
    showAxisView('iso');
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
  const joint = document.createElementNS(svgNamespace, 'circle');
  joint.classList.add('edge-joint');
  joint.setAttribute('r', '3');
  group.append(base, joint);
  ui['graph-edges'].append(group);
  view = { group, base, joint };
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
    edge.curve = [x1, y1, y1 + separation * drift, x2, y2 - separation * drift, y2];
    edge.path = path;
    edge.base.setAttribute('d', path);
    edge.joint.setAttribute('cx', x2);
    edge.joint.setAttribute('cy', y2);
  }
}

function moveGraph(layout, animate, originShift) {
  cancelAnimationFrame(graph.frame);
  const moving = [];
  for (const [id, destination] of layout.positions) {
    const view = graph.nodes.get(id);
    if (Number.isFinite(view.x)) {
      view.x += originShift;
    } else {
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
  const spring = motionSpring?.({ keyframes: [0, 1], duration: 710, bounce: .12 });
  function animatePositions(time) {
    const progress = reducedMotion.matches ? 1 : Math.min((time - started) / 710, 1);
    const easing = progress === 1 ? 1 : spring?.next(progress * 710).value ?? (1 - (1 - progress) ** 4);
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
    const delay = Math.min(index++ * 116, 464);
    if (edge && nodes.has(view.node.parentId)) {
      edge.joint.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: delay + 490, fill: 'backwards' });
      sendPacket(edge, eventColors.delegation, delay, 570, { reveal: true });
    }
    const arrival = delay + (edge ? 460 : 0);
    view.button.animate([
      { opacity: 0, transform: 'translateY(-21px) scale(.79)', filter: 'blur(5px)' },
      { opacity: 1, transform: 'translateY(3px) scale(1.035)', filter: 'blur(0px)', offset: .68 },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ], { duration: 560, delay: arrival, easing: 'cubic-bezier(.18,.7,.23,1)', fill: 'backwards' });
    flashAgent(view, 'delegation', arrival + 130);
  }
}

function selectAgent(id) {
  state.node = id;
  switchTab('agent');
}

function neighboringAgent(nodes, key, id) {
  const node = nodes.get(id);
  if (!node) return;
  const siblings = [...nodes.values()].filter((other) => other.parentId === node.parentId);
  const index = siblings.findIndex((sibling) => sibling.id === id);
  switch (key) {
    case 'ArrowUp': return nodes.get(node.parentId);
    case 'ArrowDown': return [...nodes.values()].find((other) => other.parentId === id);
    case 'ArrowLeft': return siblings[index - 1];
    case 'ArrowRight': return siblings[index + 1];
  }
}

function onAgentKey(event, id) {
  const next = graph.nodes.get(neighboringAgent(state.visibleNodes, event.key, id)?.id);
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
      const wave = element('span', 'agent-wave');
      wave.setAttribute('aria-hidden', 'true');
      const meter = element('span', 'agent-meter');
      meter.setAttribute('aria-hidden', 'true');
      const name = element('span', 'agent-name');
      const status = element('span', 'agent-status');
      const copy = element('span', 'agent-copy');
      copy.append(name, status);
      button.type = 'button';
      button.append(mark, copy, effect, wave, meter);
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
    const left = ui['graph-spacer'].offsetLeft;
    const previous = graph.layoutKey;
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
    const originShift = animate && previous ? (left - ui['graph-spacer'].offsetLeft) / graph.zoom : 0;
    moveGraph(layout, animate, originShift);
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
  if (state.visibleNodes.has(event.nodeId)) state.node = event.nodeId;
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
  const agent = nodes.get(event.nodeId);
  const parent = nodes.get(agent?.parentId);
  const position = axisSpace?.positionFor?.(agent?.id);
  ui['latest-activity'].dataset.kind = description.kind;
  setText(ui['latest-icon'], description.icon);
  const text = parent && event.type === 'node.created'
    ? [parent.title + ' → ' + agent.title, position?.axis]
    : parent && event.type === 'node.updated' && tone(event.data?.node?.status) === 'success'
      ? [agent.title + ' → ' + parent.title, 'Result returned']
      : [agent?.title, description.label];
  setText(ui['latest-action'], text.filter(Boolean).join(' · '));
  setText(ui['latest-time'], eventOffset(event));
}

function field(container, label, value, kind = 'p') {
  if (value === undefined || value === null || value === '') return;
  container.append(element('h4', '', label), element(kind, '', pretty(value)));
}

function positionText(position) {
  if (!position) return;
  return ['x', 'y', 'z'].map((axis) => axis.toUpperCase() + ' ' + Number(position[axis].toFixed(1))).join(' · ');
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
  const attachments = state.tab === 'sources' ? state.run?.attachments ?? [] : [];
  const artifact = followsLatest || visible.length === state.events.length ? state.run?.artifacts ?? [] : [];
  const final = followsLatest || visible.length === state.events.length ? state.run?.result : null;
  const children = state.tab === 'agent' && node ? [...nodes.values()].filter((item) => item.parentId === node.id) : [];
  const agentEvents = state.tab === 'agent' && node ? visible.filter(({ event }) => event.nodeId === node.id) : [];
  const position = axisSpace?.positionFor?.(node?.id);
  const value = { agent: [node, children, agentEvents.slice(-4), position], event: selected, sources: [attachments, sources], output: [final, artifact] }[state.tab];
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
      field(body, 'Position', positionText(position));
      if (parent) field(body, 'Deployment axis', position?.axis);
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
        ['Position', positionText(axisSpace?.positionFor?.(source?.id))],
        ['Model turn', eventDetails.turn],
        ['Elapsed', Number.isFinite(duration) ? (duration >= 1000 ? (duration / 1000).toFixed(1) + ' s' : duration + ' ms') : null],
        ['Tool', words(eventDetails.name ?? eventDetails.tool)],
        ['File', eventDetails.output?.fileId ? eventDetails.output.name : null],
        ['Section', eventDetails.output?.sectionLabel],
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
    if (attachments.length) {
      body.append(element('h3', '', 'Attachments'));
      renderStudioFiles(body, attachments, { kind: 'input' });
    }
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
    if (!sources.length && !attachments.length) noContent('Attachments and sources appear here when the run uses them.');
  } else {
    if (final) showResult(body, final);
    renderStudioFiles(body, artifact);
    if (!body.childElementCount) noContent('The completed run’s deliverables appear here.');
  }
  panel.replaceChildren(body);
  panel.scrollTop = scroll;
}

const eventColors = {
  model: '#5068c6', tool: '#147f8a', verification: '#20816d', error: '#b04062',
  delegation: '#7953cf', decision: '#9765af', agent: '#5d70b9', return: '#167f73',
};

function packetShape(className, tag, attributes) {
  const part = document.createElementNS(svgNamespace, tag);
  part.classList.add(className);
  for (const [name, value] of Object.entries(attributes)) part.setAttribute(name, value);
  return part;
}

function releasePacket(packet) {
  if (packet.reveal) packet.edge.base.removeAttribute('stroke-dasharray');
  packet.group.remove();
  graph.packets.delete(packet);
}

function clearPackets() {
  axisSpace?.clearEffects();
  cancelAnimationFrame(graph.packetFrame);
  graph.packetFrame = 0;
  for (const packet of graph.packets) releasePacket(packet);
}

function drawPackets(now) {
  graph.packetFrame = 0;
  if (reducedMotion.matches || document.hidden) return clearPackets();
  for (const packet of graph.packets) {
    const { edge, group, head, tail, born, duration, returning, reveal } = packet;
    const progress = (now - born) / duration;
    if (progress >= 1 || !edge.group.isConnected) {
      releasePacket(packet);
      continue;
    }
    if (progress < 0 || !edge.curve) continue;
    if (packet.path !== edge.path) {
      tail.setAttribute('d', edge.path);
      packet.path = edge.path;
    }
    const fraction = progress * progress * (3 - 2 * progress);
    const position = returning ? 1 - fraction : fraction;
    const rest = 1 - position;
    const [x1, y1, yMid1, x2, yMid2, y2] = edge.curve;
    const x = (rest * rest * rest + 3 * rest * rest * position) * x1
      + (3 * rest * position * position + position * position * position) * x2;
    const y = rest ** 3 * y1 + 3 * rest * rest * position * yMid1
      + 3 * rest * position * position * yMid2 + position ** 3 * y2;
    head.setAttribute('transform', `translate(${x} ${y})`);
    group.setAttribute('opacity', Math.min(1, progress * 12 + .1, (1 - progress) * 13));
    tail.setAttribute('stroke-dashoffset', (returning ? 0 : 17) - position * 100);
    if (reveal) edge.base.setAttribute('stroke-dasharray', position * 100 + ' 100');
  }
  if (graph.packets.size) graph.packetFrame = requestAnimationFrame(drawPackets);
}

function sendPacket(edge, color, delay, duration, { returning = false, reveal = false } = {}) {
  const group = packetShape('branch-packet', 'g', { opacity: 0, color });
  const tail = packetShape('packet-tail', 'path', { pathLength: 100, 'stroke-dasharray': '17 125' });
  const head = packetShape('packet-head', 'g', {});
  head.append(packetShape('packet-halo', 'circle', { r: 11 }), packetShape('packet-core', 'circle', { r: 4 }));
  group.append(tail, head);
  ui['graph-edges'].append(group);
  if (reveal) edge.base.setAttribute('stroke-dasharray', '0 100');
  graph.packets.add({ edge, group, head, tail, born: performance.now() + delay, duration, returning, reveal });
  if (!graph.packetFrame) graph.packetFrame = requestAnimationFrame(drawPackets);
}

function flashAgent(view, kind, delay = 0) {
  if (!view) return;
  const color = eventColors[kind];
  const strong = ['delegation', 'return', 'verification', 'error'].includes(kind);
  const effect = view.button.querySelector('.agent-wave');
  effect.animate([
    { opacity: 0, transform: 'scale(.92)', borderColor: color },
    { opacity: strong ? .84 : .43, transform: 'scale(1)', borderColor: color, offset: .21 },
    { opacity: 0, transform: strong ? 'scale(1.22)' : 'scale(1.1)', borderColor: color },
  ], { duration: strong ? 780 : 490, delay, easing: 'cubic-bezier(.2,.65,.3,1)', fill: 'backwards' });
}

function washGraph(kind, delay) {
  if (!ui['graph-wash']) {
    const wash = element('div', 'graph-wash');
    wash.setAttribute('aria-hidden', 'true');
    ui['graph-stage'].prepend(wash);
    ui['graph-wash'] = wash;
  }
  const color = eventColors[kind];
  const wash = ui['graph-wash'];
  wash.style.setProperty('--wash-color', color);
  wash.animate([{ opacity: 0 }, { opacity: .72, offset: .24 }, { opacity: 0 }],
    { delay, duration: 1080, easing: 'ease-out' });
}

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
  if (axisSpace) {
    axisSpace.animate(event, delay);
    return;
  }
  if (event.type === 'node.updated' && tone(event.data?.node?.status) === 'success') {
    flashAgent(cardView, 'return', delay);
    if (edge && cardView) {
      sendPacket(edge, eventColors.return, delay + 110, 620, { returning: true });
      flashAgent(graph.nodes.get(cardView.node.parentId), 'return', delay + 720);
    }
  } else if (kind === 'delegation' || kind === 'error' || event.type === 'model.started' || event.type === 'tool.running') {
    flashAgent(cardView, kind, delay);
  } else if (kind === 'verification' && event.data?.output?.passed === true) {
    flashAgent(cardView, 'verification', delay);
    washGraph('verification', delay + 60);
  } else if (event.type === 'run.finished' && tone(event.data?.status) === 'success') {
    const root = [...graph.nodes.values()].find(({ node }) => !node.parentId);
    flashAgent(root, 'return', delay);
  }
}

function updateGraphBeat(visible, nodes) {
  const beat = ui['graph-beat'];
  if (!beat) return;
  const action = ui['axis-action'];
  if (action) action.hidden = true;
  const event = visible.findLast(({ event }) => !briefActivity(event))?.event;
  if (!event || (event.type === 'run.finished' && !state.playing)) {
    beat.hidden = true;
    return;
  }
  const description = describe(event);
  const node = nodes.get(event.nodeId);
  const parent = nodes.get(node?.parentId);
  const labels = {
    'run.started': 'Starting',
    'run.finished': 'Complete',
    'model.started': 'Thinking',
    'model.finished': 'Model response',
    'node.delegated': 'Handoff',
    'node.created': parent ? 'Agent deployed' : 'Lead agent',
    'node.updated': parent ? 'Work returned' : 'Lead finished',
    'tool.running': description.kind === 'verification' ? 'Checking' : 'Tool active',
    'tool.finished': event.data?.output?.passed ? 'Verified' : 'Tool result',
  };
  const label = description.kind === 'error' ? 'Action failed' : labels[event.type];
  beat.hidden = !label;
  if (!label) return;
  const detail = [node?.title, description.label].filter(Boolean).join(' · ');
  if (event.type === 'node.created' && parent) beat.title = parent.title + ' → ' + node.title;
  else if (event.type === 'node.updated' && parent && tone(event.data?.node?.status) === 'success') {
    beat.title = node.title + ' returned work to ' + parent.title;
  } else {
    beat.title = detail;
  }
  beat.dataset.kind = description.kind;
  setText(beat, label);
  if (!action || !axisSpace || !(state.playing || state.cursor !== null || tone(state.run?.status) === 'running')) return;
  const data = event.data ?? {};
  const position = axisSpace.positionFor?.(node?.id);
  const duration = Number.isFinite(data.durationMs)
    ? (data.durationMs < 1000 ? data.durationMs + ' ms' : (data.durationMs / 1000).toFixed(1) + ' s')
    : null;
  const deploying = event.type === 'node.created' && parent;
  const returning = event.type === 'node.updated' && parent && tone(data.node?.status) === 'success';
  const title = deploying ? parent.title + ' → ' + node.title
    : returning ? node.title + ' → ' + parent.title
    : description.label;
  const context = deploying ? [position?.axis, positionText(position)]
    : returning ? [position?.axis, eventOffset(event)]
    : [node?.title, data.output?.connector, duration];
  action.dataset.kind = deploying ? 'delegation' : returning ? 'return' : description.kind;
  setText(ui['axis-action-kind'], label);
  setText(ui['axis-action-title'], title);
  setText(ui['axis-action-detail'], [...new Set(context.filter(Boolean))].join(' · '));
  action.hidden = false;
  const actionKey = state.run?.id + ':' + eventKey(event);
  if (action.dataset.event !== actionKey) {
    action.dataset.event = actionKey;
    if (!reducedMotion.matches) {
      action.getAnimations().forEach((animation) => animation.cancel());
      action.animate([{ opacity: .55, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: 210, easing: 'ease-out' });
    }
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
  state.visibleNodes = nodes;
  const phases = new Map(visible.map(({ event }) => [event.nodeId, event]));
  if (!nodes.has(state.node)) state.node = nodes.values().next().value?.id ?? null;
  if (!visible.some(({ key }) => key === state.event)) state.event = null;
  const agentCount = nodes.size + (nodes.size === 1 ? ' agent' : ' agents');
  const status = state.run?.status || 'waiting';
  const historic = !following && index < state.events.length - 1;
  setText(ui.goal, state.run?.goal || 'Follow each agent as the run unfolds.');
  ui['run-status'].dataset.tone = historic ? 'waiting' : tone(status);
  setText(ui['run-status'], historic ? (state.playing ? 'Replaying run' : 'Replay paused') : words(status));
  ui.provider.hidden = !state.run?.provider;
  setText(ui.provider, state.run?.provider || '');
  setText(ui['agent-count'], String(nodes.size));
  setText(ui['active-count'], String([...nodes.values()].filter((node) => tone(node.status) === 'running').length));
  setText(ui['event-count'], String(visible.length));
  setText(ui['graph-count'], agentCount);
  const inputCount = state.run?.attachments?.length ?? 0;
  const outputCount = state.run?.artifacts?.length ?? 0;
  setText(ui['tab-sources'], inputCount ? 'Sources (' + inputCount + ')' : 'Sources');
  setText(ui['tab-output'], outputCount ? 'Output (' + outputCount + ')' : 'Output');
  setText(ui['run-id'], state.run?.id ? 'Run ' + state.run.id : '');
  const connection = historic ? ['recorded', state.playing ? 'Replaying run' : 'Replay paused']
    : state.run && tone(status) !== 'running' ? ['recorded', 'Recorded run'] : state.connection === 'open'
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
  if (ui['graph-replay']) {
    const replay = ui['graph-replay'];
    const canResume = state.cursor !== null && index >= 0 && index < total - 1;
    replay.disabled = total < 2;
    replay.dataset.playing = String(state.playing);
    replay.setAttribute('aria-label', state.playing ? 'Pause replay' : canResume ? 'Resume replay' : 'Replay run');
    setText(ui['graph-replay-label'] ?? replay, state.playing ? 'Pause' : canResume ? 'Resume' : 'Replay');
  }
  ui['step-back'].disabled = index <= 0;
  ui['step-next'].disabled = index >= total - 1;
  ui.follow.disabled = total === 0;
  ui.follow.setAttribute('aria-pressed', String(following));
  for (const control of ['zoom-out', 'fit', 'zoom-in']) ui[control].disabled = !nodes.size;
  updateClock();
  const moving = state.playing || (following && state.current && tone(status) === 'running');
  if (axisSpace) {
    ui['graph-empty'].hidden = nodes.size > 0;
    ui['graph-spacer'].hidden = true;
    ui['graph-viewport'].dataset.live = String(moving);
    const spatialPhases = new Map([...nodes.values()].map((node) => [
      node.id, { ...phaseOf(node, phases.get(node.id), nodes), tone: tone(node.status) },
    ]));
    try {
      axisSpace.sync([...nodes.values()], spatialPhases, {
        selectedId: state.node, animate: !reducedMotion.matches && (moving || state.signals.length > 0),
        runId: state.run?.id,
      });
    } catch (error) {
      useFlatView(error);
      syncGraph(nodes, phases, moving);
    }
  } else {
    syncGraph(nodes, phases, moving);
  }
  updateGraphBeat(visible, nodes);
  showLatest(visible, nodes);
  syncActivity(visible, nodes, following);
  renderInspector(nodes, visible, following, phases);
  state.signals.splice(0).forEach((entry, index) => animateEvent(entry, Math.min(index * 27, 1350)));
}

function seek(index, pulse = true, first = index) {
  const entry = state.events[index];
  if (!entry) return;
  state.cursor = entry.key;
  if (pulse) state.signals.push(...state.events.slice(first, index + 1));
  queuePaint();
}

function stopReplay() {
  state.playing = false;
  clearTimeout(state.playTimeout);
}

function briefActivity(event) {
  return ['model.queued', 'node.decision', 'tool.started'].includes(event.type)
    || (event.type === 'node.updated' && tone(event.data?.node?.status) === 'running');
}

function replayMoment(index) {
  const event = state.events[index].event;
  let end = index;
  for (const { event: next } of state.events.slice(index + 1, index + 12)) {
    const gap = parseDate(stamp(next)) - parseDate(stamp(event));
    if (gap > 230) break;
    const siblings = event.type === 'node.created' && next.type === 'node.created'
      && event.data?.node?.parentId && next.data?.node?.parentId === event.data.node.parentId;
    if (!siblings && !(briefActivity(event) && briefActivity(next))) break;
    end += 1;
  }
  return end;
}

function replayDelay(start, end) {
  const { event } = state.events[start];
  const next = state.events[end + 1]?.event;
  if (event.type === 'node.created') return event.data?.node?.parentId ? 1080 + 115 * (end - start) : 630;
  if (event.type === 'node.delegated') return 335;
  if (event.type === 'node.updated' && tone(event.data?.node?.status) === 'success') return 850;
  if (event.type === 'run.finished' || event.data?.output?.passed === true) return 1050;
  if (event.type === 'tool.running') return 510;
  if (briefActivity(event)) return 95;
  const gap = next ? parseDate(stamp(next)) - parseDate(stamp(state.events[end].event)) : 0;
  const breath = Number.isFinite(gap) && gap > 0 ? Math.min(Math.log1p(gap / 1000) * 80, 340) : 0;
  return (event.type === 'model.started' ? 400 : 150) + breath;
}

function stepReplay() {
  if (!state.playing) return;
  const first = cursorIndex() + 1;
  if (first >= state.events.length) {
    stopReplay();
    queuePaint();
    return;
  }
  const end = replayMoment(first);
  seek(end, true, first);
  state.playTimeout = setTimeout(stepReplay, replayDelay(first, end));
}

function toggleReplay() {
  if (state.playing) stopReplay();
  else {
    if (state.events.length < 2) return;
    state.playing = true;
    if (state.cursor === null || cursorIndex() >= state.events.length - 1) {
      clearPackets();
      seek(0);
      state.playTimeout = setTimeout(stepReplay, replayDelay(0, 0));
    } else {
      stepReplay();
    }
  }
  queuePaint();
}

ui.cursor.addEventListener('input', (event) => {
  stopReplay();
  clearPackets();
  seek(Number(event.target.value), false);
});
ui['latest-activity'].addEventListener('click', () => selectEvent(ui['latest-activity'].dataset.key));
ui['step-back'].addEventListener('click', () => { stopReplay(); clearPackets(); seek(cursorIndex() - 1, false); });
ui['step-next'].addEventListener('click', () => { stopReplay(); seek(cursorIndex() + 1); });
ui.play.addEventListener('click', () => toggleReplay());
ui['graph-replay']?.addEventListener('click', () => {
  if (!state.playing) ui['graph-replay'].closest('.graph')?.scrollIntoView({
    block: 'start', behavior: reducedMotion.matches ? 'instant' : 'smooth',
  });
  toggleReplay();
});
ui.follow.addEventListener('click', () => {
  stopReplay();
  clearPackets();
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
ui['zoom-out'].addEventListener('click', () => {
  if (axisSpace) axisSpace.zoomBy(1 / 1.19);
  else setZoom(graph.zoom / 1.19);
});
ui['zoom-in'].addEventListener('click', () => {
  if (axisSpace) axisSpace.zoomBy(1.19);
  else setZoom(graph.zoom * 1.19);
});
ui.fit.addEventListener('click', () => {
  if (axisSpace) return axisSpace.fit();
  setZoom(1, true);
  ui['graph-viewport'].scrollTo(0, 0);
});
new ResizeObserver(() => {
  if (!axisSpace) setZoom(graph.zoom, graph.fit);
  queuePaint();
}).observe(ui['graph-viewport']);

function useFlatView(error) {
  const previous = axisSpace;
  axisSpace = undefined;
  previous?.dispose();
  ui['graph-viewport'].dataset.axis = 'fallback';
  ui['graph-heading'].textContent = 'Agent map';
  graph.layoutKey = '';
  if (error) console.info('Axis Studio is using its accessible map.', error.message);
  queuePaint();
}

const axisViews = ['iso', 'top', 'front'];
function showAxisView(name) {
  for (const view of axisViews) {
    ui['axis-view-' + view]?.setAttribute('aria-pressed', String(name === view));
  }
}
for (const name of axisViews) {
  ui['axis-view-' + name]?.addEventListener('click', () => {
    if (!axisSpace) return;
    axisSpace.setView(name);
    showAxisView(name);
  });
}
ui['axis-labels']?.addEventListener('keydown', (event) => {
  const id = event.target.closest('[data-agent-id]')?.dataset.agentId;
  if (!id) return;
  const next = neighboringAgent(state.visibleNodes, event.key, id);
  if (!next) return;
  event.preventDefault();
  selectAgent(next.id);
  ui['axis-labels'].querySelector('[data-agent-id="' + CSS.escape(next.id) + '"]')?.focus({ preventScroll: true });
});
ui['axis-space']?.addEventListener('axis-space-lost', () => {
  useFlatView(new Error('The WebGL context was lost.'));
});
if (ui['axis-space'] && ui['axis-labels']) {
  import('/axis-space.js').then(({ createAxisSpace }) => {
    axisSpace = createAxisSpace({
      mount: ui['axis-space'], labels: ui['axis-labels'], reducedMotion, onSelect: selectAgent,
      onZoom: (value) => setText(ui['zoom-percent'], Math.round(value) + '%'),
      onOrbit: () => showAxisView(null),
    });
    clearPackets();
    ui['graph-viewport'].dataset.axis = 'ready';
    queuePaint();
  }).catch(useFlatView);
}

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
    clearPackets();
    stopReplay();
    queuePaint();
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
