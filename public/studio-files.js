const previewLimit = 18_000;
const route = '/api/studio/files';
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp']);
const fileCards = new WeakMap();
let pdfModule;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function iconControl(control, icon, label, fallback) {
  control.dataset.icon = icon;
  if (fallback) {
    control.setAttribute('aria-label', label);
    control.dataset.tip = label;
    control.title = label;
    control.classList.add('axis-icon-button');
    const glyph = node('span', 'axis-icon-fallback', fallback);
    glyph.setAttribute('aria-hidden', 'true');
    control.append(glyph);
  }
  return control;
}

function privateUrl(value, kind) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, location.origin);
    const params = url.searchParams;
    if (url.origin !== location.origin || url.username || url.password || url.pathname !== route || url.hash ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(params.get('run') || '') ||
        params.get('kind') !== kind || !params.get('name')) return null;
    return url;
  } catch {
    return null;
  }
}

function sizeLabel(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '';
  return bytes < 1024 ? bytes + ' B'
    : bytes < 1024 ** 2 ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
    : (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

function downloadControl(file, source, kind) {
  const link = privateUrl(file.downloadUrl, kind) || (source && new URL(source));
  if (link) {
    link.searchParams.set('download', '1');
    const anchor = iconControl(node('a', 'studio-file-link', 'Download'), 'download');
    anchor.href = link.href;
    anchor.download = file.name;
    anchor.setAttribute('aria-label', 'Download ' + file.name);
    return anchor;
  }
  if (typeof file.content !== 'string') return null;
  const button = iconControl(node('button', 'studio-file-link', 'Download'), 'download');
  button.type = 'button';
  button.setAttribute('aria-label', 'Download ' + file.name);
  button.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([file.content], { type: 'text/plain;charset=utf-8' }));
    const anchor = node('a');
    anchor.href = url;
    anchor.download = file.name;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return button;
}

function pipeCells(line) {
  const trimmed = line.trim();
  const cells = [];
  let value = '';
  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (character === '\\' && ['\\', '|'].includes(trimmed[index + 1])) {
      value += trimmed[++index];
    } else if (character === '|') {
      cells.push(value.trim());
      value = '';
    } else {
      value += character;
    }
  }
  if (!cells.length) return null;
  cells.push(value.trim());
  if (trimmed.startsWith('|')) cells.shift();
  if (trimmed.endsWith('|') && cells.at(-1) === '') cells.pop();
  return cells.length ? cells : null;
}

export function documentPreview(text, name, { className = 'studio-file-document', formatInline = false, limit = previewLimit } = {}) {
  const paper = node('article', className);
  const lines = text.slice(0, limit).split(/\r?\n/);
  let paragraph = [], list, fence, code;
  const textNode = (tag, value) => {
    if (!formatInline) return node(tag, '', value);
    const body = node(tag);
    const parts = value.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
    for (const [index, part] of parts.entries()) {
      if (index % 2 === 0) body.append(part);
      else if (part.startsWith('**')) body.append(node('strong', '', part.slice(2, -2)));
      else body.append(node('code', '', part.slice(1, -1)));
    }
    return body;
  };
  const flush = () => {
    if (paragraph.length) paper.append(textNode('p', paragraph.join('\n')));
    paragraph = [];
  };
  const flushCode = () => {
    const block = node('pre');
    block.append(node('code', '', code.join('\n')));
    paper.append(block);
    code = null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/);
    if (fence || marker) {
      const closes = fence && marker?.[1][0] === fence[0] && marker[1].length >= fence.length && !line.slice(marker[0].length).trim();
      if (!formatInline) paragraph.push(line);
      else if (!fence) { flush(); code = []; }
      else if (closes) flushCode();
      else code.push(line);
      fence = closes ? null : fence ?? marker[1];
      list = undefined;
      continue;
    }
    const columns = pipeCells(line);
    const divider = columns && pipeCells(lines[index + 1] ?? '');
    if (divider && divider.length === columns.length && divider.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      flush();
      list = undefined;
      const alignment = divider.map((cell) => cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'left');
      const rows = [];
      index += 1;
      while (index + 1 < lines.length) {
        const values = pipeCells(lines[index + 1]);
        if (!values) break;
        rows.push(values.slice(0, columns.length));
        index += 1;
      }
      paper.append(tablePreview({ columns, rows, alignment }, name));
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})\s+(.+)$/);
    const item = line.match(/^\s*([-*+]|\d+[.)])\s+(.+)$/);
    if (heading || !line.trim()) {
      flush();
      list = undefined;
      if (heading) paper.append(textNode(heading[1].length === 1 ? 'h3' : 'h4', heading[2]));
    } else if (item) {
      flush();
      const tag = /^\d/.test(item[1]) ? 'ol' : 'ul';
      if (list?.localName !== tag) {
        list = node(tag);
        paper.append(list);
      }
      list.append(textNode('li', item[2]));
    } else {
      list = undefined;
      paragraph.push(line);
    }
  }
  flush();
  if (code) flushCode();
  return paper;
}

