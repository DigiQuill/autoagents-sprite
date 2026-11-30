import { buildAgentInspection } from './studio-agent-data.js';
import { renderStudioFiles } from './studio-files.js';

const glyphs = {
  actions: 'M4 5h16M4 12h4l3-4 3 8 2-4h4M4 19h16',
  context: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10m-10-6 10 6m-10-6v6h10M8 14h8m-8 3h5',
  focus: 'M8 4H5a1 1 0 0 0-1 1v3m12-4h3a1 1 0 0 1 1 1v3m0 8v3a1 1 0 0 1-1 1h-3m-8 0H5a1 1 0 0 1-1-1v-3m8-7v6m-3-3h6',
  chevron: 'm9 6 6 6-6 6',
  close: 'm6 6 12 12M18 6 6 18',
  delegation: 'M5 5v7a4 4 0 0 0 4 4h10m-4-4 4 4-4 4M5 5h7',
  model: 'M3 12h4l2-6 4 12 2-6h6',
  tool: 'm10 7 4-4 7 7-4 4h-3l-6 6-4-4 6-6z',
  verification: 'm5 12 4 4L19 6',
  decision: 'm12 4 8 8-8 8-8-8z',
  error: 'M12 5v9m0 4v1',
  agent: 'M12 4 5 8v8l7 4 7-4V8zM5 8l7 4 7-4m-7 4v8',
};

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function icon(name) {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(namespace, 'path');
  shape.setAttribute('d', glyphs[name] ?? glyphs.agent);
  svg.append(shape);
  return svg;
}

function valueText(value) {
  return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : String(value ?? '');
}

function field(container, label, value, code = false) {
  if (value === undefined || value === null || value === '') return;
  const block = el('div', 'agent-detail-field');
  block.append(el('h4', '', label), el(code ? 'pre' : 'p', '', valueText(value)));
  container.append(block);
}

function facts(container, pairs) {
  const list = el('dl', 'agent-detail-facts');
  for (const [label, value] of pairs) {
    if (value === null || value === undefined || value === '') continue;
    const row = el('div');
    row.append(el('dt', '', label), el('dd', '', String(value)));
    list.append(row);
  }
  if (list.childElementCount) container.append(list);
}

function resultFields(container, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    field(container, 'Result', value);
    return;
  }
  const { summary, artifact, evidence, ...other } = value;
  field(container, 'Result', summary, typeof summary === 'object');
  field(container, 'Deliverable', artifact, typeof artifact === 'object');
  field(container, 'Evidence', evidence, typeof evidence === 'object');
  if (Object.keys(other).length) field(container, 'Additional result data', other, true);
}

function sourceLink(receipt) {
  try {
    const url = new URL(receipt?.sourceUrl ?? receipt?.url);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const link = el('a', 'agent-source-link', receipt.repository ?? 'Open source');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  } catch {
    return null;
  }
}

function absoluteTime(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString() : null;
}

