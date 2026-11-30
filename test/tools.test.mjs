import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { prepareAttachments } from '../src/attachments.mjs';
import { runAgent } from '../src/engine.mjs';
import { createTools } from '../src/tools.mjs';
import { listRunArtifacts, readArtifact } from '../src/run-files.mjs';

const upload = (name, contents) => ({ name, content: Buffer.from(contents).toString('base64') });

test('calculates totals, percentage change, and statistics from bounded numeric operands', () => {
  const { calculate } = createTools('/unused', {});
  assert.deepEqual(calculate.run({ operation: 'sum', values: [0.1, 0.2], precision: 2 }), { operation: 'sum', result: 0.3 });
  assert.equal(calculate.run({ operation: 'sum', values: [1e16, 1, -1e16] }).result, 1);
  assert.equal(calculate.run({ operation: 'percent_change', values: [40, 50] }).result, 25);
  assert.deepEqual(calculate.run({ operation: 'statistics', values: [1, 7, 3, 9] }),
    { operation: 'statistics', count: 4, sum: 20, mean: 5, min: 1, max: 9, median: 5 });
  assert.throws(() => calculate.run({ operation: 'quotient', values: [1, 0] }), /Division by zero/);
  assert.throws(() => calculate.run({ operation: 'percentage', values: [1] }), /exactly two/);
  assert.throws(() => calculate.run({ operation: 'sum', values: Array(513).fill(0) }), /512/);
  assert.throws(() => calculate.run({ operation: 'sum', values: [1, '2'] }), /finite numbers/);
});

test('summarizes complete CSV rows and selected worksheets, rather than only the attachment previews', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Notes').addRow(['Overview']);
  const sheet = workbook.addWorksheet('Quarter data');
  sheet.addRow(['Month', null, 'Net']);
  sheet.addRow(['January', null, { formula: '1-2.5', result: -1.5 }]);
  sheet.addRow(['February', null, 4.5]);
  const csv = ['Item,Amount', ...Array.from({ length: 12 }, (_, index) => 'Line ' + index + ',' + (index + 1)),
    'Missing,', 'Label,unpriced'].join('\n');
  const files = await prepareAttachments([
    upload('ledger.csv', csv), upload('quarter.xlsx', await workbook.xlsx.writeBuffer()),
    upload('wide.tsv', Array(129).fill('Field').join('\t')),
  ]);
  assert.equal(files[0].preview.rows.length, 9);
  const { summarize_table: summarize } = createTools('/unused', {}, { attachments: files });
  const ledger = summarize.run({ id: 'file-1', columns: [2] });
  assert.equal(ledger.rowCount, 14);
  assert.deepEqual(ledger.statistics, [{ column: 2, label: 'Amount', blanks: 1, nonnumeric: 1,
    count: 12, sum: 78, mean: 6.5, min: 1, max: 12, median: 6.5 }]);
  const quarter = summarize.run({ id: 'file-2', table: 2, columns: [2, 3] });
  assert.equal(quarter.tableName, 'Quarter data');
  assert.equal(quarter.columnCount, 3);
  assert.deepEqual(quarter.statistics, [
    { column: 2, label: 'Column 2', blanks: 2, nonnumeric: 0, count: 0 },
    { column: 3, label: 'Net', blanks: 0, nonnumeric: 0, count: 2, sum: 3, mean: 1.5, min: -1.5, max: 4.5, median: 1.5 },
  ]);
  assert.throws(() => summarize.run({ id: 'file-2', table: 0 }), /valid worksheet/);
  assert.throws(() => summarize.run({ id: 'file-1', columns: [2, 2] }), /distinct column/);
  assert.throws(() => summarize.run({ id: 'file-3' }), /analysis limits/);
});

test('a successful table summary opens that attachment without bypassing other required reads', async () => {
  const files = await prepareAttachments([upload('ledger.tsv', 'Item\tCount\nTips\t4'), upload('notes.txt', 'These are synthetic figures.')]);
  let step = 0;
  const result = await runAgent({
    goal: 'Analyze both attached files.',
    attachments: files,
    tools: createTools('/unused', {}, { attachments: files }),
    async complete({ messages }) {
      step++;
      if (step === 1) return { action: 'tool', name: 'summarize_table', input: { id: 'file-1', columns: [2] } };
      if (step === 2) return { action: 'finish', summary: 'An early response.' };
      if (step === 3) {
        const feedback = messages.at(-1).content;
        assert.match(feedback, /notes\.txt/);
        assert.doesNotMatch(feedback, /ledger\.tsv/);
        return { action: 'tool', name: 'read_attachment', input: { id: 'file-2' } };
      }
      assert.match(messages.at(-1).content, /All attachments have been opened/);
      return { action: 'finish', summary: 'Checked both attachments.' };
    },
  });
  assert.equal(result.result.summary, 'Checked both attachments.');
  assert.equal(step, 4);
});

test('verifies the stored PNG chart pixels and digest', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-chart-verify-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tools = createTools(directory, {});
  const name = 'sales.png';
  const saved = await tools.save_artifact.run({ name,
    content: JSON.stringify({ type: 'bar', title: 'Sales', labels: ['First', 'Second'], values: [4, 8] }) });
  const verified = await tools.verify_artifact.run({ name, requiredText: [] });
  assert.equal(verified.sha256, saved.sha256);
  assert.equal(verified.passed, true);
  assert.ok(verified.width > 0 && verified.height > 0);
  await assert.rejects(tools.verify_artifact.run({ name, requiredText: ['First'] }), /empty requiredText/);
});

