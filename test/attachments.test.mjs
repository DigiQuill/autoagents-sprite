import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { Document, Packer, Paragraph } from 'docx';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { prepareAttachments } from '../src/attachments.mjs';

const upload = (name, value) => ({ name, content: Buffer.from(value).toString('base64') });

async function pdf(build) {
  const doc = new PDFDocument();
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  build(doc);
  doc.end();
  await once(doc, 'end');
  return Buffer.concat(chunks);
}

test('extracts PDF text by page and renders image-only pages for vision', async () => {
  const canvas = createCanvas(160, 100);
  const context = canvas.getContext('2d');
  context.fillStyle = '#1c6fd0';
  context.fillRect(10, 10, 50, 60);
  const input = await pdf(doc => {
    doc.text('Axis intake: this text belongs to the first PDF page.');
    doc.addPage().image(canvas.toBuffer('image/png'), 10, 10);
  });
  const [document] = await prepareAttachments([upload('brief.pdf', input)]);
  assert.deepEqual(document.sections.map(part => part.label), ['Page 1', 'Page 2']);
  assert.deepEqual(document.sections.map(part => part.page), [1, 2]);
  assert.match(document.sections[0].text, /Axis intake/);
  assert.equal(document.sections[0].image, undefined);
  assert.equal(Buffer.from(document.sections[1].image, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff');
  const rendering = await sharp(Buffer.from(await document.renderPage(1), 'base64')).metadata();
  assert.equal(rendering.format, 'jpeg');
  assert.equal(Math.max(rendering.width, rendering.height), 1200);
  assert.equal(await document.renderPage(2), document.sections[1].image);
  await assert.rejects(document.renderPage(3), /between 1 and 2/);
});

test('preserves Office document text, worksheet names, formula evidence and tabular preview rows', async () => {
  const docx = await Packer.toBuffer(new Document({
    sections: [{ children: [new Paragraph('Input from a Word document.'), new Paragraph('Its second paragraph.')] }],
  }));
  const workbook = new ExcelJS.Workbook();
  const first = workbook.addWorksheet('Monthly Totals');
  first.addRows([['Item', 'Total'], ['Sunrise', 73]]);
  first.getCell('D2').value = { formula: 'SUM(B2)', result: 73 };
  const assumptions = workbook.addWorksheet('Assumptions');
  assumptions.addRow(['Quarter', 'Spring']);
  const date = assumptions.getCell('B2');
  date.value = new Date('2026-11-29T00:00:00.000Z');
  date.numFmt = 'yyyy-mm-dd';
  const xlsx = await workbook.xlsx.writeBuffer();
  const [doc, sheet] = await prepareAttachments([upload('notes.docx', docx), upload('totals.xlsx', xlsx)]);
  assert.match(doc.sections[0].text, /Word document\.\nIts second paragraph/);
  assert.equal(doc.preview.kind, 'text');
  assert.deepEqual(sheet.sections.map(item => item.label), ['Sheet: Monthly Totals', 'Sheet: Assumptions']);
  assert.match(sheet.sections[0].text, /D2=73 \[formula: =SUM\(B2\)\]/);
  assert.match(sheet.sections[1].text, /B2=2026-11-29/);
  assert.deepEqual(sheet.preview.rows, [['Item', 'Total'], ['Sunrise', '73', '', '73']]);
});

test('normalizes photos for the model and preserves quoted delimiters and empty TSV cells', async () => {
  const image = await sharp({ create: { width: 1400, height: 70, channels: 3, background: '#6527ac' } }).png().toBuffer();
  const [photo, table] = await prepareAttachments([
    upload('photo.png', image),
    upload('data.tsv', '\tTitle\tValue\n\t"with\tseparator"\t0'),
  ]);
  assert.equal(photo.id, 'file-1');
  assert.equal(photo.mime, 'image/png');
  const metadata = await sharp(Buffer.from(photo.image, 'base64')).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width, 1200);
  assert.deepEqual(table.preview.rows, [['', 'Title', 'Value'], ['', 'with\tseparator', '0']]);
  assert.match(table.sections[0].text, /with\\tseparator/);
});

test('PowerPoint upload reads the main slide order and ignores section metadata and unreferenced parts', async () => {
  const bytes = await readFile(new URL('./fixtures/reordered-slides.pptx', import.meta.url));
  const [presentation] = await prepareAttachments([upload('agenda.pptx', bytes)]);
  assert.deepEqual(presentation.sections, [
    { label: 'Slide 1', text: 'Opening slide: introduce ORBIT-19 first.' },
    { label: 'Slide 3', text: 'Closing slide: report SAPPHIRE-81 last.' },
  ]);
  assert.doesNotMatch(presentation.preview.text, /OBSOLETE-00/);
});

test('rejects corrupt and mislabeled content and validates attachment bounds', async () => {
  assert.deepEqual(await prepareAttachments(), []);
  await assert.rejects(prepareAttachments(Array.from({ length: 5 })), /up to four files/);
  await assert.rejects(prepareAttachments([{ name: 'input.txt', content: 'dGVzdB==' }]), /upload data is invalid/);
  await assert.rejects(prepareAttachments([upload('broken.pdf', 'not a pdf')]), /valid PDF header/);
  await assert.rejects(prepareAttachments([upload('../word.docx', 'not a zip')]), /without a folder path/);
  const image = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } }).png().toBuffer();
  await assert.rejects(prepareAttachments([upload('thumbnail.webp', image)]), /do not match the file extension/);
});
