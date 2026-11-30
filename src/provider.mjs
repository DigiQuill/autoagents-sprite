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

const openaiReasoningEfforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const openaiBudgetErrors = new Set(['insufficient_quota', 'billing_hard_limit_reached', 'billing_not_active']);
const openaiRateErrors = new Set(['rate_limit_exceeded', 'rate_limit_error', 'request_rate_limit_exceeded', 'server_overloaded']);
const modelCheckIntervalMs = 60_000;

function openaiMessages(messages, responses) {
  return messages.map(({ role, content, images }) => {
    if (role !== 'user' || !images?.length) return { role, content };
    const imageUrls = images.map(image => 'data:image/jpeg;base64,' + image);
    const parts = responses
      ? [{ type: 'input_text', text: content }, ...imageUrls.map(image_url => ({ type: 'input_image', image_url, detail: 'auto' }))]
      : [{ type: 'text', text: content }, ...imageUrls.map(url => ({ type: 'image_url', image_url: { url, detail: 'auto' } }))];
    return { role, content: parts };
  });
}

async function requestOpenAI(url, options) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    options.signal?.throwIfAborted();
    const response = await fetch(url, options);
    if (response.ok) return response.json();

    // Retry only a confirmed rate-limit rejection. Replaying a request after a
    // transport or server error could generate and charge for a second answer.
    if (response.status !== 429) {
      await response.body?.cancel().catch(() => {});
      throw new Error('OpenAI returned HTTP ' + response.status + '.');
    }
    const { error } = (await response.json().catch(() => null)) ?? {};
    options.signal?.throwIfAborted();
    if (openaiBudgetErrors.has(error?.code) || openaiBudgetErrors.has(error?.type)) {
      throw new Error('OpenAI API quota or billing limit reached (HTTP 429).');
    }
    const after = response.headers.get('retry-after');
    const requestedDelay = after === null ? 500 : /^\d+(?:\.\d+)?$/.test(after)
      ? Number(after) * 1000 : Date.parse(after) - Date.now();
    const confirmedRateLimit = after !== null || openaiRateErrors.has(error?.code) || openaiRateErrors.has(error?.type);
    if (attempt || !confirmedRateLimit || !Number.isFinite(requestedDelay) || requestedDelay > 2000) {
      throw new Error('OpenAI API rate limited the request (HTTP 429).');
    }
    await delay(Math.max(0, requestedDelay), null, { signal: options.signal });
  }
}

function createOpenAIProvider(env, url, apiKey) {
  const model = env.MODEL_ID;
  const effort = env.MODEL_REASONING_EFFORT || 'medium';
  if (!openaiReasoningEfforts.has(effort)) throw new Error('Set a valid MODEL_REASONING_EFFORT for OpenAI.');
  const configuredLimit = env.MODEL_MAX_COMPLETION_TOKENS ? Number(env.MODEL_MAX_COMPLETION_TOKENS) : undefined;
  if (configuredLimit !== undefined && (!Number.isSafeInteger(configuredLimit) || configuredLimit < 256 || configuredLimit > 8192)) {
    throw new Error('MODEL_MAX_COMPLETION_TOKENS must be an integer from 256 to 8192.');
  }
  const responses = url.pathname.endsWith('/responses');
  const modelUrl = new URL(url);
  modelUrl.pathname = url.pathname.replace(/\/(?:chat\/completions|responses)$/, '/models/' + encodeURIComponent(model));
  const authorization = apiKey ? { authorization: 'Bearer ' + apiKey } : {};
  let lastInference = 0;
  let checkedAt = 0;
  let modelReady = false;
  let checking;

  async function checkModel() {
    try {
      const response = await fetch(modelUrl, { headers: authorization, redirect: 'error', signal: AbortSignal.timeout(2500) });
      if (response.ok) return (await response.json()).id === model;
      // Some connector policies only expose the inference route. An API model
      // error is definitive, while a gateway route rejection can use a recent
      // successful inference as evidence without paying for a probe.
      const routeUnavailable = !apiKey && [404, 405, 501].includes(response.status);
      if (routeUnavailable) {
        const { error } = (await response.json().catch(() => null)) ?? {};
        return error?.code !== 'model_not_found' && Date.now() - lastInference < modelCheckIntervalMs;
      }
      await response.body?.cancel().catch(() => {});
    } catch {
      return false;
    }
    return false;
  }

  return {
    name: 'openai/' + model,
    visualInput: true,
    maxCallsPerRun: 32,
    async ready() {
      if (Date.now() - checkedAt < modelCheckIntervalMs) return modelReady;
      checking ??= checkModel().then(result => {
        checkedAt = Date.now();
        modelReady = result;
        return result;
      }).finally(() => { checking = undefined; });
      return checking;
    },
    async complete({ messages, signal, fileWork }) {
      const input = openaiMessages(messages, responses);
      const limit = configuredLimit ?? (fileWork ? 3600 : 2400);
      const settings = responses ? {
        input, reasoning: { effort }, max_output_tokens: limit, text: { format: { type: 'json_object' } },
      } : {
        messages: input, reasoning_effort: effort, max_completion_tokens: limit, response_format: { type: 'json_object' },
      };
      const payload = await requestOpenAI(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authorization },
        body: JSON.stringify({ model, store: false, service_tier: 'default', ...settings }),
        redirect: 'error',
        signal,
      });
      const choice = payload.choices?.[0];
      if (choice?.finish_reason === 'length' || payload.incomplete_details?.reason === 'max_output_tokens') {
        throw new Error('OpenAI reached the configured completion token limit.');
      }
      const content = responses
        ? payload.output?.filter(item => item.type === 'message').flatMap(item => item.content ?? [])
          .filter(part => part.type === 'output_text').map(part => part.text).join('')
        : choice?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw new Error('OpenAI returned no decision.');
      lastInference = Date.now();
      if (!modelReady) checkedAt = 0;
      return content;
    },
  };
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
  if (backend === 'openai') {
    const apiKey = env.OPENAI_API_KEY?.trim();
    if (!env.MODEL_ID || !apiKey) throw new Error('Set MODEL_ID and OPENAI_API_KEY.');
    return createOpenAIProvider(env, new URL('https://api.openai.com/v1/responses'), apiKey);
  }
  if (backend !== 'gateway') throw new Error('MODEL_BACKEND must be codex, gateway, ollama, or openai.');
  if (!env.MODEL_ID || !env.MODEL_GATEWAY_URL) throw new Error('Set MODEL_ID and MODEL_GATEWAY_URL.');
  const url = new URL(env.MODEL_GATEWAY_URL);
  const provider = url.pathname.split('/')[3];
  if (!['openai', 'openrouter'].includes(provider)) throw new Error('Select the OpenAI or OpenRouter gateway.');
  gatewayUrl(url, provider);
  if (provider === 'openai') {
    if (!/\/(?:chat\/completions|responses)$/.test(url.pathname)) throw new Error('Set the full OpenAI inference gateway URL.');
    return createOpenAIProvider(env, url);
  }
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
