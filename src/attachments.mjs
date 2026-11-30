import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';
import { parse } from 'csv-parse/sync';
import { SaxesParser } from 'saxes';
import sharp from 'sharp';
import yauzl from 'yauzl';

export const attachmentLimits = { count: 4, bytes: 5 * 1024 * 1024 };

const sectionSize = 2800;
const textLimit = 180_000;
const tableRowsLimit = 5_000;
const tableColumnsLimit = 128;
const tableCellsLimit = 100_000;
const pageLimit = 100;
const scannedPageLimit = 10;
const maxPixels = 24_000_000;
const maxOfficeEntry = 8 * 1024 * 1024;
const maxOfficeText = 24 * 1024 * 1024;
const formats = {
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown',
  csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  html: 'text/html', htm: 'text/html',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
};
const supported = 'PDF, DOCX, XLSX, PPTX, CSV, TSV, TXT, Markdown, JSON, HTML, PNG, JPEG, and WebP';

class AttachmentError extends Error {}

function invalid(message) {
  throw new AttachmentError(message);
}

function decode(name, content) {
  if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
      /[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/.test(name)) {
    invalid('Use a file name of up to 120 characters without a folder path.');
  }
  const extension = name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
  if (!extension || !Object.hasOwn(formats, extension)) invalid(name + ': supported formats are ' + supported + '.');
  if (typeof content !== 'string' || !content.length) invalid(name + ': the file is empty or its upload is incomplete.');
  if (content.length > Math.ceil(attachmentLimits.bytes / 3) * 4) invalid(name + ': the file is larger than 5 MB.');
  if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) {
    invalid(name + ': the upload data is invalid. Attach the file again.');
  }
  const buffer = Buffer.from(content, 'base64');
  if (buffer.length > attachmentLimits.bytes) invalid(name + ': the file is larger than 5 MB.');
  if (!buffer.length || buffer.toString('base64') !== content) {
    invalid(name + ': the upload data is invalid. Attach the file again.');
  }
  return { extension, buffer };
}

function utf8(buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    invalid('Save this document as UTF-8 and attach it again.');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) invalid('This file does not contain readable text.');
  return text;
}

function chunks(label, text) {
  let rest = text;
  const sections = [];
  while (rest) {
    let stop = Math.min(rest.length, sectionSize);
    if (stop < rest.length) {
      const line = rest.lastIndexOf('\n', stop);
      if (line > sectionSize * .55 && line < stop) stop = line + 1;
      if (/[\ud800-\udbff]/u.test(rest[stop - 1])) stop--;
    }
    sections.push({ label, text: rest.slice(0, stop) });
    rest = rest.slice(stop);
  }
  return sections.length === 1 ? sections : sections.map((part, index) => ({
    ...part, label: label + ' · section ' + (index + 1),
  }));
}

function checkTextLimit(total) {
  if (total > textLimit) invalid('This file has more text than one run can inspect. Split it into smaller documents.');
}

async function imageInput(buffer, mediaType) {
  const matchesSignature = {
    'image/jpeg': () => buffer.subarray(0, 3).toString('hex') === 'ffd8ff',
    'image/png': () => buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
    'image/webp': () => buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP',
  };
  if (!matchesSignature[mediaType]()) invalid('The image contents do not match the file extension.');
  const types = { 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp' };
  const image = sharp(buffer, { limitInputPixels: maxPixels, failOn: 'error' });
  const meta = await image.metadata();
  if (meta.format !== types[mediaType]) invalid('The image contents do not match the file extension.');
  if (meta.pages > 1) invalid('Animated images are unsupported. Export a single frame as a PNG, JPEG, or WebP.');
  return (await image.rotate().resize({
    width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true,
  }).flatten({ background: '#ffffff' }).jpeg({ quality: 85 }).toBuffer()).toString('base64');
}

async function loadPdf(buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfModule = import.meta.resolve('pdfjs-dist/package.json');
  return getDocument({
    data: Uint8Array.from(buffer), verbosity: 0, stopAtErrors: true,
    isEvalSupported: false, useWorkerFetch: false, disableFontFace: true, useSystemFonts: true,
    maxImageSize: maxPixels, standardFontDataUrl: fileURLToPath(new URL('./standard_fonts/', pdfModule)),
    cMapUrl: fileURLToPath(new URL('./cmaps/', pdfModule)), cMapPacked: true,
    wasmUrl: fileURLToPath(new URL('./wasm/', pdfModule)),
  });
}

async function rasterPdfPage(page) {
  const native = page.getViewport({ scale: 1 });
  if (!(native.width > 0 && native.height > 0) || !Number.isFinite(native.width + native.height)) {
    invalid('One PDF page has invalid dimensions. Print or export a new copy.');
  }
  const viewport = page.getViewport({ scale: 1200 / Math.max(native.width, native.height) });
  const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, background: '#fff' }).promise;
  return canvas.toBuffer('image/jpeg', 85).toString('base64');
}

