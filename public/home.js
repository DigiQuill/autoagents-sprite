const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((item) => [item.id, item]),
);
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const completeStates = new Set(["completed", "complete", "finished", "succeeded"]);
const activeStates = new Set(["running", "active", "working"]);
const liveStates = new Set([...activeStates, "queued", "starting", "pending"]);
const errorStates = new Set(["failed", "error", "canceled", "cancelled", "blocked", "interrupted"]);
const state = { mode: "idle", nodes: [], run: null, selected: null, scene: 0 };
let space;
let loadingSpace = false;
let recorded = null;
let replay = null;
let autoPlayed = false;
let plotVisible = !("IntersectionObserver" in window);
let frame = null;
let fetching = false;
let refreshTimer;
let stream;

function runUrl(path) {
  return path + "?featured=1";
}

function runLabel(mode) {
  if (mode === "replay") return replay?.pausedBy ? "Replay paused" : "Recorded replay";
  return mode === "live" ? "Live run" : "Recorded run";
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

function phaseFor(node, event, nodes) {
  if (completeStates.has(node.status)) return { kind: "success", tone: "success", label: "Completed" };
  if (errorStates.has(node.status)) return { kind: "error", tone: "error", label: "Stopped" };
  if (!activeStates.has(node.status)) return { kind: "queued", tone: "waiting", label: "Queued" };
  const phase = (kind, label) => ({ kind, tone: "running", label });
  const tool = displayTool(event?.data?.name ?? event?.data?.tool);
  switch (event?.type) {
    case "model.started": return phase("thinking", node.parentId ? "Reasoning" : "Planning");
    case "model.queued": return phase("queued", "Waiting for model");
    case "node.delegated": {
      const children = event.data?.childIds ?? [];
      const returned = children.length && children.every((id) => completeStates.has(nodes.get(id)?.status));
      return returned ? phase("returning", "Results received") : phase("delegated", "Delegating work");
    }
    case "node.decision": return event.data?.action === "delegate"
      ? phase("delegated", "Assigning specialists") : phase("working", "Working");
    case "tool.running": return phase(/verif|check/i.test(tool) ? "checking" : "tool", tool ? "Using " + tool : "Using a tool");
    case "tool.finished": return event.data?.output?.passed ? phase("verified", "Verified") : phase("returning", "Tool result received");
    default: return phase("working", "Working");
  }
}

const phaseEvents = new Set(["model.started", "model.queued", "node.delegated", "node.decision", "tool.running", "tool.finished"]);

function phasesFor(nodes, events) {
  const known = new Map(nodes.map((node) => [node.id, node]));
  const activity = new Map();
  for (const event of events) {
    if (event.nodeId && phaseEvents.has(event.type)) activity.set(event.nodeId, event);
  }
  return new Map(nodes.map((node) => [node.id, phaseFor(node, activity.get(node.id), known)]));
}

function makeTranscript(nodes, phases) {
  const ids = new Set(nodes.map((node) => node.id));
  const groups = new Map();
  for (const node of nodes) {
    const parent = ids.has(node.parentId) && node.id !== node.parentId ? node.parentId : null;
    const siblings = groups.get(parent) ?? [];
    siblings.push(node);
    groups.set(parent, siblings);
  }

  const shown = new Set();
  const visit = (node) => {
    const item = document.createElement("li");
    item.className = "preview-agent";
    item.dataset.tone = phases.get(node.id)?.tone ?? "waiting";
    item.dataset.depth = String(node.depth ?? 0);
    shown.add(node.id);
    const name = document.createElement("strong");
    name.textContent = node.title || "Agent";
    const status = document.createElement("span");
    status.textContent = phases.get(node.id)?.label || node.status || "Queued";
    item.append(name, status);
    const children = groups.get(node.id)?.filter((child) => !shown.has(child.id));
    if (children?.length) {
      const list = document.createElement("ul");
      list.append(...children.map(visit));
      item.append(list);
    }
    return item;
  };
  const roots = (groups.get(null) ?? []).map(visit);
  for (const node of nodes) {
    if (!shown.has(node.id)) roots.push(visit(node));
  }
  ui["accessible-graph"].replaceChildren(...roots);
}

function syncScene(events = [], newEvents = []) {
  const phases = phasesFor(state.nodes, events);
  makeTranscript(state.nodes, phases);
  if (!space) return;
  try {
    space.sync(state.nodes, phases, { selectedId: state.selected, animate: state.mode !== "recorded" && !reducedMotion.matches,
      runId: state.run ? state.run.id + ":" + state.scene : undefined });
    for (const [index, event] of newEvents.entries()) space.animate(event, Math.min(index * 38, 290));
  } catch {
    useTranscript();
  }
}

function selectAgent(id) {
  state.selected = state.selected === id ? null : id;
  const node = state.nodes.find((candidate) => candidate.id === state.selected);
  const parent = node && state.nodes.find((candidate) => candidate.id === node.parentId);
  const caption = ui["preview-selection"];
  caption.hidden = !node;
  caption.textContent = node ? [node.title, parent && "Assigned by " + parent.title].filter(Boolean).join(" · ") : "";
  syncScene(state.run?.events);
}

function useTranscript() {
  space?.dispose();
  space = undefined;
  ui["preview-space"].replaceChildren();
  ui["preview-labels"].replaceChildren();
  ui["accessible-graph"].tabIndex = 0;
  ui.plot.dataset.renderer = "transcript";
}

async function loadSpace() {
  if (loadingSpace) return;
  loadingSpace = true;
  try {
    const { createAxisSpace } = await import("/axis-space.js");
    space = createAxisSpace({
      mount: ui["preview-space"],
      labels: ui["preview-labels"],
      onSelect: selectAgent,
      onEmptySelect: () => selectAgent(state.selected),
      reducedMotion,
      interactive: false,
      phaseLabels: true,
    });
    ui.plot.dataset.renderer = "space";
    ui["accessible-graph"].removeAttribute("tabindex");
    syncScene(state.run?.events);
  } catch {
    useTranscript();
    syncScene(state.run?.events);
  }
  maybeAutoplay();
}

function replayTime(now = performance.now()) {
  return replay.pausedBy ? replay.elapsed : now - replay.startedAt;
}

function redraw() {
  if (!replay || replay.pausedBy || frame !== null) return;
  frame = requestAnimationFrame((now) => {
    frame = null;
    if (!replay || replay.pausedBy) return;
    advanceReplay(now);
    redraw();
  });
}

function showRun(run, mode, published, featured) {
  const nodes = (Array.isArray(run.nodes) ? run.nodes : []).filter((node) => node && typeof node.id === "string");
  const sameRun = state.run?.id === run.id;
  const updatesSince = sameRun ? state.run.events?.length ?? 0 : 0;
  if (!sameRun) {
    state.scene++;
    state.selected = null;
    ui["preview-selection"].hidden = true;
  }
  state.run = run;
  state.mode = mode;
  state.nodes = nodes;
  if (state.selected && !nodes.some((node) => node.id === state.selected)) {
    state.selected = null;
    ui["preview-selection"].hidden = true;
  }
  const events = Array.isArray(run.events) ? run.events.filter(Boolean) : [];
  const live = mode === "live";
  const toolCalls = Math.max(events.filter((event) => event.type === "tool.started").length,
    events.filter((event) => event.type === "tool.finished").length);
  ui["graph-counts"].hidden = !nodes.length;
  ui["agent-count"].textContent = String(nodes.length);
  ui["agent-unit"].textContent = nodes.length === 1 ? "agent" : "agents";
  ui["tool-count"].textContent = String(toolCalls);
  ui["tool-unit"].textContent = toolCalls === 1 ? "tool call" : "tool calls";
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
  const newEvents = mode === "replay" || (live && sameRun) ? events.slice(updatesSince) : [];
  syncScene(events, newEvents);
}

function buildReplay(events) {
  const beats = [];
  for (const event of events ?? []) {
    if (!event) continue;
    const last = beats.at(-1);
    const time = Date.parse(event.time);
    const launch = event.type === "node.delegated";
    const boundary = launch || event.type === "run.finished" || event.type === "tool.running"
      || event.data?.output?.passed === true;
    const near = last && !boundary && (!Number.isFinite(time) || time - last.time <= 410);
    if (near) last.events.push(event);
    else beats.push({ time: Number.isFinite(time) ? time : last?.time ?? 0, events: [event] });
  }
  if (beats.length < 2 || !beats.some((beat) => beat.events.some((event) => event.data?.node?.id))) return null;

  const holds = beats.map((beat, index) => {
    if (index === 0) return { minimum: 1450, extra: 0 };
    if (index === beats.length - 1) return { minimum: 1550, extra: 0 };
    const launch = beat.events.some((event) => event.type === "node.delegated");
    const verified = beat.events.some((event) => event.data?.output?.passed === true);
    const returned = beat.events.some((event) => event.type === "node.updated"
      && event.data?.node?.parentId && event.data.node.status === "completed");
    const gap = beats[index + 1].time - beat.time;
    return { minimum: launch || verified ? 1350 : returned ? 890 : 245,
      extra: launch || verified ? 0 : Math.min(510, Math.log1p(Math.max(0, gap) / 140) * 108) };
  });
  const minimum = holds.reduce((sum, hold) => sum + hold.minimum, 0);
  const flexible = holds.reduce((sum, hold) => sum + hold.extra, 0);
  const compression = flexible ? Math.min(1, Math.max(.18, (17000 - minimum) / flexible)) : 1;
  let elapsed = 0;
  for (const [index, beat] of beats.entries()) {
    beat.at = elapsed;
    elapsed += holds[index].minimum + holds[index].extra * compression;
  }
  return { beats, duration: elapsed };
}

function updateReplayControls() {
  const playing = replay && !replay.pausedBy;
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
    source: recorded, events: [], nodes: new Map(), index: 0,
    startedAt: performance.now(), elapsed: 0, pausedBy: null,
  };
  state.run = null;
  space?.setPaused(false);
  advanceReplay(replay.startedAt);
  updateReplayControls();
  redraw();
}

