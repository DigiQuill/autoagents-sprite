import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { attachmentLimits, prepareAttachments } from './attachments.mjs';
import { outputTypes, renderOutput } from './document-output.mjs';

export const maxUploadBodyBytes = attachmentLimits.count * Math.ceil(attachmentLimits.bytes / 3) * 4 + 65_536;
export const maxArtifactTextBytes = 32_768;
const maxArtifactBytes = 5 * 1024 * 1024;
const officeDocuments = new Set(['pdf', 'docx', 'xlsx']);
const legacyTextFiles = new Set(['md', 'txt', 'json']);
const artifactWrites = new Map();
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const extension = (name) => extname(name).slice(1).toLowerCase();

export function artifactType(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,61}\.[a-z0-9]{1,6}$/i.test(name)) return;
  return Object.hasOwn(outputTypes, extension(name)) ? outputTypes[extension(name)] : undefined;
}

function fileLinks(runId, kind, name) {
  const query = new URLSearchParams({ run: runId, kind, name });
  const url = '/api/studio/files?' + query;
  return { url, downloadUrl: url + '&download=1' };
}

function filePreview(preview) {
  if (!preview) return undefined;
  return {
    kind: preview.kind,
    ...(typeof preview.text === 'string' && { text: preview.text.slice(0, 5000) }),
    ...(Array.isArray(preview.columns) && { columns: preview.columns.slice(0, 10).map(value => String(value ?? '').slice(0, 85)) }),
    ...(Array.isArray(preview.rows) && { rows: preview.rows.slice(0, 16).map(row =>
      row.slice(0, 10).map(value => String(value ?? '').slice(0, 85))) }),
  };
}

function inputPreview(file) {
  if (file.mime === 'application/pdf') return { kind: 'pdf' };
  if (file.mime.startsWith('image/')) return { kind: 'image' };
  return filePreview(file.preview ?? {
    kind: extension(file.name) === 'docx' ? 'document' : 'text',
    text: file.sections.map(({ text }) => text).join('\n\n'),
  });
}

export async function storeRunInputs(workspace, id, uploads, prepared) {
  if (!prepared.length) return [];
  const directory = join(workspace, 'inputs');
  const entries = prepared.map((file) => ({
    id: file.id, name: file.name, mime: file.mime, bytes: file.bytes, sections: file.sections.length,
    preview: inputPreview(file), ...fileLinks(id, 'input', file.id),
  }));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    for (const [index, file] of prepared.entries()) {
      if (!/^[a-z0-9_-]{1,60}$/i.test(file.id)) throw new Error('Invalid internal attachment ID.');
      await writeFile(join(directory, file.id), Buffer.from(uploads[index].content, 'base64'), { mode: 0o600 });
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return entries;
}

export function readInput(workspace, file) {
  if (!/^[a-z0-9_-]{1,60}$/i.test(file.id)) throw new Error('Invalid internal attachment ID.');
  return readFile(join(workspace, 'inputs', file.id));
}

function metaPath(workspace, name) {
  return join(workspace, '.files', name + '.json');
}

export async function saveRunArtifact(workspace, name, content) {
  if (!artifactType(name) || typeof content !== 'string' || !content.trim() ||
      Buffer.byteLength(content) > maxArtifactTextBytes) {
    throw new Error('Use a supported filename and nonempty document text or spreadsheet data up to 32 KiB.');
  }
  const rendered = await renderOutput(name, content);
  if (!rendered.bytes.length || rendered.bytes.length > maxArtifactBytes) throw new Error('The generated file exceeds 5 MiB.');
  const hash = sha256(rendered.bytes);
  const meta = { sha256: hash, preview: filePreview(rendered.preview) };
  const suffix = '.' + randomUUID() + '.tmp';
  const path = resolve(workspace, name);
  const metadata = metaPath(workspace, name);
  // Agents can save the same name in parallel. Commit each artifact with its own preview metadata.
  const previous = artifactWrites.get(path);
  const current = (previous ?? Promise.resolve()).catch(() => {}).then(async () => {
    await mkdir(join(workspace, '.files'), { recursive: true, mode: 0o700 });
    try {
      await writeFile(path + suffix, rendered.bytes, { mode: 0o600 });
      await writeFile(metadata + suffix, JSON.stringify(meta), { mode: 0o600 });
      await rename(path + suffix, path);
      await rename(metadata + suffix, metadata);
    } finally {
      await Promise.all([rm(path + suffix, { force: true }), rm(metadata + suffix, { force: true })]);
    }
  });
  artifactWrites.set(path, current);
  try {
    await current;
  } finally {
    if (artifactWrites.get(path) === current) artifactWrites.delete(path);
  }
  return { name, bytes: rendered.bytes.length, sha256: hash };
}

export async function readArtifact(workspace, name) {
  if (!artifactType(name)) throw new Error('Unsupported file type.');
  const buffer = await readFile(join(workspace, name));
  if (buffer.length > maxArtifactBytes) throw new Error('File exceeds 5 MiB.');
  return buffer;
}

export async function readArtifactText(name, bytes) {
  if (!officeDocuments.has(extension(name))) return bytes.toString('utf8');
  const [document] = await prepareAttachments([{ name, content: bytes.toString('base64') }]);
  return document.sections.map(({ text }) => text).join('\n');
}

export async function listRunArtifacts(workspace, id) {
  let files;
  try {
    files = await readdir(workspace, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return Promise.all(files.filter(item => item.isFile() && artifactType(item.name)).slice(0, 12).map(async ({ name }) => {
    const bytes = await readArtifact(workspace, name);
    const mime = artifactType(name);
    const suffix = extension(name);
    const hash = sha256(bytes);
    const meta = await readFile(metaPath(workspace, name), 'utf8').then(JSON.parse).catch(() => null);
    const content = legacyTextFiles.has(suffix) ? bytes.toString('utf8').slice(0, 8000) : undefined;
    const preview = meta?.sha256 === hash ? meta.preview : undefined;
    return { name, mime, bytes: bytes.length, sha256: hash, ...fileLinks(id, 'artifact', name),
      ...(content !== undefined && { content }),
      preview: preview ?? (suffix === 'pdf' ? { kind: 'pdf' } : suffix === 'png' ? { kind: 'image' }
        : content !== undefined ? { kind: 'text', text: content.slice(0, 5000) } : undefined),
    };
  }));
}