async function pdfInput(buffer) {
  if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) invalid('This file does not contain a valid PDF header.');
  const task = await loadPdf(buffer);
  try {
    const pdf = await task.promise;
    if (pdf.numPages > pageLimit) invalid('This PDF has more than ' + pageLimit + ' pages. Select the relevant pages and upload a shorter PDF.');
    const sections = [];
    let scanned = 0;
    let totalText = 0;
    for (let index = 1; index <= pdf.numPages; index++) {
      const page = await pdf.getPage(index);
      const data = await page.getTextContent();
      const text = data.items.map(item => item.str ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      const label = 'Page ' + index;
      totalText += text.length;
      checkTextLimit(totalText);
      if (text.length >= 24) {
        sections.push(...chunks(label, text).map(section => ({ ...section, page: index })));
      } else {
        if (++scanned > scannedPageLimit) {
          invalid('This PDF has more than ' + scannedPageLimit + ' scanned pages. Split it into smaller PDFs or add a searchable text layer.');
        }
        sections.push({ label, text, page: index, image: await rasterPdfPage(page) });
      }
      page.cleanup();
    }
    if (!sections.length) invalid('There are no readable pages in this PDF.');
    const pageCount = pdf.numPages;
    return {
      sections,
      async renderPage(pageNumber) {
        if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) {
          invalid('Choose a PDF page between 1 and ' + pageCount + '.');
        }
        const existing = sections.find(section => section.page === pageNumber && section.image);
        if (existing) return existing.image;
        const rendering = await loadPdf(buffer);
        try {
          const document = await rendering.promise;
          return await rasterPdfPage(await document.getPage(pageNumber));
        } finally {
          await rendering.destroy();
        }
      },
    };
  } catch (error) {
    if (error?.name === 'PasswordException') invalid('Remove the PDF password or export an unlocked copy before attaching it.');
    throw error;
  } finally {
    await task.destroy();
  }
}

function officePart(extension, name) {
  switch (extension) {
    case 'docx': return /^word\/(?:document|footnotes|endnotes|header\d+|footer\d+)\.xml$/.test(name);
    case 'xlsx': return /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[\w.-]+\.xml)$/.test(name);
    case 'pptx': return /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[\w.-]+\.xml)$/.test(name);
  }
}

async function readOffice(buffer, extension) {
  const parts = new Map();
  if (buffer.subarray(0, 4).toString('hex') !== '504b0304') invalid('This file does not contain a valid Office document.');
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, strictFileNames: true }, (problem, archive) => {
      if (problem) return reject(problem);
      function fail(error) {
        archive.close();
        reject(error);
      }
      archive.on('error', fail);
      archive.on('end', () => resolve(parts));
      if (archive.entryCount > 1200) return fail(new AttachmentError('This Office document contains too many parts. Save a smaller copy.'));
      let expanded = 0;
      archive.on('entry', async entry => {
        if (!officePart(extension, entry.fileName)) {
          archive.readEntry();
          return;
        }
        try {
          expanded += entry.uncompressedSize;
          if (!Number.isSafeInteger(expanded) || entry.uncompressedSize > maxOfficeEntry || expanded > maxOfficeText) {
            invalid('This Office document expands beyond the safe size limit. Export a smaller copy.');
          }
          if (parts.has(entry.fileName)) invalid('This Office document contains duplicate parts. Save a new copy.');
          if (entry.isEncrypted()) invalid('Remove the document password or export an unlocked copy.');
          const stream = await new Promise((read, abort) => {
            archive.openReadStream(entry, (error, result) => error ? abort(error) : read(result));
          });
          const chunks = [];
          let length = 0;
          for await (const bytes of stream) {
            length += bytes.length;
            if (length > entry.uncompressedSize || length > maxOfficeEntry) invalid('This Office document has invalid part sizes.');
            chunks.push(bytes);
          }
          parts.set(entry.fileName, utf8(Buffer.concat(chunks, length)));
          archive.readEntry();
        } catch (error) {
          fail(error);
        }
      });
      archive.readEntry();
    });
  });
}

