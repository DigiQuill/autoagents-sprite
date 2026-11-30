import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioVoice, StudioVoiceError } from '../src/voice.mjs';

const agentId = 'agent_axistest001';
const gateway = 'https://api.sprites.dev/v1/gateway/elevenlabs/axis-voice-fixture';
const signedUrl = 'wss://api.elevenlabs.io/v1/convai/conversation?agent_id=' + agentId + '&conversation_signature=test-signature';
const env = { ELEVENLABS_AGENT_ID: agentId, ELEVENLABS_GATEWAY_URL: gateway };
const silent = () => {};

test('mints a single-use voice URL through the Sprite native ElevenLabs connector', async () => {
  let calls = 0;
  const voice = createStudioVoice({ env, fetchImpl(url, init) {
    calls++;
    assert.equal(url.origin + url.pathname, gateway + '/v1/convai/conversation/get-signed-url');
    assert.deepEqual(Object.fromEntries(url.searchParams), { agent_id: agentId, include_conversation_id: 'true' });
    assert.equal(init.headers.accept, 'application/json');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['xi-api-key'], undefined);
    return Response.json({ signed_url: signedUrl, conversation_id: 'test-conversation' });
  } });
  assert.equal(await voice.available(), true);
  assert.deepEqual(await voice.session(), { signedUrl });
  assert.deepEqual(await voice.session(), { signedUrl });
  assert.equal(calls, 2, 'signed URLs are fetched for every session');
});

test('discovers one authorized native connector and shares only its discovery request', async () => {
  let discoveries = 0;
  let sessions = 0;
  const voice = createStudioVoice({ env: { ELEVENLABS_AGENT_ID: agentId }, async fetchImpl(url) {
    if (String(url).endsWith('/gateway/list')) {
      discoveries++;
      return Response.json({ connections: [
        { provider: 'github', gateway_base_url: 'https://api.sprites.dev/v1/gateway/github/other' },
        { provider: 'elevenlabs', gateway_base_url: gateway },
      ] });
    }
    sessions++;
    assert.equal(url.origin + url.pathname, gateway + '/v1/convai/conversation/get-signed-url');
    return Response.json({ signed_url: signedUrl });
  } });
  assert.deepEqual(await Promise.all([voice.session(), voice.session()]), [{ signedUrl }, { signedUrl }]);
  assert.equal(discoveries, 1);
  assert.equal(sessions, 2);
});

test('rejects missing configuration, ambiguous discovery and foreign gateway URLs', async () => {
  const invalid = createStudioVoice({ env: { ...env, ELEVENLABS_GATEWAY_URL: 'https://outside.test/v1/gateway/elevenlabs/example' },
    diagnose: silent, fetchImpl: assert.fail });
  assert.equal(await invalid.available(), false);
  await assert.rejects(invalid.session(), { name: 'StudioVoiceError', status: 503 });
  const unconfigured = createStudioVoice({ env: {}, diagnose: silent, fetchImpl: assert.fail });
  assert.equal(await unconfigured.available(), false);
  await assert.rejects(unconfigured.session(), { name: 'StudioVoiceError', status: 503 });
  const ambiguous = createStudioVoice({ env: { ELEVENLABS_AGENT_ID: agentId }, diagnose: silent, fetchImpl(url) {
    assert.equal(url, 'https://api.sprites.dev/v1/gateway/list');
    return Response.json({ connections: [
      { provider: 'elevenlabs', gateway_base_url: gateway },
      { provider: 'elevenlabs', gateway_base_url: gateway + 'other' },
    ] });
  } });
  await assert.rejects(ambiguous.session(), { name: 'StudioVoiceError', status: 503 });
});

test('validates the signed URL host, path, target agent and authorization', async t => {
  for (const value of [
    'https://api.elevenlabs.io/v1/convai/conversation?agent_id=' + agentId + '&conversation_signature=x',
    signedUrl.replace('api.elevenlabs.io', 'outside.test'),
    signedUrl.replace('/conversation?', '/unrelated?'),
    signedUrl.replace(agentId, 'agent_anotheraccount'),
    signedUrl.split('&', 1)[0],
  ]) {
    await t.test(value.replace(/conversation_signature=[^&]+/, 'conversation_signature=redacted'), async () => {
      const voice = createStudioVoice({ env, diagnose: silent, fetchImpl: () => Response.json({ signed_url: value }) });
      await assert.rejects(voice.session(), { name: 'StudioVoiceError', status: 502 });
    });
  }
});

test('maps connector failures to safe messages without copying provider credentials or details', async () => {
  const logs = [];
  const voice = createStudioVoice({ env, diagnose: message => logs.push(message), fetchImpl: () => Response.json({
    detail: { status: 'missing_permissions', message: 'secret request detail' },
  }, { status: 403 }) });
  await assert.rejects(voice.session(), error => {
    assert.ok(error instanceof StudioVoiceError);
    assert.equal(error.status, 503);
    assert.doesNotMatch(error.message, /secret|permissions/);
    return true;
  });
  assert.deepEqual(logs, ['ElevenLabs signed URL returned HTTP 403 (missing_permissions)']);
  const exhausted = createStudioVoice({ env, diagnose: silent, fetchImpl: () => Response.json({
    detail: { status: 'quota_exceeded' },
  }, { status: 403 }) });
  await assert.rejects(exhausted.session(), { name: 'StudioVoiceError', status: 429 });
  const controller = new AbortController();
  controller.abort();
  const cancelled = createStudioVoice({ env, diagnose: silent, fetchImpl: assert.fail });
  await assert.rejects(cancelled.session({ signal: controller.signal }), { name: 'StudioVoiceError', status: 408 });
});