function cellText(value) {
  return ['number', 'string', 'boolean'].includes(typeof value) ? String(value).slice(0, 500) : '';
}

function tablePreview(preview, name) {
  const allRows = preview.rows.filter(Array.isArray);
  const rows = allRows.slice(0, 35);
  const columns = Array.isArray(preview.columns) ? preview.columns : [];
  const alignment = preview.alignment || [];
  const columnCount = Math.min(18, Math.max(columns.length, ...rows.map((row) => row.length)));
  if (!columnCount) return null;
  const wrap = node('div', 'studio-file-table');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', name + ' table preview');
  const table = node('table');
  const thead = node('thead');
  const header = node('tr');
  for (let index = 0; index < columnCount; index += 1) {
    const th = node('th', '', alignment.length ? cellText(columns[index]) : cellText(columns[index]) || String.fromCharCode(65 + index));
    th.scope = 'col';
    if (alignment[index]) th.dataset.align = alignment[index];
    header.append(th);
  }
  thead.append(header);
  const tbody = node('tbody');
  for (const values of rows) {
    const row = node('tr');
    for (let index = 0; index < columnCount; index += 1) {
      const td = node('td', '', cellText(values[index]));
      if (alignment[index]) td.dataset.align = alignment[index];
      row.append(td);
    }
    tbody.append(row);
  }
  table.append(thead, tbody);
  wrap.append(table);
  if (allRows.length !== rows.length || columns.length > columnCount || rows.some((row) => row.length > columnCount)) {
    const result = document.createDocumentFragment();
    result.append(wrap, node('p', 'studio-file-note', 'Download the file to see the full table.'));
    return result;
  }
  return wrap;
}

function imagePreview(source, name) {
  const wrap = node('div');
  const image = node('img', 'studio-file-image');
  image.alt = 'Preview of ' + name;
  image.loading = 'lazy';
  image.decoding = 'async';
  wrap.append(image);
  image.addEventListener('error', () => {
    wrap.replaceChildren(node('p', 'studio-file-note', 'Image preview unavailable. Download the file to open it.'));
  }, { once: true });
  image.src = source.href;
  return wrap;
}

function pdfPreview(card, url, name) {
  const wrap = node('section', 'studio-pdf-preview');
  wrap.setAttribute('aria-label', name + ' PDF preview');
  const controls = node('div', 'studio-pdf-actions axis-island');
  const back = iconControl(node('button', 'studio-pdf-control'), 'previous', 'Previous page', '‹');
  const pageText = node('output', '', 'Loading PDF…');
  const next = iconControl(node('button', 'studio-pdf-control'), 'next', 'Next page', '›');
  back.type = next.type = 'button';
  back.setAttribute('aria-label', 'Previous page of ' + name);
  next.setAttribute('aria-label', 'Next page of ' + name);
  back.disabled = next.disabled = true;
  const sheet = node('div', 'studio-pdf-page');
  sheet.tabIndex = 0;
  const error = node('p', 'studio-file-note');
  error.hidden = true;
  controls.append(back, pageText, next);
  wrap.append(controls, sheet, error);
  let active;

  async function draw(session) {
    const target = session.page;
    const revision = ++session.revision;
    session.renderTask?.cancel();
    back.disabled = target === 1;
    next.disabled = target === session.pdf.numPages;
    pageText.textContent = 'Page ' + target + ' of ' + session.pdf.numPages;
    try {
      const page = await session.pdf.getPage(target);
      if (active !== session || session.revision !== revision) return;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 880 / size.width, 1650 / size.height) });
      const canvas = node('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', name + ', page ' + target);
      session.renderTask = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
      await session.renderTask.promise;
      if (active !== session || session.revision !== revision) return;
      sheet.replaceChildren(canvas);
      sheet.scrollTop = 0;
    } catch {
      if (active === session && session.revision === revision) failed();
    }
  }

  function failed() {
    pageText.textContent = 'Preview unavailable';
    back.disabled = next.disabled = true;
    error.textContent = 'Download this PDF to view it in a dedicated reader.';
    error.hidden = false;
  }

  function stop() {
    if (!active) return;
    const session = active;
    active = null;
    session.removal.disconnect();
    session.renderTask?.cancel();
    session.loading?.destroy().catch(() => {});
    sheet.replaceChildren();
  }

  async function open() {
    if (!card.isConnected || !card.open || active) return;
    const session = { page: 1, revision: 0 };
    active = session;
    session.removal = new MutationObserver(() => {
      if (!card.isConnected) stop();
    });
    session.removal.observe(card.closest('.inspector-content') || card.parentElement, { childList: true, subtree: true });
    error.hidden = true;
    pageText.textContent = 'Loading PDF…';
    back.disabled = next.disabled = true;
    try {
      pdfModule ??= import('/vendor/pdf.mjs');
      const pdfjs = await pdfModule;
      if (active !== session) return;
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
      session.loading = pdfjs.getDocument({
        url: url.href, isEvalSupported: false, enableXfa: false, maxImageSize: 16_000_000,
        standardFontDataUrl: '/vendor/pdf-fonts/', cMapUrl: '/vendor/pdf-cmaps/',
        cMapPacked: true, wasmUrl: '/vendor/pdf-wasm/', useWasm: false,
      });
      session.pdf = await session.loading.promise;
      if (active === session) await draw(session);
    } catch {
      if (active === session) failed();
    }
  }

  back.addEventListener('click', () => {
    if (!active?.pdf || active.page === 1) return;
    active.page -= 1;
    void draw(active);
  });
  next.addEventListener('click', () => {
    if (!active?.pdf || active.page >= active.pdf.numPages) return;
    active.page += 1;
    void draw(active);
  });
  card.addEventListener('toggle', () => {
    if (card.open) void open();
    else stop();
  });
  if (card.localName === 'dialog') card.addEventListener('close', stop);
  queueMicrotask(() => void open());
  return wrap;
}

