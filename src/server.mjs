import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { runAgent } from './engine.mjs';
import { createProvider } from './provider.mjs';
import { holdSprite } from './sprite.mjs';
import { createStudioFeed, studioEvent, studioRun } from './studio.mjs';
import { createSiteSessions } from './site-session.mjs';
import { createTools } from './tools.mjs';
import { prepareAttachments } from './attachments.mjs';
import { artifactType, listRunArtifacts, maxUploadBodyBytes, readArtifact, readInput, storeRunInputs } from './run-files.mjs';
import { prohibitsDelegation, prohibitsTools, requestedOutputs } from './requested-outputs.mjs';
import { createStudioVoice } from './voice.mjs';
import { createVoiceRelay, speakableRun, voiceCompletion, voiceRelayPath, voiceRunAnswer, voiceUserMessage } from './voice-relay.mjs';
import { studioExamples } from '../public/studio-examples.js';

const dataDir = resolve(process.env.DATA_DIR || './data');
const port = Number(process.env.PORT || 8080);
const operatorPort = Number(process.env.OPERATOR_PORT || 8081);
if (operatorPort === port) throw new Error('OPERATOR_PORT must differ from PORT.');
const operatorToken = process.env.OPERATOR_TOKEN;
if (typeof operatorToken !== 'string' || operatorToken.length < 24) {
  throw new Error('OPERATOR_TOKEN must be at least 24 characters.');
}
const hash = (value) => createHash('sha256').update(value).digest();
const operatorDigest = hash('Bearer ' + operatorToken);
const siteSessions = createSiteSessions(process.env.AXIS_SITE_PASSWORD, operatorToken);
const voice = createStudioVoice();
const voiceRelay = createVoiceRelay(hash('voice:' + operatorToken + ':' + process.env.AXIS_SITE_PASSWORD));
const voiceSessionPath = '/api/studio/voice/session';
const voiceReplyPath = '/api/studio/voice/reply';
const voiceCounters = new Map();
const runIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const siteOrigins = new Set(['https://axisagent.cc', 'https://mcp-autoagents-hacksgiving-b4yjd.sprites.app',
  'http://localhost:' + port, 'http://127.0.0.1:' + port]);
const pagePaths = new Set(['/', '/studio', '/studio/', '/review', '/review/', '/demo', '/demo/']);
const demoDirectory = join(dataDir, 'demo');
const demoRecordings = [
  { filename: 'recording-1.mp4', title: 'Research an SDK with specialists' },
  { filename: 'recording-2.mp4', title: 'Turn a CSV into a verified chart' },
  { filename: 'recording-3.mp4', title: 'Recording 3' },
];
const demoMedia = new Map(demoRecordings.map(({ filename }) => ['/demo-media/' + filename, join(demoDirectory, filename)]));
const examplesByGoal = new Map(Object.values(studioExamples).map(example => [example.goal, example]));
const limits = {
  maxDepth: Number(process.env.MAX_DEPTH || 3),
  minCompletedDepth: Number(process.env.MIN_COMPLETED_DEPTH || 0),
  maxNodes: Number(process.env.MAX_NODES || 12),
  maxConcurrency: Number(process.env.MAX_CONCURRENCY || 4),
  timeoutMs: Number(process.env.RUN_TIMEOUT_MS || 12 * 60_000),
};

