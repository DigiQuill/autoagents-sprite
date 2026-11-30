import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { createTools } from '../src/tools.mjs';
import { listRunArtifacts, readArtifact } from '../src/run-files.mjs';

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
