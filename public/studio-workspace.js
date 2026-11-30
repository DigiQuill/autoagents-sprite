const workspace = document.querySelector('.studio-workspace');
const stage = document.getElementById('graph-viewport');
const composer = document.querySelector('.studio-composer-slot');
const composerForm = document.getElementById('composer');
const draft = document.getElementById('composer-goal');
const hud = document.querySelector('.studio-hud');
const inspector = document.getElementById('studio-inspector');
const journal = document.getElementById('activity-journal');
const activity = document.getElementById('studio-activity');
const inspectorTabs = [...inspector.querySelectorAll('[role="tab"]')];
const triggers = [...workspace.querySelectorAll('[data-workspace-panel]')];
const activityTrigger = triggers.find(trigger => trigger.dataset.workspacePanel === activity.id);
const eventTrigger = triggers.find(trigger => trigger.dataset.workspaceTab === 'event');
const outputTrigger = triggers.find(trigger => trigger.dataset.workspaceTab === 'output');
const agentInspector = document.getElementById('agent-inspector');
const agentClose = document.getElementById('agent-detail-close');
const agentMenu = document.getElementById('agent-menu');
const newRun = document.getElementById('studio-new-run');
const viewport = window.visualViewport;

let activePanel = null;
let returnTarget = null;
let firstJournalOpen = true;
let runningId = null;

function currentTab() {
  return inspectorTabs.find(tab => tab.getAttribute('aria-selected') === 'true')?.dataset.tab;
}

function syncTriggers() {
  const selected = currentTab();
  for (const trigger of triggers) {
    const active = trigger.dataset.workspacePanel === activePanel?.id &&
      (!trigger.dataset.workspaceTab || trigger.dataset.workspaceTab === selected);
    trigger.setAttribute('aria-expanded', String(active));
  }
  if (activePanel === inspector && selected === 'output') markOutput(false);
}

function markOutput(ready) {
  outputTrigger.toggleAttribute('data-result-ready', ready);
  outputTrigger.dataset.tip = ready ? 'Run output ready' : '';
}

function closePanel(restoreFocus = false) {
  if (!activePanel) return;
  activePanel.hidden = true;
  activePanel = null;
  const restore = returnTarget;
  returnTarget = null;
  syncTriggers();
  if (restoreFocus && restore?.getClientRects().length) restore.focus({ preventScroll: true });
}

function openPanel(trigger, toggle = false, restore = trigger) {
  const { workspacePanel, workspaceTab } = trigger.dataset;
  const panel = document.getElementById(workspacePanel);
  if (toggle && activePanel === panel && (!workspaceTab || workspaceTab === currentTab())) {
    closePanel(true);
    return;
  }
  if (!agentInspector.hidden) agentClose.click();
  if (activePanel !== panel) closePanel();
  activePanel = panel;
  returnTarget = restore;
  panel.hidden = false;
  if (panel === activity && firstJournalOpen) {
    journal.open = true;
    firstJournalOpen = false;
  }
  if (workspaceTab) document.getElementById('tab-' + workspaceTab).click();
  syncTriggers();
  panel.querySelector('h2').focus({ preventScroll: true });
}

for (const trigger of triggers) {
  trigger.addEventListener('click', () => {
    const restore = activity.contains(trigger) ? activityTrigger : trigger;
    openPanel(trigger, true, restore);
  });
}

for (const close of workspace.querySelectorAll('[data-workspace-close]')) {
  close.addEventListener('click', () => closePanel(true));
}
for (const example of workspace.querySelectorAll('[data-example]')) {
  example.addEventListener('click', () => closePanel());
}

activity.addEventListener('click', (event) => {
  if (event.target.closest('.event-button')) openPanel(eventTrigger, false, activityTrigger);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]') ||
      !agentMenu.hidden || !agentInspector.hidden) return;
  if (!activePanel) return;
  event.preventDefault();
  closePanel(true);
});

stage.addEventListener('pointerdown', () => closePanel());
newRun.addEventListener('click', () => {
  if (!agentInspector.hidden) agentClose.click();
  closePanel();
  window.dispatchEvent(new CustomEvent('axis:watch-run', { detail: { id: null } }));
  draft.focus({ preventScroll: true });
});
window.addEventListener('axis:run-updated', ({ detail }) => {
  const active = ['queued', 'running'].includes(detail?.status);
  newRun.disabled = active;
  if (active && detail.id !== runningId) closePanel();
  runningId = active ? detail.id : null;
  markOutput(detail?.status === 'completed' && !(activePanel === inspector && currentTab() === 'output'));
});
window.addEventListener('axis:watch-run', () => markOutput(false));

const panelChanges = new MutationObserver((changes) => {
  if (changes.some(change => change.target === agentInspector && !agentInspector.hidden)) closePanel();
  if (activePanel === inspector) syncTriggers();
});
panelChanges.observe(agentInspector, { attributes: true, attributeFilter: ['hidden'] });
for (const tab of inspectorTabs) panelChanges.observe(tab, { attributes: true, attributeFilter: ['aria-selected'] });

function syncWorkspaceLayout() {
  const height = Math.round(composerForm.getBoundingClientRect().height);
  const workspaceBottom = workspace.getBoundingClientRect().bottom;
  const keyboardOverlap = viewport?.scale === 1 && workspace.contains(document.activeElement)
    ? Math.max(0, workspaceBottom - viewport.height - viewport.offsetTop)
    : 0;
  workspace.style.setProperty('--studio-composer-height', height + 'px');
  workspace.style.setProperty('--studio-keyboard-gap', Math.round(keyboardOverlap) + 'px');

  const bounds = stage.getBoundingClientRect();
  const top = Math.max(0, Math.ceil(hud.getBoundingClientRect().bottom - bounds.top + 6));
  const bottom = Math.max(0, Math.ceil(bounds.bottom - composer.getBoundingClientRect().top + 8));
  const insets = top + ',' + bottom;
  if (stage.dataset.workspaceInsets === insets) return;
  stage.dataset.workspaceInsets = insets;
  stage.dispatchEvent(new Event('axis:workspace-layout'));
}

const sizes = new ResizeObserver(syncWorkspaceLayout);
sizes.observe(composer);
sizes.observe(composerForm);
sizes.observe(hud);
sizes.observe(workspace);
viewport?.addEventListener('resize', syncWorkspaceLayout, { passive: true });
viewport?.addEventListener('scroll', syncWorkspaceLayout, { passive: true });
document.addEventListener('focusin', syncWorkspaceLayout);
document.addEventListener('focusout', () => requestAnimationFrame(syncWorkspaceLayout));
syncWorkspaceLayout();
