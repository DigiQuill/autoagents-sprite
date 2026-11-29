const ui = Object.fromEntries(
  [...document.querySelectorAll("[id]")].map((element) => [element.id, element]),
);

const successes = new Set(["complete", "completed", "done", "finished", "passed", "succeeded", "success", "verified"]);
const failures = new Set(["blocked", "cancelled", "canceled", "error", "failed", "timed-out", "timed_out"]);
const waiting = new Set(["pending", "queued", "waiting", "ready"]);
const sourceHosts = new Set(["github.com", "api.github.com", "raw.githubusercontent.com"]);

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

function title(value) {
  const words = String(value || "").trim().replace(/[._-]+/g, " ").replace(/\bgithub\b/gi, "GitHub");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function badge(status) {
  if (!status) return element("span", "muted", "—");
  const value = String(status).toLowerCase();
  const item = element("span", "status", title(value));
  if (successes.has(value)) item.classList.add("success");
  if (failures.has(value)) item.classList.add("danger");
  if (waiting.has(value)) item.classList.add("quiet");
  return item;
}

function display(value) {
  const content = typeof value === "object" ? JSON.stringify(value, null, 2) : String(value ?? "");
  return content?.trim().slice(0, 20000) || "";
}

function addField(container, name, value, kind = "p") {
  const text = display(value);
  if (!text) return;
  container.append(element("h4", null, name), element(kind, kind === "pre" ? "payload" : null, text));
}

function date(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function duration(start, finish) {
  if (!start || !finish || finish < start) return "—";
  const seconds = Math.round((finish - start) / 1000);
  if (seconds < 60) return seconds + "s";
  return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}

function formatStarted(start) {
  if (!start) return "—";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(start);
}

function formatTime(value) {
  const at = date(value);
  if (!at) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).format(at);
}

function sourceLink(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password || !sourceHosts.has(url.hostname)) {
      return null;
    }
    url.search = "";
    const link = element("a", "text-link", "Open source");
    link.href = url.href;
    return link;
  } catch {
    return null;
  }
}

function renderResult(container, result) {
  if (typeof result === "string") {
    container.append(element("p", null, result));
    return;
  }
  if (!result || typeof result !== "object") {
    container.append(element("p", "muted", "No result was recorded."));
    return;
  }
  const summary = display(result.summary ?? result.description);
  if (summary) container.append(element("p", null, summary));
  addField(container, "Recorded output", result.artifact ?? result.output ?? result.deliverable, "pre");
  addField(container, "Supporting evidence", result.evidence, "pre");
  if (!container.childElementCount) {
    container.append(element("pre", "payload", display(result)));
  }
}

function renderDetail(node) {
  ui["detail-status"].replaceChildren(badge(node.status));
  const heading = element("h3", null, node.title || "Agent");
  ui.detail.replaceChildren(heading);
  addField(ui.detail, "Assignment", node.assignment);
  const result = element("div");
  renderResult(result, node.result);
  ui.detail.append(element("h4", null, "Recorded result"), result);
}

function renderTree(nodes) {
  ui["node-count"].textContent = nodes.length + (nodes.length === 1 ? " agent" : " agents");
  const byParent = new Map();
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const parent = nodesById.has(node.parentId) ? node.parentId : null;
    const siblings = byParent.get(parent) ?? [];
    siblings.push(node);
    byParent.set(parent, siblings);
  }
  const roots = byParent.get(null) ?? [];
  if (!roots.length) {
    ui.tree.replaceChildren(element("p", "muted", "No agent tree was recorded."));
    ui.detail.replaceChildren(element("p", "muted", "Agent details appear when a tree is available."));
    return;
  }

  let selectedButton;
  const visited = new Set();
  const items = new Map();
  function select(node, button) {
    selectedButton?.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-pressed", "true");
    selectedButton = button;
    renderDetail(node);
  }
  function branch(group) {
    const list = element("ul", "tree-list");
    for (const node of group) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const children = byParent.get(node.id) ?? [];
      const item = element("li");
      const row = element("div", "node-row");
      const name = node.title || "Agent";
      const button = element("button", "node-button");
      button.type = "button";
      button.setAttribute("aria-pressed", "false");
      button.append(element("span", null, name), badge(node.status));
      button.addEventListener("click", () => select(node, button));
      items.set(node.id, button);
      const sublist = children.length ? branch(children) : null;
      if (sublist?.childElementCount) {
        const toggle = element("button", "tree-toggle");
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", "true");
        toggle.setAttribute("aria-label", "Toggle child agents for " + name);
        toggle.addEventListener("click", () => {
          sublist.hidden = !sublist.hidden;
          toggle.setAttribute("aria-expanded", String(!sublist.hidden));
        });
        row.append(toggle, button);
        item.append(row, sublist);
      } else {
        row.append(element("span", "tree-indent"), button);
        item.append(row);
      }
      list.append(item);
    }
    return list;
  }

  ui.tree.replaceChildren(branch(roots));
  select(roots[0], items.get(roots[0].id));
}

