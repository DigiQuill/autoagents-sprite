import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createProvider } from '../src/provider.mjs';

const provider = createProvider({ MODEL_BACKEND: 'ollama', MODEL_ID: 'qwen-local-test' });
const messages = [{ role: 'system', content: 'Use JSON.' }];

test('an Ollama request recovers from a transient HTTP response and socket failure', async (t) => {
  const expected = JSON.stringify({ action: 'finish', summary: 'Recovered decision' });
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    attempts++;
    assert.equal(JSON.parse(options.body).model, 'qwen-local-test');
    if (attempts === 1) return new Response('Model unavailable', { status: 503 });
    if (attempts === 2) throw new TypeError('Connection reset');
    return Response.json({ message: { content: expected } });
  });
  assert.equal(await provider.complete({ messages }), expected);
  assert.equal(attempts, 3);
});

test('Ollama does not repeat an invalid request or an aborted retry', async (t) => {
  let attempts = 0;
  const mocked = t.mock.method(globalThis, 'fetch', async () => {
    attempts++;
    return new Response('Invalid request', { status: 400 });
  });
  await assert.rejects(provider.complete({ messages }), /HTTP 400/);
  assert.equal(attempts, 1);
  const cancel = new AbortController();
  mocked.mock.mockImplementation(async () => {
    attempts++;
    setTimeout(() => cancel.abort(), 20);
    return new Response('Model unavailable', { status: 503 });
  });
  await assert.rejects(provider.complete({ messages, signal: cancel.signal }), { name: 'AbortError' });
  assert.equal(attempts, 2);
});
