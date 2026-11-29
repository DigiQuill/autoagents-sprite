const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((node) => [node.id, node]));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const card = { width: 190, height: 66, row: 94, column: 246, margin: 29 };
const svgNamespace = 'http://www.w3.org/2000/svg';
const running = new Set(['running', 'active', 'in-progress', 'working']);
const completed = new Set(['complete', 'completed', 'finished', 'passed', 'succeeded', 'success', 'verified']);
const failed = new Set(['blocked', 'canceled', 'cancelled', 'error', 'failed', 'interrupted', 'timeout', 'timed-out']);
const graph = {
  nodes: new Map(), edges: new Map(), width: 0, height: 0, zoom: 1, fit: true,
  layoutKey: '', vertical: false, frame: 0,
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
    return { kind: 'model', icon: '≈', label: words(type) };
  }
  if (/decision/.test(type)) {
    return { kind: 'decision', icon: '◇', label: 'Decision' + (data.action ? ' · ' + words(data.action) : '') };
  }
  if (/delegat/.test(type)) {
    return { kind: 'delegation', icon: '↳', label: 'Delegated' + (data.childIds?.length ? ' · ' + data.childIds.length + ' agents' : '') };
  }
  return { kind: 'agent', icon: '·', label: type === 'node.updated' && data.node?.status ? words(data.node.status) : words(type) };
}

