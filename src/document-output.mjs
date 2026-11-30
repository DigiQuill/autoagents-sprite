import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import {
  AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, ShadingType,
  Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { renderChart } from './chart-output.mjs';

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
  png: 'image/png',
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
    .replace(/\\\*|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|(?<![\p{L}\p{N}*])\*(?![\s*])((?:\\\*|[^*\n])+?)(?<!\s)\*(?!\*)/gu,
      (_, code, stars, underscores, emphasis) => code ?? (stars ?? underscores ?? emphasis ?? '*').replaceAll('\\*', '*'));
}

function pipeCells(line = '') {
  const source = line.trim();
  const cells = [];
  let cell = '';
  let code = 0;
  let lastPipe = -1;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '\\' && ['|', '\\'].includes(source[index + 1])) {
      cell += source[++index];
    } else if (character === '\x60') {
      const start = index;
      while (source[index + 1] === '\x60') index++;
      const length = index - start + 1;
      code = !code ? length : code === length ? 0 : code;
      cell += source.slice(start, index + 1);
    } else if (character === '|' && !code) {
      cells.push(cell.trim());
      cell = '';
      lastPipe = index;
    } else {
      cell += character;
    }
  }
  if (lastPipe < 0) return null;
  if (lastPipe !== source.length - 1) cells.push(cell.trim());
  if (source[0] === '|') cells.shift();
  return cells.length ? cells : null;
}

