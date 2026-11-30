const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((item) => [item.id, item]),
);
const ctx = ui.canvas.getContext("2d");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const colors = {
  active: "#5269bd",
  complete: "#4e8479",
  pending: "#7c8ab5",
  error: "#b35c7a",
};

const completeStates = new Set(["completed", "complete", "finished", "succeeded"]);
const activeStates = new Set(["running", "active", "working"]);
const liveStates = new Set([...activeStates, "queued", "starting", "pending"]);
const errorStates = new Set(["failed", "error", "canceled", "cancelled", "blocked", "interrupted"]);
const state = { mode: "idle", nodes: [], points: new Map(), run: null };
const phases = new Map();
const signals = new Map();
let recorded = null;
let replay = null;
let autoPlayed = false;
let plotVisible = !("IntersectionObserver" in window);
let size = { width: 0, height: 0 };
let frame = null;
let fetching = false;
let refreshTimer;
let stream;
const runSelectionKey = "axis:watch-run";
let privateRunId = null;
try {
  const selected = sessionStorage.getItem(runSelectionKey);
  if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(selected ?? "")) privateRunId = selected;
} catch {
  // The public tree remains available when browser session storage is blocked.
}

function runUrl(path) {
  return privateRunId ? path + "?run=" + encodeURIComponent(privateRunId) : path + "?featured=1";
}

function runLabel(mode) {
  if (mode === "replay") return replay?.paused ? "Replay paused" : "Recorded replay";
  if (privateRunId) return mode === "live" ? "Your live run" : "Your saved run";
  return mode === "live" ? "Live run" : "Recorded run";
}

function nodeState(node) {
  if (completeStates.has(node.status)) return "complete";
  if (activeStates.has(node.status)) return "active";
  if (errorStates.has(node.status)) return "error";
  return "pending";
}

function text(value) {
  return typeof value === "string" ? value : "";
}

function displayTool(tool) {
  return text(tool).replace(/[._-]+/g, " ").trim();
}

function setGraphStatus(status, label) {
  ui["graph-status"].dataset.status = status;
  if (ui["graph-status"].textContent !== label) ui["graph-status"].textContent = label;
}

function latestEvent(events, nodes) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    const actor = nodes.find((node) => node.id === event.nodeId)?.title;
    const tool = displayTool(event.data?.name ?? event.data?.tool);
    if (event.type === "run.finished") return "Run " + (errorStates.has(event.data?.status) ? "stopped" : "completed");
    if (event.type === "tool.finished" && tool) {
      if (event.data?.output?.passed === true) return "Verified · " + (event.data.output.name || tool);
      if (event.data?.output?.connector) return "Evidence received · " + event.data.output.connector;
      const status = event.data?.status;
      return (errorStates.has(status) ? "Tool failed · " : "Tool completed · ") + tool;
    }
    if ((event.type === "tool.started" || event.type === "tool.running") && tool) return "Using " + tool;
    if (event.type === "node.delegated" && actor) {
      const count = event.data?.childIds?.length;
      return actor + " delegated" + (count ? " · " + countLabel(count, "specialist") : " work");
    }
    if (event.type === "node.created" && actor) return actor + " joined the run";
    if (event.type === "node.updated" && event.data?.node?.status === "completed" && actor) return actor + " finished";
    if (event.type === "model.started" && actor) return actor + " is reasoning";
  }
  return "";
}

function formatNode(node, parent) {
  return [
    node.title || "Agent",
    node.status,
    parent?.title ? "Assigned by " + parent.title : "",
    node.assignment,
  ].filter(Boolean).join(". ");
}

function peakOverlap(nodes, now) {
  const boundaries = [];
  for (const node of nodes) {
    const start = Date.parse(node.startedAt);
    const finish = node.finishedAt ? Date.parse(node.finishedAt)
      : activeStates.has(node.status) ? now : NaN;
    if (Number.isFinite(start) && finish > start) {
      boundaries.push([start, 1], [finish, -1]);
    }
  }
  boundaries.sort(([time, delta], [nextTime, nextDelta]) => time - nextTime || delta - nextDelta);
  let active = 0;
  let peak = 0;
  for (const [, change] of boundaries) {
    active += change;
    peak = Math.max(peak, active);
  }
  return peak;
}

