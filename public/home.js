const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((item) => [item.id, item]),
);
const ctx = ui.canvas.getContext("2d");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const colors = {
  active: "#5269bd",
  complete: "#6276b0",
  pending: "#7c8ab5",
  error: "#b35c7a",
};

const completeStates = new Set(["completed", "complete", "finished", "succeeded"]);
const activeStates = new Set(["running", "active", "working"]);
const liveStates = new Set([...activeStates, "queued", "starting", "pending"]);
const errorStates = new Set(["failed", "error", "canceled", "cancelled", "blocked", "interrupted"]);
const state = { mode: "idle", nodes: [], points: new Map(), run: null };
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
  return privateRunId ? path + "?run=" + encodeURIComponent(privateRunId) : path;
}

function runLabel(mode) {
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
  if (ui["graph-status"].textContent === label) return;
  ui["graph-status"].textContent = label;
  ui["graph-status"].dataset.status = status;
}

function latestEvent(events, nodes) {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    const actor = nodes.find((node) => node.id === event.nodeId)?.title;
    const tool = displayTool(event.data?.name ?? event.data?.tool);
    if (event.type === "tool.finished" && tool) {
      const status = event.data?.status;
      return (errorStates.has(status) ? "Tool failed · " : "Tool completed · ") + tool;
    }
    if ((event.type === "tool.started" || event.type === "tool.running") && tool) return "Using " + tool;
    if (event.type === "node.delegated" && actor) return actor + " delegated work";
    if (event.type === "node.created" && actor) return actor + " joined the run";
    if (event.type === "node.updated" && event.data?.node?.status === "completed" && actor) return actor + " finished";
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

function peakOverlap(nodes) {
  const now = Date.now();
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

  const simultaneous = peakOverlap(specialists);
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

function layout() {
  const { width, height } = size;
  if (!width || !height) return;
  const layers = previewLayers(state.nodes, width);
  const previous = state.points;
  const points = new Map();
  const now = performance.now();
  const spacing = layers.length > 1 ? Math.min(110, (height - 94) / (layers.length - 1)) : 0;
  const top = (height - spacing * Math.max(0, layers.length - 1)) / 2;
  const moving = state.mode === "live" && !reducedMotion.matches && !document.hidden;

  for (const [level, layer] of layers.entries()) {
    for (const [index, node] of layer.entries()) {
      const column = Math.min(225, width / layer.length);
      const x = width / 2 + column * (index - (layer.length - 1) / 2);
      const y = top + level * spacing;
      const parent = points.get(node.parentId);
      const existing = previous.get(node.id);
      const elements = existing || createLabel();
      const start = existing || (parent && { x: parent.x, y: Math.min(y, parent.y + 34) }) || { x, y: y - 10 };
      const point = {
        ...elements,
        node,
        parent,
        x: moving ? start.x : x,
        y: moving ? start.y : y,
        fromX: moving ? start.x : x,
        fromY: moving ? start.y : y,
        targetX: x,
        targetY: y,
        movedAt: now,
        bornAt: existing?.bornAt ?? (moving ? now : 0),
      };
      const status = nodeState(node);
      point.label.dataset.level = String(level);
      point.label.dataset.status = status;
      point.label.style.setProperty("--node-width", Math.min(178, column - 14) + "px");
      point.name.textContent = node.title || "Agent";
      point.status.textContent = { active: "Working", complete: "Completed", pending: "Queued", error: "Stopped" }[status];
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

function branchPoint(from, to, amount) {
  const inverse = 1 - amount;
  return {
    x: from.x * (inverse ** 3 + 3 * inverse ** 2 * amount) + to.x * (3 * inverse * amount ** 2 + amount ** 3),
    y: from.y * inverse ** 3 +
      (from.y + to.y) / 2 * (3 * inverse ** 2 * amount + 3 * inverse * amount ** 2) + to.y * amount ** 3,
  };
}

function paintBranch(point, time, moving) {
  if (!point.parent) return;
  const from = { x: point.parent.x, y: point.parent.y + 29 };
  const to = { x: point.x, y: point.y - 29 };
  if (to.y <= from.y) return;
  const color = colors[nodeState(point.node)];
  const reach = moving ? eased(progress(time - point.bornAt, 520)) : 1;
  const middle = (from.y + to.y) / 2;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  if (reach === 1) {
    ctx.bezierCurveTo(from.x, middle, to.x, middle, to.x, to.y);
  } else {
    for (let step = 1; step <= 12; step++) {
      const { x, y } = branchPoint(from, to, reach * step / 12);
      ctx.lineTo(x, y);
    }
  }
  ctx.lineCap = "round";
  ctx.lineWidth = 5;
  ctx.strokeStyle = "rgba(255, 255, 255, .42)";
  ctx.stroke();
  ctx.lineWidth = 1.35;
  ctx.strokeStyle = color + "95";
  ctx.stroke();

  if (moving && nodeState(point.node) === "active") {
    const travel = (time - point.bornAt) % 1700 / 1700;
    const { x, y } = branchPoint(from, to, Math.min(travel, reach));
    ctx.beginPath();
    ctx.arc(x, y, 2.75, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function render(time) {
  frame = null;
  const { width, height } = size;
  if (!width || !height) return;
  const moving = state.mode === "live" && !reducedMotion.matches && !document.hidden;
  if (ctx) ctx.clearRect(0, 0, width, height);
  let motionPending = false;
  for (const point of state.points.values()) {
    const travel = moving ? progress(time - point.movedAt, 560) : 1;
    const visible = moving ? progress(time - point.bornAt - 110, 310) : 1;
    const offset = eased(travel);
    point.x = point.fromX + (point.targetX - point.fromX) * offset;
    point.y = point.fromY + (point.targetY - point.fromY) * offset;
    point.label.style.left = point.x + "px";
    point.label.style.top = point.y + "px";
    point.label.style.opacity = String(visible);
    motionPending ||= travel < 1 || visible < 1 || Boolean(point.parent && nodeState(point.node) === "active");
  }
  if (ctx) for (const point of state.points.values()) paintBranch(point, time, moving);
  if (moving && motionPending) frame = requestAnimationFrame(render);
}

function redraw() {
  if (frame !== null) cancelAnimationFrame(frame);
  render(performance.now());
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

function showRun(run, mode, published) {
  const nodes = (Array.isArray(run.nodes) ? run.nodes : []).filter((node) => node && typeof node.id === "string");
  const previousNodes = state.nodes;
  const sameRun = state.run?.id === run.id;
  const topologyChanged = nodes.length !== previousNodes.length || nodes.some((node, index) => {
    const previous = previousNodes[index];
    return node.id !== previous?.id || node.parentId !== previous?.parentId ||
      node.title !== previous?.title || node.status !== previous?.status;
  });
  if (!sameRun) {
    state.points.clear();
    ui.labels.replaceChildren();
  }
  state.run = run;
  state.mode = mode;
  state.nodes = nodes;

  const events = Array.isArray(run.events) ? run.events.filter(Boolean) : [];
  const live = mode === "live";
  const started = events.filter((event) => event.type === "tool.started").length;
  const finished = events.filter((event) => event.type === "tool.finished").length;
  const tools = Math.max(started, finished);
  ui["graph-counts"].hidden = !nodes.length;
  ui["agent-count"].textContent = String(nodes.length);
  ui["agent-unit"].textContent = nodes.length === 1 ? "agent" : "agents";
  ui["tool-count"].textContent = String(tools);
  ui["tool-unit"].textContent = tools === 1 ? "tool call" : "tool calls";
  ui["graph-event"].textContent = latestEvent(events, nodes)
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

  if (topologyChanged || !sameRun) {
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    ui["accessible-graph"].replaceChildren(...nodes.map((node) => {
      const item = document.createElement("li");
      item.textContent = formatNode(node, nodesById.get(node.parentId));
      return item;
    }));
    layout();
  }
  redraw();
}

function showEmpty(error = false) {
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
  layout();
  redraw();
}

function showSnapshot({ current, review }) {
  const displayed = current || review;
  if (!displayed) return showEmpty();
  const mode = displayed === current && liveStates.has(displayed.status) ? "live" : "recorded";
  showRun(displayed, mode, review?.id === displayed.id);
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
      response = await fetch("/api/studio", options());
    }
    if (!response.ok) throw new Error("Graph request failed");
    const snapshot = await response.json();
    if (stream?.readyState !== 1) showSnapshot(snapshot);
    if (state.mode === "live" && !document.hidden) connectStream();
  } catch {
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

if ("ResizeObserver" in window) {
  const observer = new ResizeObserver(fitPlot);
  observer.observe(ui.plot);
} else {
  window.addEventListener("resize", fitPlot);
}
reducedMotion.addEventListener("change", redraw);
document.addEventListener("visibilitychange", () => {
  redraw();
  if (document.hidden) {
    closeStream();
    clearTimeout(refreshTimer);
  } else {
    refresh();
  }
});
fitPlot();
refresh();
