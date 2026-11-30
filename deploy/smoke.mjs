import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const apex = 'https://axisagent.cc';
const www = 'https://www.axisagent.cc';
const sprite = 'https://mcp-autoagents-hacksgiving-b4yjd.sprites.app';
const gatedPaths = ['/studio', '/demo', '/demo/'];
const entryPaths = ['/', ...gatedPaths, '/health', '/readyz'];
const probeQuery = '?availability=axis%20probe&source=web';

function request(origin, path) {
  return fetch(new URL(path, origin), { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
}

async function checkEntryRedirects(origin) {
  await Promise.all(entryPaths.map(async (path) => {
    const targetPath = path + probeQuery;
    const response = await request(origin, targetPath);
    await response.body?.cancel();
    assert.equal(response.status, 307, `Expected a direct Sprite redirect for ${path}`);
    assert.equal(response.headers.get('location'), new URL(targetPath, sprite).href, `Redirect changed the target for ${path}`);
  }));
}

async function checkGate(path) {
  let response = await request(sprite, path);
  if (path !== '/') {
    const unlockPath = '/unlock?next=' + encodeURIComponent(path);
    const location = response.headers.get('location');
    await response.body?.cancel();
    assert.equal(response.status, 302, `Expected ${path} to redirect to the password screen`);
    assert.equal(location, unlockPath, `${path} redirected away from the direct Sprite login`);
    response = await request(sprite, unlockPath);
  }
  assert.equal(response.status, 200, `${path} did not return the password screen`);
  assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/i);
  assert.match(await response.text(), /<input\b[^>]*\btype="password"/i, 'Password input missing');
}

async function checkJson(path, expectedStatus, property, expectedValue) {
  const response = await request(sprite, path);
  assert.equal(response.status, expectedStatus, `Unexpected HTTP status for ${path}`);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i, `Expected JSON for ${path}`);
  const body = await response.json();
  assert.equal(body?.[property], expectedValue, `Unexpected ${property} for ${path}`);
}

async function checkSprite() {
  await checkGate('/');
  await Promise.all(gatedPaths.map(checkGate));
  await checkJson('/api/studio', 401, 'error', 'Unlock Axis Agent to continue.');
  await checkJson('/health', 200, 'status', 'ok');
  await checkJson('/readyz', 200, 'status', 'ready');
}

async function checkAvailability(label, probe) {
  const start = performance.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await probe();
      console.log(`${label} passed in ${Math.round(performance.now() - start)} ms.`);
      return;
    } catch (error) {
      if (attempt === 1) throw new Error(`${label} failed. ${error.message}`, { cause: error });
      await delay(2_000);
    }
  }
}

const results = await Promise.allSettled([
  checkAvailability('Axis domain', () => checkEntryRedirects(apex)),
  checkAvailability('Axis www', () => checkEntryRedirects(www)),
  checkAvailability('Direct Sprite', checkSprite),
]);
for (const result of results) {
  if (result.status === 'rejected') {
    console.error(result.reason.message);
    process.exitCode = 1;
  }
}