function countLabel(total, noun, plural = noun + "s") {
  return total + " " + (total === 1 ? noun : plural);
}

function stageDetail(name, value) {
  const item = ui["stage-" + name];
  item.textContent = value;
  item.hidden = !value;
}

function renderStages(run, events, mode, published) {
  const specialists = state.nodes.filter((node) => node.parentId);
  const levels = Math.max(0, ...specialists.map((node) => Number(node.depth) || 0));
  ui["workflow-source"].textContent = run ? runLabel(mode) : "Waiting for run data";
  ui["stage-plan"].textContent = specialists.length
    ? countLabel(specialists.length, "delegated agent")
    : "No assignments recorded";
  stageDetail("depth", levels ? countLabel(levels, "level") + " below the master agent" : "");

  const latest = mode === "replay" ? Date.parse(events.at(-1)?.time) : Date.now();
  const simultaneous = peakOverlap(specialists, latest);
  const active = specialists.filter((node) => activeStates.has(node.status)).length;
  const finished = specialists.filter((node) => completeStates.has(node.status)).length;
  ui["stage-work"].textContent = simultaneous > 1
    ? countLabel(simultaneous, "overlapping assignment")
    : active ? countLabel(active, "active specialist")
      : finished ? countLabel(finished, "specialist finished", "specialists finished")
        : "No specialist activity";
  const receipts = events.filter((event) => event.type === "tool.finished").map((event) => event.data?.output);
  const source = receipts.findLast((receipt) => typeof receipt?.connector === "string" && receipt.connector);
  stageDetail("source", [source?.connector, source?.repository].filter(Boolean).join(" · "));

  const check = receipts.findLast((receipt) => typeof receipt?.passed === "boolean");
  const files = Array.isArray(run?.artifacts) ? run.artifacts : [];
  const file = files.find((record) => record?.name === check?.name) ?? files[0];
  ui["stage-check"].textContent = check ? (check.passed ? "Verification passed" : "Verification failed")
    : file ? "Output saved" : "No verified output";
  stageDetail("file", text(file?.name ?? check?.name));
  ui["stage-open-file"].hidden = !published || !file?.name;
}

function previewLayers(nodes, width) {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map();
  const roots = [];

  for (const node of nodesById.values()) {
    if (!nodesById.has(node.parentId) || node.id === node.parentId) {
      roots.push(node);
    } else {
      const siblings = children.get(node.parentId) || [];
      siblings.push(node);
      children.set(node.parentId, siblings);
    }
  }

  const layers = [];
  const visited = new Set();
  const perLayer = width < 380 ? 2 : 3;
  let layer = roots;
  while (layer.length && layers.length < 4) {
    const visible = layer.filter((node) => !visited.has(node.id)).slice(0, perLayer);
    if (!visible.length) break;
    layers.push(visible);
    for (const node of visible) visited.add(node.id);
    layer = visible.flatMap((node) => children.get(node.id) || []);
  }
  return layers;
}

function createLabel() {
  const label = document.createElement("span");
  label.className = "node-label";
  const name = document.createElement("span");
  name.className = "node-title";
  const status = document.createElement("span");
  status.className = "node-status";
  label.append(name, status);
  ui.labels.append(label);
  return { label, name, status };
}

function replayTime(now) {
  return replay.paused ? replay.elapsed : now - replay.startedAt;
}

function sceneTime(now = performance.now()) {
  return state.mode === "replay" ? replayTime(now) : now;
}

function motionEnabled() {
  return (state.mode === "live" || state.mode === "replay") && !reducedMotion.matches && !document.hidden;
}

function updateLabel(point) {
  const phase = phases.get(point.node.id);
  const status = nodeState(point.node);
  const labels = { active: "Working", complete: "Completed", pending: "Queued", error: "Stopped" };
  point.label.dataset.status = status;
  point.label.dataset.phase = phase?.kind || "";
  point.name.textContent = point.node.title || "Agent";
  point.status.textContent = phase?.label || labels[status];
}

