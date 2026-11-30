const form = document.querySelector('#composer');
const goal = document.querySelector('#composer-goal');
const submit = document.querySelector('#composer-submit');
const status = document.querySelector('#composer-status');
const filePicker = document.querySelector('#composer-files');
const attach = document.querySelector('#composer-attach');
const attachmentList = document.querySelector('#composer-attachments');
const featuredRun = document.querySelector('#composer-featured');
const watchRunKey = 'axis:watch-run';
const lastRunKey = 'axis:last-run';
const runIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const supportedFile = /\.(?:pdf|docx|xlsx|pptx|csv|tsv|txt|md|markdown|json|png|jpe?g|webp)$/i;
const maxFileBytes = 5 * 1024 * 1024;
const maxFiles = 4;
const attached = [];
let busy = false;
let dragDepth = 0;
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
  filePicker.disabled = busy;
  attach.disabled = busy;
  attach.setAttribute('aria-label', attached.length ? 'Attach files or photos, ' + attached.length + ' attached' : 'Attach files or photos');
  form.setAttribute('aria-busy', String(busy));
  for (const button of attachmentList.querySelectorAll('button')) button.disabled = busy;
}

function sizeLabel(bytes) {
  return bytes < 1024 ? bytes + ' B'
    : bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
    : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function renderAttachments() {
  attachmentList.replaceChildren();
  for (const file of attached) {
    const chip = document.createElement('li');
    chip.className = 'composer-file-chip';
    const type = document.createElement('span');
    type.className = 'composer-file-type';
    const extension = file.name.split('.').at(-1).toUpperCase();
    type.textContent = extension === 'MARKDOWN' ? 'MD' : extension;
    type.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'composer-file-name';
    name.textContent = file.name;
    name.title = file.name;
    const size = document.createElement('span');
    size.className = 'composer-file-size';
    size.textContent = sizeLabel(file.size);
    const remove = document.createElement('button');
    remove.className = 'composer-file-remove axis-icon-button';
    remove.type = 'button';
    remove.dataset.icon = 'close';
    remove.dataset.tip = 'Remove attachment';
    remove.title = 'Remove attachment';
    const glyph = document.createElement('span');
    glyph.className = 'axis-icon-fallback';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = '×';
    remove.append(glyph);
    remove.setAttribute('aria-label', 'Remove ' + file.name);
    remove.addEventListener('click', () => {
      attached.splice(attached.indexOf(file), 1);
      renderAttachments();
      showStatus(file.name + ' removed.');
      attach.focus();
    });
    chip.append(type, name, size, remove);
    attachmentList.append(chip);
  }
  attachmentList.hidden = !attached.length;
  renderSubmit();
}

function addFiles(files) {
  if (busy) return;
  const messages = new Set();
  let added = 0;
  for (const file of files) {
    if (!supportedFile.test(file.name)) {
      messages.add(file.name + ' has an unsupported format.');
    } else if (!file.size || file.size > maxFileBytes) {
      messages.add(file.name + (file.size ? ' exceeds 5 MB.' : ' is empty.'));
    } else if (attached.some((other) => other.name === file.name && other.size === file.size && other.lastModified === file.lastModified)) {
      messages.add(file.name + ' is already attached.');
    } else if (attached.length >= maxFiles) {
      messages.add('Attach up to four files per run.');
    } else {
      attached.push(file);
      added += 1;
    }
  }
  renderAttachments();
  if (messages.size) showStatus([...messages].slice(0, 3).join(' '), 'error');
  else if (added) showStatus(attached.length + (attached.length === 1 ? ' file attached.' : ' files attached.'));
}

function encodeAttachment(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const content = typeof reader.result === 'string' ? reader.result.split(',')[1] : null;
      if (content) resolve({ name: file.name, content });
      else reject(new Error('Could not read ' + file.name + '.'));
    }, { once: true });
    reader.addEventListener('error', () => reject(new Error('Could not read ' + file.name + '.')), { once: true });
    reader.addEventListener('abort', () => reject(new Error('Could not read ' + file.name + '.')), { once: true });
    reader.readAsDataURL(file);
  });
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
  if (!draft && !attached.length) {
    showStatus('Enter a task or attach a file to start a run.', 'error');
    goal.focus();
    return;
  }

  busy = true;
  renderSubmit();
  showStatus(attached.length ? 'Reading your attachments…' : 'Starting your run…');
  try {
    const attachments = await Promise.all(attached.map(encodeAttachment)).catch((error) => {
      showStatus(error.message, 'error');
      return null;
    });
    if (!attachments) return;
    if (attachments.length) showStatus('Sending your files…');
    const response = await fetch('/api/studio/compose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal: draft, ...(attachments.length ? { attachments } : {}) }),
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
    attached.length = 0;
    renderAttachments();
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

attach.addEventListener('click', () => filePicker.click());
filePicker.addEventListener('change', () => {
  addFiles(filePicker.files);
  filePicker.value = '';
});
form.addEventListener('dragenter', (event) => {
  if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  form.toggleAttribute('data-file-drop', !busy);
});
form.addEventListener('dragover', (event) => {
  if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
});
form.addEventListener('dragleave', (event) => {
  if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) form.removeAttribute('data-file-drop');
});
form.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  dragDepth = 0;
  form.removeAttribute('data-file-drop');
  addFiles(event.dataTransfer.files);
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
