const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((item) => [item.id, item]),
);
const ctx = ui.canvas.getContext("2d");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const colors = {
  core: "#d5fa57",
  active: "#d5fa57",
  complete: "#74e7ca",
  pending: "#8a9292",
  error: "#efb7a7",
};

const completeStates = new Set(["completed", "complete", "finished", "succeeded"]);
const activeStates = new Set(["running", "active", "working"]);
const liveStates = new Set([...activeStates, "queued", "starting", "pending"]);
const errorStates = new Set(["failed", "error", "canceled", "cancelled", "blocked"]);
const state = { mode: "idle", nodes: [], points: [], links: [], run: null };
let size = { width: 0, height: 0 };
let frame = null;
let fetching = false;
let refreshTimer;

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
      return "Last tool · " + tool + (errorStates.has(status) ? " · " + status : "");
    }
    if (event.type === "tool.started" && tool) return "Tool started · " + tool;
    if (event.type === "node.delegated" && actor) return actor + " delegated work";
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
  ui["workflow-source"].textContent = mode === "live" ? "Live run" : run ? "Recorded run" : "Waiting for run data";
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

function layout() {
  const { width, height } = size;
  const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
  const children = new Map();
  for (const node of nodesById.values()) {
    const parent = node.parentId === node.id ? null : nodesById.get(node.parentId);
    const key = parent?.id ?? null;
    const siblings = children.get(key) ?? [];
    siblings.push(node);
    children.set(key, siblings);
  }
  const visited = new Set();
  const points = [];
  const links = [];
  const maxDepth = Math.max(1, ...state.nodes.map((node) => Number(node.depth) || 0));
  const center = { x: width * .49, y: height * .53 };

  function branch(node, level, angle, spread, parent) {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const distance = level ? Math.min(.96, .23 + .71 * level / maxDepth) : 0;
    const point = {
      node,
      level,
      x: center.x + Math.cos(angle) * distance * width * .35,
      y: center.y + Math.sin(angle) * distance * height * .39,
    };
    points.push(point);
    if (parent) links.push({ from: parent, to: point });

    const childrenOfNode = children.get(node.id) ?? [];
    for (const [index, child] of childrenOfNode.entries()) {
      const onlyChild = childrenOfNode.length === 1;
      const offset = onlyChild ? (level ? -.34 : -1.4) : ((index + .5) / childrenOfNode.length - .5) * spread;
      branch(child, level + 1, angle + offset, Math.min(spread * .69, 2.4), point);
    }
  }

  const roots = children.get(null) ?? [];
  for (const [index, root] of roots.entries()) {
    branch(root, index ? 1 : 0, .81 + index * 1.4, Math.PI * 2, null);
  }

  state.points = points;
  state.links = links;
  const labels = points.length <= 9 ? points : points.filter((point) => point.level <= 1).slice(0, 9);
  ui.labels.replaceChildren(...labels.map((point) => {
    const label = document.createElement("span");
    label.className = "node-label";
    label.dataset.level = String(point.level);
    label.dataset.status = nodeState(point.node);
    label.dataset.side = point.y > height * .53 ? "below" : "above";
    label.style.left = Math.min(width - 44, Math.max(44, point.x)) + "px";
    label.style.top = Math.max(45, point.y) + "px";
    label.textContent = point.node.title || "Agent";
    return label;
  }));
}

