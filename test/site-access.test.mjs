import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import worker from '../deploy/cloudflare/worker.mjs';
import { renderOutput } from '../src/document-output.mjs';
import { prepareAttachments } from '../src/attachments.mjs';
import { studioExamples } from '../public/studio-examples.js';
import sharp from 'sharp';

const password = 'test-axis-demo+password!';
const serverFile = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const mockOllama = `globalThis.fetch = async (url) => {
  if (url !== 'http://127.0.0.1:11434/api/chat') throw new Error('Unexpected network request');
  return Response.json({ message: { content: JSON.stringify({ action: 'finish', summary: 'Access confirmed.' }) } });
};`;

async function unusedPort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startServer(t, model = mockOllama, { env, featured, recordings } = {}) {
  const port = await unusedPort();
  const origin = 'http://127.0.0.1:' + port;
  const dataDir = await mkdtemp(join(tmpdir(), 'axis-site-access-'));
  if (recordings) {
    const directory = join(dataDir, 'demo');
    await mkdir(directory);
    await Promise.all(Object.entries(recordings).map(([name, contents]) => writeFile(join(directory, name), contents)));
  }
  if (featured) {
    const db = new DatabaseSync(join(dataDir, 'runs.sqlite'));
    db.exec('CREATE TABLE runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL); CREATE TABLE review (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
    db.prepare('INSERT INTO runs VALUES (?, ?)').run(featured.id, JSON.stringify(featured));
    db.prepare('INSERT INTO review VALUES (1, ?)').run(JSON.stringify(featured));
    db.close();
  }
  const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(model), serverFile], {
    env: {
      AXIS_SITE_PASSWORD: password,
      BIND_ADDRESS: '127.0.0.1',
      DATA_DIR: dataDir,
      MODEL_BACKEND: 'ollama',
      MODEL_ID: 'test-model',
      OPERATOR_PORT: '0',
      OPERATOR_TOKEN: 'test-operator-signing-key',
      PORT: String(port),
      ...env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    try {
      await closed;
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const startupDeadline = Date.now() + 6_000;
  while (Date.now() < startupDeadline) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(200) }).catch(() => null);
    if (response?.ok) {
      await response.body.cancel();
      return (path, options = {}) => fetch(origin + path, {
        redirect: 'manual', signal: AbortSignal.timeout(2_000), ...options,
      });
    }
    await setTimeout(40);
  }
  assert.fail('Axis server did not start: ' + diagnostics);
}

function login(request, attemptedPassword, returnTo = '/', headers = {}) {
  return request('/unlock', {
    method: 'POST', headers,
    body: new URLSearchParams({ password: attemptedPassword, returnTo }),
  });
}