function layout() {
  const { width, height } = size;
  if (!width || !height) return;
  const layers = previewLayers(state.nodes, width);
  const previous = state.points;
  const points = new Map();
  const now = sceneTime();
  const spacing = layers.length > 1 ? Math.min(110, (height - 94) / (layers.length - 1)) : 0;
  const top = (height - spacing * Math.max(0, layers.length - 1)) / 2;
  const moving = motionEnabled();

  for (const [level, layer] of layers.entries()) {
    for (const [index, node] of layer.entries()) {
      const column = Math.min(225, width / layer.length);
      const parent = points.get(node.parentId);
      const labelWidth = Math.min(178, column - 14);
      const center = layer.length === 1 && parent ? parent.targetX : width / 2 + column * (index - (layer.length - 1) / 2);
      const side = labelWidth / 2 + 6;
      const x = Math.max(side, Math.min(width - side, center));
      const y = top + level * spacing;
      const existing = previous.get(node.id);
      const elements = existing || createLabel();
      const start = existing || (parent && { x: parent.x, y: Math.min(y, parent.y + 52) }) || { x, y: y + 20 };
      const hasMoved = existing?.targetX !== x || existing?.targetY !== y;
      const point = {
        ...elements,
        node,
        parent,
        x: moving ? start.x : x,
        y: moving ? start.y : y,
        fromX: moving ? (hasMoved ? start.x : existing.fromX) : x,
        fromY: moving ? (hasMoved ? start.y : existing.fromY) : y,
        targetX: x,
        targetY: y,
        movedAt: hasMoved ? now : existing.movedAt,
        bornAt: existing?.bornAt ?? (moving ? now + index * 100 : -1000),
      };
      point.label.dataset.level = String(level);
      point.label.style.setProperty("--node-width", labelWidth + "px");
      updateLabel(point);
      points.set(node.id, point);
    }
  }

  for (const point of previous.values()) {
    if (!points.has(point.node.id)) point.label.remove();
  }
  state.points = points;
}

function progress(elapsed, duration) {
  return Math.min(1, Math.max(0, elapsed / duration));
}

function eased(amount) {
  return 1 - (1 - amount) ** 3;
}

function arrival(amount) {
  const distance = amount - 1;
  return 1 + 1.8 * distance ** 3 + .8 * distance ** 2;
}

function branchPoint(from, to, amount) {
  const inverse = 1 - amount;
  return {
    x: from.x * (inverse ** 3 + 3 * inverse ** 2 * amount) + to.x * (3 * inverse * amount ** 2 + amount ** 3),
    y: from.y * inverse ** 3 +
      (from.y + to.y) / 2 * (3 * inverse ** 2 * amount + 3 * inverse * amount ** 2) + to.y * amount ** 3,
  };
}

function trace(from, to, start, end) {
  const position = branchPoint(from, to, start);
  ctx.beginPath();
  ctx.moveTo(position.x, position.y);
  const segments = Math.max(2, Math.ceil(Math.abs(end - start) * 22));
  for (let step = 1; step <= segments; step++) {
    const point = branchPoint(from, to, start + (end - start) * step / segments);
    ctx.lineTo(point.x, point.y);
  }
}

function paintPacket(from, to, position, length, color, opacity) {
  const tail = branchPoint(from, to, Math.max(0, Math.min(1, position - length)));
  const tip = branchPoint(from, to, position);
  ctx.save();
  ctx.globalAlpha = opacity;
  if (Math.hypot(tip.x - tail.x, tip.y - tail.y) > .1) {
    const gradient = ctx.createLinearGradient(tail.x, tail.y, tip.x, tip.y);
    gradient.addColorStop(0, color + "00");
    gradient.addColorStop(.66, color + "88");
    gradient.addColorStop(1, color);
    trace(from, to, Math.max(0, Math.min(1, position - length)), position);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }
  const glow = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 12);
  glow.addColorStop(0, color + "a3");
  glow.addColorStop(1, color + "00");
  ctx.fillStyle = glow;
  ctx.fillRect(tip.x - 12, tip.y - 12, 24, 24);
  ctx.beginPath();
  ctx.arc(tip.x, tip.y, 3, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.restore();
}

