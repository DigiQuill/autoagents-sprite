const form = document.querySelector('#composer');
const goal = document.querySelector('#composer-goal');
const submit = document.querySelector('#composer-submit');
const status = document.querySelector('#composer-status');
const featuredRun = document.querySelector('#composer-featured');
const watchRunKey = 'axis:watch-run';
const lastRunKey = 'axis:last-run';
const runIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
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

function renderSubmit() {
  submit.disabled = busy;
  form.setAttribute('aria-busy', String(busy));
}

function renderScope() {
  featuredRun.hidden = !lastRun;
  featuredRun.textContent = visibleRun ? 'View featured run' : 'Return to my run';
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

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  const draft = goal.value.trim();
  if (!draft) {
    showStatus('Enter a task to start a run.', 'error');
    goal.focus();
    return;
  }

  busy = true;
  renderSubmit();
  showStatus('Starting your run…');
  try {
    const response = await fetch('/api/studio/compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: draft }),
    });
    if (response.status === 401) {
      window.location.assign('/unlock?next=%2Fstudio');
      return;
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !runIdPattern.test(data?.id ?? '')) {
      const message = typeof data?.error === 'string' ? data.error : data?.error?.message ?? data?.message;
      showStatus(typeof message === 'string' ? message : 'Could not start a run. Try again.', 'error');
      return;
    }

    selectRun(data.id);
    showStatus('Run started. Follow its agents in Agent space.', 'success');
    if (matchMedia('(max-width: 760px)').matches) {
      document.querySelector('.graph')?.scrollIntoView({
        block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
  } catch {
    showStatus('Could not reach Studio. Check your connection and try again.', 'error');
  } finally {
    busy = false;
    renderSubmit();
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

featuredRun.addEventListener('click', () => {
  selectRun(visibleRun ? null : lastRun);
  showStatus();
});
window.addEventListener('axis:watch-run', ({ detail }) => {
  if (detail?.id === null && visibleRun) {
    visibleRun = lastRun = null;
    saveRun(watchRunKey, null);
    saveRun(lastRunKey, null);
    showStatus('That run is unavailable. The featured run is open.');
    renderScope();
  }
});
renderScope();
renderSubmit();