test('Demo and seekable recordings share the site password gate', { timeout: 18_000 }, async t => {
  const first = '/demo-media/recording-1.mp4';
  const empty = await startServer(t);
  const locked = await empty('/demo/');
  assert.equal(locked.status, 302);
  assert.equal(locked.headers.get('location'), '/unlock?next=%2Fdemo%2F');
  const signedIn = await login(empty, password, '/demo/');
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get('location'), '/demo/');
  const emptyCookie = signedIn.headers.get('set-cookie').split(';')[0];
  const emptyPage = await empty('/demo/', { headers: { Cookie: emptyCookie } });
  assert.equal(emptyPage.status, 200);
  const placeholder = await emptyPage.text();
  assert.equal([...placeholder.matchAll(/<article class="demo-recording">/g)].length, 3);
  assert.doesNotMatch(placeholder, /<video\b/);
  assert.equal((await empty(first, { headers: { Cookie: emptyCookie } })).status, 404);

  const request = await startServer(t, mockOllama, {
    recordings: { 'recording-1.mp4': '0123456789', 'recording-2.mp4': 'test movie', 'ignored.mp4': 'unlisted' },
  });
  assert.equal((await request(first)).status, 404);
  const unlocked = await login(request, password, '/demo');
  const headers = { Cookie: unlocked.headers.get('set-cookie').split(';')[0] };
  const catalog = await (await request('/demo', { headers })).text();
  assert.equal([...catalog.matchAll(/<video\b[^>]+controls playsinline/g)].length, 2);
  assert.doesNotMatch(catalog, /recording-3\.mp4|ignored\.mp4/);
  assert.equal((await request('/demo-media/ignored.mp4', { headers })).status, 404);

  const head = await request(first, { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(await head.text(), '');
  const partial = await request(first, { headers: { ...headers, Range: 'bytes=2-5' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-type'), 'video/mp4');
  assert.equal(partial.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(await partial.text(), '2345');
  const outside = await request(first, { headers: { ...headers, Range: 'bytes=10-' } });
  assert.equal(outside.status, 416);
  assert.equal(outside.headers.get('content-range'), 'bytes */10');
});

test('readiness verifies installed Ollama model without inference or a site session', async t => {
  for (const [modelName, expectedStatus, expectedPayload] of [
    ['test-model:latest', 200, 'ready'],
    ['a-different-model:latest', 503, 'not ready'],
  ]) {
    const request = await startServer(t, `globalThis.fetch = async (url) => {
      if (url !== 'http://127.0.0.1:11434/api/tags') throw new Error('Unexpected inference request');
      return Response.json({ models: [{ name: '${modelName}' }] });
    };`);
    const response = await request('/readyz');
    assert.equal(response.status, expectedStatus);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { status: expectedPayload });
    assert.equal((await request('/health')).status, 200);
  }
});

function compose(request, body, cookie) {
  return request('/api/studio/compose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(body),
  });
}

async function waitForRun(request, id, headers) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const response = await request('/api/studio?run=' + id, { headers });
    assert.equal(response.status, 200);
    const { current } = await response.json();
    if (current.status !== 'running') return current;
    await setTimeout(50);
  }
  assert.fail('Studio run did not reach a terminal state');
}

test('Workspace Guide examples launch two specialists through Studio', { timeout: 14_000 }, async t => {
  const request = await startServer(t);
  const unlocked = await login(request, password, '/studio');
  const cookie = unlocked.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie };
  for (const example of Object.values(studioExamples)) {
    const started = await compose(request, { goal: example.goal }, cookie);
    assert.equal(started.status, 202);
    const { id } = await started.json();
    const run = await waitForRun(request, id, headers);
    assert.equal(run.status, 'completed');
    const master = run.nodes.find(node => !node.parentId);
    const specialists = run.nodes.filter(node => node.parentId === master.id);
    assert.deepEqual(specialists.map(node => node.title), example.tasks.map(task => task.title));
    assert.ok(specialists.every(node => node.status === 'completed'));
    const launch = run.events.find(event => event.type === 'node.delegated' && event.nodeId === master.id);
    assert.deepEqual(launch.data.childIds, specialists.map(node => node.id));
  }
  const edited = await compose(request, { goal: studioExamples.workshop.goal + ' Do not delegate.' }, cookie);
  assert.equal(edited.status, 202);
  const { id } = await edited.json();
  const direct = await waitForRun(request, id, headers);
  assert.equal(direct.status, 'completed');
  assert.equal(direct.nodes.length, 1);
});

function assertBranding(html, mark) {
  assert.match(html, new RegExp('src="/brand/' + mark + '\\.png"'));
  assert.match(html, /rel="icon" href="\/favicon\.ico"/);
  assert.match(html, /rel="icon" href="\/brand\/favicon-16\.png" sizes="16x16"/);
  assert.match(html, /rel="icon" href="\/brand\/favicon-32\.png" sizes="32x32"/);
  assert.match(html, /rel="apple-touch-icon" href="\/brand\/apple-touch-icon\.png"/);
  assert.match(html, /rel="manifest" href="\/site\.webmanifest"/);
  assert.doesNotMatch(html, /data-icon="brand"/);
}

