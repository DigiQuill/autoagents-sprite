import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runAgent } from './engine.mjs';
import { createProvider } from './provider.mjs';
import { holdSprite } from './sprite.mjs';
import { createTools } from './tools.mjs';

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
const saveReview = database.prepare('INSERT INTO review VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload');
const pending = database.prepare("SELECT payload FROM runs WHERE json_extract(payload, '$.status') = 'running'").all();
const now = () => new Date().toISOString();
function persist(run) {
  saveRun.run(run.id, JSON.stringify(run));
}
for (const row of pending) {
  const run = JSON.parse(row.payload);
  run.status = 'interrupted';
  run.finishedAt = now();
  run.error = 'The service restarted before this run finished. Saved events and files remain available.';
  for (const node of run.nodes) {
    if (node.status === 'running' || node.status === 'queued') node.status = 'interrupted';
  }
  persist(run);
}

const staticFiles = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
].map(async ([route, filename, type]) => [
  route, { body: await readFile(new URL('../public/' + filename, import.meta.url)), type },
])));
staticFiles.set('/review', staticFiles.get('/'));

let running = false;
async function execute(run) {
  const controller = new AbortController();
  let releaseHold = async () => {};
  try {
    releaseHold = await holdSprite(run.id);
    const tools = createTools(workspace(run.id));
    const result = await runAgent({
      goal: run.goal,
      complete: provider.complete,
      tools: run.deliverable ? { github_read: tools.github_read } : tools,
      limits,
      signal: controller.signal,
      onEvent(event) {
        const node = event.data?.node;
        if (node) {
          const index = run.nodes.findIndex((existing) => existing.id === node.id);
          if (index < 0) run.nodes.push(node);
          else run.nodes[index] = node;
        }
        run.events.push({ ...event, time: event.time ?? event.at ?? now() });
        persist(run);
      },
    });
    run.result = result.result;
    run.nodes = result.nodes;
    if (run.deliverable) {
      const { name, path, headings, requiredText } = run.deliverable;
      const root = run.nodes.find((node) => node.parentId === null);
      const context = { node: root, signal: controller.signal };
      const saved = await tools.save_source_sections.run({ name, path, headings }, context);
      const checked = await tools.verify_artifact.run({ name, requiredText }, context);
      for (const [toolName, output, passed] of [['save_source_sections', saved, true],
        ['verify_artifact', checked, checked.passed && checked.sha256 === saved.sha256]]) {
        const { text: _sourceText, ...receipt } = output;
        run.events.push({
          type: 'tool.finished', nodeId: root.id, time: now(),
          data: { name: toolName, actor: 'runtime', status: passed ? 'completed' : 'failed', output: receipt },
        });
      }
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
    run.finishedAt = now();
    persist(run);
    await releaseHold();
    running = false;
  }
}

const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
};
function json(res, status, data) {
  res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const data of req) {
    size += data.length;
    if (size > 12_000) throw new Error('Request exceeds 12 KiB.');
    chunks.push(data);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function reviewEvent(event) {
  const { type, nodeId, time, data = {} } = event;
  const { name, tool, status, message, durationMs, childIds, actor } = data;
  const value = data.output ?? data.result;
  const receipt = value && typeof value === 'object' ? Object.fromEntries(
    ['connector', 'repository', 'path', 'issue', 'url', 'sha', 'sha256', 'name', 'bytes', 'passed', 'status', 'totalApps', 'sourceUrl', 'sourceSha']
      .filter((key) => ['string', 'number', 'boolean'].includes(typeof value[key])).map((key) => [key, value[key]]),
  ) : undefined;
  return { type, nodeId, time, data: { name, tool, status, message, durationMs, childIds, actor, output: receipt } };
}

function validDeliverable(value) {
  return typeof value?.name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,61}\.md$/.test(value.name) &&
    typeof value.path === 'string' && value.path.endsWith('.md') && value.path.length <= 260 &&
    Array.isArray(value.headings) && value.headings.length > 0 && value.headings.length <= 6 &&
    value.headings.every((s) => typeof s === 'string' && s.trim() && s.length <= 120) &&
    Array.isArray(value.requiredText) && value.requiredText.length > 0 && value.requiredText.length <= 12 &&
    value.requiredText.every((s) => typeof s === 'string' && s.trim() && s.length <= 300);
}

async function getArtifacts(id) {
  let files;
  try {
    files = await readdir(workspace(id), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return Promise.all(files.filter((item) => item.isFile() && /\.(md|txt|json)$/.test(item.name))
    .slice(0, 8).map(async (item) => ({
      name: item.name,
      content: await readFile(join(workspace(id), item.name), 'utf8'),
    })));
}

async function serve(req, res, allowOperator) {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    const method = req.method;
    if (method === 'GET' || method === 'HEAD') {
      const file = staticFiles.get(path);
      if (file) {
        res.writeHead(200, { ...headers, 'content-type': file.type });
        return res.end(method === 'HEAD' ? undefined : file.body);
      }
      if (path === '/health') return json(res, 200, { status: 'ok' });
      if (path === '/api/review') {
        const saved = getReview.get();
        return json(res, 200, { run: saved ? JSON.parse(saved.payload) : null });
      }
    }
    if (!allowOperator || !path.startsWith('/api/runs')) return json(res, 404, { error: 'Route not found.' });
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
      if (running) return json(res, 409, { error: 'A run is already active.' });
      running = true;
      const run = { id: randomUUID(), goal: goal.trim(), status: 'running', startedAt: now(),
        provider: provider.name, finishedAt: null, result: null, nodes: [], events: [],
        ...(deliverable && { deliverable: { name: deliverable.name, path: deliverable.path,
          headings: deliverable.headings, requiredText: deliverable.requiredText } }) };
      persist(run);
      void execute(run).catch((error) => { running = false; console.error(error.message); });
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
      const review = { ...run, events: run.events.map(reviewEvent), artifacts: await getArtifacts(run.id) };
      saveReview.run(JSON.stringify(review));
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
