import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { run } = JSON.parse(await readFile(process.argv[2], 'utf8'));
assert.equal(run.status, 'completed', run.error);
assert.ok(run.result?.summary, 'The coordinator must return a result.');
const root = run.nodes.find((node) => node.parentId === null);
assert.ok(root, 'Missing master agent.');
const specialists = run.nodes.filter((node) => node.parentId === root.id && node.status === 'completed');
assert.ok(specialists.some((a, i) => specialists.slice(i + 1).some((b) =>
  a.startedAt < b.finishedAt && b.startedAt < a.finishedAt)), 'Expected two completed specialists with overlapping windows.');
assert.ok(run.nodes.some((node) => node.depth >= 2 && node.status === 'completed'), 'Missing a completed nested delegation.');

const receipts = run.events.filter((event) => event.type === 'tool.finished' && event.data?.status === 'completed');
const connector = receipts.find((event) => event.data.output?.connector);
assert.ok(connector, 'Missing a successful Sprites connector tool call.');
const verification = receipts.find((event) =>
  event.data.name === 'verify_artifact' && event.data.output?.passed === true);
assert.ok(verification, 'Missing a successful artifact check.');
const { name, sha256 } = verification.data.output;
const artifact = run.artifacts.find((item) => item.name === name);
assert.ok(artifact, 'Missing the verified artifact on disk.');
assert.equal(createHash('sha256').update(artifact.content).digest('hex'), sha256, 'Artifact digest changed since verification.');
console.log(JSON.stringify({
  runId: run.id,
  provider: run.provider,
  nodes: run.nodes.length,
  depth: Math.max(...run.nodes.map((node) => node.depth)),
  connector: connector.data.output.connector,
  artifact: name,
  sha256,
}, null, 2));