test('Studio analyzes an uploaded table and serves its verified PNG chart to the owning session', { timeout: 16_000 }, async t => {
  const decisions = [
    { action: 'tool', name: 'summarize_table', input: { id: 'file-1', columns: [2] } },
    { action: 'tool', name: 'calculate', input: { operation: 'sum', values: [3, 7] } },
    { action: 'tool', name: 'save_artifact', input: { name: 'totals.png', content: JSON.stringify({
      type: 'bar', title: 'Daily totals', labels: ['Monday', 'Tuesday'], values: [3, 7],
    }) } },
    { action: 'tool', name: 'verify_artifact', input: { name: 'totals.png', requiredText: [] } },
    { action: 'finish', summary: 'Calculated 10 and verified totals.png.' },
  ];
  const request = await startServer(t, `
    const decisions = ${JSON.stringify(decisions)};
    globalThis.fetch = async (url) => {
      if (url !== 'http://127.0.0.1:11434/api/chat') throw new Error('Unexpected network request');
      return Response.json({ message: { content: JSON.stringify(decisions.shift()) } });
    };
  `);
  const signedIn = await login(request, password, '/studio');
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie };
  const started = await compose(request, {
    goal: 'Create a bar chart as totals.png using the attached table. Verify totals.png. Work directly.',
    attachments: [{ name: 'totals.csv', content: Buffer.from('Day,Total\nMonday,3\nTuesday,7\n').toString('base64') }],
  }, cookie);
  assert.equal(started.status, 202);
  const run = await waitForRun(request, (await started.json()).id, headers);
  assert.equal(run.status, 'completed');
  const outputs = run.events.filter(event => event.type === 'tool.finished').map(event => event.data);
  assert.equal(outputs.find(output => output.name === 'summarize_table').output.statistics[0].sum, 10);
  assert.equal(outputs.find(output => output.name === 'calculate').output.result, 10);
  const receipt = outputs.find(output => output.name === 'verify_artifact').output;
  assert.equal(receipt.passed, true);
  assert.equal(receipt.width, 1200);
  const [chart] = run.artifacts;
  assert.equal(chart.sha256, receipt.sha256);
  assert.equal(chart.preview.kind, 'image');
  const image = await request(chart.url, { headers });
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.match(image.headers.get('content-disposition'), /^inline\b/);
  assert.equal(Buffer.from(await image.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const other = await login(request, password, '/studio');
  assert.equal((await request(chart.url, { headers: { Cookie: other.headers.get('set-cookie').split(';')[0] } })).status, 404);
});

test('site wall protects pages and run APIs and a valid login opens the composer', { timeout: 10_000 }, async t => {
  const featured = { id: '43752574-7524-4341-8e23-fe8a481e32d6', goal: 'Previous public example',
    status: 'completed', studioVisible: true, nodes: [], events: [], result: { summary: 'Previous example output' } };
  const request = await startServer(t, undefined, { featured });

  const home = await request('/');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('cache-control'), 'no-store');
  assert.equal(home.headers.get('referrer-policy'), 'same-origin');
  const unlockHtml = await home.text();
  assert.match(unlockHtml, /action="\/unlock" method="post"/);
  assertBranding(unlockHtml, 'axis-mark');
  assert.match(unlockHtml, /src="\/brand\/axis-mark\.png" alt="Axis Agent"/);
  const icon = await request('/favicon.ico');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/vnd.microsoft.icon');
  assert.equal(Buffer.from(await icon.arrayBuffer()).subarray(0, 4).toString('hex'), '00000100');
  const manifest = await request('/site.webmanifest');
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type'), /^application\/manifest\+json/);
  const { icons } = await manifest.json();
  assert.deepEqual(icons.map(({ sizes }) => sizes), ['192x192', '512x512']);
  for (const path of ['/brand/axis-mark.png', '/brand/axis-mark-inverse.png', '/brand/favicon-16.png',
    '/brand/favicon-32.png', '/brand/apple-touch-icon.png', ...icons.map(({ src }) => src)]) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const head = await request(path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  }
  for (const path of ['/studio', '/studio/', '/review', '/review/']) {
    const response = await request(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get('location'), '/unlock?next=' + encodeURIComponent(path));
  }
  for (const path of ['/api/review', '/api/studio', '/api/studio/events']) {
    const response = await request(path);
    assert.equal(response.status, 401, path);
    assert.match(response.headers.get('content-type'), /^application\/json/);
  }
  assert.equal((await request('/home.js')).status, 404);
  assert.equal((await request('/brand/unlisted.png')).status, 404);
  assert.equal((await request('/hacksgiving/axis-orbits.webp')).status, 404);
  assert.equal((await request('/axis-space.js')).status, 404);
  assert.equal((await request('/unlock.css')).status, 200);
  for (const [path, type] of [['/axis-ui.css', 'text/css'], ['/axis-ui.js', 'text/javascript']]) {
    const asset = await request(path);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), new RegExp('^' + type));
  }
  assert.equal((await compose(request, { goal: 'Try legacy authentication', accessCode: password })).status, 401);

  for (const wrongPassword of ['wrong-password', password + ' ']) {
    const response = await login(request, wrongPassword, '/studio');
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('set-cookie'), null);
    const html = await response.text();
    assert.match(html, /name="returnTo" value="\/studio"/);
    assert.equal(html.includes(wrongPassword), false, 'the password is never echoed');
  }
  assert.equal((await request('/studio')).status, 302);
  assert.equal((await request('/api/studio')).status, 401);
  assert.equal((await login(request, password, '/', { Origin: 'https://elsewhere.invalid' })).status, 403);

  const redirect = await login(request, password, '/studio');
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('location'), '/studio');
  const issued = redirect.headers.get('set-cookie');
  assert.match(issued, /^__Host-axis-session=/);
  assert.match(issued, /; Path=\/;/);
  assert.match(issued, /; HttpOnly; Secure; SameSite=Strict$/);
  assert.doesNotMatch(issued, /; Domain=/i);
  const [cookie] = issued.split(';');
  const original = cookie.at(-1);
  const tampered = cookie.slice(0, -1) + (original === 'A' ? 'B' : 'A');
  assert.equal((await request('/api/review', { headers: { Cookie: tampered } })).status, 401);
  assert.equal((await request('/api/review', { headers: { Cookie: cookie.replace('__Host-axis-session', '__Host-axis-studio') } })).status, 401);

  const headers = { Cookie: cookie };
  for (const [path, content] of [['/', /Happy <em>Hacksgiving!<\/em>/], ['/studio', /id="composer"/], ['/review', /Run review/]]) {
    const response = await request(path, { headers });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.match(html, content);
    assertBranding(html, path === '/studio' ? 'axis-mark-inverse' : 'axis-mark');
    assert.match(html, /aria-label="Axis Agent home"/);
    assert.doesNotMatch(html, /name="(?:password|accessCode)"/);
  }
  assert.equal((await request('/home.js', { headers })).status, 200);
  for (const [asset, mime] of [['axis-orbits.webp', 'image/webp'], ['fly.png', 'image/png']]) {
    const response = await request('/hacksgiving/' + asset, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mime);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
  const sceneModule = await request('/axis-space.js', { headers });
  assert.equal(sceneModule.status, 200);
  assert.match(await sceneModule.text(), /export function createAxisSpace/);
  assert.equal((await request('/api/review', { headers })).status, 200);
  const fresh = await (await request('/api/studio', { headers })).json();
  assert.deepEqual(fresh, { current: null, review: null });
  const preview = await (await request('/api/studio?featured=1', { headers })).json();
  assert.equal(preview.current.id, featured.id);
  assert.equal(preview.review.id, featured.id);
  const stream = await request('/api/studio/events', { headers });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  await stream.body.cancel();
  const started = await compose(request, { goal: 'Confirm that the session can start a run.' }, cookie);
  assert.equal(started.status, 202);
  const { id } = await started.json();
  const runUrl = '/api/studio?run=' + id;
  assert.equal((await request(runUrl, { headers })).status, 200);
  const secondLogin = await login(request, password, '//elsewhere.invalid/');
  assert.equal(secondLogin.status, 303);
  assert.equal(secondLogin.headers.get('location'), '/');
  const [secondCookie] = secondLogin.headers.get('set-cookie').split(';');
  assert.notEqual(secondCookie, cookie);
  assert.equal((await request(runUrl, { headers: { Cookie: secondCookie } })).status, 404);
});

