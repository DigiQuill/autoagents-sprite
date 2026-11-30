import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { parse } from 'csv-parse/sync';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

export const outputTypes = Object.freeze({
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  html: 'text/html; charset=utf-8',
});

const require = createRequire(import.meta.url);
const maxSourceBytes = 32_768;
const maxPreviewText = 12_000;
const maxPreviewRows = 30;
const maxPreviewColumns = 16;
const ink = '#24314d';
const accent = '#1f356d';
const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

function cleanDocumentText(content) {
  return content.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/\r\n?/g, '\n');
}

function plainInline(text) {
  return text.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, (_, stars, underscores) => stars ?? underscores)
    .replace(/\x60([^\x60\n]+)\x60/g, '$1');
}

function blocks(content) {
  const result = [];
  for (const line of cleanDocumentText(content).split('\n')) {
    const previous = result.at(-1);
    if (/^\s*(?:\x60{3,}|~{3,})/.test(line)) {
      if (previous?.type === 'code' && !previous.closed) previous.closed = true;
      else result.push({ type: 'code', lines: [], closed: false });
      continue;
    }
    if (previous?.type === 'code' && !previous.closed) {
      previous.lines.push(line);
      continue;
    }
    if (!line.trim()) {
      result.push({ type: 'break', text: '' });
      continue;
    }
    const heading = line.match(/^\s*(#{1,6})[ \t]+(.+)$/);
    if (heading) {
      result.push({ type: 'heading', level: heading[1].length - 1, text: plainInline(heading[2].replace(/[ \t]+#+[ \t]*$/, '').trimEnd()) });
    } else if (/^\s*[-*+]\s+/.test(line)) {
      result.push({ type: 'bullet', text: plainInline(line.replace(/^\s*[-*+]\s+/, '')) });
    } else {
      result.push({ type: 'paragraph', text: plainInline(line) });
    }
  }
  return result.filter(block => block.type !== 'code' || block.lines.length);
}

function pdfFont(filename) {
  return require.resolve('dejavu-fonts-ttf/ttf/' + filename);
}

function createPdf(content) {
  const document = new PDFDocument({ size: 'A4', margin: 52, info: { Creator: 'Axis Agent' } });
  return new Promise((resolve, reject) => {
    const parts = [];
    document.on('data', part => parts.push(part));
    document.once('error', reject);
    document.once('end', () => resolve(Buffer.concat(parts)));
    try {
      document.registerFont('Body', pdfFont('DejaVuSans.ttf'));
      document.registerFont('Heading', pdfFont('DejaVuSans-Bold.ttf'));
      document.registerFont('Code', pdfFont('DejaVuSansMono.ttf'));
      for (const block of blocks(content)) {
        if (block.type === 'heading') {
          const size = [24, 17, 14, 12, 11, 11][block.level];
          document.font('Heading').fontSize(size).fillColor(accent);
          const height = document.heightOfString(block.text) + 22;
          if (document.y + height > document.page.height - document.page.margins.bottom) document.addPage();
          document.text(block.text, { paragraphGap: 7 });
        } else if (block.type === 'code') {
          document.font('Code').fontSize(9).fillColor(ink);
          document.text(block.lines.join('\n'), { lineGap: 3, paragraphGap: 8 });
        } else {
          document.font('Body').fontSize(10.5).fillColor(ink);
          if (block.type === 'break') document.moveDown(.36);
          else if (block.type === 'bullet') document.text('•   ' + block.text, { indent: 10, lineGap: 3 });
          else document.text(block.text, { lineGap: 3, paragraphGap: 3 });
        }
      }
      document.end();
    } catch (error) {
      document.destroy();
      reject(error);
    }
  });
}

function createDocx(content) {
  const children = blocks(content).flatMap(block => {
    if (block.type === 'heading') return [new Paragraph({ heading: headings[block.level], text: block.text })];
    if (block.type === 'code') {
      return block.lines.map(line => new Paragraph({
        spacing: { after: 0, line: 273 },
        children: [new TextRun({ text: line, font: 'Consolas', size: 19 })],
      }));
    }
    if (block.type === 'break') return [];
    return [new Paragraph({ text: block.text, ...(block.type === 'bullet' && { bullet: { level: 0 } }) })];
  });
  const document = new Document({
    creator: 'Axis Agent',
    styles: {
      default: {
        document: { run: { font: 'Aptos', size: 22, color: ink.slice(1) }, paragraph: { spacing: { after: 115, line: 286 } } },
        heading1: { run: { font: 'Aptos Display', size: 42, color: accent.slice(1), bold: true } },
        heading2: { run: { font: 'Aptos Display', size: 32, color: accent.slice(1), bold: true } },
      },
    },
    sections: [{ properties: { page: { margin: { top: 1080, bottom: 1080, left: 1152, right: 1152 } } }, children }],
  });
  return Packer.toBuffer(document);
}

function tabular(content, ext) {
  let parsed;
  if (ext === 'xlsx' && content.trimStart().startsWith('[')) {
    try { parsed = JSON.parse(content); } catch { /* A CSV first cell can start with a bracket. */ }
  }
  let rows = parsed;
  if (rows === undefined) {
    try {
      rows = parse(content, {
        bom: true, delimiter: ext === 'tsv' ? '\t' : ',', relax_column_count: true, skip_empty_lines: true,
      });
    } catch {
      throw new Error('Provide valid CSV or TSV with embedded delimiters and line breaks inside double quotes.');
    }
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 4_000 ||
      !rows.every(row => Array.isArray(row) && row.length && row.length <= 128 &&
        row.every(cell => cell === null || typeof cell === 'string' || typeof cell === 'boolean' || Number.isFinite(cell)))) {
    throw new Error('Provide CSV/TSV rows or an XLSX JSON matrix with at most 4,000 rows and 128 columns.');
  }
  return rows;
}

function safeCell(value) {
  if (typeof value !== 'string') return value;
  const numeric = value.match(/^-?((?:0|[1-9]\d*)(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i);
  const asNumber = Number(value);
  return numeric && numeric[1].replace('.', '').length <= 15 && Number.isFinite(asNumber) ? asNumber : value;
}

function neutralizeDelimitedCells(rows) {
  return rows.map(row => row.map(value => {
    const cell = String(value ?? '');
    // Spreadsheet programs can interpret these leading characters as executable formulas.
    return /^\s*[=+@-]/.test(cell) && typeof safeCell(cell) !== 'number' ? "'" + cell : cell;
  }));
}

function delimitedBytes(rows, delimiter) {
  return Buffer.from(rows.map(row => row.map(cell =>
    cell.includes(delimiter) || /["\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell
  ).join(delimiter)).join('\r\n') + '\r\n');
}

async function createXlsx(rows) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Axis Agent';
  const sheet = workbook.addWorksheet('Data', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRows(rows.map((row, index) => index === 0 ? row.map(cell => String(cell ?? '')) : row.map(safeCell)));
  const header = sheet.getRow(1);
  header.height = 22;
  header.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF253E73' } };
    cell.alignment = { vertical: 'middle' };
  });
  if (sheet.rowCount > 1) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
  for (let index = 1; index <= sheet.columnCount; index++) {
    const lengths = rows.slice(0, 50).map(row => String(row[index - 1] ?? '').length);
    sheet.getColumn(index).width = Math.max(12, Math.min(44, Math.max(...lengths) + 4));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function createHtml(content) {
  const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const body = blocks(content).map(block => {
    if (block.type === 'break') return '';
    if (block.type === 'code') return '<pre><code>' + escape(block.lines.join('\n')) + '</code></pre>';
    const tag = block.type === 'heading' ? 'h' + (block.level + 1) : 'p';
    const mark = block.type === 'bullet' ? '• ' : '';
    return '<' + tag + '>' + mark + escape(block.text) + '</' + tag + '>';
  }).join('\n');
  return Buffer.from('<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Axis Agent document</title><style>body{max-width:48rem;margin:2rem auto;padding:0 1.25rem;font:16px/1.55 system-ui;color:#24314d}pre{overflow:auto;padding:1rem;background:#f1f4fa}</style><main>\n' +
    body + '\n</main></html>\n');
}

function tablePreview(rows) {
  const limit = row => row.slice(0, maxPreviewColumns).map(cell => String(cell ?? '').slice(0, 240));
  return { kind: 'table', columns: limit(rows[0]), rows: rows.slice(1, maxPreviewRows + 1).map(limit) };
}

export async function renderOutput(name, content) {
  const ext = typeof name === 'string' ? extname(name).slice(1).toLowerCase() : '';
  if (!Object.hasOwn(outputTypes, ext) || typeof content !== 'string' || !content.trim() ||
      Buffer.byteLength(content) > maxSourceBytes) {
    throw new Error('Provide a supported filename and nonempty content up to 32 KiB.');
  }
  if (ext === 'csv' || ext === 'tsv' || ext === 'xlsx') {
    const imported = tabular(content, ext);
    const rows = ext === 'xlsx' ? imported : neutralizeDelimitedCells(imported);
    let bytes;
    try {
      bytes = ext === 'xlsx' ? await createXlsx(rows) : delimitedBytes(rows, ext === 'tsv' ? '\t' : ',');
    } catch {
      throw new Error('Could not write the spreadsheet. Reduce the number or length of its cells and try again.');
    }
    return { bytes, preview: tablePreview(rows) };
  }
  const text = content.slice(0, maxPreviewText);
  if (ext === 'pdf') return { bytes: await createPdf(content), preview: { kind: 'pdf', text } };
  if (ext === 'docx') return { bytes: await createDocx(content), preview: { kind: 'document', text } };
  if (ext === 'html') return { bytes: createHtml(content), preview: { kind: 'document', text } };
  if (ext === 'json') {
    try { JSON.parse(content); }
    catch { throw new Error('Provide valid JSON for a .json file.'); }
  }
  return { bytes: Buffer.from(content), preview: { kind: ext === 'md' ? 'document' : 'text', text } };
}