function paintBranch(point, time, moving) {
  if (!point.parent) return;
  const from = { x: point.parent.x, y: point.parent.y + 29 };
  const to = { x: point.x, y: point.y - 29 };
  if (to.y <= from.y) return;
  const color = colors[nodeState(point.node)];
  const reach = moving ? eased(progress(time - point.bornAt - 65, 820)) : 1;
  if (reach === 0) return;
  trace(from, to, 0, reach);
  ctx.lineCap = "round";
  ctx.lineWidth = 7;
  ctx.strokeStyle = "rgba(255, 255, 255, .55)";
  ctx.stroke();
  ctx.lineWidth = reach < 1 ? 2.2 : 1.65;
  ctx.strokeStyle = reach < 1 ? "#8174c5" : color + "a5";
  ctx.stroke();

  if (moving && reach < 1) paintPacket(from, to, reach, .3, "#7967c5", 1);
  const returned = signals.get(point.node.id)?.returned;
  if (moving && returned !== undefined) {
    const travel = progress(time - returned, 1100);
    if (travel < 1) paintPacket(from, to, 1 - travel, -.28, "#328c80", Math.min(1, (1 - travel) * 5));
  }
}

function paintNodeLight(point, time) {
  const signal = signals.get(point.node.id);
  const impact = signal?.at;
  const active = nodeState(point.node) === "active";
  const flash = impact === undefined || time < impact ? 1 : progress(time - impact, 1150);
  if (!active && flash === 1) return false;
  const bloom = signal?.color || "#8f85d5";
  const halo = active ? .32 + .13 * Math.sin(time / 390) : 0;
  const radius = 62 + (1 - flash) * 45;
  const light = ctx.createRadialGradient(point.x, point.y, 8, point.x, point.y, radius);
  light.addColorStop(0, bloom + "ad");
  light.addColorStop(.48, bloom + "56");
  light.addColorStop(1, bloom + "00");
  ctx.save();
  ctx.globalAlpha = Math.min(1, halo + (1 - flash) * .65);
  ctx.fillStyle = light;
  ctx.fillRect(point.x - radius, point.y - radius, radius * 2, radius * 2);
  ctx.restore();
  return true;
}

function render(time) {
  frame = null;
  const { width, height } = size;
  if (!width || !height) return;
  if (replay) advanceReplay(time);
  const now = sceneTime(time);
  const moving = motionEnabled();
  if (ctx) ctx.clearRect(0, 0, width, height);
  let motionPending = false;
  for (const point of state.points.values()) {
    const travel = moving ? progress(now - point.movedAt, 880) : 1;
    const lead = point.parent ? 295 : 0;
    const visible = moving ? progress(now - point.bornAt - lead, 490) : 1;
    const offset = eased(travel);
    point.x = point.fromX + (point.targetX - point.fromX) * offset;
    point.y = point.fromY + (point.targetY - point.fromY) * offset;
    const scale = moving ? .66 + .34 * arrival(visible) : 1;
    point.label.style.transform = `translate3d(${point.x}px, ${point.y}px, 0) translate(-50%, -50%) scale(${scale})`;
    point.label.style.opacity = String(eased(visible));
    const returned = signals.get(point.node.id)?.returned;
    motionPending ||= travel < 1 || visible < 1 || (returned !== undefined && now - returned < 1100);
    if (moving && ctx && visible > 0 && paintNodeLight(point, now)) motionPending = true;
  }
  if (ctx) for (const point of state.points.values()) paintBranch(point, now, moving);
  if (state.mode === "replay" ? replay?.paused === false : moving && motionPending) redraw();
}

function redraw() {
  if (frame === null) frame = requestAnimationFrame(render);
}

function fitPlot() {
  const { width, height } = ui.plot.getBoundingClientRect();
  size = { width, height };
  if (ctx) {
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    ui.canvas.width = Math.max(1, Math.round(width * pixelRatio));
    ui.canvas.height = Math.max(1, Math.round(height * pixelRatio));
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  }
  layout();
  redraw();
}

