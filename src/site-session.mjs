import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const siteCookie = '__Host-axis-session';
const sessionSeconds = 7 * 24 * 60 * 60;
const digest = (value) => createHash('sha256').update(value).digest();

export function createSiteSessions(password, signingKey) {
  if (typeof password !== 'string' || password.length < 20 || password.length > 256) {
    throw new Error('AXIS_SITE_PASSWORD must contain 20 to 256 characters.');
  }
  const expected = digest(password);
  const signature = (value) => createHmac('sha256', signingKey)
    .update('axis-site:' + value).update(expected).digest();

  function read(cookie) {
    if (typeof cookie !== 'string') return null;
    const value = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(siteCookie + '='))
      ?.slice(siteCookie.length + 1);
    const match = value?.match(/^([a-f0-9-]{36})\.(\d{12,14})\.([\w-]{43})$/);
    if (!match || Number(match[2]) <= Date.now()) return null;
    const given = Buffer.from(match[3], 'base64url');
    if (given.toString('base64url') !== match[3]) return null;
    return timingSafeEqual(given, signature(match[1] + '.' + match[2])) ? match[1] : null;
  }

  return {
    read,
    accepts(value) {
      return typeof value === 'string' && timingSafeEqual(digest(value), expected);
    },
    issue() {
      const id = randomUUID();
      const payload = id + '.' + (Date.now() + sessionSeconds * 1000);
      const cookie = siteCookie + '=' + payload + '.' + signature(payload).toString('base64url') +
        '; Path=/; Max-Age=' + sessionSeconds + '; HttpOnly; Secure; SameSite=Strict';
      return { id, cookie };
    },
  };
}