const tagName = tag => tag.name.split(':').at(-1);

function xml(source, handlers) {
  const parser = new SaxesParser();
  parser.on('doctype', () => invalid('The Office document uses unsupported XML entities.'));
  parser.on('opentag', tag => handlers.open?.(tagName(tag), tag.attributes));
  parser.on('text', value => handlers.text?.(value));
  parser.on('cdata', value => handlers.text?.(value));
  parser.on('closetag', tag => handlers.close?.(tagName(tag)));
  parser.write(source).close();
}

function documentText(source) {
  const paragraphs = [];
  let paragraph = '';
  let inText = false;
  xml(source, {
    open(name) {
      if (name === 't') inText = true;
      if (name === 'tab') paragraph += '\t';
      if (name === 'br') paragraph += '\n';
    },
    text(value) {
      if (inText) paragraph += value;
    },
    close(name) {
      if (name === 't') inText = false;
      if (name === 'p') {
        if (paragraph.trim()) paragraphs.push(paragraph);
        paragraph = '';
      }
    },
  });
  if (paragraph.trim()) paragraphs.push(paragraph);
  return paragraphs.join('\n');
}

function collectSharedStrings(source = '') {
  if (!source) return [];
  const strings = [];
  let value = '';
  let inText = false;
  let phonetic = false;
  xml(source, {
    open(name) {
      if (name === 'si') value = '';
      if (name === 't') inText = true;
      if (name === 'rPh') phonetic = true;
    },
    text(text) {
      if (inText && !phonetic) value += text;
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 't') inText = false;
      if (name === 'si') strings.push(value);
    },
  });
  return strings;
}

function sheetText(source, strings, budget, dates) {
  const rows = [];
  const preview = [];
  let tableRows = [];
  let tableCells = [];
  let tableCellCount = 0;
  let cells = [];
  let previewCells = [];
  let cell;
  let property;
  let row = '';
  xml(source, {
    open(name, attributes) {
      if (name === 'row') row = attributes.r || String(rows.length + 1);
      if (name === 'c') cell = { name: attributes.r, type: attributes.t, style: Number(attributes.s), t: '', v: '', f: '' };
      if (cell && ['t', 'v', 'f'].includes(name)) property = name;
    },
    text(value) {
      if (cell && property) cell[property] += value;
    },
    close(name) {
      if (name === property) property = undefined;
      if (name === 'c' && cell) {
        const { type, t, v, f, style } = cell;
        const value = type === 's' ? strings[Number(v)] ?? '' : type === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : t || v;
        if (value || f) {
          const data = (!type || type === 'n') && value && dates.styles.has(style) ? excelDate(value, dates.date1904) : value;
          const displayed = (cell.name ? cell.name + '=' : '') + data + (f ? ' [formula: =' + f + ']' : '');
          budget.total += displayed.length + 4;
          checkTextLimit(budget.total);
          cells.push(displayed);
          if (tableRows) {
            const column = /^[A-Z]{1,3}(?=\d+$)/i.exec(cell.name || '')?.[0];
            const index = column ? [...column.toUpperCase()].reduce((result, letter) =>
              result * 26 + letter.charCodeAt(0) - 64, 0) - 1 : tableCells.length;
            if (index >= tableColumnsLimit) tableRows = null;
            else tableCells[index] = data || '=' + f;
          }
          if (preview.length < 9) {
            const column = /^[A-Z]+/.exec(cell.name || '')?.[0];
            const index = column ? [...column].reduce((result, letter) => result * 26 + letter.charCodeAt(0) - 64, 0) - 1
              : previewCells.length;
            if (index < 10) previewCells[index] = (data || '=' + f).slice(0, 180);
          }
        }
        cell = undefined;
      }
      if (name === 'row') {
        if (cells.length) {
          rows.push('Row ' + row + ': ' + cells.join(' | '));
          if (preview.length < 9) preview.push(Array.from(previewCells, value => value ?? ''));
          if (tableRows) {
            tableCellCount += tableCells.length;
            if (tableRows.length >= tableRowsLimit || budget.tableCells + tableCellCount > tableCellsLimit) tableRows = null;
            else tableRows.push(tableCells);
          }
        }
        cells = [];
        previewCells = [];
        tableCells = [];
      }
    },
  });
  if (tableRows) budget.tableCells += tableCellCount;
  return { text: rows.join('\n'), preview, tableRows };
}