function backdrop(width, height) {
  const x = width * .49;
  const y = height * .53;
  const radius = Math.min(width, height) * .57;
  const glow = ctx.createRadialGradient(x, y, 3, x, y, radius);
  glow.addColorStop(0, "rgba(163, 197, 89, 0.14)");
  glow.addColorStop(.55, "rgba(78, 123, 102, 0.08)");
  glow.addColorStop(1, "rgba(20, 21, 26, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "rgba(221, 230, 201, .12)";
  for (let row = 11; row < height; row += 21) {
    for (let column = 11; column < width; column += 21) ctx.fillRect(column, row, 1, 1);
  }
  ctx.strokeStyle = "rgba(175, 190, 147, .12)";
  ctx.lineWidth = 1;
  for (const scale of [.29, .55, .79]) {
    ctx.beginPath();
    ctx.ellipse(x, y, width * .42 * scale, height * .49 * scale, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function circle(x, y, radius, color, width = 0) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  if (width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  } else {
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function paintLink({ from, to }, time, moving) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const control = { x: from.x + dx * .55 - dy * .16, y: from.y + dy * .55 + dx * .16 };
  const tone = colors[nodeState(to.node)];
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(control.x, control.y, to.x, to.y);
  ctx.strokeStyle = tone + "40";
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.strokeStyle = tone + "ba";
  ctx.lineWidth = 1.3;
  ctx.stroke();
  if (!moving || nodeState(to.node) !== "active") return;

  const t = (time / 1900 + to.level * .15) % 1;
  const w = 1 - t;
  const x = w * w * from.x + 2 * w * t * control.x + t * t * to.x;
  const y = w * w * from.y + 2 * w * t * control.y + t * t * to.y;
  circle(x, y, 6, colors.active + "38");
  circle(x, y, 2.6, colors.active);
}

function paintNode(point, time, moving) {
  const isRoot = point.level === 0;
  const status = nodeState(point.node);
  const color = isRoot ? colors.core : colors[status];
  const radius = isRoot ? 13 : 6;
  const pulse = moving && status === "active" ? (Math.sin(time / 360) + 1) * 3 : 0;
  circle(point.x, point.y, radius + 10 + pulse, color + "20");
  circle(point.x, point.y, radius + 4, color + "68", 1);
  circle(point.x, point.y, radius, color);
  circle(point.x, point.y, isRoot ? 5 : 2, "#20322d");
}

function render(time) {
  frame = null;
  const { width, height } = size;
  if (!ctx || !width || !height) return;
  const moving = state.mode === "live" && !reducedMotion.matches && !document.hidden;
  ctx.clearRect(0, 0, width, height);
  backdrop(width, height);
  for (const link of state.links) paintLink(link, time, moving);
  for (const point of state.points) paintNode(point, time, moving);
  if (moving) frame = requestAnimationFrame(render);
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
  state.run = run;
  state.mode = mode;
  state.nodes = (Array.isArray(run.nodes) ? run.nodes : []).filter((node) => node && typeof node.id === "string");
  const events = Array.isArray(run.events) ? run.events.filter(Boolean) : [];
  const live = mode === "live";
  const started = events.filter((event) => event.type === "tool.started").length;
  const finished = events.filter((event) => event.type === "tool.finished").length;
  ui["graph-counts"].hidden = false;
  ui["agent-count"].textContent = String(state.nodes.length);
  ui["tool-count"].textContent = String(Math.max(started, finished));
  ui["graph-event"].textContent = latestEvent(events, state.nodes) || (live ? "Waiting for the first agent event" : "Stored agent assignments");
  ui["graph-event"].title = ui["graph-event"].textContent;
  ui["empty-graph"].hidden = state.nodes.length > 0;
  ui["empty-copy"].textContent = live ? "Waiting for agents" : "No saved agents";
  setGraphStatus(mode, live ? "Live run" : "Recorded run");
  renderStages(run, events, mode, published);

  const nodesById = new Map(state.nodes.map((node) => [node.id, node]));
  ui["accessible-graph"].replaceChildren(...state.nodes.map((node) => {
    const item = document.createElement("li");
    item.textContent = formatNode(node, nodesById.get(node.parentId));
    return item;
  }));
  layout();
  redraw();
}

function showEmpty(error = false) {
  state.run = null;
  state.mode = "idle";
  state.nodes = [];
  ui["graph-counts"].hidden = true;
  ui["accessible-graph"].replaceChildren();
  ui["empty-graph"].hidden = false;
  ui["empty-copy"].textContent = error ? "Could not load the agent graph" : "No run available";
  ui["graph-event"].textContent = error ? "Trying again automatically" : "Waiting for a run to follow";
  ui["graph-event"].removeAttribute("title");
  setGraphStatus(error ? "error" : "idle", error ? "Connection unavailable" : "Idle");
  renderStages(null, [], "idle", false);
  if (error) ui["workflow-source"].textContent = "Run data unavailable";
  layout();
  redraw();
}

async function refresh() {
  if (fetching || document.hidden) return;
  clearTimeout(refreshTimer);
  fetching = true;
  try {
    const response = await fetch("/api/studio", { cache: "no-store", signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error("Graph request failed");
    const { current, review } = await response.json();
    const displayed = current || review;
    if (displayed) {
      const mode = displayed === current && liveStates.has(displayed.status) ? "live" : "recorded";
      showRun(displayed, mode, review?.id === displayed.id);
    } else {
      showEmpty();
    }
  } catch {
    if (state.run) {
      state.mode = "recorded";
      setGraphStatus("error", "Updates paused");
      ui["workflow-source"].textContent = "Updates paused";
      redraw();
    } else {
      showEmpty(true);
    }
  } finally {
    fetching = false;
    if (!document.hidden) {
      refreshTimer = window.setTimeout(refresh, state.mode === "live" ? 2500 : 15000);
    }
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
  if (document.hidden) clearTimeout(refreshTimer);
  else refresh();
});
fitPlot();
refresh();
