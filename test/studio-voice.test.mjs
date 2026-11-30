import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { createStudioVoice } from '../public/studio-voice.js';

function control() {
  return Object.assign(new EventTarget(), { dataset: {}, attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, value); } });
}

function fakeBrowser(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, name, prior) : delete globalThis[name]);
  }
}

async function until(condition) {
  const deadline = Date.now() + 1_500;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'voice state did not transition');
    await delay(4);
  }
}

test('Studio voice mutes during each run, speaks the owned result, and passes private follow-up context', async t => {
  const window = new EventTarget();
  const document = new EventTarget();
  const button = control();
  const status = control();
  const calls = [];
  const messageQueue = [];
  const transcriptQueue = [];
  const mute = [];
  let ends = 0;
  let handlers;
  const session = {
    setMicMuted(value) { mute.push(value); },
    sendUserMessage(message) { messageQueue.push(message); },
    sendUserActivity() {},
    async endSession() { ends++; },
  };
  fakeBrowser(t, { window, document, navigator: { mediaDevices: { getUserMedia() {} } },
    AudioWorkletNode: function () {},
    ElevenLabsClient: { Conversation: { async startSession(options) { handlers = options; return session; } } },
    async fetch(path, options) {
      calls.push([path, JSON.parse(options.body)]);
      return Response.json(path.endsWith('/session') ? { signedUrl: 'wss://api.elevenlabs.io/example', sessionToken: 'test-session' }
        : { message: 'AXIS_REPLY:fixture' });
    },
  });
  const voice = createStudioVoice({ button, status, canStart: () => '', async sendTranscript(text, context) {
    transcriptQueue.push([text, context]);
    return transcriptQueue.length === 1 ? 'first-run' : 'second-run';
  } });
  t.after(() => voice.reset());
  const stage = () => button.dataset.voiceState;
  const speech = message => handlers.onMessage({ role: 'user', message });
  const chooseRun = (id, status) => window.dispatchEvent(new CustomEvent('axis:run-updated', { detail: { id, status } }));
  button.dispatchEvent(new Event('click'));
  await until(() => stage() === 'listening');
  assert.deepEqual(calls, [['/api/studio/voice/session', {}]]);
  assert.equal(handlers.connectionType, 'websocket');
  assert.deepEqual(handlers.customLlmExtraBody, { axis_voice_session: 'test-session' });
  for (const path of [handlers.workletPaths.rawAudioProcessor, handlers.workletPaths.audioConcatProcessor, handlers.libsampleratePath]) {
    assert.match(path, /^\/vendor\/elevenlabs\/.+\.js$/);
  }
  assert.equal(mute.at(-1), false);
  speech('AXIS_REPLY:echo');
  handlers.onMessage({ role: 'assistant', message: 'Voice response' });
  assert.deepEqual(transcriptQueue, []);
  speech('Write a checklist.');
  speech('Double transcript.');
  await until(() => status.textContent.startsWith('Axis is working.'));
  assert.equal(mute.at(-1), true);
  assert.deepEqual(transcriptQueue, [['Write a checklist.', undefined]]);
  chooseRun('another-run', 'completed');
  chooseRun('first-run', 'running');
  assert.equal(messageQueue.length, 0);
  chooseRun('first-run', 'completed');
  await until(() => messageQueue.length === 1);
  assert.deepEqual(calls.at(-1), ['/api/studio/voice/reply', { runId: 'first-run', sessionToken: 'test-session' }]);
  assert.equal(mute.at(-1), true);
  assert.deepEqual(messageQueue, ['AXIS_REPLY:fixture']);
  handlers.onModeChange({ mode: 'speaking' });
  assert.equal(stage(), 'speaking');
  handlers.onModeChange({ mode: 'listening' });
  assert.equal(mute.at(-1), false);
  speech('Add a final check.');
  await until(() => transcriptQueue.length === 2);
  assert.deepEqual(transcriptQueue.at(-1), ['Add a final check.', 'first-run']);
  button.dispatchEvent(new Event('click'));
  assert.equal(stage(), 'idle');
  assert.equal(ends, 1);
  chooseRun('second-run', 'completed');
  await delay(5);
  assert.equal(messageQueue.length, 1);
});

test('a canceled pending voice connection does not leave an open microphone', async t => {
  const button = control();
  const status = control();
  let finishStarting;
  let ends = 0;
  fakeBrowser(t, { window: new EventTarget(), document: new EventTarget(), navigator: { mediaDevices: { getUserMedia() {} } },
    AudioWorkletNode: function () {},
    ElevenLabsClient: { Conversation: { startSession() { return new Promise(resolve => { finishStarting = resolve; }); } } },
    async fetch() { return Response.json({ signedUrl: 'wss://api.elevenlabs.io/example', sessionToken: 'test-session' }); },
  });
  const voice = createStudioVoice({ button, status, canStart: () => '', sendTranscript: () => assert.fail('unexpected transcript') });
  t.after(() => voice.reset());
  button.dispatchEvent(new Event('click'));
  await until(() => finishStarting);
  button.dispatchEvent(new Event('click'));
  assert.equal(button.dataset.voiceState, 'idle');
  finishStarting({ setMicMuted: value => assert.equal(value, true), async endSession() { ends++; } });
  await until(() => ends === 1);
  assert.equal(button.dataset.voiceState, 'idle');
});