export function createAgentInspector({ ui, reducedMotion, describe, eventOffset, words, tone, positionText,
  anchorFor, focusAgent, positionFor, onChange }) {
  const menu = ui['agent-menu'];
  const panel = ui['agent-inspector'];
  const heading = ui['agent-detail-heading'];
  const body = ui['agent-detail-body'];
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  const rows = new Map();
  let opener;
  let selection;
  let frame;
  let run;
  let contextSignature;
  let list;
  let count;

  for (const item of items) {
    const name = el('span', 'agent-menu-label', item.textContent);
    item.replaceChildren(icon(item.dataset.agentCommand), name, icon('chevron'));
  }
  ui['agent-detail-close'].append(icon('close'));

  function reposition() {
    if (!opener) return;
    const { anchor } = opener;
    if (!anchor.isConnected || anchor.hidden || !anchor.getClientRects().length) {
      closeMenu(menu.contains(document.activeElement));
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const bounds = ui['graph-viewport'].getBoundingClientRect();
    const viewport = window.visualViewport;
    const leftEdge = viewport?.offsetLeft ?? 0;
    const topEdge = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? document.documentElement.clientWidth;
    const height = viewport?.height ?? document.documentElement.clientHeight;
    const rightEdge = leftEdge + width;
    const bottomEdge = topEdge + height;
    if (rect.bottom < Math.max(topEdge, bounds.top) || rect.top > Math.min(bottomEdge, bounds.bottom) ||
        rect.right < Math.max(leftEdge, bounds.left) || rect.left > Math.min(rightEdge, bounds.right)) {
      closeMenu(menu.contains(document.activeElement));
      return;
    }
    const padding = 10;
    const gap = 8;
    const above = rect.top - topEdge;
    const below = bottomEdge - rect.bottom;
    const flips = below < menu.offsetHeight + gap + padding && above > below;
    const left = Math.max(leftEdge + padding, Math.min(rect.left, rightEdge - menu.offsetWidth - padding));
    const top = Math.max(topEdge + padding, Math.min(flips ? rect.top - menu.offsetHeight - gap : rect.bottom + gap,
      bottomEdge - menu.offsetHeight - padding));
    const transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
    if (menu.style.transform !== transform) menu.style.transform = transform;
    menu.dataset.side = flips ? 'top' : 'bottom';
    frame = requestAnimationFrame(reposition);
  }

  function returnFocus(id) {
    const anchor = anchorFor(id);
    const target = anchor?.isConnected && !anchor.hidden && anchor.getClientRects().length ? anchor :
      (ui['studio-camera-toggle'] ?? ui.fit);
    target.focus({ preventScroll: true });
    const rect = target.getBoundingClientRect();
    if (!anchor || rect.top < 12 || rect.bottom > window.innerHeight - 12) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function closeMenu(restore = false) {
    if (!opener) return;
    const { id, anchor } = opener;
    opener = null;
    cancelAnimationFrame(frame);
    anchor.setAttribute('aria-expanded', 'false');
    menu.hidden = true;
    if (restore) returnFocus(id);
    onChange();
  }

  function openMenu(id, anchor) {
    const agent = run?.nodes.get(id);
    if (!agent || !anchor?.isConnected) return;
    if (opener?.anchor === anchor) return closeMenu(true);
    closeMenu();
    opener = { id, anchor };
    const title = agent.title || 'Agent';
    ui['agent-menu-title'].textContent = title;
    menu.setAttribute('aria-label', 'Agent menu for ' + title);
    menu.dataset.tone = tone(agent.status);
    anchor.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    reposition();
    if (!opener) return;
    items[0].focus({ preventScroll: true });
    onChange();
  }

  function showDetails(id, mode) {
    if (!run?.nodes.has(id)) return;
    const same = selection?.id === id && selection?.mode === mode;
    selection = { id, mode };
    if (!same) {
      rows.clear();
      contextSignature = list = count = null;
      body.replaceChildren();
      body.scrollTop = 0;
      heading.textContent = mode === 'actions' ? 'Agent actions' : 'Agent context';
      ui['agent-detail-icon'].replaceChildren(icon(mode));
    }
    panel.hidden = false;
    renderDetails();
    heading.focus({ preventScroll: true });
    const bounds = panel.getBoundingClientRect();
    if (bounds.top < 64 || bounds.bottom > window.innerHeight - 10) {
      panel.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'instant' : 'smooth' });
    }
    onChange();
  }

  function closeDetails(restore = false) {
    if (!selection) return;
    const { id } = selection;
    selection = null;
    panel.hidden = true;
    if (restore) returnFocus(id);
    body.replaceChildren();
    rows.clear();
    list = count = contextSignature = null;
    onChange();
  }

  function actionDescription(action) {
    const description = describe(action.event);
    const actor = run.nodes.get(action.actorId)?.title;
    const related = run.nodes.get(action.event.data?.node?.id ?? action.event.nodeId)?.title;
    if (action.relation === 'assigned') return { kind: 'delegation', label: 'Assigned by ' + (actor ?? 'parent agent') };
    if (action.relation === 'child-created') return { kind: 'delegation', label: 'Deployed ' + (related ?? 'agent') };
    if (action.relation === 'child-returned') {
      const failed = tone(action.event.data?.node?.status) === 'error';
      return { kind: failed ? 'error' : 'delegation', label: (related ?? 'Child agent') + (failed ? ' stopped' : ' returned work') };
    }
    if (action.event.type === 'node.created') {
      return { kind: 'agent', label: action.event.data?.node?.parentId ? 'Agent deployed' : 'Lead agent created' };
    }
    return description;
  }

  function renderActionDetail(view) {
    const { event, actorId, relation } = view.action;
    const data = event.data ?? {};
    const node = data.node;
    const receipt = data.output;
    const duration = Number.isFinite(data.durationMs)
      ? (data.durationMs < 1000 ? `${data.durationMs} ms` : `${(data.durationMs / 1000).toFixed(1)} s`)
      : null;
    const content = document.createDocumentFragment();
    facts(content, [
      ['Time', absoluteTime(event.time ?? event.at ?? event.timestamp)],
      ['Actor', data.actor === 'runtime' ? 'Runtime' : run.nodes.get(actorId)?.title ?? (relation === 'run' ? 'Run' : null)],
      ['Status', words(data.status ?? node?.status)], ['Model turn', data.turn], ['Duration', duration],
      ['Tool', words(data.name ?? data.tool)], ['File', receipt?.name], ['Section', receipt?.sectionLabel],
      ['Connector', receipt?.connector], ['Verification', typeof receipt?.passed === 'boolean' ? receipt.passed ? 'Passed' : 'Failed' : null],
    ]);
    field(content, 'Assignment', node?.assignment);
    resultFields(content, node?.result);
    field(content, 'Error', node?.error);
    const link = sourceLink(receipt);
    if (link) content.append(link);
    const record = el('details', 'agent-record');
    record.append(el('summary', '', 'Journal data'), el('pre', '', valueText(event)));
    content.append(record);
    view.content.replaceChildren(content);
    view.rendered = valueText(event);
  }

  function renderActions(data) {
    if (!list) {
      count = el('p', 'agent-detail-count');
      list = el('ol', 'agent-actions-list');
      body.append(count, list);
    }
    const total = data.actions.length;
    const countText = total ? `${total} ${total === 1 ? 'action' : 'actions'}` : 'No actions recorded yet.';
    if (count.textContent !== countText) count.textContent = countText;
    const visible = new Set(data.actions.map(({ key }) => key));
    for (const [key, view] of rows) {
      if (visible.has(key)) continue;
      if (view.row.contains(document.activeElement)) heading.focus({ preventScroll: true });
      view.row.remove();
      rows.delete(key);
    }
    for (const [index, action] of data.actions.entries()) {
      const description = actionDescription(action);
      let view = rows.get(action.key);
      if (!view) {
        const row = el('li');
        const disclosure = el('details', 'agent-action-card');
        const summary = el('summary');
        const badge = el('span', 'agent-action-icon');
        const label = el('span', 'agent-action-label');
        const time = el('span', 'agent-action-time');
        const caret = icon('chevron');
        caret.classList.add('agent-action-caret');
        const content = el('div', 'agent-action-detail');
        summary.append(badge, label, time, caret);
        disclosure.append(summary, content);
        row.append(disclosure);
        view = { row, disclosure, badge, label, time, content, action, rendered: null };
        disclosure.addEventListener('toggle', () => {
          if (disclosure.open && view.rendered !== valueText(view.action.event)) renderActionDetail(view);
        });
        rows.set(action.key, view);
      }
      view.action = action;
      if (view.disclosure.dataset.kind !== description.kind) {
        view.disclosure.dataset.kind = description.kind;
        view.badge.replaceChildren(icon(description.kind));
      }
      if (view.label.textContent !== description.label) view.label.textContent = description.label;
      const offset = eventOffset(action.event);
      if (view.time.textContent !== offset) view.time.textContent = offset;
      if (view.disclosure.open && view.rendered !== valueText(action.event)) renderActionDetail(view);
      if (list.children[index] !== view.row) list.insertBefore(view.row, list.children[index] ?? null);
    }
  }

  function relationship(other) {
    const button = el('button', 'agent-related');
    button.type = 'button';
    button.dataset.agentLink = other.id;
    button.append(icon('agent'), el('span', '', other.title || 'Agent'), icon('chevron'));
    button.addEventListener('click', () => showDetails(other.id, 'context'));
    return button;
  }

  function renderContext({ node, parent, children, sources, attachments, artifacts }) {
    const position = positionFor(node.id);
    const signature = valueText([node, parent?.title, children.map((child) => [child.id, child.title]), sources, attachments, artifacts, position]);
    if (contextSignature === signature) return;
    contextSignature = signature;
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    const priorLink = focused?.dataset.agentLink;
    const fragment = document.createDocumentFragment();
    const status = el('span', 'state', words(node.status));
    status.dataset.tone = tone(node.status);
    fragment.append(status);
    field(fragment, 'Assignment', node.assignment);
    facts(fragment, [
      ['Position', positionText(position)], ['Deployment axis', parent ? position?.axis : null],
      ['Depth', node.depth], ['Started', absoluteTime(node.startedAt)], ['Finished', absoluteTime(node.finishedAt)],
    ]);
    if (parent) fragment.append(el('h4', '', 'Parent agent'), relationship(parent));
    if (children.length) fragment.append(el('h4', '', 'Delegated to'), ...children.map(relationship));
    resultFields(fragment, node.result);
    field(fragment, 'Error', node.error);
    const links = new Map();
    for (const { event } of sources) {
      const link = sourceLink(event.data?.output);
      if (link) links.set(link.href, link);
    }
    if (links.size) fragment.append(el('h4', '', 'Sources'), ...links.values());
    if (attachments.length) {
      fragment.append(el('h4', '', 'Attachments read'));
      renderStudioFiles(fragment, attachments, { kind: 'input', previous: body });
    }
    if (artifacts.length) {
      fragment.append(el('h4', '', 'Files produced or verified'));
      renderStudioFiles(fragment, artifacts, { previous: body });
    }
    body.replaceChildren(fragment);
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    else if (priorLink) body.querySelector(`[data-agent-link="${CSS.escape(priorLink)}"]`)?.focus({ preventScroll: true });
  }

  function renderDetails() {
    if (!selection) return;
    const data = buildAgentInspection(selection.id, run.nodes, run.visible, run.artifacts, run.attachments);
    if (!data) {
      closeDetails(panel.contains(document.activeElement));
      return;
    }
    const name = data.node.title || 'Agent';
    if (ui['agent-detail-name'].textContent !== name) ui['agent-detail-name'].textContent = name;
    if (selection.mode === 'actions') renderActions(data);
    else renderContext(data);
  }

  menu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-agent-command]');
    if (!item || !opener) return;
    const { id } = opener;
    const command = item.dataset.agentCommand;
    closeMenu(command === 'focus');
    if (command === 'focus') focusAgent(id);
    else showDetails(id, command);
  });
  menu.addEventListener('keydown', (event) => {
    const current = items.indexOf(document.activeElement);
    const target = { ArrowDown: (current + 1) % items.length, ArrowUp: (current + items.length - 1) % items.length,
      Home: 0, End: items.length - 1 }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      items[target].focus({ preventScroll: true });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    } else if (event.key === 'Tab') closeMenu(true);
  });
  document.addEventListener('pointerdown', (event) => {
    if (opener && !menu.contains(event.target) && !opener.anchor.contains(event.target) &&
        !ui['axis-space'].contains(event.target)) closeMenu();
  });
  document.addEventListener('focusin', (event) => {
    if (opener && !menu.contains(event.target) && !opener.anchor.contains(event.target)) closeMenu();
  });
  panel.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.key !== 'Escape' || event.target.closest('dialog[open]')) return;
    event.preventDefault();
    closeDetails(true);
  });
  ui['agent-detail-close'].addEventListener('click', () => closeDetails(true));

  return {
    openMenu,
    closeMenu,
    showDetails,
    get menuAgentId() { return opener?.id; },
    get selectedId() { return opener?.id ?? selection?.id; },
    sync(value) {
      const changed = run?.id !== value.id;
      run = value;
      if (changed || (opener && !run.nodes.has(opener.id))) closeMenu(menu.contains(document.activeElement));
      if (changed) closeDetails(panel.contains(document.activeElement));
      else renderDetails();
    },
  };
}