function excelDate(raw, date1904) {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2_958_466) return raw;
  // Excel preserves a fictional leap day for compatibility with its original date system.
  if (!date1904 && serial >= 60 && serial < 61) return '1900-02-29 [Excel serial ' + raw + ']';
  const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31);
  const elapsed = !date1904 && serial >= 61 ? serial - 1 : serial;
  const text = new Date(base + Math.round(elapsed * 86_400_000)).toISOString();
  return Number.isInteger(serial) ? text.slice(0, 10) : text.slice(0, 19);
}

function excelDateStyles(parts) {
  const styles = new Set();
  const formats = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const stylesheet = parts.get('xl/styles.xml');
  if (!stylesheet) return styles;
  let inCellStyles = false;
  let index = 0;
  xml(stylesheet, {
    open(name, attributes) {
      if (name === 'numFmt' && attributes.formatCode) {
        const pattern = attributes.formatCode.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
        if (/[yd]/i.test(pattern)) formats.add(Number(attributes.numFmtId));
      }
      if (name === 'cellXfs') inCellStyles = true;
      if (inCellStyles && name === 'xf') {
        if (formats.has(Number(attributes.numFmtId))) styles.add(index);
        index++;
      }
    },
    close(name) {
      if (name === 'cellXfs') inCellStyles = false;
    },
  });
  return styles;
}

function sheetLocations(parts) {
  const workbook = parts.get('xl/workbook.xml');
  const references = parts.get('xl/_rels/workbook.xml.rels');
  if (!workbook || !references) invalid('This Excel file does not contain a readable workbook.');
  const locations = new Map();
  xml(references, { open(name, attributes) {
    if (name !== 'Relationship' || !attributes.Target || attributes.TargetMode === 'External') return;
    const path = attributes.Target.startsWith('/') ? attributes.Target.slice(1) : posix.normalize('xl/' + attributes.Target);
    if (/^xl\/worksheets\/[\w.-]+\.xml$/.test(path)) locations.set(attributes.Id, path);
  } });
  const sheets = [];
  let date1904 = false;
  xml(workbook, { open(name, attributes) {
    if (name === 'workbookPr') date1904 = attributes.date1904 === '1' || attributes.date1904 === 'true';
    if (name !== 'sheet') return;
    const id = Object.entries(attributes).find(([key]) => key.endsWith(':id'))?.[1];
    if (locations.has(id)) sheets.push({ name: attributes.name || 'Sheet ' + (sheets.length + 1), path: locations.get(id) });
  } });
  if (!sheets.length) invalid('There are no readable worksheets in this workbook.');
  return { sheets, date1904 };
}

function presentationSlides(parts) {
  const presentation = parts.get('ppt/presentation.xml');
  const references = parts.get('ppt/_rels/presentation.xml.rels');
  if (!presentation || !references) invalid('This PowerPoint file does not contain a readable presentation.');
  const locations = new Map();
  xml(references, { open(name, attributes) {
    if (name !== 'Relationship' || !attributes.Type?.endsWith('/slide') ||
        !attributes.Target || attributes.TargetMode === 'External') return;
    const path = attributes.Target.startsWith('/') ? attributes.Target.slice(1) : posix.normalize('ppt/' + attributes.Target);
    if (/^ppt\/slides\/[\w.-]+\.xml$/.test(path)) locations.set(attributes.Id, path);
  } });
  const slides = [];
  const elements = [];
  xml(presentation, {
    open(name, attributes) {
      elements.push(name);
      // PowerPoint sections include nested slide IDs that reference the main list by number.
      if (elements.length !== 3 || elements[0] !== 'presentation' || elements[1] !== 'sldIdLst' || name !== 'sldId') return;
      const id = Object.entries(attributes).find(([key]) => key.endsWith(':id'))?.[1];
      const source = parts.get(locations.get(id));
      if (!source) invalid('Slide ' + (slides.length + 1) + ' is missing. Save a new copy of the presentation.');
      slides.push({ label: 'Slide ' + (slides.length + 1), source });
    },
    close() { elements.pop(); },
  });
  if (!slides.length) invalid('There are no readable slides in this presentation.');
  return slides;
}

function wordSections(parts) {
  if (!parts.has('word/document.xml')) invalid('This Word file does not contain a readable document.');
  return [...parts].sort(([left], [right]) => {
    if (left === 'word/document.xml') return -1;
    if (right === 'word/document.xml') return 1;
    return left.localeCompare(right, 'en', { numeric: true });
  }).map(([path, source]) => {
    const number = /(\d+)\.xml$/.exec(path)?.[1];
    const kind = /\/(header|footer|footnotes|endnotes)/.exec(path)?.[1];
    const label = kind ? kind.charAt(0).toUpperCase() + kind.slice(1) + (number ? ' ' + number : '') : 'Document';
    return { label, source };
  });
}