function markdownTable(lines, start) {
  const header = pipeCells(lines[start]);
  const divider = pipeCells(lines[start + 1]);
  if (!header || header.length > 12 || header.length !== divider?.length ||
      !divider.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
  const align = divider.map(cell => cell.endsWith(':') ? cell.startsWith(':') ? 'center' : 'right' : 'left');
  const rows = [header.map(plainInline)];
  let end = start + 1;
  for (let index = start + 2; index < lines.length; index++) {
    const line = lines[index];
    if (/^\s*(?:[#>]|[-*+]\s|\x60{3,}|~{3,})/.test(line)) break;
    const cells = pipeCells(line);
    if (!cells || cells.length > header.length) break;
    rows.push(header.map((_, column) => plainInline(cells[column] ?? '')));
    end = index;
  }
  return { type: 'table', rows, align, end };
}

function blocks(content) {
  const result = [];
  const lines = cleanDocumentText(content).split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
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
    const table = markdownTable(lines, index);
    if (table) {
      result.push(table);
      index = table.end;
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

const cjkCharacters = /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}]/u;
const cjkFontPath = fileURLToPath(new URL('./fonts/AxisCJKSans-Regular.ttf', import.meta.url));

function pdfTextFont(text, style) {
  return cjkCharacters.test(text) ? 'CJK' : style;
}

function columnProportions({ rows, align }) {
  const weights = align.map((_, index) => Math.max(6, ...rows.slice(0, 50).map(row => Math.min(38, row[index].length))));
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map(weight => .45 / weights.length + .55 * weight / total);
}

function splitPdfCell(text, measure, maxHeight) {
  if (measure(text) <= maxHeight) return [text];
  const parts = [];
  let remaining = Array.from(text);
  while (remaining.length) {
    let min = 1;
    let max = remaining.length;
    while (min < max) {
      const middle = Math.ceil((min + max) / 2);
      if (measure(remaining.slice(0, middle).join('')) <= maxHeight) min = middle;
      else max = middle - 1;
    }
    const split = remaining.lastIndexOf(' ', min - 1);
    const length = min < remaining.length && split > min / 2 ? split + 1 : min;
    parts.push(remaining.slice(0, length).join(''));
    remaining = remaining.slice(length);
  }
  return parts;
}

function writePdfTable(document, table) {
  const width = document.page.width - document.page.margins.left - document.page.margins.right;
  const widths = columnProportions(table).map(proportion => width * proportion);
  const padding = table.align.length > 7 ? 4 : 7;
  const fontSize = table.align.length > 7 ? 8 : 9.5;
  const maxHeight = document.page.contentHeight;
  const rows = table.rows.flatMap((row, index) => {
    const header = index === 0;
    const fonts = row.map(cell => pdfTextFont(cell, header ? 'Heading' : 'Body'));
    const measureCell = (text, column) => document.font(fonts[column]).fontSize(fontSize)
      .heightOfString(text, { width: widths[column] - padding * 2, lineGap: 2 });
    const parts = row.map((cell, column) =>
      splitPdfCell(cell, text => measureCell(text, column), maxHeight * (header ? .20 : .65)));
    return Array.from({ length: Math.max(...parts.map(cell => cell.length)) }, (_, part) => {
      const texts = parts.map(cell => cell[part] ?? '');
      return {
        height: Math.max(...texts.map(measureCell)) + padding * 2,
        cells: texts.map((text, column) => ({
          text,
          type: header ? 'TH' : 'TD',
          font: { src: fonts[column], size: fontSize },
          backgroundColor: header ? accent : index % 2 === 0 ? '#f0f4fa' : '#ffffff',
          textColor: header ? '#ffffff' : ink,
        })),
      };
    });
  });
  const openingHeight = rows.slice(0, 2).reduce((sum, row) => sum + row.height, 0);
  if (document.y + openingHeight > document.page.maxY()) document.addPage();
  document.table({
    position: { x: document.page.margins.left, y: document.y },
    maxWidth: width,
    headerRows: 1,
    columnStyles: table.align.map((x, index) => ({ width: widths[index], align: { x } })),
    defaultStyle: {
      border: { top: 0, bottom: .4, left: 0, right: 0 }, borderColor: '#dbe3f1',
      padding, textOptions: { lineGap: 2 },
    },
    data: rows.map(row => row.cells),
  });
  document.font('Body').fontSize(10.5).moveDown(.75);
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
      document.registerFont('CJK', cjkFontPath);
      for (const block of blocks(content)) {
        if (block.type === 'table') {
          writePdfTable(document, block);
        } else if (block.type === 'heading') {
          const size = [24, 17, 14, 12, 11, 11][block.level];
          document.font(pdfTextFont(block.text, 'Heading')).fontSize(size).fillColor(accent);
          const height = document.heightOfString(block.text) + 22;
          if (document.y + height > document.page.height - document.page.margins.bottom) document.addPage();
          document.text(block.text, { paragraphGap: 7 });
        } else if (block.type === 'code') {
          const text = block.lines.join('\n');
          document.font(pdfTextFont(text, 'Code')).fontSize(9).fillColor(ink);
          document.text(text, { lineGap: 3, paragraphGap: 8 });
        } else {
          document.font(pdfTextFont(block.text ?? '', 'Body')).fontSize(10.5).fillColor(ink);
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

function createDocxTable(table) {
  // Twips within the document margins, including consumers that ignore percentage widths.
  const widths = columnProportions(table).map(proportion => Math.floor(proportion * 9350));
  const totalWidth = widths.reduce((sum, width) => sum + width, 0);
  const border = { style: BorderStyle.SINGLE, color: 'DCE4F0', size: 4 };
  const none = { style: BorderStyle.NONE };
  const positions = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT };
  return new Table({
    width: { size: totalWidth, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    margins: { top: 84, bottom: 84, left: 100, right: 100 },
    borders: { top: border, bottom: border, left: none, right: none, insideHorizontal: border, insideVertical: none },
    rows: table.rows.map((row, index) => {
      const header = index === 0;
      const fill = header ? accent.slice(1) : index % 2 === 0 ? 'F0F4FA' : 'FFFFFF';
      return new TableRow({
        tableHeader: header,
        keepNext: header,
        children: row.map((cell, column) => new TableCell({
          width: { size: widths[column], type: WidthType.DXA },
          shading: { type: ShadingType.CLEAR, fill },
          children: [new Paragraph({
            alignment: positions[table.align[column]],
            spacing: { after: 0, line: 240 },
            children: [new TextRun({
              text: cell, bold: header, color: header ? 'FFFFFF' : ink.slice(1), size: widths.length > 7 ? 17 : 20,
            })],
          })],
        })),
      });
    }),
  });
}

function createDocx(content) {
  const children = blocks(content).flatMap(block => {
    if (block.type === 'table') return [createDocxTable(block)];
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
      if (ext === 'xlsx') throw new Error('For XLSX use rows with a header and typed cells, such as [["Item","Count"],["Blue",2]].');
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
    if (block.type === 'table') {
      const row = (cells, tag) => '<tr>' + cells.map((cell, column) =>
        '<' + tag + ' style="text-align:' + block.align[column] + '">' + escape(cell) + '</' + tag + '>').join('') + '</tr>';
      return '<div class="table"><table><thead>' + row(block.rows[0], 'th') + '</thead><tbody>' +
        block.rows.slice(1).map(cells => row(cells, 'td')).join('') + '</tbody></table></div>';
    }
    const tag = block.type === 'heading' ? 'h' + (block.level + 1) : 'p';
    const mark = block.type === 'bullet' ? '• ' : '';
    return '<' + tag + '>' + mark + escape(block.text) + '</' + tag + '>';
  }).join('\n');
  return Buffer.from('<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Axis Agent document</title><style>body{max-width:48rem;margin:2rem auto;padding:0 1.25rem;font:16px/1.55 system-ui;color:#24314d}pre{overflow:auto;padding:1rem;background:#f1f4fa}.table{overflow:auto}table{width:100%;border-collapse:collapse}td,th{padding:.55rem .7rem;border-bottom:1px solid #dbe3f1}th{color:#fff;background:#1f356d}tbody tr:nth-child(even){background:#f0f4fa}</style><main>\n' +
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
  if (ext === 'png') return renderChart(content);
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