test('private Studio keeps explicit no-tool instructions in every delegation', { timeout: 10_000 }, async t => {
  const request = await startServer(t, `
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      if (body.format.oneOf.some(variant => variant.properties.action.const === 'tool')) {
        return new Response(null, { status: 422 });
      }
      const delegate = body.messages[1].content.startsWith('Delegate') && body.messages.length === 2;
      const decision = delegate
        ? { action: 'delegate', tasks: [{ title: 'Echo', assignment: 'Return the supplied code VIOLET-83.' }] }
        : { action: 'finish', summary: 'VIOLET-83' };
      return Response.json({ message: { content: JSON.stringify(decision) } });
    };
  `);
  const loginResponse = await login(request, password, '/studio');
  const [cookie] = loginResponse.headers.get('set-cookie').split(';');
  const conflict = await compose(request, { goal: 'Save sample.txt. Do not use tools.' }, cookie);
  assert.equal(conflict.status, 400);
  assert.match((await conflict.json()).error, /Allow tools/);
  const started = await compose(request, { goal: 'Delegate the identifier. No tools.' }, cookie);
  assert.equal(started.status, 202);
  const { id } = await started.json();
  const run = await waitForRun(request, id, { Cookie: cookie });
  assert.equal(run.status, 'completed');
  assert.equal(run.nodes.length, 2);
  assert.ok(run.nodes.every(node => node.status === 'completed' && node.result.summary === 'VIOLET-83'));
  assert.equal(run.events.some(event => event.type === 'tool.started'), false);
});