function phaseOf(node, event, nodes) {
  const runtimeToolActive = event?.type === 'tool.running' && event.data?.actor === 'runtime';
  if (tone(node.status) !== 'running' && !runtimeToolActive) {
    return { kind: '', label: words(node.status) || 'Assigned' };
  }
  const name = words(event?.data?.name ?? event?.data?.tool);
  switch (event?.type) {
    case 'model.queued': return { kind: '', label: 'Queued for model' };
    case 'model.started': return { kind: 'thinking', label: 'Thinking' };
    case 'model.finished': return { kind: '', label: tone(event.data?.status) === 'error' ? 'Model call failed' : 'Model returned' };
    case 'tool.started': return { kind: '', label: name ? 'Queued · ' + name : 'Tool queued' };
    case 'tool.running': return { kind: 'tool', label: name || 'Running tool' };
    case 'tool.finished': return { kind: '', label: tone(event.data?.status) === 'error'
      ? (name ? 'Failed · ' + name : 'Tool failed') : (name ? 'Returned · ' + name : 'Tool returned') };
    case 'node.delegated': {
      const children = event.data?.childIds ?? [];
      const pending = children.some((id) => !nodes.has(id) || ['waiting', 'running'].includes(tone(nodes.get(id).status)));
      return { kind: '', label: pending ? 'Waiting for children' : 'Children returned' };
    }
    case 'node.decision':
      return { kind: '', label: { delegate: 'Preparing delegation', tool: 'Tool selected',
        finish: 'Finalizing result', invalid: 'Revising decision' }[event.data?.action] || 'Decision recorded' };
    default: return { kind: '', label: words(node.status) };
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
  const end = parseDate(stamp(visible.at(-1)?.event));
  for (const node of all) {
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

function placeNodes(nodes, vertical) {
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
      : card.margin + nextRow++ * (vertical ? card.width + 28 : card.row);
    position.x = vertical ? cross : level * card.column + card.margin;
    position.y = vertical ? level * (card.height + 35) + card.margin : cross;
    return cross;
  }
  for (const root of children.get(null) ?? []) place(root, 0);
  for (const node of nodes.values()) place(node, 0);
  return {
    positions,
    width: (vertical ? Math.max(0, nextRow - 1) * (card.width + 28) : depth * card.column) + card.width + card.margin * 2,
    height: (vertical ? depth * (card.height + 35) : Math.max(0, nextRow - 1) * card.row) + card.height + card.margin * 2,
  };
}

function setZoom(value, fit = false) {
  if (fit) {
    const windowWidth = ui['graph-viewport'].clientWidth - 10;
    const windowHeight = ui['graph-viewport'].clientHeight - 10;
    value = Math.min(1, windowWidth / (graph.width || 1), windowHeight / (graph.height || 1));
  }
  graph.zoom = Math.min(1.7, Math.max(fit ? .63 : .45, value));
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
  const signal = document.createElementNS(svgNamespace, 'path');
  signal.classList.add('edge-signal');
  signal.setAttribute('pathLength', '100');
  group.append(base, signal);
  ui['graph-edges'].append(group);
  view = { group, base, signal };
  graph.edges.set(id, view);
  return view;
}

function drawPositions() {
  for (const view of graph.nodes.values()) {
    view.button.style.left = view.x + 'px';
    view.button.style.top = view.y + 'px';
  }
  for (const [id, edge] of graph.edges) {
    const child = graph.nodes.get(id);
    const parent = graph.nodes.get(child?.node.parentId);
    if (!parent || !child) continue;
    const x1 = parent.x + (graph.vertical ? card.width / 2 : card.width);
    const x2 = child.x + (graph.vertical ? card.width / 2 : 0);
    const y1 = parent.y + (graph.vertical ? card.height : card.height / 2);
    const y2 = child.y + (graph.vertical ? 0 : card.height / 2);
    const bend = graph.vertical ? (y1 + y2) / 2 : (x1 + x2) / 2;
    const path = graph.vertical
      ? `M ${x1} ${y1} C ${x1} ${bend}, ${x2} ${bend}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${bend} ${y1}, ${bend} ${y2}, ${x2} ${y2}`;
    edge.base.setAttribute('d', path);
    edge.signal.setAttribute('d', path);
  }
}

function moveGraph(layout) {
  cancelAnimationFrame(graph.frame);
  const moving = [];
  for (const [id, view] of graph.nodes) {
    const destination = layout.positions.get(id);
    if (!destination) continue;
    if (!Number.isFinite(view.x) || reducedMotion.matches) {
      Object.assign(view, destination);
    } else if (view.x !== destination.x || view.y !== destination.y) {
      moving.push({ view, fromX: view.x, fromY: view.y, destination });
    }
  }
  drawPositions();
  if (!moving.length) return;
  const started = performance.now();
  function animatePositions(time) {
    const progress = Math.min((time - started) / 240, 1);
    const easing = 1 - (1 - progress) ** 3;
    for (const { view, fromX, fromY, destination } of moving) {
      view.x = fromX + (destination.x - fromX) * easing;
      view.y = fromY + (destination.y - fromY) * easing;
    }
    drawPositions();
    graph.frame = progress < 1 ? requestAnimationFrame(animatePositions) : 0;
  }
  graph.frame = requestAnimationFrame(animatePositions);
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
    ArrowLeft: () => graph.nodes.get(node.parentId),
    ArrowRight: () => [...graph.nodes.values()].find((view) => view.node.parentId === id),
    ArrowUp: () => siblings[index - 1],
    ArrowDown: () => siblings[index + 1],
  }[event.key]?.();
  if (!next) return;
  event.preventDefault();
  selectAgent(next.node.id);
  next.button.focus({ preventScroll: true });
  next.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function syncGraph(nodes, phases, live) {
  ui['graph-viewport'].dataset.live = String(live);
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
      const mark = element('span', 'agent-mark', node.parentId ? '↳' : '◆');
      mark.setAttribute('aria-hidden', 'true');
      const name = element('span', 'agent-name');
      const status = element('span', 'agent-status');
      const copy = element('span', 'agent-copy');
      copy.append(name, status);
      button.type = 'button';
      button.append(mark, copy);
      button.addEventListener('click', () => selectAgent(node.id));
      button.addEventListener('keydown', (event) => onAgentKey(event, node.id));
      ui['graph-nodes'].append(button);
      view = { button, name, status, node };
      graph.nodes.set(node.id, view);
    }
    view.node = node;
    setText(view.name, node.title || 'Agent');
    const phase = phaseOf(node, phases.get(node.id), nodes);
    setText(view.status, phase.label);
    view.status.title = phase.label;
    view.button.dataset.tone = tone(node.status);
    view.button.dataset.phase = phase.kind;
    view.button.setAttribute('aria-pressed', String(state.node === node.id));
    if (nodes.has(node.parentId)) edgeView(node.id).group.dataset.tone = tone(node.status);
  }
  ui['graph-empty'].hidden = nodes.size > 0;
  ui['graph-spacer'].hidden = nodes.size === 0;
  graph.vertical = ui['graph-viewport'].clientWidth < 540;
  const layoutKey = JSON.stringify([graph.vertical, ...[...nodes.values()].map(({ id, parentId }) => [id, parentId])]);
  if (layoutKey !== graph.layoutKey) {
    graph.layoutKey = layoutKey;
    const layout = placeNodes(nodes, graph.vertical);
    graph.width = layout.width;
    graph.height = layout.height;
    ui['graph-stage'].style.width = graph.width + 'px';
    ui['graph-stage'].style.height = graph.height + 'px';
    ui['graph-edges'].setAttribute('width', graph.width);
    ui['graph-edges'].setAttribute('height', graph.height);
    setZoom(graph.zoom, graph.fit);
    moveGraph(layout);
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

function renderInspector(nodes, visible, followsLatest) {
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
      const badge = element('span', 'state', words(node.status));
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
      field(body, 'Recorded details', Object.keys(eventDetails).length ? eventDetails : null, 'pre');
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

function animateEvent({ key, event }, delay = 0) {
  if (reducedMotion.matches) return;
  const row = state.rows.get(key)?.button;
  const cardView = graph.nodes.get(event.nodeId);
  const edge = graph.edges.get(event.nodeId);
  const kind = describe(event).kind;
  const color = kind === 'tool' || kind === 'verification' ? '#74e7ca' : kind === 'error' ? '#ffac9e' : '#d5fa57';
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
    { boxShadow: '0 0 0 1px ' + color + 'c9, 0 0 23px ' + color + '30' },
    { boxShadow: '0 0 0 5px transparent, 0 0 31px transparent' },
  ], { delay, duration: 620, easing: 'ease-out' });
  const downstream = event.data?.childIds ?? [];
  for (const signal of [edge, ...downstream.map((child) => graph.edges.get(child))]) {
    signal?.signal.animate([
      { opacity: 0.9, strokeDasharray: '14 100', strokeDashoffset: 16 },
      { opacity: 0, strokeDasharray: '14 100', strokeDashoffset: -98 },
    ], { delay, duration: 675, easing: 'ease-out' });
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
  syncGraph(nodes, phases, following && state.current && tone(status) === 'running');
  showLatest(visible, nodes);
  syncActivity(visible, nodes, following);
  renderInspector(nodes, visible, following);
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

async function fetchSnapshot() {
  const revision = streamSnapshotCount;
  try {
    const response = await fetch('/api/studio', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const results = await response.json();
    if (streamSnapshotCount === revision) applySnapshot(results);
  } catch {
    if (state.run || streamSnapshotCount !== revision) return;
    try {
      const fallback = await fetch('/api/review', { cache: 'no-store' });
      if (!fallback.ok) return;
      const { run } = await fallback.json();
      if (streamSnapshotCount === revision) applySnapshot({ review: run, current: null });
    } catch {}
  }
}

let stream;
function connectStream() {
  if (stream || document.hidden) return;
  stream = new EventSource('/api/studio/events');
  stream.addEventListener('open', () => setConnection('open'));
  stream.addEventListener('error', () => setConnection('retrying'));
  stream.addEventListener('snapshot', (message) => {
    try {
      const snapshot = JSON.parse(message.data);
      streamSnapshotCount += 1;
      applySnapshot(snapshot);
    } catch {}
  });
  stream.addEventListener('activity', (message) => {
    try { applyActivity(JSON.parse(message.data)); } catch {}
  });
}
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
