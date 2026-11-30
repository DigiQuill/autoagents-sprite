import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAgentInspection } from '../public/studio-agent-data.js';
import { studioRun } from '../src/studio.mjs';

const root = { id: 'eb05eef6-d480-4fb1-9772-b7e9390f41e7', parentId: null, title: 'Master agent', status: 'running' };
const child = { id: '76696fa1-6da3-4b15-b60c-d5b722fb03d4', parentId: root.id, title: 'Writer', status: 'running' };
const sibling = { id: '421fa52b-829a-449a-ab82-fbde50444f3a', parentId: root.id, title: 'Reviewer', status: 'running' };
const grandchild = { id: '1bfddd34-4893-44d7-8455-ba005bc51c2d', parentId: child.id, title: 'Researcher', status: 'completed' };
const nodes = new Map([root, child, sibling, grandchild].map((node) => [node.id, node]));
const hash = 'a'.repeat(64);
const newHash = 'b'.repeat(64);
const completedAt = '2026-11-29T14:50:09.000Z';

function record(sequence, type, actor, data) {
  return { key: 'sequence:' + sequence, event: { sequence, type, nodeId: actor?.id ?? null, data } };
}

function relations(inspection) {
  return inspection.actions.map(({ event, relation }) => [event.sequence, relation]);
}

test('agent activity preserves journal order and attributes only direct and immediate handoffs', () => {
  const visible = [
    record(1, 'run.started'),
    record(2, 'node.created', root, { node: root }),
    record(3, 'node.delegated', root, { childIds: [child.id, sibling.id] }),
    record(4, 'node.created', child, { node: child }),
    record(5, 'node.created', sibling, { node: sibling }),
    record(6, 'node.delegated', child, { childIds: [grandchild.id] }),
    record(7, 'node.created', grandchild, { node: grandchild }),
    record(8, 'model.started', grandchild, { turn: 1 }),
    record(9, 'model.started', sibling, { turn: 1 }),
    record(10, 'node.updated', grandchild, { node: { ...grandchild, finishedAt: completedAt } }),
    record(11, 'node.updated', child, { node: { ...child, status: 'failed' } }),
    record(12, 'run.finished'),
  ];

  const inspection = buildAgentInspection(child.id, nodes, visible);
  assert.equal(inspection.parent, root);
  assert.deepEqual(inspection.children, [grandchild]);
  assert.deepEqual(relations(inspection), [[3, 'assigned'], [4, 'self'], [6, 'self'], [7, 'child-created'],
    [10, 'child-returned'], [11, 'self']]);
  assert.equal(inspection.actions[0].actorId, root.id);
  assert.equal(inspection.actions[4].actorId, grandchild.id);
  assert.equal(inspection.actions[4].event.data.node.finishedAt, completedAt);
  assert.deepEqual(relations(buildAgentInspection(root.id, nodes, visible)), [[1, 'run'], [2, 'self'], [3, 'self'],
    [4, 'child-created'], [5, 'child-created'], [11, 'child-returned'], [12, 'run']]);
  assert.deepEqual(relations(buildAgentInspection(grandchild.id, nodes, visible)), [[6, 'assigned'], [7, 'self'],
    [8, 'self'], [10, 'self']]);
});

test('artifact versions and attachment receipts respect the replay cursor and agent ownership', () => {
  const firstReceipt = { name: 'report.pdf', sha256: hash };
  const laterReceipt = { ...firstReceipt, sha256: newHash };
  const first = { ...firstReceipt, url: '/files?report' };
  const later = { ...first, sha256: newHash };
  const attachments = [{ id: 'file-1', name: 'scan.pdf' }, { id: 'file-2', name: 'private-notes.txt' }];
  const visible = [
    record(1, 'node.created', child, { node: child }),
    record(2, 'tool.finished', child, { name: 'save_artifact', status: 'completed', output: firstReceipt }),
    record(3, 'tool.finished', child, { name: 'read_attachment', status: 'completed',
      output: { fileId: 'file-1', section: 1 } }),
    record(4, 'tool.finished', sibling, { name: 'read_attachment', status: 'completed', output: { fileId: 'file-2' } }),
    record(5, 'tool.finished', sibling, { name: 'save_artifact', status: 'completed', output: laterReceipt }),
    record(6, 'tool.finished', child, { name: 'verify_artifact', status: 'completed',
      output: { ...laterReceipt, passed: false } }),
  ];

  const replayNodes = new Map([[root.id, root], [child.id, child]]);
  const early = buildAgentInspection(child.id, replayNodes, visible.slice(0, 3), [later], attachments);
  assert.equal(buildAgentInspection(sibling.id, replayNodes, visible), null);
  assert.deepEqual(early.children, []);
  assert.deepEqual(early.artifacts, []);
  assert.deepEqual(early.attachments, [attachments[0]]);
  assert.deepEqual(early.sources.map(({ event }) => event.sequence), [3]);
  assert.deepEqual(buildAgentInspection(child.id, nodes, visible.slice(0, 3), [first]).artifacts, [first]);
  assert.deepEqual(buildAgentInspection(child.id, nodes, visible.slice(0, 5), [later]).artifacts, []);
  assert.deepEqual(buildAgentInspection(child.id, nodes, visible, [later]).artifacts, [later]);
  assert.deepEqual(buildAgentInspection(sibling.id, nodes, visible, [later]).artifacts, [later]);
});

test('the public Studio projection remains redacted when used for agent inspection', () => {
  const privateText = 'secret result and model context';
  const repository = 'superfly/sprites-js';
  const raw = { id: root.id, status: 'running', goal: privateText,
    nodes: [{ ...child, assignment: privateText }], artifacts: [], events: [{
      type: 'tool.finished', time: completedAt, nodeId: child.id,
      data: { name: 'github_read', status: 'completed', output: { connector: 'GitHub', repository,
        url: 'https://github.com/superfly/sprites-js/blob/main/README.md?hidden=secret', text: privateText } },
    }] };
  const review = studioRun(raw, repository);
  const inspection = buildAgentInspection(child.id, new Map(review.nodes.map((node) => [node.id, node])),
    review.events.map((event) => ({ key: String(event.sequence), event })));
  assert.equal(inspection.sources[0].event.data.output.url, 'https://github.com/superfly/sprites-js/blob/main/README.md');
  assert.doesNotMatch(JSON.stringify(inspection), /secret/);
});