test('private Studio can work directly with tools while delegation stays disabled', { timeout: 10_000 }, async t => {
  const request = await startServer(t, `
    let turn = 0;
    globalThis.fetch = async (url, options) => {
      const { format } = JSON.parse(options.body);
      const actions = format.oneOf.map(variant => variant.properties.action.const);
      if (actions.includes('delegate') || !actions.includes('tool')) return new Response(null, { status: 422 });
      const decisions = [
        { action: 'delegate', tasks: [{ title: 'Unexpected', assignment: 'Create the file' }] },
        { action: 'tool', name: 'save_artifact', input: { name: 'sample.txt', content: 'Worked directly.' } },
        { action: 'finish', summary: 'Saved sample.txt directly.' },
      ];
      return Response.json({ message: { content: JSON.stringify(decisions[turn++]) } });
    };
  `);
  const loginResponse = await login(request, password, '/studio');
  const [cookie] = loginResponse.headers.get('set-cookie').split(';');
  const started = await compose(request, { goal: 'Work directly. Save sample.txt.' }, cookie);
  assert.equal(started.status, 202);
  const { id } = await started.json();
  const run = await waitForRun(request, id, { Cookie: cookie });
  assert.equal(run.status, 'completed');
  assert.equal(run.nodes.length, 1);
  assert.equal(run.artifacts[0].name, 'sample.txt');
});

