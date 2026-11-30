import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const voiceRelayPath = '/api/studio/voice/relay/v1/chat/completions';
const model = 'axis-voice-relay';
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const proof = '[A-Za-z0-9_-]{43}';
const sessionPattern = new RegExp(`^(${uuid})\\.(${uuid})\\.(\\d{13})\\.(${proof})$`);
const replyPattern = new RegExp(`^AXIS_REPLY:(${uuid})\\.(${proof})$`);

export function createVoiceRelay(secret, now = Date.now) {
  const sign = (purpose, value) => createHmac('sha256', secret).update(purpose + ':' + value).digest();
  const matches = (given, expected) => {
    const bytes = Buffer.from(given, 'base64url');
    return bytes.toString('base64url') === given && bytes.length === expected.length && timingSafeEqual(bytes, expected);
  };

  return {
    issue(owner) {
      const value = owner + '.' + randomUUID() + '.' + (now() + 21 * 60_000);
      return value + '.' + sign('axis-voice-session', value).toString('base64url');
    },
    read(token) {
      const match = typeof token === 'string' && sessionPattern.exec(token);
      if (!match || Number(match[3]) <= now()) return null;
      const [_, owner, nonce, expiry, signature] = match;
      const value = [owner, nonce, expiry].join('.');
      return matches(signature, sign('axis-voice-session', value)) ? { owner, nonce, value } : null;
    },
    reply(session, id) {
      return 'AXIS_REPLY:' + id + '.' + sign('axis-voice-reply', session.value + '.' + id).toString('base64url');
    },
    readReply(session, message) {
      const match = typeof message === 'string' && replyPattern.exec(message.trim());
      return match && matches(match[2], sign('axis-voice-reply', session.value + '.' + match[1])) ? match[1] : null;
    },
  };
}

export function voiceUserMessage(messages) {
  const content = Array.isArray(messages) && messages.findLast(message => message?.role === 'user')?.content;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : '';
}

export function voiceRunAnswer(run) {
  if (run?.status !== 'completed') return '';
  const summary = typeof run.result?.summary === 'string' ? run.result.summary.trim() : '';
  const inline = typeof run.result?.artifact === 'string' ? run.result.artifact.trim() : '';
  return run.artifacts?.length ? summary || inline : inline || summary;
}

export function speakableRun(run) {
  if (run?.status === 'failed' || run?.status === 'interrupted') {
    return 'I couldn’t finish this run. You can open the activity log for details.';
  }
  const summary = voiceRunAnswer(run).replace(/\[([^\]]+)\]\([^\n)]+\)/g, '$1')
    .replace(/^[ \t]*(?:#{1,6}|[-*+])[ \t]+/gm, '')
    .replace(/(\*\*|__)([^\n]+?)\1/g, '$2').replace(/(?<![\p{L}\p{N}])\*([^*\n]+)\*(?![\p{L}\p{N}])/gu, '$1')
    .replace(/`/g, '').replace(/\s+/g, ' ').trim();
  return summary.length <= 1400 ? summary : summary.slice(0, 1370).replace(/\s+\S*$/, '') + '. The full result is in Studio.';
}

export function voiceCompletion(text) {
  const identity = { id: 'chatcmpl-' + randomUUID(), created: Math.floor(Date.now() / 1000), model };
  const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ ...identity, object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
  return frame({ role: 'assistant', content: text }, null) + frame({}, 'stop') + 'data: [DONE]\n\n';
}