function stopReplay() {
  replay = null;
  space?.setPaused(false);
  if (recorded) showRun(recorded.run, "recorded", recorded.published);
  updateReplayControls();
}

function pauseReplay(reason) {
  if (!replay || replay.pausedBy) return;
  replay.elapsed = replayTime();
  replay.pausedBy = reason;
  space?.setPaused(true);
  updateReplayControls();
}

function resumeReplay() {
  if (!replay?.pausedBy) return;
  replay.startedAt = performance.now() - replay.elapsed;
  replay.pausedBy = null;
  space?.setPaused(false);
  updateReplayControls();
  redraw();
}

function advanceReplay(now) {
  const { source, nodes, events } = replay;
  const time = replayTime(now);
  if (time >= source.plan.duration) return stopReplay();
  ui["replay-progress"].style.transform = "scaleX(" + time / source.plan.duration + ")";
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
    artifacts: finished ? source.run.artifacts : [] }, "replay", finished && source.published, featured);
}

function maybeAutoplay() {
  if (!plotVisible || document.hidden || ui.plot.dataset.renderer === "pending") return;
  if (replay?.pausedBy === "viewport") resumeReplay();
  else if (!autoPlayed && !reducedMotion.matches && recorded?.plan && state.mode !== "live") startReplay();
}