test('signed Studio voice relays an owned result and preserves spoken follow-up context', { timeout: 15_000 }, async t => {
  const agent = 'agent_fixturevoice123';
  const gateway = 'https://api.sprites.dev/v1/gateway/elevenlabs/test-voice';
  const signedUrl = 'wss://api.elevenlabs.io/v1/convai/conversation?agent_id=' + agent + '&conversation_signature=test-signature';
  const request = await startServer(t, `
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith(${JSON.stringify(gateway + '/v1/convai/conversation/get-signed-url?')})) {
        return Response.json({ signed_url: ${JSON.stringify(signedUrl)} });
      }
      if (url !== 'http://127.0.0.1:11434/api/chat') throw new Error('Unexpected voice network request');
      const { messages } = JSON.parse(options.body);
      const latest = messages.at(-1).content;
      if (latest.includes('again') &&
          !messages.some(message => message.role === 'assistant' && message.content === 'The fixture code is ORBIT-19.')) {
        return new Response(null, { status: 422 });
      }
      return Response.json({ message: { content: JSON.stringify({
        action: 'finish',
        summary: latest.includes('again') ? 'The fixture code is ORBIT-19.' : 'Completed the request.',
        artifact: 'The fixture code is ORBIT-19.',
      }) } });
    };
  `, { env: { ELEVENLABS_AGENT_ID: agent, ELEVENLABS_GATEWAY_URL: gateway } });
  const sessionPath = '/api/studio/voice/session';
  const replyPath = '/api/studio/voice/reply';
  const relayPath = '/api/studio/voice/relay/v1/chat/completions';
  const post = (path, body, cookie) => request(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
  assert.equal((await post(sessionPath, {})).status, 401);
  assert.equal((await post(relayPath, {})).status, 401);
  const loginResponse = await login(request, password, '/studio');
  const [cookie] = loginResponse.headers.get('set-cookie').split(';');
  const otherLogin = await login(request, password, '/studio');
  const [other] = otherLogin.headers.get('set-cookie').split(';');
  const opened = await post(sessionPath, {}, cookie);
  assert.equal(opened.status, 200);
  const session = await opened.json();
  assert.equal(session.signedUrl, signedUrl);
  assert.ok(session.sessionToken);
  const relayBody = message => ({ stream: true, messages: [{ role: 'user', content: message }],
    elevenlabs_extra_body: { axis_voice_session: session.sessionToken } });
  const acknowledgment = await post(relayPath, { ...relayBody('A spoken question'), stream: undefined });
  assert.match(acknowledgment.headers.get('content-type'), /^text\/event-stream/);
  assert.match(await acknowledgment.text(), /I heard you/);

  const started = await compose(request, { goal: 'Work directly. Remember the fixture code ORBIT-19.' }, cookie);
  assert.equal(started.status, 202);
  const { id } = await started.json();
  assert.equal((await waitForRun(request, id, { Cookie: cookie })).status, 'completed');
  assert.equal((await post(replyPath, { runId: id, sessionToken: session.sessionToken }, other)).status, 401);
  const prepared = await post(replyPath, { runId: id, sessionToken: session.sessionToken }, cookie);
  assert.equal(prepared.status, 200);
  const { message } = await prepared.json();
  const tampered = message.slice(0, -1) + (message.endsWith('A') ? 'B' : 'A');
  assert.equal((await post(relayPath, relayBody(tampered))).status, 404);
  const audioText = await post(relayPath, relayBody(message));
  assert.match(audioText.headers.get('content-type'), /^text\/event-stream/);
  const chunks = await audioText.text();
  assert.match(chunks, /The fixture code is ORBIT-19\./);
  assert.match(chunks, /data: \[DONE\]/);
  assert.equal((await compose(request, { goal: 'Recall it again.', previousRunId: id }, other)).status, 404);
  const followup = await compose(request, { goal: 'Work directly. Recall it again.', previousRunId: id }, cookie);
  assert.equal(followup.status, 202);
  const { id: nextId } = await followup.json();
  assert.equal((await waitForRun(request, nextId, { Cookie: cookie })).result.summary, 'The fixture code is ORBIT-19.');
});

test('private Studio uploads reach the model and return downloadable verified document formats', { timeout: 20_000 }, async t => {
  const request = await startServer(t, `
    const tool = (name, input) => ({ action: 'tool', name, input });
    let turn = 0;
    globalThis.fetch = async (url, options) => {
      if (url !== 'http://127.0.0.1:11434/api/chat') throw new Error('Unexpected network request');
      const messages = JSON.parse(options.body).messages;
      const history = JSON.stringify(messages);
      if (turn > 0 && !history.includes('Inventory marker 17')) throw new Error('PDF text did not reach the model');
      if (turn > 1 && !messages.some(message => message.images?.[0]?.startsWith('/9j/'))) {
        throw new Error('Photo did not reach the model with the Ollama images protocol');
      }
      if (turn === 6 && !history.includes('No successful save receipt exists for every requested file')) {
        throw new Error('The model was not told it needed the missing spreadsheet');
      }
      if (turn === 8 && !messages.at(-1).content.includes('remainingRequiredText')) {
        throw new Error('The model was not told it had skipped explicit text verification');
      }
      const decisions = [
        tool('read_attachment', {id:'file-1',section:1}),
        tool('read_attachment', {id:'file-2',section:1}),
        tool('save_artifact', {name:'report.pdf',content:'# Results\\nInventory marker 17'}),
        tool('verify_artifact', {name:'report.pdf',requiredText:[]}),
        tool('save_artifact', {name:'report.docx',content:'# Results\\nInventory marker 17'}),
        {action:'finish',summary:'Attempt to finish early.'},
        tool('save_artifact', {name:'report.xlsx',content:'Item,Count\\nInventory,17'}),
        {action:'finish',summary:'Attempt to skip the required text.'},
        tool('verify_artifact', {name:'report.pdf',requiredText:['Inventory marker 17']}),
        {action:'finish',summary:'Documents complete.'},
      ];
      return Response.json({ message: {content:JSON.stringify(decisions[turn++])} });
    };
  `);
  const first = await login(request, password);
  const second = await login(request, password);
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const otherCookie = second.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie };
  const inputPdf = (await renderOutput('source.pdf', '# Materials\nInventory marker 17')).bytes;
  const inputPhoto = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#e04a36' } }).png().toBuffer();
  const attachments = [
    { name: 'Source materials.pdf', content: inputPdf.toString('base64') },
    { name: 'Sample photo.png', content: inputPhoto.toString('base64') },
  ];
  assert.equal((await compose(request, { attachments })).status, 401);
  assert.equal((await compose(request, { attachments: [{ name: 'bad.pdf', content: 'YmFk' }] }, cookie)).status, 400);
  const start = await compose(request, {
    goal: 'Read both attached files. Save the three output files: report.pdf, report.docx, and report.xlsx. Verify report.pdf contains "Inventory marker 17".',
    attachments,
  }, cookie);
  assert.equal(start.status, 202);
  const { id } = await start.json();
  const run = await waitForRun(request, id, headers);
  assert.equal(run.status, 'completed', run.error);
  assert.deepEqual(run.attachments.map(item => item.name), attachments.map(item => item.name));
  assert.deepEqual(run.artifacts.map(item => item.name).sort(), ['report.docx', 'report.pdf', 'report.xlsx']);
  assert.ok(run.events.some(event => event.type === 'tool.finished' && event.data?.output?.passed));
  const attachmentEvents = run.events.filter(event => event.type === 'tool.finished' && event.data?.name === 'read_attachment');
  assert.equal(attachmentEvents.length, 2);
  assert.ok(attachmentEvents.every(event => event.data?.output?.fileId && !event.data.output.text && !event.data.output.images));

  for (const [index, item] of run.attachments.entries()) {
    const data = await request(item.downloadUrl, { headers });
    assert.equal(data.status, 200);
    assert.deepEqual(Buffer.from(await data.arrayBuffer()), [inputPdf, inputPhoto][index]);
    assert.equal((await request(item.url, { headers: { Cookie: otherCookie } })).status, 404);
  }
  for (const item of run.artifacts) {
    const downloaded = await request(item.downloadUrl, { headers });
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers.get('content-disposition'), /^attachment/);
    const data = Buffer.from(await downloaded.arrayBuffer());
    assert.equal(data.length, item.bytes);
    const [read] = await prepareAttachments([{ name: item.name, content: data.toString('base64') }]);
    assert.match(read.sections.flatMap(section => section.text).join(' '), /Inventory[\s\S]*17/);
    assert.equal((await request(item.url, { headers: { Cookie: otherCookie } })).status, 404);
  }
  const pdf = run.artifacts.find(item => item.name === 'report.pdf');
  const range = await request(pdf.url, { headers: { ...headers, Range: 'bytes=0-4' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), '%PDF-');
  assert.equal((await request(pdf.url)).status, 401);
});

