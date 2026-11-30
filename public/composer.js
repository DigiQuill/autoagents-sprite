import { createStudioVoice } from './studio-voice.js';
import { studioExamples } from './studio-examples.js';

const form = document.querySelector('#composer');
const goal = document.querySelector('#composer-goal');
const submit = document.querySelector('#composer-submit');
const status = document.querySelector('#composer-status');
const filePicker = document.querySelector('#composer-files');
const attach = document.querySelector('#composer-attach');
const attachmentList = document.querySelector('#composer-attachments');
const voiceButton = document.querySelector('#composer-voice');
const voiceStatus = document.querySelector('#composer-voice-status');
const watchRunKey = 'axis:watch-run';
const pendingStatuses = new Set(['running', 'queued', 'preparing']);
const runIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const supportedFile = /\.(?:pdf|docx|xlsx|pptx|csv|tsv|txt|md|markdown|json|png|jpe?g|webp)$/i;
const maxFileBytes = 5 * 1024 * 1024;
const maxFiles = 4;
const attached = [];
let busy = false;
let dragDepth = 0;
let runInProgress = false;
let statusTimer;

function showStatus(text = '', tone = '') {
  clearTimeout(statusTimer);
  status.textContent = text;
  status.dataset.tone = tone;
  status.hidden = !text;
  if (tone === 'success') statusTimer = setTimeout(() => showStatus(), 5_000);
}

function renderSubmit() {
  submit.disabled = busy || runInProgress || (!goal.value.trim() && !attached.length);
  filePicker.disabled = busy;
  attach.disabled = busy;
  attach.setAttribute('aria-label', attached.length ? 'Attach files or photos, ' + attached.length + ' attached' : 'Attach files or photos');
  form.setAttribute('aria-busy', String(busy));
  for (const button of attachmentList.querySelectorAll('button')) button.disabled = busy;
}

function fitDraft() {
  goal.style.height = '0';
  goal.style.height = Math.min(136, goal.scrollHeight) + 'px';
  renderSubmit();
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

async function submitRun({ previousRunId, fromVoice = false } = {}) {
  if (busy || runInProgress) return;
  const original = goal.value;
  const draft = original.trim();
  if (!draft && !attached.length) {
    showStatus('Enter a task or attach a file to start a run.', 'error');
    goal.focus();
    return;
  }

  if (!fromVoice) voice?.reset();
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
      body: JSON.stringify({ goal: draft, ...(attachments.length && { attachments }),
        ...(runIdPattern.test(previousRunId ?? '') && { previousRunId }) }),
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

    runInProgress = true;
    window.dispatchEvent(new CustomEvent(watchRunKey, { detail: { id: data.id } }));
    if (goal.value === original) {
      goal.value = '';
      fitDraft();
      if (matchMedia('(pointer: coarse)').matches && document.activeElement === goal) goal.blur();
    }
    attached.length = 0;
    renderAttachments();
    if (fromVoice) showStatus();
    else showStatus('Run started.', 'success');
    return data.id;
  } catch {
    showStatus('Could not reach Studio. Check your connection and try again.', 'error');
  } finally {
    busy = false;
    renderSubmit();
  }
}

const voice = voiceButton && voiceStatus ? createStudioVoice({
  button: voiceButton,
  status: voiceStatus,
  canStart: () => busy ? 'Your request is being sent.' : runInProgress ? 'Voice is available when the current run finishes.' : '',
  sendTranscript(transcript, previousRunId) {
    const draft = [goal.value.trim(), transcript].filter(Boolean).join(' ');
    goal.value = draft.slice(0, goal.maxLength);
    fitDraft();
    return submitRun({ previousRunId, fromVoice: true });
  },
}) : null;

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitRun();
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

for (const example of document.querySelectorAll('[data-example]')) {
  example.addEventListener('click', () => {
    goal.value = studioExamples[example.dataset.example].goal;
    fitDraft();
    goal.focus();
    goal.setSelectionRange(goal.value.length, goal.value.length);
    window.dispatchEvent(new CustomEvent('axis:prompt-chosen'));
  });
}

goal.addEventListener('input', fitDraft);
goal.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.isComposing && event.keyCode !== 229 && !submit.disabled) {
    event.preventDefault();
    form.requestSubmit();
  }
});

window.addEventListener('axis:run-updated', ({ detail }) => {
  if (!detail?.id) return;
  runInProgress = pendingStatuses.has(detail.status);
  if (!runInProgress && status.dataset.tone === 'success') showStatus();
  renderSubmit();
});
window.addEventListener(watchRunKey, ({ detail }) => {
  if (detail?.id === null) {
    runInProgress = false;
    voice?.reset();
    showStatus(detail.reason === 'unavailable' ? 'That run is unavailable.' : '');
    renderSubmit();
  }
});

fitDraft();