async function officeInput(buffer, extension) {
  const parts = await readOffice(buffer, extension);
  const sections = [];
  const tables = [];
  const budget = { total: 0, tableCells: 0 };
  let preview;
  if (extension === 'xlsx') {
    const strings = collectSharedStrings(parts.get('xl/sharedStrings.xml'));
    const { sheets, date1904 } = sheetLocations(parts);
    const dates = { styles: excelDateStyles(parts), date1904 };
    for (const { name, path } of sheets) {
      const source = parts.get(path);
      if (!source) invalid('The worksheet “' + name + '” is missing. Save a new copy of the workbook.');
      const sheet = sheetText(source, strings, budget, dates);
      const label = 'Sheet: ' + name;
      sections.push(...chunks(label, sheet.text || 'This worksheet is empty.'));
      tables.push({ name, rows: sheet.tableRows });
      if (!preview && sheet.preview.length) preview = { kind: 'table', title: name, rows: sheet.preview };
    }
  } else {
    const ordered = extension === 'pptx' ? presentationSlides(parts) : wordSections(parts);
    for (const { label, source } of ordered) {
      const text = documentText(source);
      budget.total += text.length;
      checkTextLimit(budget.total);
      if (text) sections.push(...chunks(label, text));
    }
    if (!sections.length) invalid('This document contains no readable text.');
    preview = { kind: 'text', text: sections.map(section => section.text).join('\n\n').slice(0, 3200) };
  }
  return { sections, ...(preview ? { preview } : {}), ...(tables.length && { tables }) };
}

function textInput(buffer, extension) {
  let text = utf8(buffer);
  checkTextLimit(text.length);
  if (extension === 'json') {
    try {
      JSON.parse(text);
    } catch {
      invalid('This file is not valid JSON.');
    }
  }
  let preview;
  let tableRows;
  if (extension === 'csv' || extension === 'tsv') {
    let rows;
    try {
      rows = parse(text, { delimiter: extension === 'csv' ? ',' : '\t',
        relax_column_count: true, skip_empty_lines: true, max_record_size: textLimit });
    } catch {
      invalid('This table has an invalid field. Export a new CSV or TSV.');
    }
    preview = { kind: 'table', title: 'Table', rows: rows.slice(0, 9).map(row => row.slice(0, 10).map(value => value.slice(0, 180))) };
    const withinLimits = rows.length <= tableRowsLimit && rows.every(row => row.length <= tableColumnsLimit) &&
      rows.reduce((count, row) => count + row.length, 0) <= tableCellsLimit;
    tableRows = withinLimits ? rows : null;
    text = rows.map((row, index) => 'Row ' + (index + 1) + ': ' +
      row.map(value => JSON.stringify(value)).join(' | ')).join('\n');
    checkTextLimit(text.length);
  }
  if (!text.trim()) invalid('This file contains no readable text.');
  return { sections: chunks(preview ? 'Table' : 'Content', text),
    ...(preview && { preview, tables: [{ name: preview.title, rows: tableRows }] }) };
}

export async function prepareAttachments(inputs = []) {
  if (!Array.isArray(inputs) || inputs.length > attachmentLimits.count) invalid('Attach up to four files per run.');
  const files = [];
  for (const [index, input] of inputs.entries()) {
    const { name, content } = input ?? {};
    const { extension, buffer } = decode(name, content);
    const mime = formats[extension];
    const file = { id: 'file-' + (index + 1), name, mime, bytes: buffer.length };
    try {
      if (extension === 'pdf') Object.assign(file, await pdfInput(buffer));
      else if (['docx', 'xlsx', 'pptx'].includes(extension)) Object.assign(file, await officeInput(buffer, extension));
      else if (mime.startsWith('image/')) {
        file.image = await imageInput(buffer, mime);
        file.sections = [{ label: 'Image', text: '' }];
      } else Object.assign(file, textInput(buffer, extension));
    } catch (error) {
      const hint = error instanceof AttachmentError ? error.message
        : 'This ' + extension.toUpperCase() + ' file could not be read. Check that it opens and try a new export.';
      throw new AttachmentError(name + ': ' + hint);
    }
    files.push(file);
  }
  return files;
}
