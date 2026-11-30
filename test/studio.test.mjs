import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createStudioFeed, studioEvent, studioRun } from '../src/studio.mjs';
import { createSiteSessions } from '../src/site-session.mjs';

const repository = 'superfly/sprites-js';
const runId = '4e8e6ded-9746-4256-87a8-d553c4c26147';
const master = '84b244ac-e4cb-4cb0-9937-7e068b8c1aff';
const specialist = '8d129a4f-7ea4-42c7-84cf-f36cf06b6b41';
const time = '2026-11-29T08:36:52.000Z';

test('site cookies are scoped to their issued session and revoked when the password changes', () => {
  assert.throws(() => createSiteSessions('', 'operator-signing-key'), /AXIS_SITE_PASSWORD/);
  const sessions = createSiteSessions('original-demo-site-password', 'operator-signing-key');
  assert.equal(sessions.accepts('incorrect-demo-site-password'), false);
  assert.equal(sessions.accepts('original-demo-site-password'), true);
  const issued = sessions.issue();
  const cookie = issued.cookie.split(';')[0];
  assert.match(cookie, /^__Host-axis-session=/);
  assert.match(issued.cookie, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal(sessions.read(cookie), issued.id);
  assert.equal(sessions.read(cookie.replace(issued.id, master)), null);
  assert.equal(sessions.read('__Host-axis-session=invalid'), null);
  assert.equal(sessions.read(cookie.replace('axis-session', 'axis-studio')), null);
  const rotated = createSiteSessions('replacement-demo-site-password', 'operator-signing-key');
  assert.equal(rotated.read(cookie), null);
});

test('live projections preserve decisions and evidence without carrying private run fields', () => {
  const privateText = 'private prompt and connector token';
  const node = { id: specialist, parentId: master, depth: 1, title: 'SDK writer', status: 'running',
    assignment: privateText, result: { summary: privateText } };
  const events = [{
    type: 'node.created', at: time, nodeId: specialist, data: { node },
  }, {
    type: 'tool.finished', time, nodeId: specialist, data: {
      name: 'github_read', status: 'completed', input: privateText, durationMs: 57,
      output: {
        connector: 'GitHub', repository,
        url: 'https://github.com/superfly/sprites-js/blob/main/README.md?token=private#secret',
        sourceUrl: 'https://github.com/other/private/blob/main/secret',
        text: privateText, sha: 'a'.repeat(40),
      },
    },
  }];
  const run = studioRun({ id: runId, goal: privateText, status: 'running', nodes: [node], events,
    artifacts: [{ name: 'evidence.md', content: privateText }] }, repository);
  assert.equal(run.nodes[0].title, 'SDK writer');
  assert.equal(run.events[0].time, time);
  assert.deepEqual(run.events.map(({ sequence }) => sequence), [1, 2]);
  assert.equal(run.events[1].data.output.url, 'https://github.com/superfly/sprites-js/blob/main/README.md');
  assert.equal(run.events[1].data.output.sha, 'a'.repeat(40));
  assert.equal(run.events[1].data.output.sourceUrl, undefined);
  assert.deepEqual(run.artifacts, []);
  assert.doesNotMatch(JSON.stringify(run), /private|secret|token/);
});

test('table receipts expose bounded statistics only to the owning run projection', () => {
  const event = { type: 'tool.finished', data: { name: 'summarize_table', output: {
    id: 'file-1', tableName: 'Private sheet', rowCount: 16,
    statistics: [{ count: 16, sum: 72, label: 'Internal total', min: -5, text: 'private cell content' }],
  } } };
  const shared = studioEvent(event, 1, repository);
  assert.equal(shared.data.output.statistics, undefined);
  assert.doesNotMatch(JSON.stringify(shared), /Private sheet|Internal total|private cell content/);
  const owned = studioEvent(event, 1, repository, true);
  assert.equal(owned.data.output.statistics[0].sum, 72);
  assert.equal(owned.data.output.statistics[0].min, -5);
  assert.equal(owned.data.output.tableName, 'Private sheet');
  assert.doesNotMatch(JSON.stringify(owned), /private cell content/);
});

test('SSE snapshots and resumed activity preserve journal order', { timeout: 5000 }, async (t) => {
  const first = studioEvent({ type: 'run.started', time, data: { status: 'running' } }, 1, repository);
  const second = studioEvent({ type: 'model.started', time, nodeId: master, data: { turn: 1 } }, 2, repository);
  const third = studioEvent({ type: 'model.finished', time, nodeId: master,
    data: { turn: 1, status: 'completed', durationMs: 712 } }, 3, repository);
  const state = { current: { id: runId, status: 'running', events: [first, second] }, review: null };
  const feed = createStudioFeed(() => state);
  const server = createServer((req, res) => feed.open(req, res, {}, null, true)).listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const response = await fetch('http://127.0.0.1:' + server.address().port, {
    headers: { 'last-event-id': runId + ':1' }, signal: AbortSignal.timeout(4000),
  });
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let received = '';
  const readUntil = async (pattern) => {
    while (!pattern.test(received)) {
      const { value, done } = await reader.read();
      assert.equal(done, false, 'stream closed before the expected activity');
      received += value;
    }
  };
  await readUntil(/"sequence":2[^\n]*\n\n/);
  feed.activity(runId, third);
  await readUntil(/"sequence":3[^\n]*\n\n/);
  await reader.cancel();
  const frames = received.trim().split('\n\n');
  assert.equal(frames.length, 4);
  assert.match(frames[1], /^event: snapshot/);
  assert.match(frames[2], new RegExp('^id: ' + runId + ':2\nevent: activity'));
  assert.match(frames[3], new RegExp('^id: ' + runId + ':3\nevent: activity'));
  assert.match(frames[3], /"durationMs":712/);
});

test('private and featured activity stay scoped and a fresh Studio receives an empty snapshot', { timeout: 5000 }, async (t) => {
  const feed = createStudioFeed((run, featured) => ({ current: run, review: featured ? { id: master } : null }));
  const server = createServer((req, res) => {
    const privateRun = req.url === '/private';
    return feed.open(req, res, {}, privateRun ? { id: runId, status: 'running', events: [] } : null, req.url === '/featured');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const getReader = async (path) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + path,
      { signal: AbortSignal.timeout(4000) });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    return { reader, text: '' };
  };
  async function readThrough(stream, marker) {
    while (!stream.text.includes(marker)) {
      const { done, value } = await stream.reader.read();
      assert.equal(done, false);
      stream.text += value;
    }
  }
  const [publicStream, privateStream, idleStream] = await Promise.all([getReader('/featured'), getReader('/private'), getReader('/')]);
  await Promise.all([readThrough(publicStream, 'event: snapshot'), readThrough(privateStream, 'event: snapshot'),
    readThrough(idleStream, '{"current":null,"review":null}')]);
  feed.activity(runId, { sequence: 1, marker: 'private-stream-event' }, true);
  feed.activity(master, { sequence: 1, marker: 'public-stream-event' });
  await Promise.all([readThrough(publicStream, 'public-stream-event'), readThrough(privateStream, 'private-stream-event')]);
  assert.doesNotMatch(publicStream.text, /private-stream-event/);
  assert.doesNotMatch(privateStream.text, /public-stream-event/);
  await Promise.all([publicStream.reader.cancel(), privateStream.reader.cancel(), idleStream.reader.cancel()]);
});
