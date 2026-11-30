import { gatewayUrl } from './provider.mjs';

const discoveryUrl = 'https://api.sprites.dev/v1/gateway/list';
const unavailable = 'Voice is temporarily unavailable. You can continue typing.';

export class StudioVoiceError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'StudioVoiceError';
    this.status = status;
  }
}

function connectorUrl(value) {
  const url = gatewayUrl(value, 'elevenlabs');
  if (!/^\/v1\/gateway\/elevenlabs\/[a-z0-9_-]+\/?$/i.test(url.pathname)) {
    throw new Error('Use the base URL displayed by the ElevenLabs connector.');
  }
  return url.href.replace(/\/$/, '');
}

function verifiedSignedUrl(value, agentId) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  const url = URL.parse(value);
  if (url?.protocol !== 'wss:' || url.hostname !== 'api.elevenlabs.io' ||
      url.port || url.username || url.password || url.hash || url.pathname !== '/v1/convai/conversation' ||
      url.searchParams.get('agent_id') !== agentId || !url.searchParams.get('conversation_signature')) return null;
  return url.href;
}

async function readJson(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Invalid ElevenLabs connector response size.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Invalid ElevenLabs connector response size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export function createStudioVoice({ env = process.env, fetchImpl = (...args) => fetch(...args), diagnose = console.warn } = {}) {
  const agentId = env.ELEVENLABS_AGENT_ID?.trim();
  const agentConfigured = /^(?:agent_)?[a-z0-9]{8,80}$/i.test(agentId ?? '');
  let selection;
  let pendingDiscovery;

  async function discover() {
    const response = await fetchImpl(discoveryUrl, { redirect: 'error', signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      diagnose('Studio voice connector discovery returned HTTP ' + response.status);
      return null;
    }
    const result = await readJson(response, 256 * 1024);
    const connections = Array.isArray(result?.connections) ? result.connections.filter(item => item?.provider === 'elevenlabs') : [];
    if (connections.length > 1) {
      diagnose('Studio voice needs ELEVENLABS_GATEWAY_URL to choose its ElevenLabs connector.');
      return null;
    }
    const connection = connections[0];
    return connection?.gateway_base_url ? connectorUrl(connection.gateway_base_url) : null;
  }

  async function resolveConnector() {
    if (env.ELEVENLABS_GATEWAY_URL) {
      try {
        return connectorUrl(env.ELEVENLABS_GATEWAY_URL);
      } catch {
        diagnose('Studio voice has an invalid ElevenLabs connector URL.');
        return null;
      }
    }
    if (selection?.expiresAt > Date.now()) return selection.value;
    pendingDiscovery ??= discover().catch(() => {
      diagnose('Studio voice could not discover its ElevenLabs connector.');
      return null;
    }).then(value => {
      selection = { value, expiresAt: Date.now() + (value ? 120_000 : 20_000) };
      return value;
    }).finally(() => { pendingDiscovery = undefined; });
    return pendingDiscovery;
  }

  return {
    async available() {
      return agentConfigured && Boolean(await resolveConnector());
    },

    async session({ signal } = {}) {
      if (!agentConfigured) throw new StudioVoiceError(503, unavailable);
      const timeout = AbortSignal.timeout(14_000);
      try {
        signal?.throwIfAborted();
        const base = await resolveConnector();
        if (!base) throw new StudioVoiceError(503, unavailable);
        const destination = new URL(base + '/v1/convai/conversation/get-signed-url');
        destination.searchParams.set('agent_id', agentId);
        destination.searchParams.set('include_conversation_id', 'true');
        const response = await fetchImpl(destination, {
          redirect: 'error', headers: { accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        const result = await readJson(response, 16 * 1024).catch(() => null);
        if (!response.ok) {
          const detail = result?.detail?.status;
          const code = typeof detail === 'string' && /^[\w-]{1,64}$/.test(detail) ? ' (' + detail + ')' : '';
          diagnose('ElevenLabs signed URL returned HTTP ' + response.status + code);
          if (response.status === 429 || response.status === 402 || detail === 'quota_exceeded') {
            throw new StudioVoiceError(429, 'Voice is at its usage limit. Try again later.');
          }
          const configurationStatus = [401, 403, 404].includes(response.status);
          throw new StudioVoiceError(configurationStatus ? 503 : 502, unavailable);
        }
        const signedUrl = verifiedSignedUrl(result?.signed_url, agentId);
        if (!signedUrl) {
          diagnose('ElevenLabs returned an invalid signed conversation URL.');
          throw new StudioVoiceError(502, unavailable);
        }
        return { signedUrl };
      } catch (error) {
        if (signal?.aborted) throw new StudioVoiceError(408, 'The voice connection was interrupted.');
        if (timeout.aborted) throw new StudioVoiceError(504, 'Voice took too long to connect. Try again.');
        if (error instanceof StudioVoiceError) throw error;
        diagnose('ElevenLabs could not complete the signed URL request.');
        throw new StudioVoiceError(502, unavailable);
      }
    },
  };
}