const provider = createProvider();
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const workspace = (id) => join(dataDir, 'runs', id);
createTools(workspace('configuration-check'));
const database = new DatabaseSync(join(dataDir, 'runs.sqlite'));
database.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS review (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
`);
const saveRun = database.prepare('INSERT INTO runs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
const findRun = database.prepare('SELECT payload FROM runs WHERE id = ?');
const getReview = database.prepare('SELECT payload FROM review WHERE id = 1');
const checkStorage = database.prepare('SELECT id FROM review WHERE id = 1');
const saveReview = database.prepare('INSERT INTO review VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
const getStudioRun = database.prepare(`
  SELECT payload FROM runs WHERE json_extract(payload, '$.studioVisible') = 1
  ORDER BY json_extract(payload, '$.startedAt') DESC LIMIT 1
`);
const pending = database.prepare("SELECT payload FROM runs WHERE json_extract(payload, '$.status') = 'running'").all();
const now = () => new Date().toISOString();
const publicRepository = 'superfly/sprites-js';
const exampleUrl = (file) => new URL('../examples/' + file, import.meta.url);
const liveExample = process.env.STUDIO_LIVE_ENABLED === '1' && process.env.GITHUB_REPOSITORY === publicRepository
  ? {
      goal: (await readFile(exampleUrl('sdk-brief.txt'), 'utf8')).trim(),
      deliverable: JSON.parse(await readFile(exampleUrl('sdk-deliverable.json'), 'utf8')),
    }
  : null;

function journal(row) {
  return row ? JSON.parse(row.payload) : null;
}

function studioSnapshot(run = null, featured = false) {
  if (run) return { current: studioRun(run, publicRepository, true), review: null };
  if (!featured) return { current: null, review: null };
  const active = studioRun(journal(getStudioRun.get()), publicRepository);
  const reviewed = journal(getReview.get());
  const recorded = reviewed && journal(findRun.get(reviewed.id));
  const review = reviewed ? { ...reviewed,
    events: (recorded?.events ?? reviewed.events).map((event, index) => studioEvent(event, index + 1, publicRepository)) } : null;
  return {
    current: active && active.id === review?.id
      ? { ...active, artifacts: review.artifacts, result: review.result }
      : active,
    review,
  };
}

const studio = createStudioFeed(studioSnapshot);

function persist(run) {
  saveRun.run(run.id, JSON.stringify(run));
}
function appendEvent(run, event) {
  const activity = { ...event, time: event.time ?? event.at ?? now(), sequence: run.events.length + 1 };
  run.events.push(activity);
  persist(run);
  if (run.studioVisible || run.studioSession) {
    const privateRun = Boolean(run.studioSession);
    studio.activity(run.id, studioEvent(activity, activity.sequence, publicRepository, privateRun), privateRun);
  }
}
for (const row of pending) {
  const run = JSON.parse(row.payload);
  run.status = 'interrupted';
  run.finishedAt = now();
  run.error = 'The service restarted before this run finished. Saved events and files remain available.';
  for (const node of run.nodes) {
    if (node.status === 'running' || node.status === 'queued') node.status = 'interrupted';
  }
  appendEvent(run, { type: 'run.finished', data: { status: run.status } });
}

const publicBrandFiles = [
  ['favicon.ico', 'image/vnd.microsoft.icon'],
  ['site.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['brand/axis-mark.png', 'image/png'],
  ['brand/axis-mark-inverse.png', 'image/png'],
  ['brand/favicon-16.png', 'image/png'],
  ['brand/favicon-32.png', 'image/png'],
  ['brand/apple-touch-icon.png', 'image/png'],
  ['brand/icon-192.png', 'image/png'],
  ['brand/icon-512.png', 'image/png'],
].map(([filename, type]) => ['/' + filename, filename, type]);
const publicBrandRoutes = new Set(publicBrandFiles.map(([route]) => route));

const staticFiles = new Map(await Promise.all([
  ...publicBrandFiles,
  ['/', 'home.html', 'text/html; charset=utf-8'],
  ['/home.js', 'home.js', 'text/javascript; charset=utf-8'],
  ['/home.css', 'home.css', 'text/css; charset=utf-8'],
  ['/axis-ui.css', 'axis-ui.css', 'text/css; charset=utf-8'],
  ['/axis-ui.js', 'axis-ui.js', 'text/javascript; charset=utf-8'],
  ['/demo.css', 'demo.css', 'text/css; charset=utf-8'],
  ['/demo.js', 'demo.js', 'text/javascript; charset=utf-8'],
  ['/studio', 'studio.html', 'text/html; charset=utf-8'],
  ['/studio-examples.js', 'studio-examples.js', 'text/javascript; charset=utf-8'],
  ['/studio.js', 'studio.js', 'text/javascript; charset=utf-8'],
  ['/studio.css', 'studio.css', 'text/css; charset=utf-8'],
  ['/studio-workspace.css', 'studio-workspace.css', 'text/css; charset=utf-8'],
  ['/studio-workspace.js', 'studio-workspace.js', 'text/javascript; charset=utf-8'],
  ['/studio-composer.css', 'studio-composer.css', 'text/css; charset=utf-8'],
  ['/studio-voice.js', 'studio-voice.js', 'text/javascript; charset=utf-8'],
  ['/studio-motion.css', 'studio-motion.css', 'text/css; charset=utf-8'],
  ['/studio-axis.css', 'studio-axis.css', 'text/css; charset=utf-8'],
  ['/studio-agent-inspector.css', 'studio-agent-inspector.css', 'text/css; charset=utf-8'],
  ['/studio-agent-inspector.js', 'studio-agent-inspector.js', 'text/javascript; charset=utf-8'],
  ['/studio-agent-data.js', 'studio-agent-data.js', 'text/javascript; charset=utf-8'],
  ['/axis-space.js', 'axis-space.js', 'text/javascript; charset=utf-8'],
  ['/axis-layout.js', 'axis-layout.js', 'text/javascript; charset=utf-8'],
  ['/composer.js', 'composer.js', 'text/javascript; charset=utf-8'],
  ['/studio-files.js', 'studio-files.js', 'text/javascript; charset=utf-8'],
  ['/studio-file-previews.css', 'studio-file-previews.css', 'text/css; charset=utf-8'],
  ['/review', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
].map(async ([route, filename, type]) => [
  route, { body: await readFile(new URL('../public/' + filename, import.meta.url)), type },
])));
staticFiles.set('/studio/', staticFiles.get('/studio'));
staticFiles.set('/review/', staticFiles.get('/review'));
const hacksgivingImages = [
  ['image/webp', ['axis-orbits.webp', 'daniel-gafni.webp', 'carter-rabasa.webp', 'scott-johnston.webp', 'asaf-ashirov.webp',
    'michael-chiang.webp', 'robert-george-crupa.webp']],
  ['image/png', ['typesafe-ai.png', 'box.png', 'fly.png', 'pinecone.png', 'ollama.png', 'apify.png']],
];
await Promise.all(hacksgivingImages.flatMap(([type, files]) => files.map(async file => {
  const body = await readFile(new URL('../public/hacksgiving/' + file, import.meta.url));
  staticFiles.set('/hacksgiving/' + file, { body, type });
})));
staticFiles.set('/vendor/motion.js', {
  body: await readFile(new URL('../node_modules/motion/dist/motion.js', import.meta.url)),
  type: 'text/javascript; charset=utf-8',
});
for (const file of ['three.module.js', 'three.core.js']) {
  staticFiles.set('/vendor/' + file, {
    body: await readFile(new URL('../node_modules/three/build/' + file, import.meta.url)),
    type: 'text/javascript; charset=utf-8',
  });
}
for (const file of ['pdf', 'pdf.worker']) {
  staticFiles.set('/vendor/' + file + '.mjs', {
    body: await readFile(new URL('../node_modules/pdfjs-dist/build/' + file + '.min.mjs', import.meta.url)),
    type: 'text/javascript; charset=utf-8',
  });
}
for (const [route, file] of [
  ['/vendor/elevenlabs.js', '@elevenlabs/client/dist/lib.iife.js'],
  ['/vendor/elevenlabs/raw-audio-processor.js', '@elevenlabs/client/worklets/rawAudioProcessor.js'],
  ['/vendor/elevenlabs/audio-concat-processor.js', '@elevenlabs/client/worklets/audioConcatProcessor.js'],
  ['/vendor/elevenlabs/libsamplerate.js', '@alexanderolsen/libsamplerate-js/dist/libsamplerate.worklet.js'],
]) {
  staticFiles.set(route, {
    body: await readFile(new URL('../node_modules/' + file, import.meta.url)),
    type: 'text/javascript; charset=utf-8',
  });
}
const unlockTemplate = await readFile(new URL('../public/unlock.html', import.meta.url), 'utf8');
const unlockStyle = await readFile(new URL('../public/unlock.css', import.meta.url));
const demoTemplate = await readFile(new URL('../public/demo.html', import.meta.url), 'utf8');
const pdfAssets = { fonts: 'standard_fonts', cmaps: 'cmaps', wasm: 'wasm' };

let running = false;
let preparing = false;
function startRun(goal, attributes = {}, id = randomUUID(), attachments = []) {
  const run = { id, goal, status: 'running', startedAt: now(),
    provider: provider.name, finishedAt: null, result: null, nodes: [], events: [], ...attributes };
  appendEvent(run, { type: 'run.started', data: { status: 'running' } });
  running = true;
  if (run.studioVisible) studio.refresh();
  void execute(run, attachments).catch((error) => { running = false; console.error(error.message); });
  return run;
}

async function execute(run, attachments) {
  const controller = new AbortController();
  let releaseHold = async () => {};
  try {
    releaseHold = await holdSprite(run.id);
    const toolEnv = run.studioSession ? {
      GITHUB_GATEWAY_URL: process.env.GITHUB_REPOSITORY === publicRepository ? process.env.GITHUB_GATEWAY_URL : undefined,
      GITHUB_REPOSITORY: publicRepository,
      GITHUB_REF: process.env.GITHUB_REF,
    } : process.env;
    const example = run.studioSession && !attachments.length ? examplesByGoal.get(run.goal) : undefined;
    const availableTools = run.studioSession && prohibitsTools(run.goal) ? {} :
      createTools(workspace(run.id), toolEnv, { attachments, visualInput: provider.visualInput });
    const tools = example ? Object.fromEntries(example.tools.filter(name => Object.hasOwn(availableTools, name))
      .map(name => [name, availableTools[name]])) : availableTools;
    const requestedFiles = run.studioSession ? requestedOutputs(run.goal) : [];
    let modelCalls = 0;
    const result = await runAgent({
      goal: run.goal,
      complete(request) {
        if (provider.maxCallsPerRun && modelCalls >= provider.maxCallsPerRun) {
          throw new Error('This run reached its model request limit.');
        }
        modelCalls += 1;
        return provider.complete(request);
      },
      tools: run.deliverable ? { github_read: tools.github_read } : tools,
      requiredRootTasks: example?.tasks,
      limits: run.studioSession ? {
        ...limits, minCompletedDepth: 0,
        ...(example && { maxDepth: Math.min(1, limits.maxDepth) }),
        ...(prohibitsDelegation(run.goal) && { maxDepth: 0 }),
        ...(attachments.length || requestedFiles.length ? { maxTurns: 15 } : {}),
      } : limits,
      requestedFiles,
      conversation: previousVoiceTurns(run),
      attachments: attachments.map(({ id, name, sections, mime }) => ({ id, name, mime, sections: sections.length })),
      signal: controller.signal,
      async onEvent(event) {
        const node = event.data?.node;
        if (node) {
          const index = run.nodes.findIndex((existing) => existing.id === node.id);
          if (index < 0) run.nodes.push(node);
          else run.nodes[index] = node;
        }
        appendEvent(run, event);
        const data = event.data;
        if (run.studioSession && event.type === 'tool.finished' && data.status === 'completed' &&
            ['save_artifact', 'save_source_sections'].includes(data.name)) {
          run.artifacts = await getArtifacts(run.id).catch(() => run.artifacts ?? []);
          persist(run);
          studio.refresh(run);
        }
      },
    });
    run.result = result.result;
    run.nodes = result.nodes;
    if (run.deliverable) {
      const { name, path, headings, requiredText } = run.deliverable;
      const root = run.nodes.find((node) => node.parentId === null);
      const context = { node: root, signal: controller.signal };
      async function runRuntimeTool(toolName, input, passed = () => true) {
        const data = { name: toolName, actor: 'runtime', callId: randomUUID() };
        const startedAt = performance.now();
        appendEvent(run, { type: 'tool.running', nodeId: root.id, data });
        let status = 'failed';
        let receipt;
        try {
          const output = await tools[toolName].run(input, context);
          const { text: _sourceText, ...metadata } = output;
          receipt = metadata;
          if (passed(output)) status = 'completed';
          return output;
        } finally {
          appendEvent(run, { type: 'tool.finished', nodeId: root.id,
            data: { ...data, status, output: receipt, durationMs: Math.round(performance.now() - startedAt) } });
        }
      }
      const saved = await runRuntimeTool('save_source_sections', { name, path, headings });
      const checked = await runRuntimeTool('verify_artifact', { name, requiredText },
        (output) => output.passed && output.sha256 === saved.sha256);
      if (!checked.passed || checked.sha256 !== saved.sha256) {
        throw new Error('The saved deliverable did not match the requested verification checks.');
      }
      run.result = { summary: 'Saved and verified ' + name + ' against ' + requiredText.length +
        ' content checks. The file uses the selected GitHub source sections and records the source revision.' };
    }
    run.status = 'completed';
  } catch (error) {
    run.status = 'failed';
    run.error = error instanceof Error ? error.message : 'The run could not finish.';
  } finally {
    if (run.studioSession) run.artifacts = await getArtifacts(run.id).catch(() => []);
    run.finishedAt = now();
    appendEvent(run, { type: 'run.finished', data: { status: run.status } });
    if (run.studioVisible) studio.refresh();
    if (run.studioSession) studio.refresh(run);
    await releaseHold();
    running = false;
  }
}

const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
};
const studioHeaders = {
  ...headers,
  'permissions-policy': 'microphone=(self), camera=()',
  'content-security-policy': headers['content-security-policy'] +
    "; connect-src 'self' wss://api.elevenlabs.io; media-src 'self' blob:; worker-src 'self' blob:",
};
function json(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(data));
}
async function readBody(req, maxBytes = 12_000) {
  const tooLarge = () => Object.assign(new Error('Request body is too large.'), { code: 'BODY_TOO_LARGE' });
  if (Number(req.headers['content-length']) > maxBytes) {
    req.resume();
    throw tooLarge();
  }
  let size = 0;
  const chunks = [];
  for await (const data of req.iterator({ destroyOnReturn: false })) {
    size += data.length;
    if (size > maxBytes) {
      req.resume();
      throw tooLarge();
    }
    chunks.push(data);
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

async function readJson(req, limit) {
  return JSON.parse(await readBody(req, limit));
}

function ownedRun(id, session) {
  if (!session || typeof id !== 'string' || !runIdPattern.test(id)) return null;
  const run = journal(findRun.get(id));
  return run?.studioSession === session ? run : null;
}

function previousVoiceTurns(run) {
  const context = [];
  let id = run.previousRunId;
  while (id && context.length < 4) {
    const prior = ownedRun(id, run.studioSession);
    const answer = voiceRunAnswer(prior);
    if (!answer) break;
    context.unshift({ role: 'user', content: prior.goal.slice(0, 900) },
      { role: 'assistant', content: answer.slice(0, 1400) });
    id = prior.previousRunId;
  }
  return context;
}

function allowVoice(key, count, interval) {
  const now = Date.now();
  for (const [id, limit] of voiceCounters) if (limit.until <= now) voiceCounters.delete(id);
  const limit = voiceCounters.get(key) ?? { count: 0, until: now + interval };
  if (limit.count >= count || voiceCounters.size >= 500 && !voiceCounters.has(key)) return false;
  limit.count++;
  voiceCounters.set(key, limit);
  return true;
}

async function serveVoice(req, res, path, owner) {
  const relay = path === voiceRelayPath;
  if (!relay && req.headers.origin && !siteOrigins.has(req.headers.origin)) {
    return json(res, 403, { error: 'Open Axis Studio to start voice mode.' });
  }
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(res, 415, { error: 'Send a JSON voice request.' });
  }
  let body;
  try {
    body = await readJson(req, relay ? 256 * 1024 : 4096);
  } catch (error) {
    return error.code === 'BODY_TOO_LARGE'
      ? json(res, 413, { error: 'The voice request is too large.' })
      : json(res, 400, { error: 'The voice request could not be read.' });
  }
  const throttled = () => json(res, 429, { error: 'Voice is busy. Try again in a moment.' }, { 'retry-after': '20' });
  if (path === voiceSessionPath) {
    if (!allowVoice('open-all', 25, 60_000) || !allowVoice('open:' + owner, 8, 120_000)) return throttled();
    try {
      const { signedUrl } = await voice.session({ signal: AbortSignal.timeout(12_000) });
      return json(res, 200, { signedUrl, sessionToken: voiceRelay.issue(owner) });
    } catch (error) {
      const status = [429, 502, 503, 504].includes(error?.status) ? error.status : 503;
      return json(res, status, { error: status === 429 ? 'Voice is busy. Try again in a moment.'
        : 'Voice couldn’t connect. Try again or send a written request.' });
    }
  }
  const token = relay ? body?.elevenlabs_extra_body?.axis_voice_session : body?.sessionToken;
  const session = voiceRelay.read(token);
  if (!session || !relay && session.owner !== owner) return json(res, 401, { error: 'Start a new voice session.' });
  if (!allowVoice((relay ? 'relay:' : 'reply:') + session.nonce, relay ? 30 : 15, 60_000)) return throttled();
  if (path === voiceReplyPath) {
    const run = ownedRun(body?.runId, owner);
    if (!run) return json(res, 404, { error: 'Run not found.' });
    if (!speakableRun(run)) return json(res, 409, { error: 'The run has no spoken reply yet.' });
    return json(res, 200, { message: voiceRelay.reply(session, run.id) });
  }
  const message = voiceUserMessage(body?.messages).trim();
  const id = voiceRelay.readReply(session, message);
  const text = id ? speakableRun(ownedRun(id, session.owner)) : message.startsWith('AXIS_REPLY:') ? '' : 'I heard you.';
  if (!text) return json(res, 404, { error: 'No spoken reply is available.' });
  res.writeHead(200, { ...headers, 'content-type': 'text/event-stream; charset=utf-8', 'x-accel-buffering': 'no' });
  return res.end(voiceCompletion(text));
}

function returnPath(candidate) {
  return pagePaths.has(candidate) ? candidate : '/';
}

function redirect(res, location, status = 303, extraHeaders = {}) {
  res.writeHead(status, { ...headers, location, ...extraHeaders });
  return res.end();
}

function unlockPage(res, method, next, status = 200, error = '') {
  const body = unlockTemplate.replace('{{RETURN_TO}}', returnPath(next)).replace('{{ERROR}}', error);
  // Native form POSTs need a same-origin Origin header for the login check.
  res.writeHead(status, { ...headers, 'content-type': 'text/html; charset=utf-8', 'referrer-policy': 'same-origin' });
  return res.end(method === 'HEAD' ? undefined : body);
}

async function unlock(req, res) {
  if (req.headers.origin && !siteOrigins.has(req.headers.origin)) {
    return json(res, 403, { error: 'Open Axis Agent directly to unlock it.' });
  }
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/x-www-form-urlencoded') {
    return json(res, 415, { error: 'Submit the password from the unlock page.' });
  }
  let form;
  try {
    form = new URLSearchParams(await readBody(req, 4096));
  } catch {
    return json(res, 400, { error: 'The password form is too large.' });
  }
  const next = returnPath(form.get('returnTo'));
  if (!siteSessions.accepts(form.get('password'))) {
    return unlockPage(res, req.method, next, 401, 'That password didn’t match. Try again.');
  }
  const existing = siteSessions.read(req.headers.cookie);
  return redirect(res, next, 303, existing ? {} : { 'set-cookie': siteSessions.issue().cookie });
}

function reviewEvent(event) {
  const { type, nodeId, time, sequence, data = {} } = event;
  const { name, tool, status, action, turn, durationMs, childIds, actor } = data;
  const value = data.output ?? data.result;
  const receipt = value && typeof value === 'object' ? Object.fromEntries(
    ['connector', 'repository', 'path', 'issue', 'url', 'sha', 'sha256', 'name', 'bytes', 'passed', 'status', 'totalApps', 'sourceUrl', 'sourceSha']
      .filter((key) => ['string', 'number', 'boolean'].includes(typeof value[key])).map((key) => [key, value[key]]),
  ) : undefined;
  return { type, nodeId, time, sequence, data: { name, tool, status, action, turn, durationMs, childIds, actor, output: receipt } };
}

function validDeliverable(value) {
  return typeof value?.name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,61}\.md$/.test(value.name) &&
    typeof value.path === 'string' && value.path.endsWith('.md') && value.path.length <= 260 &&
    Array.isArray(value.headings) && value.headings.length > 0 && value.headings.length <= 6 &&
    value.headings.every((s) => typeof s === 'string' && s.trim() && s.length <= 120) &&
    Array.isArray(value.requiredText) && value.requiredText.length > 0 && value.requiredText.length <= 12 &&
    value.requiredText.every((s) => typeof s === 'string' && s.trim() && s.length <= 300);
}

function approvedBroadcast(goal, deliverable) {
  if (!liveExample || !deliverable || goal !== liveExample.goal) return false;
  const expected = liveExample.deliverable;
  return deliverable.name === expected.name && deliverable.path === expected.path &&
    JSON.stringify(deliverable.headings) === JSON.stringify(expected.headings) &&
    JSON.stringify(deliverable.requiredText) === JSON.stringify(expected.requiredText);
}

function getArtifacts(id) {
  return listRunArtifacts(workspace(id), id);
}

function byteRange(value, length) {
  const match = typeof value === 'string' && value.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, length - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(length - 1, Number(match[2])) : length - 1;
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && end < length) {
    return { start, end };
  }
}

function missingFile(error) {
  if (error.code !== 'ENOENT') throw error;
  return null;
}

async function sendDemoPage(req, res) {
  const available = await Promise.all(demoRecordings.map(async ({ filename }) => {
    const file = await stat(join(demoDirectory, filename)).catch(missingFile);
    return Boolean(file?.isFile() && file.size);
  }));
  const hasRecordings = available.some(Boolean);
  const cards = demoRecordings.map(({ filename, title }, index) => {
    if (!hasRecordings) return `<article class="demo-recording">
      <h3 class="demo-recording-title">${title}</h3>
      <div class="demo-screen" aria-hidden="true"><div class="demo-placeholder"><span class="demo-placeholder-mark" data-icon="clock"><span class="axis-icon-fallback">◷</span></span></div></div>
    </article>`;
    if (!available[index]) return '';
    return `<details class="demo-recording" open>
      <summary class="demo-recording-title"><span>${title}</span><span class="demo-recording-meta"><time class="demo-recording-duration" hidden></time><span class="demo-recording-chevron" data-icon="chevron-down" aria-hidden="true"><span class="axis-icon-fallback">⌄</span></span></span></summary>
      <video class="demo-screen" aria-label="${title}" controls playsinline preload="metadata">
        <source src="/demo-media/${filename}" type="video/mp4">
      </video>
    </details>`;
  });
  const body = demoTemplate
    .replace('{{DEMO_STATUS}}', hasRecordings ? '' : '<p class="demo-status">Recordings will appear here once they’re added.</p>')
    .replace('{{DEMO_RECORDINGS}}', cards.join('\n'));
  res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function sendDemoMedia(req, res, filename) {
  const file = await open(filename).catch(missingFile);
  const missing = () => json(res, 404, { error: 'Recording not found.' });
  if (!file) return missing();
  try {
    const media = await file.stat();
    if (!media.isFile() || !media.size) return missing();
    const range = req.headers.range && byteRange(req.headers.range, media.size);
    const mediaHeaders = { ...headers, 'cache-control': 'private, no-store', 'content-type': 'video/mp4',
      'accept-ranges': 'bytes', 'cross-origin-resource-policy': 'same-origin' };
    if (req.headers.range && !range) {
      res.writeHead(416, { ...mediaHeaders, 'content-range': `bytes */${media.size}` });
      return res.end();
    }
    if (range) mediaHeaders['content-range'] = `bytes ${range.start}-${range.end}/${media.size}`;
    res.writeHead(range ? 206 : 200, { ...mediaHeaders, 'content-length': range ? range.end - range.start + 1 : media.size });
    if (req.method === 'HEAD') return res.end();
    await pipeline(file.createReadStream(range || {}), res).catch(error => {
      if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
    });
  } finally {
    await file.close();
  }
}

async function sendRunFile(req, res, url, session) {
  const { searchParams: query } = url;
  const id = query.get('run');
  const kind = query.get('kind');
  const name = query.get('name');
  const missing = () => json(res, 404, { error: 'File not found.' });
  if (!id || !/^[a-f0-9-]{36}$/i.test(id) || !['artifact', 'input'].includes(kind)) return missing();
  const run = journal(findRun.get(id));
  const owned = run?.studioSession === session;
  const published = kind === 'artifact' && !owned ? journal(getReview.get()) : null;
  const listed = published?.id === id && published.artifacts?.some((file) => file.name === name);
  if (!owned && !listed) return missing();
  const input = kind === 'input' ? run?.attachments?.find((file) => file.id === name) : undefined;
  const mime = kind === 'input' ? input?.mime : artifactType(name);
  if (!mime) return missing();
  let bytes;
  try {
    bytes = kind === 'input' ? await readInput(workspace(id), input) : await readArtifact(workspace(id), name);
  } catch (error) {
    if (error.code === 'ENOENT') return missing();
    throw error;
  }
  const filename = input?.name ?? name;
  const asciiName = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const inline = query.get('download') !== '1' && (mime === 'application/pdf' || mime.startsWith('image/'));
  const disposition = (inline ? 'inline' : 'attachment') + '; filename="' + asciiName + '"; filename*=UTF-8\'\'' +
    encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16));
  const length = bytes.length;
  const fileHeaders = { ...headers, 'cache-control': 'private, no-store', 'content-type': mime,
    'content-disposition': disposition, 'accept-ranges': 'bytes', 'cross-origin-resource-policy': 'same-origin',
  };
  if (mime.startsWith('text/html')) fileHeaders['content-security-policy'] = "sandbox; default-src 'none'";
  const range = req.headers.range && byteRange(req.headers.range, length);
  if (req.headers.range && !range) {
    res.writeHead(416, { ...fileHeaders, 'content-range': 'bytes */' + length });
    return res.end();
  }
  if (range) {
    fileHeaders['content-range'] = 'bytes ' + range.start + '-' + range.end + '/' + length;
    bytes = bytes.subarray(range.start, range.end + 1);
  }
  res.writeHead(range ? 206 : 200, { ...fileHeaders, 'content-length': bytes.length });
  return res.end(req.method === 'HEAD' ? undefined : bytes);
}

async function serve(req, res, allowOperator) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method;
    const read = method === 'GET' || method === 'HEAD';
    if (read && path === '/health') return json(res, 200, { status: 'ok' });
    if (read && path === '/readyz') {
      let ready;
      try {
        checkStorage.get();
        ready = !provider.ready || await provider.ready();
      } catch {
        ready = false;
      }
      return json(res, ready ? 200 : 503, { status: ready ? 'ready' : 'not ready' });
    }
    if (path === voiceRelayPath && method === 'POST') return await serveVoice(req, res, path);
    const operatorRoute = allowOperator && path.startsWith('/api/runs');
    const session = siteSessions.read(req.headers.cookie);
    if (!operatorRoute) {
      if (path === '/unlock' && method === 'POST') return await unlock(req, res);
      if (read && path === '/unlock.css') {
        res.writeHead(200, { ...headers, 'content-type': 'text/css; charset=utf-8' });
        return res.end(method === 'HEAD' ? undefined : unlockStyle);
      }
      if (read && path === '/unlock') {
        const next = returnPath(url.searchParams.get('next'));
        return session ? redirect(res, next) : unlockPage(res, method, next);
      }
      const sharedInterface = read && (path === '/axis-ui.css' || path === '/axis-ui.js' || publicBrandRoutes.has(path));
      if (!session && !sharedInterface) {
        if (read && path === '/') return unlockPage(res, method, '/');
        if (read && pagePaths.has(path)) return redirect(res, '/unlock?next=' + encodeURIComponent(path), 302);
        return path.startsWith('/api/') ? json(res, 401, { error: 'Unlock Axis Agent to continue.' })
          : json(res, 404, { error: 'Route not found.' });
      }
    }
    if (read) {
      if (path === '/demo' || path === '/demo/') return await sendDemoPage(req, res);
      if (demoMedia.has(path)) return await sendDemoMedia(req, res, demoMedia.get(path));
      const file = staticFiles.get(path);
      if (file) {
        const pageHeaders = path === '/studio' || path === '/studio/' ? studioHeaders : headers;
        res.writeHead(200, { ...pageHeaders, 'content-type': file.type });
        return res.end(method === 'HEAD' ? undefined : file.body);
      }
      const pdfAsset = path.match(/^\/vendor\/pdf-(fonts|cmaps|wasm)\/([a-z0-9_-]+\.(?:pfb|ttf|bcmap|wasm|js))$/i);
      if (pdfAsset && Object.hasOwn(pdfAssets, pdfAsset[1])) {
        const body = await readFile(new URL('../node_modules/pdfjs-dist/' + pdfAssets[pdfAsset[1]] + '/' + pdfAsset[2], import.meta.url))
          .catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!body) return json(res, 404, { error: 'File not found.' });
        const type = pdfAsset[2].endsWith('.js') ? 'text/javascript; charset=utf-8'
          : pdfAsset[2].endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
        res.writeHead(200, { ...headers, 'content-type': type });
        return res.end(method === 'HEAD' ? undefined : body);
      }
      if (path === '/api/studio' || (path === '/api/studio/events' && method === 'GET')) {
        let run = null;
        if (url.searchParams.has('run')) {
          run = ownedRun(url.searchParams.get('run'), session);
          if (!run) return json(res, 404, { error: 'Run not found.' });
        }
        const featured = !run && url.searchParams.get('featured') === '1';
        if (path === '/api/studio') return json(res, 200, studioSnapshot(run, featured));
        return studio.open(req, res, headers, run, featured);
      }
      if (path === '/api/review') {
        const saved = getReview.get();
        return json(res, 200, { run: saved ? JSON.parse(saved.payload) : null });
      }
      if (path === '/api/studio/files') return await sendRunFile(req, res, url, session);
    }
    if ((path === voiceSessionPath || path === voiceReplyPath) && method === 'POST') {
      return await serveVoice(req, res, path, session);
    }
    if (path === '/api/studio/compose' && method === 'POST') {
      if (req.headers.origin && !siteOrigins.has(req.headers.origin)) {
        return json(res, 403, { error: 'Open Studio directly to start a run.' });
      }
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        return json(res, 415, { error: 'Send the goal as JSON.' });
      }
      if (running || preparing) return json(res, 409, { error: 'A run is already active or starting. Try again shortly.' });
      preparing = true;
      try {
        let body;
        try {
          body = await readJson(req, maxUploadBodyBytes);
        } catch (error) {
          return error.code === 'BODY_TOO_LARGE'
            ? json(res, 413, { error: 'Attach up to four files, each 5 MiB or less.' })
            : json(res, 400, { error: 'Expected a JSON request.' });
        }
        const goal = body?.goal ?? '';
        if (typeof goal !== 'string' || goal.length > 8000) {
          return json(res, 400, { error: 'Keep your message under 8,000 characters.' });
        }
        const previousRunId = body?.previousRunId;
        if (previousRunId !== undefined) {
          const prior = ownedRun(previousRunId, session);
          if (!prior) return json(res, 404, { error: 'Previous voice run not found.' });
          if (prior.status !== 'completed') return json(res, 409, { error: 'Wait for the previous voice run to finish.' });
        }
        let uploads;
        try {
          uploads = await prepareAttachments(body?.attachments);
        } catch (error) {
          return json(res, 400, { error: error.message || 'Could not read the files.' });
        }
        if (!goal.trim() && !uploads.length) return json(res, 400, { error: 'Enter a goal or attach a file.' });
        if (prohibitsTools(goal) && (uploads.length || requestedOutputs(goal).length)) {
          return json(res, 400, { error: 'Allow tools in your goal to read attachments or create downloadable files.' });
        }
        if (!provider.visualInput && uploads.some((file) => file.image || file.sections.some((section) => section.image))) {
          return json(res, 400, { error: 'The configured model cannot analyze images or scanned pages.' });
        }
        const id = randomUUID();
        const attachments = await storeRunInputs(workspace(id), id, body.attachments, uploads);
        const run = startRun(goal.trim() || 'Review the attached files and summarize their useful information.',
          { studioSession: session, ...(previousRunId && { previousRunId }), ...(attachments.length && { attachments }) }, id, uploads);
        return json(res, 202, { id: run.id, status: run.status });
      } finally {
        preparing = false;
      }
    }
    if (!operatorRoute) return json(res, 404, { error: 'Route not found.' });
    if (!timingSafeEqual(hash(req.headers.authorization || ''), operatorDigest)) {
      return json(res, 401, { error: 'Operator authentication required.' });
    }
    if (method === 'POST' && path === '/api/runs') {
      let body;
      try {
        body = await readJson(req);
      } catch {
        return json(res, 400, { error: 'Expected a JSON body up to 12 KiB.' });
      }
      const goal = body?.goal;
      if (typeof goal !== 'string' || !goal.trim() || goal.length > 8000) {
        return json(res, 400, { error: 'Provide a goal up to 8,000 characters.' });
      }
      const deliverable = body.deliverable;
      if (deliverable !== undefined && (!process.env.GITHUB_GATEWAY_URL || !validDeliverable(deliverable))) {
        return json(res, 400, { error: 'Provide a valid Markdown deliverable and a configured GitHub connector.' });
      }
      const studioVisible = body.broadcast === true;
      if (studioVisible && !approvedBroadcast(goal.trim(), deliverable)) {
        return json(res, 400, { error: 'Live sharing is limited to the enabled public SDK example.' });
      }
      if (running || preparing) return json(res, 409, { error: 'A run is already active or starting.' });
      const run = startRun(goal.trim(), {
        ...(studioVisible && { studioVisible: true }),
        ...(deliverable && { deliverable: { name: deliverable.name, path: deliverable.path,
          headings: deliverable.headings, requiredText: deliverable.requiredText } }),
      });
      return json(res, 202, { id: run.id, status: run.status });
    }

    const match = path.match(/^\/api\/runs\/([a-f0-9-]{36})(\/publish)?$/);
    const row = match && findRun.get(match[1]);
    if (!row) return json(res, 404, { error: 'Run not found.' });
    const run = JSON.parse(row.payload);
    if (method === 'GET' && !match[2]) {
      return json(res, 200, { run: { ...run, artifacts: await getArtifacts(run.id) } });
    }
    if (method === 'POST' && match[2]) {
      if (run.status !== 'completed') return json(res, 409, { error: 'Publish a completed run.' });
      if (run.attachments?.length) return json(res, 409, { error: 'Runs using uploaded files are kept in their original Studio session.' });
      const { studioSession: _session, ...record } = run;
      const review = { ...record, events: run.events.map(reviewEvent), artifacts: await getArtifacts(run.id) };
      saveReview.run(JSON.stringify(review));
      studio.refresh();
      return json(res, 200, { id: run.id, review: '/review' });
    }
    return json(res, 405, { error: 'Method not allowed.' });
  } catch (error) {
    console.error(error.message);
    if (!res.headersSent && !res.destroyed) return json(res, 500, { error: 'The request could not be completed.' });
    res.destroy();
  }
}

createServer((req, res) => serve(req, res, false)).listen(port, process.env.BIND_ADDRESS || '0.0.0.0', () => {
  console.log('AutoAgents review listening on port ' + port);
});
createServer((req, res) => serve(req, res, true)).listen(operatorPort, '127.0.0.1', () => {
  console.log('AutoAgents operator listening on loopback port ' + operatorPort);
});