function gatherSignals(events, mode, now) {
  for (const event of events) {
    const id = event.nodeId;
    if (!id) continue;
    const tool = displayTool(event.data?.name ?? event.data?.tool);
    let phase;
    let color;
    switch (event.type) {
      case "model.started":
        phase = { kind: "reasoning", label: "Reasoning" };
        break;
      case "node.delegated":
        phase = { kind: "delegated", label: "Delegated work" };
        color = "#9876cd";
        break;
      case "tool.running":
        phase = { kind: "tool", label: tool ? "Using " + tool : "Using a tool" };
        color = "#5caba1";
        break;
      case "tool.finished":
        if (event.data?.output?.passed === true) {
          phase = { kind: "verified", label: "Verified" };
          color = "#5eab92";
          break;
        }
        if (event.data?.output?.connector) color = "#73a9b5";
        phases.delete(id);
        break;
      case "model.finished":
        if (phases.get(id)?.kind === "reasoning") phases.delete(id);
        break;
      case "node.updated":
        if (!completeStates.has(event.data?.node?.status) && !errorStates.has(event.data?.node?.status)) break;
        phases.delete(id);
        if (event.data?.node?.parentId && completeStates.has(event.data.node.status)) {
          color = "#62ab9c";
          if (mode !== "recorded") {
            signals.set(id, { returned: now, at: now, color });
            signals.set(event.data.node.parentId, { ...signals.get(event.data.node.parentId), at: now + 550, color });
          }
        }
        break;
    }
    if (phase) phases.set(id, phase);
    if (color && mode !== "recorded") signals.set(id, { ...signals.get(id), at: now, color });
  }
}

function showRun(run, mode, published, featured) {
  const nodes = (Array.isArray(run.nodes) ? run.nodes : []).filter((node) => node && typeof node.id === "string");
  const previousNodes = state.nodes;
  const sameRun = state.run?.id === run.id;
  const topologyChanged = nodes.length !== previousNodes.length || nodes.some((node, index) => {
    const previous = previousNodes[index];
    return node.id !== previous?.id || node.parentId !== previous?.parentId;
  });
  const labelsChanged = topologyChanged || nodes.some((node, index) => {
    const previous = previousNodes[index];
    return node.title !== previous?.title || node.status !== previous?.status || node.assignment !== previous?.assignment;
  });
  const updatesSince = sameRun ? state.run.events?.length ?? 0 : 0;
  if (!sameRun) {
    state.points.clear();
    phases.clear();
    signals.clear();
    ui.labels.replaceChildren();
  }
  state.run = run;
  state.mode = mode;
  state.nodes = nodes;

  const events = Array.isArray(run.events) ? run.events.filter(Boolean) : [];
  if (mode === "recorded" || (mode === "live" && !sameRun)) {
    phases.clear();
    if (mode === "recorded") signals.clear();
    gatherSignals(events, "recorded", 0);
  } else {
    gatherSignals(events.slice(updatesSince), mode, sceneTime());
  }
  const live = mode === "live";
  const started = events.filter((event) => event.type === "tool.started").length;
  const finished = events.filter((event) => event.type === "tool.finished").length;
  const tools = Math.max(started, finished);
  ui["graph-counts"].hidden = !nodes.length;
  ui["agent-count"].textContent = String(nodes.length);
  ui["agent-unit"].textContent = nodes.length === 1 ? "agent" : "agents";
  ui["tool-count"].textContent = String(tools);
  ui["tool-unit"].textContent = tools === 1 ? "tool call" : "tool calls";
  ui["graph-event"].textContent = (featured && latestEvent([featured], nodes)) || latestEvent(events, nodes)
    || (live ? "Waiting for the first agent event" : "Stored agent assignments");
  ui["graph-event"].title = ui["graph-event"].textContent;
  const goal = text(run.goal);
  ui["graph-goal"].textContent = goal.length > 160 ? goal.slice(0, 157).trimEnd() + "…" : goal;
  ui["graph-goal"].hidden = !run.goal;
  ui["empty-graph"].hidden = nodes.length > 0;
  ui["empty-copy"].textContent = live ? "Waiting for agents" : "No saved agents";
  setGraphStatus(errorStates.has(run.status) ? "error" : mode,
    errorStates.has(run.status) ? "Run stopped" : runLabel(mode));
  renderStages(run, events, mode, published);

  if (labelsChanged || !sameRun) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    ui["accessible-graph"].replaceChildren(...nodes.map((node) => {
      const item = document.createElement("li");
      item.textContent = formatNode(node, nodesById.get(node.parentId));
      return item;
    }));
  }
  if (topologyChanged || !sameRun) layout();
  else for (const node of nodes) {
    const point = state.points.get(node.id);
    if (point) {
      point.node = node;
      updateLabel(point);
    }
  }
  redraw();
}