test('edge forwards the unlock form and only the site session cookie', async t => {
  const endpoint = 'https://axisagent.cc';
  const cookie = '__Host-axis-session=test-session';
  const responseHeaders = { location: '/studio', 'set-cookie': cookie + '; Path=/; Secure; HttpOnly' };
  const forwarded = [];
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    forwarded.push({ url: String(url), request, body: request.body ? await new Response(request.body).text() : null });
    return new Response(null, { status: 303, headers: responseHeaders });
  });

  const loginResponse = await worker.fetch(new Request(endpoint + '/unlock', {
    method: 'POST', headers: { Origin: endpoint }, body: new URLSearchParams({ password, returnTo: '/studio' }),
  }));
  assert.equal(loginResponse.status, 303);
  assert.equal(loginResponse.headers.get('location'), '/studio');
  assert.equal(loginResponse.headers.get('set-cookie'), responseHeaders['set-cookie']);
  assert.equal(forwarded[0].request.redirect, 'manual');
  assert.equal(new URL(forwarded[0].url).pathname, '/unlock');
  assert.equal(new URLSearchParams(forwarded[0].body).get('password'), password);
  assert.equal(forwarded[0].request.headers.get('origin'), endpoint);

  const options = { headers: { Cookie: 'unrelated=value; ' + cookie, 'Last-Event-ID': 'run:1' } };
  for (const path of ['/review', '/api/studio/events', '/api/studio/files?run=sample&kind=artifact&name=report.pdf']) {
    await worker.fetch(new Request(endpoint + path, options));
    assert.equal(forwarded.at(-1).request.headers.get('cookie'), cookie);
    assert.equal(forwarded.at(-1).request.cache, 'no-store');
  }
  assert.equal(forwarded.at(-1).request.headers.get('last-event-id'), 'run:1');

  const relay = '/api/studio/voice/relay/v1/chat/completions';
  for (const path of ['/api/studio/voice/session', '/api/studio/voice/reply', relay]) {
    const response = await worker.fetch(new Request(endpoint + path, { method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', Origin: path === relay ? 'https://api.elevenlabs.io' : endpoint },
      body: '{"voice":true}' }));
    assert.equal(response.status, 303);
    assert.equal(forwarded.at(-1).body, '{"voice":true}');
    assert.equal(forwarded.at(-1).request.headers.get('cookie'), path === relay ? null : cookie);
  }
  assert.equal((await worker.fetch(new Request(endpoint + '/api/studio/voice/unknown'))).status, 404);
});
