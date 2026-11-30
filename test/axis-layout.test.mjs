import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spatialLayout } from '../public/axis-layout.js';

const node = (id, parentId = null) => ({ id, parentId });
const coords = ({ x, y, z }) => [x, y, z];

test('Studio positions delegations on both sides of all three physical axes', () => {
  const names = ['+X', '+Y', '+Z', '-X', '-Y', '-Z'];
  const positions = spatialLayout([node('master'), ...names.map(id => node(id, 'master'))]);

  assert.deepEqual(positions.get('master'), { x: 0, y: 0, z: 0, axis: 'origin' });
  for (const [index, id] of names.entries()) {
    const position = positions.get(id);
    const expected = [0, 0, 0];
    expected[index % 3] = index > 2 ? -3.8 : 3.8;
    assert.deepEqual(coords(position), expected);
    assert.equal(position.axis, id);
  }
});

test('growing a nested run preserves prior positions and avoids spatial collisions', () => {
  const nodes = [node('master'), node('research', 'master'), node('extract', 'research'),
    node('source', 'extract'), node('write', 'master'), node('check', 'write'),
    node('verify', 'master'), node('save', 'master')];
  const final = spatialLayout(nodes);

  for (let count = 1; count <= nodes.length; count++) {
    const current = spatialLayout(nodes.slice(0, count).map(item => ({ ...item, status: 'running' })));
    for (const [id, position] of current) assert.deepEqual(position, final.get(id));
  }

  assert.deepEqual(coords(final.get('extract')), [3.8, 0, 3.8]);
  assert.deepEqual(coords(final.get('source')), [3.8, -3.8, 3.8]);
  assert.equal(new Set([...final.values()].map(position => coords(position).join(','))).size, nodes.length);
});

test('incomplete journals and saturated branches retain a space for each agent', () => {
  const nodes = [node('early', 'research'), node('master'), node('research', 'master'),
    node('orphan', 'missing'), node('orphan-child', 'orphan'),
    ...Array.from({ length: 59 }, (_, index) => node(`extra-${index}`, 'master'))];
  const positions = spatialLayout(nodes);

  assert.deepEqual(coords(positions.get('early')), [3.8, 0, 3.8]);
  assert.ok(positions.get('orphan-child'));
  assert.equal(positions.size, 64);
  assert.equal(new Set([...positions.values()].map(position => coords(position).join(','))).size, nodes.length);
  assert.deepEqual(spatialLayout([]), new Map());
});
