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

const openaiGateway = 'https://api.sprites.dev/v1/gateway/openai/test-connector/v1/chat/completions';
const openaiEnv = { MODEL_BACKEND: 'gateway', MODEL_ID: 'gpt-6.2-sol', MODEL_GATEWAY_URL: openaiGateway };
const decision = JSON.stringify({ action: 'finish', summary: 'An OpenAI decision' });
const image = 'aGVsbG8=';
const imageMessages = [...messages, { role: 'user', content: 'Describe the image.', images: [image] }];

test('OpenAI gateway uses bounded standard reasoning and preserves image input in Chat Completions', async (t) => {
  const gateway = createProvider(openaiEnv);
  assert.equal(gateway.name, 'openai/gpt-6.2-sol');
  assert.equal(gateway.visualInput, true);
  const cancel = new AbortController();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), openaiGateway);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal, cancel.signal);
    assert.equal(options.headers.authorization, undefined);
    assert.deepEqual(JSON.parse(options.body), {
      model: 'gpt-6.2-sol',
      messages: [messages[0], { role: 'user', content: [
        { type: 'text', text: 'Describe the image.' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + image, detail: 'auto' } },
      ] }],
      reasoning_effort: 'medium',
      max_completion_tokens: 3600,
      response_format: { type: 'json_object' },
      service_tier: 'default',
      store: false,
    });
    return Response.json({ choices: [{ message: { content: decision }, finish_reason: 'stop' }] });
  });
  assert.equal(await gateway.complete({ messages: imageMessages, fileWork: true, signal: cancel.signal }), decision);
});

test('direct OpenAI sends its key only to the official Responses API and parses only output text', async (t) => {
  const direct = createProvider({
    MODEL_BACKEND: 'openai', MODEL_ID: 'gpt-6.1-terra', OPENAI_API_KEY: 'test-key',
    MODEL_REASONING_EFFORT: 'low', MODEL_MAX_COMPLETION_TOKENS: '850',
  });
  const mocked = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer test-key');
    if (!options.method) {
      assert.equal(String(url), 'https://api.openai.com/v1/models/gpt-6.1-terra');
      return Response.json({ id: 'gpt-6.1-terra' });
    }
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    assert.deepEqual(JSON.parse(options.body), {
      model: 'gpt-6.1-terra',
      input: [messages[0], { role: 'user', content: [
        { type: 'input_text', text: 'Describe the image.' },
        { type: 'input_image', image_url: 'data:image/jpeg;base64,' + image, detail: 'auto' },
      ] }],
      reasoning: { effort: 'low' },
      max_output_tokens: 850,
      text: { format: { type: 'json_object' } },
      service_tier: 'default',
      store: false,
    });
    return Response.json({ status: 'completed', output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: decision }] },
    ] });
  });
  assert.deepEqual(await Promise.all([direct.ready(), direct.ready()]), [true, true]);
  assert.equal(await direct.ready(), true);
  assert.equal(mocked.mock.callCount(), 1);
  assert.equal(await direct.complete({ messages: imageMessages }), decision);
});

test('OpenAI repeats only explicitly rate-limited requests and surfaces completion limits', async (t) => {
  const gateway = createProvider(openaiEnv);
  const mocked = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body).max_completion_tokens, 2400);
    if (mocked.mock.callCount() === 0) {
      return Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429, headers: { 'retry-after': '0' } });
    }
    return Response.json({ choices: [{ message: { content: decision }, finish_reason: 'length' }] });
  });
  await assert.rejects(gateway.complete({ messages }), /completion token limit/);
  assert.equal(mocked.mock.callCount(), 2);

  mocked.mock.mockImplementation(async () => Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 }));
  await assert.rejects(gateway.complete({ messages }), /quota or billing limit/);
  assert.equal(mocked.mock.callCount(), 3);

  mocked.mock.mockImplementation(async () => { throw new TypeError('Connection reset'); });
  await assert.rejects(gateway.complete({ messages }), /Connection reset/);
  assert.equal(mocked.mock.callCount(), 4);

  mocked.mock.mockImplementation(async () => new Response('Unavailable', { status: 503 }));
  await assert.rejects(gateway.complete({ messages }), /HTTP 503/);
  assert.equal(mocked.mock.callCount(), 5);
});

test('OpenAI readiness requires a successful model check or recent inference on an inference-only gateway', async (t) => {
  const gateway = createProvider(openaiEnv);
  const mocked = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'POST') return Response.json({ choices: [{ message: { content: decision } }] });
    assert.equal(String(url), 'https://api.sprites.dev/v1/gateway/openai/test-connector/v1/models/gpt-6.2-sol');
    return new Response('Method not allowed', { status: 405 });
  });
  assert.equal(await gateway.ready(), false);
  assert.equal(await gateway.complete({ messages }), decision);
  assert.equal(await gateway.ready(), true);
  assert.equal(mocked.mock.callCount(), 3);
});