function evidenceDetail(event, nodesById) {
  const data = event.data && typeof event.data === "object" ? event.data : {};
  const tool = data.tool ?? data.name;
  const label = [title(event.type), typeof tool === "string" ? title(tool) : null].filter(Boolean).join(" · ");
  const node = nodesById.get(event.nodeId);
  const time = formatTime(event.time ?? event.at ?? event.timestamp);
  const details = element("details");
  const summary = element("summary", null, label || "Recorded event");
  const meta = [data.actor === "runtime" ? "Runtime check" : node?.title, time].filter(Boolean).join(" · ");
  if (meta) summary.append(element("span", "event-meta", meta));
  details.append(summary);

  const message = display(data.summary ?? data.message ?? data.error);
  if (message) details.append(element("p", "event-message", message));
  const receipt = data.result ?? data.output ?? data.evidence ?? data.details;
  const link = sourceLink(receipt?.sourceUrl ?? receipt?.url);
  if (link) details.append(link);
  const output = display(receipt);
  if (output) details.append(element("pre", "payload", output));
  if (!message && !output) details.append(element("p", "event-message muted", "The run recorded this event."));
  return details;
}

function renderEvidence(events, nodes) {
  const matching = events.filter((event) => /tool|connector|verif|artifact|check/i.test(event?.type ?? ""));
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const list = element("ol", "record-list");
  const items = [];
  for (const event of matching) {
    const item = element("li");
    item.append(evidenceDetail(event, nodesById));
    list.append(item);
    const data = event.data ?? {};
    const label = [event.type, data.tool, data.name].join(" ");
    const receipt = data.output ?? data.result;
    items.push({
      item,
      connector: Boolean(receipt?.connector) || /connector|github|fly[._ -]?apps/i.test(label),
      verification: /verif|check|artifact/i.test(label),
    });
  }
  const empty = element("p", "muted");
  ui.evidence.replaceChildren(list, empty);

  const filters = [...ui["evidence-filters"].querySelectorAll("[data-filter]")];
  const hasOptions = items.some((entry) => entry.connector || entry.verification);
  ui["evidence-filters"].hidden = !hasOptions;
  function show(filter) {
    let visible = 0;
    for (const entry of items) {
      entry.item.hidden = filter !== "all" && !entry[filter];
      if (!entry.item.hidden) visible++;
    }
    ui["evidence-count"].textContent = visible + (visible === 1 ? " event" : " events");
    list.hidden = visible === 0;
    empty.hidden = visible > 0;
    empty.textContent = items.length ? "No events match this filter." : "No tool or verification events were recorded.";
    for (const button of filters) {
      button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    }
  }
  for (const button of filters) {
    const filter = button.dataset.filter;
    button.hidden = filter !== "all" && !items.some((entry) => entry[filter]);
    button.onclick = () => show(filter);
  }
  show("all");
}

function downloadArtifact(file) {
  const url = URL.createObjectURL(new Blob([file.content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderArtifacts(artifacts) {
  const files = Array.isArray(artifacts) ? artifacts.filter((file) => (
    typeof file?.name === "string" && file.name && typeof file.content === "string"
  )) : [];
  ui["artifact-panel"].hidden = files.length === 0;
  ui["artifact-link"].hidden = files.length === 0;
  ui["artifact-list"].replaceChildren();
  if (!files.length) return;

  ui["artifact-count"].textContent = files.length + (files.length === 1 ? " file" : " files");
  const list = element("ul", "record-list");
  for (const file of files) {
    const item = element("li");
    const details = element("details");
    details.open = files.length === 1;
    const summary = element("summary");
    const size = new TextEncoder().encode(file.content).byteLength;
    const sizeLabel = size < 1024 ? size + " B" : (size / 1024).toFixed(1) + " KiB";
    summary.append(element("span", "filename", file.name), element("span", "record-size", sizeLabel));
    details.append(summary);
    const download = element("button", "download", "Download");
    download.type = "button";
    download.setAttribute("aria-label", "Download " + file.name);
    download.addEventListener("click", () => downloadArtifact(file));
    details.append(download);
    details.append(file.content
      ? element("pre", "payload", file.content)
      : element("p", "event-message muted", "Empty file."));
    item.append(details);
    list.append(item);
  }
  ui["artifact-list"].append(list);
}

function showRun(run) {
  const nodes = Array.isArray(run.nodes) ? run.nodes : [];
  const events = Array.isArray(run.events) ? run.events : [];
  const start = date(run.startedAt);
  const finish = date(run.finishedAt);
  const goal = typeof run.goal === "string" ? run.goal.trim() : "";
  ui["goal-panel"].hidden = !goal;
  ui["goal-panel"].open = goal.length < 180;
  ui.goal.textContent = goal;
  ui.status.replaceChildren(badge(run.status));
  ui.started.textContent = formatStarted(start);
  ui.duration.textContent = duration(start, finish);
  ui.provider.textContent = typeof run.provider === "string" ? run.provider : "";
  ui["provider-row"].hidden = !ui.provider.textContent;
  ui["run-id"].textContent = run.id ?? "";
  renderTree(nodes);
  ui.result.replaceChildren();
  renderResult(ui.result, run.result);
  renderEvidence(events, nodes);
  renderArtifacts(run.artifacts);
  ui.notice.hidden = true;
  ui.dashboard.hidden = false;
}

function showNotice(heading, message, retry = true) {
  ui["notice-title"].textContent = heading;
  ui["notice-description"].textContent = message;
  ui.retry.hidden = !retry;
  ui.dashboard.hidden = true;
  ui.notice.hidden = false;
}

async function loadReview() {
  showNotice("Loading run review", "Checking for a published AutoAgents run.", false);
  try {
    const response = await fetch("/api/review", { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to load run");
    const { run } = await response.json();
    if (!run) {
      showNotice("No run published yet", "An AutoAgents run will appear here when it is ready for review.");
      return;
    }
    showRun(run);
  } catch {
    showNotice("Run unavailable", "The review page could not load its run record. Please try again.");
  }
}

ui.retry.addEventListener("click", loadReview);
loadReview();
