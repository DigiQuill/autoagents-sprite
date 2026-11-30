import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';
import test from 'node:test';
import { DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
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

test('Word exports are OOXML with readable headings and plain Unicode text', async () => {
  const { bytes, preview } = await renderOutput('report.docx', '# Project brief\n\n- Résumé **approved**');
  assert.equal(preview.kind, 'document');
  const xml = await zipEntry(bytes, 'word/document.xml');
  assert.match(xml, /w:pStyle w:val="Heading1"/);
  assert.match(xml, /Project brief/);
  assert.match(xml, /Résumé approved/);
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