function buildReplay(events) {
  const beats = [];
  for (const event of events ?? []) {
    if (!event) continue;
    const last = beats.at(-1);
    const time = Date.parse(event.time);
    const near = last && (!Number.isFinite(time) || time - last.time <= 175);
    if (near) last.events.push(event);
    else beats.push({ time: Number.isFinite(time) ? time : 0, events: [event] });
  }
  if (beats.length < 2 || !beats.some((beat) => beat.events.some((event) => event.data?.node?.id))) return null;

  const duration = Math.min(14000, Math.max(10200, 8500 + beats.length * 330));
  // Give short journal bursts a readable beat and compress long tool/model gaps logarithmically.
  const weights = beats.slice(1).map((beat, index) => {
    const gap = Math.max(0, beat.time - beats[index].time);
    return 1 + Math.log1p(gap / 550) * .48;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const linger = 1400;
  const interval = (duration - linger) / totalWeight;
  let elapsed = 0;
  for (const [index, beat] of beats.entries()) {
    if (index > 0) elapsed += weights[index - 1] * interval;
    beat.at = elapsed;
  }
  return { beats, duration };
}

function updateReplayControls() {
  const playing = replay && !replay.paused;
  ui["replay-button"].hidden = !recorded?.plan || state.mode === "live";
  ui["replay-button"].dataset.playing = String(Boolean(playing));
  const label = playing ? "Pause replay" : replay ? "Resume replay" : "Replay run";
  ui["replay-button"].dataset.icon = playing ? "pause" : replay ? "play" : "replay";
  ui["replay-button"].setAttribute("aria-label", label);
  ui["replay-label"].textContent = label;
  ui["graph-progress"].hidden = !replay;
  if (replay) setGraphStatus("replay", runLabel("replay"));
}

function startReplay() {
  if (!recorded?.plan || state.mode === "live") return;
  autoPlayed = true;
  replay = {
    source: recorded,
    events: [],
    nodes: new Map(),
    index: 0,
    startedAt: performance.now(),
    elapsed: 0,
    paused: false,
  };
  state.run = null;
  advanceReplay(replay.startedAt);
  updateReplayControls();
}

function stopReplay() {
  replay = null;
  if (recorded) showRun(recorded.run, "recorded", recorded.published);
  updateReplayControls();
}

function pauseReplay() {
  if (!replay || replay.paused) return;
  replay.elapsed = replayTime(performance.now());
  replay.paused = true;
  updateReplayControls();
}

function advanceReplay(now) {
  const { source, nodes, events } = replay;
  const time = replayTime(now);
  if (time >= source.plan.duration) return stopReplay();
  ui["replay-progress"].style.transform = `scaleX(${time / source.plan.duration})`;
  let featured;
  const previousIndex = replay.index;
  for (let beat = source.plan.beats[replay.index]; beat?.at <= time; beat = source.plan.beats[++replay.index]) {
    for (const event of beat.events) {
      if (event.data?.node?.id) nodes.set(event.data.node.id, event.data.node);
      events.push(event);
    }
    featured = beat.events.findLast((event) => event.data?.output?.passed === true)
      ?? beat.events.findLast((event) => event.type === "node.delegated" || event.type === "tool.finished"
        || (event.type === "node.updated" && completeStates.has(event.data?.node?.status)));
  }
  if (replay.index === previousIndex) return;
  const finished = events.at(-1)?.type === "run.finished";
  showRun({ ...source.run, events: [...events], nodes: [...nodes.values()], status: finished ? source.run.status : "running",
    artifacts: finished ? source.run.artifacts : [] }, "replay", false, featured);
}

function maybeAutoplay() {
  if (!autoPlayed && plotVisible && !document.hidden && !reducedMotion.matches && recorded?.plan && state.mode !== "live") startReplay();
}

function showEmpty(error = false) {
  recorded = null;
  replay = null;
  phases.clear();
  signals.clear();
  state.run = null;
  state.mode = "idle";
  state.nodes = [];
  ui["graph-counts"].hidden = true;
  ui["graph-goal"].hidden = true;
  ui["accessible-graph"].replaceChildren();
  ui["empty-graph"].hidden = false;
  ui["empty-copy"].textContent = error ? "Could not load the agent tree" : "No run available";
  ui["graph-event"].textContent = error ? "Trying again automatically" : "Waiting for a run to follow";
  ui["graph-event"].removeAttribute("title");
  setGraphStatus(error ? "error" : "idle", error ? "Connection unavailable" : "Idle");
  renderStages(null, [], "idle", false);
  if (error) ui["workflow-source"].textContent = "Run data unavailable";
  updateReplayControls();
  layout();
  redraw();
}

function showSnapshot({ current, review }) {
  const displayed = current || review;
  if (!displayed) return showEmpty();
  const mode = displayed === current && liveStates.has(displayed.status) ? "live" : "recorded";
  const published = review?.id === displayed.id;
  if (mode === "recorded" && replay?.source.run.id === displayed.id) return;
  if (replay) {
    replay = null;
    state.run = null;
  }
  recorded = mode === "recorded" ? { run: displayed, published, plan: buildReplay(displayed.events) } : null;
  showRun(displayed, mode, published);
  updateReplayControls();
  maybeAutoplay();
}

function showActivity({ runId, event }) {
  const { run } = state;
  if (!run || run.id !== runId || !event || event.sequence <= (run.events?.at(-1)?.sequence || 0)) return;
  const node = event.data?.node;
  let nodes = state.nodes;
  if (node?.id) {
    const existing = nodes.some((previous) => previous.id === node.id);
    nodes = existing ? nodes.map((previous) => previous.id === node.id ? node : previous) : [...nodes, node];
  }
  const status = event.type === "run.finished" ? event.data.status : run.status;
  showRun({ ...run, status, nodes, events: [...(run.events || []), event] },
    liveStates.has(status) ? "live" : "recorded", false);
}

function closeStream() {
  stream?.close();
  stream = null;
}

function connectStream() {
  if (stream || !("EventSource" in window)) return;
  stream = new EventSource(runUrl("/api/studio/events"));
  const update = (show, message) => {
    try {
      show(JSON.parse(message.data));
    } catch {
      // The next snapshot repairs partial or malformed activity.
    }
  };
  stream.addEventListener("snapshot", (message) => {
    update(showSnapshot, message);
    if (state.mode !== "live") {
      closeStream();
      scheduleRefresh();
    }
  });
  stream.addEventListener("activity", (message) => update(showActivity, message));
  stream.addEventListener("error", scheduleRefresh);
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  if (!document.hidden) {
    refreshTimer = window.setTimeout(refresh, state.mode === "live" ? 3000 : 15000);
  }
}

async function refresh() {
  if (fetching || document.hidden) return;
  clearTimeout(refreshTimer);
  fetching = true;
  try {
    const options = () => ({ cache: "no-store", signal: AbortSignal.timeout(4500) });
    let response = await fetch(runUrl("/api/studio"), options());
    if (privateRunId && [401, 403, 404].includes(response.status)) {
      privateRunId = null;
      closeStream();
      try { sessionStorage.removeItem(runSelectionKey); } catch {}
      showEmpty();
      response = await fetch(runUrl("/api/studio"), options());
    }
    if (!response.ok) throw new Error("Graph request failed");
    const snapshot = await response.json();
    if (stream?.readyState !== 1) showSnapshot(snapshot);
    if (state.mode === "live" && !document.hidden) connectStream();
  } catch {
    if (replay) return;
    if (state.run) {
      setGraphStatus("error", "Updates paused");
      ui["workflow-source"].textContent = "Updates paused";
    } else {
      showEmpty(true);
    }
  } finally {
    fetching = false;
    if (stream?.readyState !== 1) scheduleRefresh();
  }
}

ui["replay-button"].addEventListener("click", () => {
  if (!replay) {
    startReplay();
  } else if (replay.paused) {
    replay.startedAt = performance.now() - replay.elapsed;
    replay.paused = false;
    updateReplayControls();
    redraw();
  } else {
    pauseReplay();
  }
});
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(([entry]) => {
    plotVisible = entry.intersectionRatio >= .38;
    maybeAutoplay();
  }, { threshold: .38 });
  observer.observe(ui.plot);
}
if ("ResizeObserver" in window) {
  const observer = new ResizeObserver(fitPlot);
  observer.observe(ui.plot);
} else {
  window.addEventListener("resize", fitPlot);
}
reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches && replay) stopReplay();
  else redraw();
});
document.addEventListener("visibilitychange", () => {
  redraw();
  if (document.hidden) {
    pauseReplay();
    closeStream();
    clearTimeout(refreshTimer);
  } else {
    refresh();
    maybeAutoplay();
  }
});
fitPlot();
refresh();
