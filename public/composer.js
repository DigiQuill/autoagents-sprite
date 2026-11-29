const form = document.querySelector('#composer');
const goal = document.querySelector('#composer-goal');
const access = document.querySelector('#composer-access');
const code = document.querySelector('#composer-code');
const submit = document.querySelector('#composer-submit');
const status = document.querySelector('#composer-status');
const retry = document.querySelector('#composer-retry');
const publicRun = document.querySelector('#composer-public');
const watchRunKey = 'axis:watch-run';
const lastRunKey = 'axis:last-run';
const runIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
let available = false;
let authorized = false;
let busy = false;
let visibleRun = readRun(watchRunKey);
let lastRun = readRun(lastRunKey) ?? visibleRun;

function readRun(key) {
  try {
    const id = sessionStorage.getItem(key);
    return runIdPattern.test(id ?? '') ? id : null;
  } catch {
    return null;
  }
}

function saveRun(key, id) {
  try {
    if (id) sessionStorage.setItem(key, id);
    else sessionStorage.removeItem(key);
  } catch {
    // Selection remains active in memory if the browser blocks session storage.
  }
}

function showStatus(text = '', tone = '') {
  status.textContent = text;
  status.dataset.tone = tone;
  status.hidden = !text;
}

function renderAccess() {
  access.hidden = !available || authorized;
  code.required = !access.hidden;
  submit.disabled = busy || !available;
  form.setAttribute('aria-busy', String(busy));
}

function renderScope() {
  publicRun.hidden = !lastRun;
  publicRun.textContent = visibleRun ? 'View public run' : 'Return to my run';
}

function selectRun(id) {
  visibleRun = id;
  saveRun(watchRunKey, id);
  if (id && id !== lastRun) {
    lastRun = id;
    saveRun(lastRunKey, id);
  }
  renderScope();
  window.dispatchEvent(new CustomEvent('axis:watch-run', { detail: { id } }));
}

async function checkAccess() {
  retry.hidden = true;
  showStatus('Checking Studio access…');
  try {
    const response = await fetch('/api/studio/composer', { cache: 'no-store' });
    if (!response.ok) throw new Error('Access status unavailable.');
    const data = await response.json();
    if (typeof data.available !== 'boolean' || typeof data.authorized !== 'boolean') {
      throw new Error('Invalid access status.');
    }
    available = data.available;
    authorized = data.authorized;
    showStatus(available ? '' : 'Starting a new run is unavailable right now.');
  } catch {
    available = false;
    showStatus('Could not check Studio access.', 'error');
    retry.hidden = false;
  }
  renderAccess();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || !available) return;
  const draft = goal.value.trim();
  if (!draft) {
    showStatus('Enter a task to start a run.', 'error');
    goal.focus();
    return;
  }

  const body = { goal: draft };
  if (!authorized) body.accessCode = code.value.trim();
  busy = true;
  renderAccess();
  showStatus('Starting your run…');
  try {
    const response = await fetch('/api/studio/compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !runIdPattern.test(data?.id ?? '')) {
      if (response.status === 401 || response.status === 403) {
        authorized = false;
        renderAccess();
        code.focus();
      }
      const message = typeof data?.error === 'string' ? data.error : data?.error?.message ?? data?.message;
      showStatus(typeof message === 'string' ? message : 'Could not start a run. Try again.', 'error');
      return;
    }

    authorized = true;
    code.value = '';
    selectRun(data.id);
    showStatus('Run started. Watch its agents below.', 'success');
  } catch {
    showStatus('Could not reach Studio. Check your connection and try again.', 'error');
  } finally {
    busy = false;
    renderAccess();
  }
});

for (const example of form.querySelectorAll('[data-draft]')) {
  example.addEventListener('click', () => {
    goal.value = example.dataset.draft;
    goal.focus();
    goal.setSelectionRange(goal.value.length, goal.value.length);
  });
}

goal.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing && !submit.disabled) {
    event.preventDefault();
    form.requestSubmit();
  }
});

retry.addEventListener('click', checkAccess);
publicRun.addEventListener('click', () => {
  selectRun(visibleRun ? null : lastRun);
  showStatus();
});
window.addEventListener('axis:watch-run', ({ detail }) => {
  if (detail?.id === null && visibleRun) {
    visibleRun = lastRun = null;
    saveRun(watchRunKey, null);
    saveRun(lastRunKey, null);
    showStatus('That run is unavailable. The public run is open.');
    renderScope();
  }
});
renderScope();
void checkAccess();
