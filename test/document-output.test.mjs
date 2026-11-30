import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { DOMMatrix, ImageData, loadImage, Path2D } from '@napi-rs/canvas';
import ExcelJS from 'exceljs';
import yauzl from 'yauzl';
import { renderOutput } from '../src/document-output.mjs';

function zipEntry(bytes, filename) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on('error', reject);
      zip.once('end', () => reject(new Error('Missing ' + filename)));
      zip.on('entry', entry => {
        if (entry.fileName !== filename) return zip.readEntry();
        zip.openReadStream(entry, async (failure, stream) => {
          if (failure) {
            zip.close();
            return reject(failure);
          }
          try { resolve(await text(stream)); }
          catch (err) { reject(err); }
          finally { zip.close(); }
        });
      });
      zip.readEntry();
    });
  });
}

test('renders bounded bar and line charts as decodable PNG files', async () => {
  const series = { title: 'Weekly change', labels: ['Monday', 'Tuesday', 'Wednesday'], values: [5, -2, 9] };
  for (const type of ['bar', 'line']) {
    const { bytes, preview } = await renderOutput('weekly.png', JSON.stringify({ ...series, type }));
    const image = await loadImage(bytes);
    assert.equal(image.width, 1200);
    assert.equal(image.height, 720);
    assert.deepEqual(preview, { kind: 'image', text: series.title });
  }
  await assert.rejects(renderOutput('weekly.png', JSON.stringify({ ...series, type: 'bar', values: [5] })), /matching labels/);
});

test('PDF exports contain searchable Unicode across multiple pages', async () => {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const repeated = Array.from({ length: 110 }, (_, index) => 'Line ' + (index + 1) + ' reports a completed checkpoint.');
  const { bytes, preview } = await renderOutput('report.pdf',
    '# Résumé C#\n\n- Côte d’Ivoire and Αθήνα\n\n' + repeated.join('\n') + '\n\nConfirmation Zeta.');
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal(preview.kind, 'pdf');
  const loading = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    assert.ok(pdf.numPages > 1);
    const content = async page => (await (await pdf.getPage(page)).getTextContent()).items.map(item => item.str).join(' ');
    assert.match(await content(1), /Résumé C#/);
    assert.match(await content(1), /Côte d’Ivoire and Αθήνα/);
    assert.match(await content(pdf.numPages), /Confirmation Zeta/);
  } finally {
    await loading.destroy();
  }
});

test('PDF exports keep mixed Chinese, Japanese, Korean, Greek and Cyrillic text searchable', async () => {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { bytes } = await renderOutput('language-report.pdf', [
    '# 中文報告, 日本語, 한국어', '',
    'Café Español Ελληνικά Україна 中文 日本語 한국어.', '',
    '| 言語 | Report |', '| --- | --- |', '| 臺灣 こんにちは 한글 | Example 𠮷 |', '',
    '```', 'const name = "한글";', '```', '',
    '*Reference: LANTERN-62*; \\*literal\\*; `*wildcard*`; 2 * 3 * 4.',
  ].join('\n'));
  const loading = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(1);
    const contents = (await page.getTextContent()).items.map(item => item.str).join(' ');
    assert.match(contents, /中文報告, 日本語, 한국어/);
    assert.match(contents, /Café Español Ελληνικά Україна 中文 日本語 한국어/);
    assert.match(contents, /臺灣 こんにちは 한글/);
    assert.match(contents, /Example 𠮷/);
    assert.match(contents, /const name = "한글"/);
    assert.match(contents, /Reference: LANTERN-62;/);
    assert.match(contents, /\*literal\*; \*wildcard\*; 2 \* 3 \* 4/);
    assert.doesNotMatch(contents, /\u0000|\ufffd/);
  } finally {
    await loading.destroy();
  }
});

test('Word exports are OOXML with readable headings and plain Unicode text', async () => {
  const { bytes, preview } = await renderOutput('report.docx', '# Project brief\n\n- Résumé **approved**');
  assert.equal(preview.kind, 'document');
  const xml = await zipEntry(bytes, 'word/document.xml');
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /Project brief/);
  assert.match(xml, /Résumé approved/);
});