test('saves a structured worksheet matrix as typed Excel cells and verifies the saved bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-worksheet-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tools = createTools(directory, {});
  const name = 'inventory.xlsx';
  const rows = [['SKU', 'Amount', 'Reviewed'], ['CEDAR', -2.5, true], ['AMBER', 46.5, false],
    ['Grand Total', 44, null]];
  const saved = await tools.save_artifact.run({ name, rows });
  const verified = await tools.verify_artifact.run({ name, requiredText: ['CEDAR', '44'] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await readArtifact(directory, name));
  assert.equal(workbook.worksheets[0].getCell('B2').value, -2.5);
  assert.equal(workbook.worksheets[0].getCell('C2').value, true);
  assert.equal(workbook.worksheets[0].getCell('B4').value, 44);
  assert.equal(verified.sha256, saved.sha256);
  assert.equal(verified.passed, true);
  await assert.rejects(async () => tools.save_artifact.run({ name: 'inventory.pdf', rows }), /Use rows alone/);
});

test('compiles source-backed artifacts from connector content without rewriting source text', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-source-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://github.com/example/project/blob/main/README.md';
  const sha = 'e'.repeat(40);
  t.mock.method(globalThis, 'fetch', async (address) => {
    assert.match(String(address), /\/repos\/example\/project\/contents\/README\.md$/);
    return Response.json({
      encoding: 'base64',
      sha,
      html_url: url,
      content: Buffer.from('# Example\n\n## Install\n\nExact install command.\n\n## Usage\n\nExact usage example.\n').toString('base64'),
    });
  });
  const tools = createTools(directory, {
    GITHUB_GATEWAY_URL: 'https://api.sprites.dev/v1/gateway/github/test-fixture',
    GITHUB_REPOSITORY: 'example/project',
  });
  const selection = { name: 'guide.md', path: 'README.md', headings: ['Install'] };
  const context = { node: { id: 'fixture' } };
  await assert.rejects(tools.save_source_sections.run(selection, context), /Read the source/);
  await tools.github_read.run({ path: 'README.md' }, {});
  const saved = await tools.save_source_sections.run(selection, context);
  const checked = await tools.verify_artifact.run({ name: 'guide.md', requiredText: ['Exact install command.', url] });
  assert.equal(saved.sourceSha, sha);
  assert.equal(checked.passed, true);
  assert.equal(checked.sha256, saved.sha256);
  assert.doesNotMatch(checked.text, /Exact usage example/);
});

test('selects actual Markdown sections beyond the connector excerpt and excludes the next chapter', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-source-long-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = [
    '# Example', 'Opening prose. '.repeat(2200), '', '```md', '## Install', 'Fake install content.',
    '## Fence only', '```', '<!--', '## Comment only', '-->', '',
    '## Install ##', '', 'Actual install instructions.', '### Nested section', 'Actual usage notes.',
    '', '# Unrelated appendix', 'Should not enter the file.', '',
  ].join('\n');
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    encoding: 'base64', sha: 'e'.repeat(40), html_url: 'https://github.com/example/project/blob/main/README.md',
    content: Buffer.from(source).toString('base64'),
  }));
  const tools = createTools(directory, {
    GITHUB_GATEWAY_URL: 'https://api.sprites.dev/v1/gateway/github/test-fixture',
    GITHUB_REPOSITORY: 'example/project',
  });
  const result = await tools.github_read.run({ path: 'README.md', maxChars: 256 }, {});
  assert.equal(result.text.length, 256);
  const selection = { name: 'guide.md', path: 'README.md' };
  await assert.rejects(tools.save_source_sections.run({ ...selection, headings: ['Fence only'] }), /Section not present/);
  await assert.rejects(tools.save_source_sections.run({ ...selection, headings: ['Comment only'] }), /Section not present/);
  await tools.save_source_sections.run({ ...selection, headings: ['Install'] });
  const checked = await tools.verify_artifact.run({ name: selection.name, requiredText: ['Actual install instructions.'] });
  assert.equal(checked.passed, true);
  assert.match(checked.text, /## Install ##\n\nActual install instructions.\n### Nested section\nActual usage notes./);
  assert.doesNotMatch(checked.text, /Fake install|Unrelated appendix|Should not enter/);
});

test('verification finds actual PDF text across a layout line wrap', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-pdf-verify-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tools = createTools(directory, {});
  const name = 'evidence.pdf';
  const phrase = 'independent source verification confirms the complete handoff';
  const saved = await tools.save_artifact.run({ name,
    content: 'Review evidence: ' + 'observations '.repeat(4) + phrase + ' at the end.' });
  const checked = await tools.verify_artifact.run({ name, requiredText: [phrase] });
  assert.match(checked.text, /independent source\nverification confirms/);
  assert.equal(checked.passed, true);
  assert.equal(checked.sha256, saved.sha256);
  const failed = await tools.verify_artifact.run({ name, requiredText: [phrase + ' with a nonexistent marker'] });
  assert.equal(failed.passed, false);
});

test('parallel saves to an artifact keep its table preview paired with the downloadable bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-artifact-parallel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (let attempt = 0; attempt < 8; attempt++) {
    const workspace = join(directory, String(attempt));
    const tools = createTools(workspace, {});
    await Promise.all(Array.from({ length: 8 }, (_, agent) => tools.save_artifact.run({
      name: 'report.csv', content: 'Agent,Value\nSpecialist ' + agent + ',' + (agent * 8),
    })));
    const [file] = await listRunArtifacts(workspace, 'run-fixture');
    const bytes = (await readArtifact(workspace, file.name)).toString('utf8');
    assert.equal(file.preview?.kind, 'table');
    assert.ok(bytes.includes(file.preview.rows[0].join(',')));
  }
});