function showEmpty(error = false) {
  recorded = null;
  replay = null;
  state.run = null;
  state.mode = "idle";
  state.nodes = [];
  state.selected = null;
  ui["preview-selection"].hidden = true;
  space?.setPaused(false);
  ui["graph-counts"].hidden = true;
  ui["graph-goal"].hidden = true;
  ui["empty-graph"].hidden = false;
  ui["empty-copy"].textContent = error ? "Could not load the agent space" : "No recorded run available";
  ui["graph-event"].textContent = error ? "Trying again automatically" : "Waiting for a run to follow";
  ui["graph-event"].removeAttribute("title");
  setGraphStatus(error ? "error" : "idle", error ? "Connection unavailable" : "Idle");
  renderStages(null, [], "idle", false);
  if (error) ui["workflow-source"].textContent = "Run data unavailable";
  updateReplayControls();
  syncScene();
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
    space?.setPaused(false);
  }
  recorded = mode === "recorded" ? { run: displayed, published, plan: buildReplay(displayed.events) } : null;
  // Start at the first event instead of briefly showing the completed constellation.
  if (!autoPlayed && !reducedMotion.matches && recorded?.plan) {
    if (!plotVisible || ui.plot.dataset.renderer === "pending") {
      setGraphStatus("recorded", runLabel("recorded"));
      updateReplayControls();
    } else {
      startReplay();
    }
    return;
  }
  showRun(displayed, mode, published);
  updateReplayControls();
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
    const response = await fetch(runUrl("/api/studio"), { cache: "no-store", signal: AbortSignal.timeout(4500) });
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
  if (!replay) startReplay();
  else if (replay.pausedBy) resumeReplay();
  else pauseReplay("manual");
});
ui["watch-preview"].addEventListener("click", () => {
  if (reducedMotion.matches || state.mode === "live") return;
  if (plotVisible && recorded?.plan) startReplay();
  else {
    if (replay) stopReplay();
    autoPlayed = false;
  }
});
ui.plot.addEventListener("axis-space-lost", () => {
  useTranscript();
  syncScene(state.run?.events);
});
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(([entry]) => {
    plotVisible = entry.intersectionRatio >= .52;
    if (entry.isIntersecting) loadSpace();
    if (plotVisible) maybeAutoplay();
    else if (entry.intersectionRatio <= .18) pauseReplay("viewport");
  }, { threshold: [0, .18, .52] });
  observer.observe(ui.plot);
} else {
  loadSpace();
}
reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches && replay) stopReplay();
  else if (reducedMotion.matches && recorded?.run && !state.run) showRun(recorded.run, "recorded", recorded.published);
  else syncScene(state.run?.events);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    pauseReplay("viewport");
    closeStream();
    clearTimeout(refreshTimer);
  } else {
    refresh();
    maybeAutoplay();
  }
});
refresh();