test('Markdown pipe tables become paginated PDF cells and Word table structures', async () => {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const rows = Array.from({ length: 58 }, (_, index) => '| Item ' + (index + 1) + ' | 12 | 84 |');
  const content = [
    '# Reviewed orders', '', 'Pipe | in a normal paragraph.', '',
    '| Product | Qty | Amount |', '| :--- | ---: | :---: |',
    '| RIVER \\| ORBIT | 3 | 26 |', ...rows,
    '', 'End of report.',
  ].join('\n');
  const pdfBytes = (await renderOutput('orders.pdf', content)).bytes;
  const loading = getDocument({ data: Uint8Array.from(pdfBytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    assert.ok(pdf.numPages >= 2, 'a long table fits its rows onto additional pages');
    const first = (await (await pdf.getPage(1)).getTextContent()).items;
    const header = ['Product', 'Qty', 'Amount'].map(title => first.find(item => item.str === title));
    assert.ok(header.every(Boolean), 'each header is rendered as its own text item');
    assert.ok(header[0].transform[4] < header[1].transform[4] && header[1].transform[4] < header[2].transform[4]);
    assert.match(first.map(item => item.str).join(' '), /Pipe \| in a normal paragraph/);
    assert.match(first.map(item => item.str).join(' '), /RIVER \| ORBIT/);
    const last = (await (await pdf.getPage(pdf.numPages)).getTextContent()).items.map(item => item.str).join(' ');
    assert.match(last, /Product .*Qty .*Amount/);
    assert.match(last, /Item 58/);
    assert.match(last, /End of report/);
    assert.doesNotMatch(first.map(item => item.str).join(' '), /:---/);
  } finally {
    await loading.destroy();
  }
  const xml = await zipEntry((await renderOutput('orders.docx', content)).bytes, 'word/document.xml');
  assert.equal(xml.match(/<w:tbl>/g)?.length, 1);
  assert.match(xml, /<w:tblHeader\b/);
  assert.match(xml, /<w:tc>[\s\S]*?Product[\s\S]*?<\/w:tc>/);
  assert.match(xml, /RIVER \| ORBIT/);
  assert.match(xml, /Item 58/);
  assert.doesNotMatch(xml, /:---/);
});

test('PDF continuation rows preserve the end of a table cell taller than a page', async () => {
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const cell = 'Large entry start. ' + 'Description of a completed checkpoint. '.repeat(200) + 'Large entry end.';
  const { bytes } = await renderOutput('single-row.pdf', 'Detail | Qty\n--- | ---:\n' + cell + ' | 7');
  const loading = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await loading.promise;
    assert.ok(pdf.numPages > 1);
    const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) =>
      (await (await pdf.getPage(index + 1)).getTextContent()).items.map(item => item.str).join(' ')));
    assert.match(pages.join(' '), /Large entry start/);
    assert.match(pages.join(' '), /Large entry end/);
  } finally {
    await loading.destroy();
  }
});

test('spreadsheet downloads preserve numbers and treat formulas as text', async () => {
  const content = 'Name,Value,Notes\nEstimate,-7.25,"Coordinates,\nconfirmed"\nFormula,=SUM(A1:A2),00123';
  const result = await renderOutput('ledger.xlsx', content);
  assert.equal(result.preview.kind, 'table');
  assert.equal(result.preview.rows[0][2], 'Coordinates,\nconfirmed');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.bytes);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.getCell('B2').value, -7.25);
  assert.equal(sheet.getCell('B3').value, '=SUM(A1:A2)');
  assert.equal(sheet.getCell('C3').value, '00123');
  const matrix = await renderOutput('matrix.xlsx', JSON.stringify([['Name', 'Count'], ['Blue', 2]]));
  assert.deepEqual(matrix.preview, { kind: 'table', columns: ['Name', 'Count'], rows: [['Blue', '2']] });
  const csv = await renderOutput('ledger.csv', content);
  assert.match(csv.bytes.toString(), /Estimate,-7\.25,"Coordinates,\nconfirmed"/);
  assert.match(csv.bytes.toString(), /Formula,'=SUM\(A1:A2\),00123/);
  await assert.rejects(renderOutput('invalid.csv', '"never closed'), /valid CSV/);
});

test('HTML exports escape supplied markup and unsupported source is rejected', async () => {
  const html = await renderOutput('report.html', '# Status\n<script>alert("no")</script>');
  assert.equal(html.preview.kind, 'document');
  assert.match(html.bytes.toString(), /<h1>Status<\/h1>/);
  assert.match(html.bytes.toString(), /&lt;script&gt;alert\("no"\)&lt;\/script&gt;/);
  assert.doesNotMatch(html.bytes.toString(), /<script>/);
  await assert.rejects(renderOutput('report.json', '{'), /valid JSON/);
  await assert.rejects(renderOutput('report.exe', 'hello'), /supported filename/);
});