function expandControl(card, file, source, kind, makePreview) {
  const button = iconControl(node('button', 'studio-file-link'), 'expand', 'Expand preview', '⛶');
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => {
    const dialog = node('dialog', 'studio-file studio-preview-dialog');
    dialog.setAttribute('aria-label', 'Preview of ' + file.name);
    if (card.closest('.artifact-panel')) dialog.dataset.review = '';
    const bar = node('div', 'studio-preview-toolbar');
    const title = node('h2', 'studio-preview-title', file.name);
    const controls = node('div', 'studio-file-actions axis-island');
    const download = downloadControl(file, source, kind);
    if (download) controls.append(download);
    const close = iconControl(node('button', 'studio-file-link'), 'close', 'Close preview', '×');
    close.type = 'button';
    close.autofocus = true;
    close.addEventListener('click', () => dialog.close());
    controls.append(close);
    bar.append(title, controls);
    const body = node('div', 'studio-preview-content');
    body.append(makePreview(dialog));
    dialog.append(bar, body);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (button.isConnected) button.focus({ preventScroll: true });
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
  return button;
}

export function renderStudioFiles(container, files, { kind = 'artifact', previous } = {}) {
  if (!Array.isArray(files)) return;
  const reusable = new Map();
  for (const card of previous?.children ?? []) {
    const record = fileCards.get(card);
    if (record?.kind === kind) reusable.set(record.key, card);
  }
  let first = !reusable.size;
  for (const file of files.slice(0, 32)) {
    if (typeof file?.name !== 'string' || !file.name.trim()) continue;
    const key = JSON.stringify([file.name, file.url, file.downloadUrl, file.mime, file.bytes, file.sha256, file.preview, file.content]);
    const existing = reusable.get(key);
    if (existing) {
      // A live snapshot may add files while the user is reading an existing preview.
      container.append(existing);
      reusable.delete(key);
      continue;
    }
    const extension = file.name.split('.').at(-1).toLowerCase();
    const source = privateUrl(file.url, kind);
    const mime = typeof file.mime === 'string' ? file.mime.split(';', 1)[0].toLowerCase() : '';
    const preview = file.preview || {};
    const text = typeof preview.text === 'string' ? preview.text : typeof file.content === 'string' ? file.content : '';
    const card = node('details', 'studio-file');
    const summary = node('summary');
    const badge = node('span', 'studio-file-type', extension === 'markdown' ? 'MD'
      : /^[a-z\d]{1,5}$/.test(extension) ? extension.toUpperCase() : 'FILE');
    const identity = node('span', 'studio-file-identity');
    const name = node('span', 'studio-file-name', file.name);
    name.title = file.name;
    identity.append(name);
    const size = sizeLabel(file.bytes);
    if (size) identity.append(node('span', 'studio-file-meta', size));
    summary.append(badge, identity);
    const body = node('div', 'studio-file-body');
    const makePreview = (host) => {
      if (source && extension === 'pdf' && (!mime || mime === 'application/pdf')) return pdfPreview(host, source, file.name);
      if (source && imageExtensions.has(extension) && (!mime || /^image\/(?:png|jpeg|webp)$/.test(mime))) return imagePreview(source, file.name);
      const table = Array.isArray(preview.rows) ? tablePreview(preview, file.name) : null;
      if (table || !text) return table;
      return preview.kind === 'document' || ['md', 'markdown', 'docx', 'pptx'].includes(extension)
        ? documentPreview(text, file.name) : node('pre', 'studio-file-text', text.slice(0, previewLimit));
    };
    const content = makePreview(card);
    const download = downloadControl(file, source, kind);
    if (download || content) {
      const actions = node('div', 'studio-file-actions');
      if (content) actions.append(expandControl(card, file, source, kind, makePreview));
      if (download) actions.append(download);
      body.append(actions);
    }
    body.append(content || node('p', 'studio-file-note', download ? 'Download to view this file.' : 'Preview unavailable.'));
    card.append(summary, body);
    card.open = first;
    first = false;
    fileCards.set(card, { key, kind });
    container.append(card);
  }
}
