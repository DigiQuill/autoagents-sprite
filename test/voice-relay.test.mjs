import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceRelay, speakableRun } from '../src/voice-relay.mjs';

test('voice reply capabilities are scoped to one signed session and expire', () => {
  let time = 1_796_014_000_000;
  const relay = createVoiceRelay('local voice fixture', () => time);
  const owner = '61e65159-1d64-4f5e-a09c-22ce117df1fc';
  const run = '058243a1-8ce2-440e-8de9-6a43dbf0831d';
  const token = relay.issue(owner);
  const session = relay.read(token);
  const message = relay.reply(session, run);
  assert.equal(session.owner, owner);
  assert.equal(relay.readReply(session, message), run);
  assert.equal(relay.readReply(relay.read(relay.issue(owner)), message), null);
  time += 21 * 60_000;
  assert.equal(relay.read(token), null);
});

test('the spoken run summary preserves signed numbers and arithmetic symbols', () => {
  const run = { status: 'completed', result: { summary: '# Result\n-3, followed by **4*3**. The code is `AX-6`.' } };
  assert.equal(speakableRun(run), 'Result -3, followed by 4*3. The code is AX-6.');
  assert.equal(speakableRun({ ...run, status: 'running' }), '');
});

test('speaks the actual inline answer and summarizes file-producing runs', () => {
  const run = { status: 'completed', result: { summary: 'Completed the request.', artifact: '# Voice channel ready.' } };
  assert.equal(speakableRun(run), 'Voice channel ready.');
  assert.equal(speakableRun({ ...run, artifacts: [{ name: 'report.pdf' }] }), 'Completed the request.');
});
