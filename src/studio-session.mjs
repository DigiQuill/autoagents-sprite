import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const studioCookie = '__Host-axis-studio';
const sessionSeconds = 7 * 24 * 60 * 60;
const digest = (value) => createHash('sha256').update(value).digest();

export function createStudioSessions(code, signingKey) {
  const available = typeof code === 'string' && code.length >= 20;
  const expected = available ? digest(code) : null;
  const signature = (value) => createHmac('sha256', signingKey)
    .update('axis-studio:' + value).update(expected ?? '').digest();

  function read(cookie) {
    if (!available || typeof cookie !== 'string') return null;
    const value = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(studioCookie + '='))
      ?.slice(studioCookie.length + 1);
    const match = value?.match(/^([a-f0-9-]{36})\.(\d{12,14})\.([\w-]{43})$/);
    if (!match || Number(match[2]) <= Date.now()) return null;
    const given = Buffer.from(match[3], 'base64url');
    return timingSafeEqual(given, signature(match[1] + '.' + match[2])) ? match[1] : null;
  }

  return {
    available,
    read,
    accepts(value) {
      return available && typeof value === 'string' && timingSafeEqual(digest(value), expected);
    },
    issue() {
      const id = randomUUID();
      const payload = id + '.' + (Date.now() + sessionSeconds * 1000);
      const cookie = studioCookie + '=' + payload + '.' + signature(payload).toString('base64url') +
        '; Path=/; Max-Age=' + sessionSeconds + '; HttpOnly; Secure; SameSite=Strict';
      return { id, cookie };
    },
  };
}
