import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const string = { type: 'string' };
const decisionVariants = [
    {
      properties: {
        action: { const: 'delegate' },
        tasks: { type: 'array', minItems: 1, items: {
          type: 'object', properties: {
            title: { ...string, maxLength: 120 },
            assignment: { ...string, maxLength: 550 },
          },
          required: ['title', 'assignment'], additionalProperties: false,
        } },
      },
      required: ['action', 'tasks'], additionalProperties: false,
    },
    {
      properties: {
        action: { const: 'finish' },
        summary: { ...string, maxLength: 1100 },
        artifact: { ...string, maxLength: 1700 },
      },
      required: ['action', 'summary'], additionalProperties: false,
    },
];

const transientOllamaStatuses = new Set([408, 429, 500, 502, 503, 504]);
const ollamaOrigin = 'http://127.0.0.1:11434';

async function requestOllama(options) {
  let failure;
  for (const wait of [0, 120, 350]) {
    if (wait) await delay(wait, null, { signal: options.signal });
    options.signal?.throwIfAborted();
    let response;
    try {
      response = await fetch(ollamaOrigin + '/api/chat', options);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
      failure = error;
      continue;
    }
    if (response.ok) return response;
    await response.body?.cancel().catch(() => {});
    failure = new Error('Ollama returned HTTP ' + response.status + '.');
    if (!transientOllamaStatuses.has(response.status)) throw failure;
  }
  throw failure;
}

export function gatewayUrl(raw, provider) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.hostname !== 'api.sprites.dev' ||
      url.port || url.username || url.password || url.search || url.hash ||
      !url.pathname.startsWith('/v1/gateway/' + provider + '/')) {
    throw new Error('Use the registered Sprites ' + provider + ' gateway URL.');
  }
  return url;
}

async function runCodex(messages, signal, model) {
  const directory = await mkdtemp(join(tmpdir(), 'autoagents-model-'));
  const output = join(directory, 'output.json');
  try {
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
      '--output-last-message', output];
    if (model) args.push('--model', model);
    args.push('-');
    const argumentsText = JSON.stringify(messages);
    await new Promise((resolve, reject) => {
      const process = spawn('codex', args, { cwd: directory, stdio: ['pipe', 'ignore', 'pipe'], signal });
      let diagnostics = '';
      process.stderr.on('data', (chunk) => { diagnostics = (diagnostics + chunk).slice(-8000); });
      process.stdin.on('error', () => {});
      process.once('error', reject);
      process.once('close', (code) => {
        if (code === 0) return resolve();
        const status = diagnostics.match(/(?:401|403|429|503|not logged in|login required|model .*not supported)/i)?.[0];
        reject(new Error('Codex exited with code ' + code + (status ? ' (' + status + ')' : '.')));
      });
      process.stdin.end('Use the following conversation to produce only the requested JSON decision. ' +
        'Do not use your own tools. The outer agent executes requested tools.\n' + argumentsText);
    });
    return await readFile(output, 'utf8');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function createProvider(env = process.env) {
  const backend = env.MODEL_BACKEND || 'codex';
  if (backend === 'codex') {
    return { name: 'Codex', complete: ({ messages, signal }) => runCodex(messages, signal, env.CODEX_MODEL) };
  }
  if (backend === 'ollama') {
    if (!env.MODEL_ID) throw new Error('Set MODEL_ID to the installed Ollama model.');
    const installedName = /:[^/]+$/.test(env.MODEL_ID) ? env.MODEL_ID : env.MODEL_ID + ':latest';
    return {
      name: 'Ollama/' + env.MODEL_ID,
      visualInput: true,
      async ready() {
        const response = await fetch(ollamaOrigin + '/api/tags', { signal: AbortSignal.timeout(2500) });
        if (!response.ok) {
          await response.body?.cancel();
          return false;
        }
        const { models } = await response.json();
        return Array.isArray(models) && models.some(model => model?.name === installedName);
      },
      async complete({ messages, signal, requiredAction, canDelegate = true, fileWork, toolSchemas = [] }) {
        const toolVariants = toolSchemas.map(({ name, input }) => ({
          properties: { action: { const: 'tool' }, name: { const: name }, input },
          required: ['action', 'name', 'input'], additionalProperties: false,
        }));
        const variants = [...(canDelegate ? decisionVariants : decisionVariants.slice(1)), ...toolVariants];
        const format = requiredAction === 'delegate'
          ? { type: 'object', ...decisionVariants[0] }
          : { type: 'object', ...(variants.length === 1 ? variants[0] : { oneOf: variants }) };
        const response = await requestOllama({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: env.MODEL_ID, messages, stream: false, think: false,
            format: messages.some(({ role }) => role === 'system') ? format : 'json',
            options: { temperature: 0, num_ctx: fileWork ? 8192 : 4096, num_predict: fileWork ? 1500 : 920, num_thread: 4 },
          }),
          signal,
        });
        const content = (await response.json()).message?.content;
        if (typeof content !== 'string' || !content.trim()) throw new Error('Ollama returned no decision.');
        return content;
      },
    };
  }
  if (backend !== 'gateway') throw new Error('MODEL_BACKEND must be codex, gateway, or ollama.');
  if (!env.MODEL_ID || !env.MODEL_GATEWAY_URL) throw new Error('Set MODEL_ID and MODEL_GATEWAY_URL.');
  const url = new URL(env.MODEL_GATEWAY_URL);
  const provider = url.pathname.split('/')[3];
  if (!['openai', 'openrouter'].includes(provider)) throw new Error('Select the OpenAI or OpenRouter gateway.');
  gatewayUrl(url, provider);
  if (!url.pathname.endsWith('/chat/completions')) throw new Error('Set the full chat completions gateway URL.');
  return {
    name: provider + '/' + env.MODEL_ID,
    async complete({ messages, signal }) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: env.MODEL_ID,
          messages,
          response_format: { type: 'json_object' },
        }),
        signal,
      });
      if (!response.ok) throw new Error('Model gateway returned HTTP ' + response.status + '.');
      const content = (await response.json()).choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('The model returned no decision.');
      return content;
    },
  };
}
