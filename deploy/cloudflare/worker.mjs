export const DOMAIN = 'axisagent.cc';
const ORIGIN = 'https://mcp-autoagents-hacksgiving-b4yjd.sprites.app';
const voiceRelay = '/api/studio/voice/relay/v1/chat/completions';
const postTypes = new Map([
  ['/unlock', 'application/x-www-form-urlencoded'],
  ['/api/studio/compose', 'application/json'],
  ['/api/studio/voice/session', 'application/json'],
  ['/api/studio/voice/reply', 'application/json'],
  [voiceRelay, 'application/json'],
]);
const siteApis = new Set(['/api/studio', '/api/studio/events', '/api/studio/files', '/api/review', ...postTypes.keys()]);
const siteCookie = '__Host-axis-session=';
const upstreamHeaders = ['accept', 'if-modified-since', 'if-none-match', 'last-event-id', 'range'];

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.hostname === 'www.' + DOMAIN || (url.hostname === DOMAIN && url.protocol !== 'https:')) {
      const canonical = new URL('https://' + DOMAIN);
      canonical.pathname = url.pathname;
      canonical.search = url.search;
      return Response.redirect(canonical, 308);
    }
    if (url.hostname !== DOMAIN ||
        (/^\/api(?:\/|$)/i.test(url.pathname) && !siteApis.has(url.pathname))) {
      return new Response('Not found.', { status: 404 });
    }
    const allow = url.pathname === '/unlock' ? 'GET, HEAD, POST'
      : postTypes.has(url.pathname) ? 'POST' : 'GET, HEAD';
    if (!allow.split(', ').includes(request.method)) {
      return new Response('Method not allowed.', { status: 405, headers: { allow } });
    }
    const posting = request.method === 'POST';

    const upstream = new URL(ORIGIN);
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    const headers = new Headers();
    for (const name of upstreamHeaders) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    const session = request.headers.get('cookie')?.split(';').map((part) => part.trim())
      .find((part) => part.startsWith(siteCookie));
    if (session && url.pathname !== voiceRelay) headers.set('cookie', session);
    if (posting) {
      const origin = request.headers.get('origin');
      if (url.pathname !== voiceRelay && origin !== null && origin !== url.origin) return new Response('Forbidden.', { status: 403 });
      const type = request.headers.get('content-type');
      if (type?.split(';')[0].trim() !== postTypes.get(url.pathname)) {
        return new Response('Unexpected request content type.', { status: 415 });
      }
      if (origin) headers.set('origin', origin);
      headers.set('content-type', type);
    }
    return fetch(upstream, { method: request.method, headers, body: posting ? request.body : undefined,
      redirect: 'manual', cache: 'no-store' });
  },
};
