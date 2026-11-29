import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTools } from '../src/tools.mjs';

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
