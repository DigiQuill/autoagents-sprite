export const DOMAIN = 'axisagent.cc';
const ORIGIN = 'https://mcp-autoagents-hacksgiving-b4yjd.sprites.app';
const studioApis = new Set(['/api/studio', '/api/studio/events', '/api/studio/composer', '/api/studio/compose']);
const studioCookie = '__Host-axis-studio=';
const upstreamHeaders = ['accept', 'if-modified-since', 'if-none-match', 'last-event-id', 'range'];

export default {
  fetch(request) {
    const url = new URL(request.url);
    const composing = url.pathname === '/api/studio/compose';
    if (composing ? request.method !== 'POST' : request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed.', { status: 405,
        headers: { allow: composing ? 'POST' : 'GET, HEAD' } });
    }
    if (url.hostname === 'www.' + DOMAIN || (url.hostname === DOMAIN && url.protocol !== 'https:')) {
      const canonical = new URL('https://' + DOMAIN);
      canonical.pathname = url.pathname;
      canonical.search = url.search;
      return Response.redirect(canonical, 308);
    }
    if (url.hostname !== DOMAIN ||
        (/^\/api(?:\/|$)/i.test(url.pathname) && !studioApis.has(url.pathname) && url.pathname !== '/api/review')) {
      return new Response('Not found.', { status: 404 });
    }

    const upstream = new URL(ORIGIN);
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    const headers = new Headers();
    for (const name of upstreamHeaders) {
      const value = request.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    if (studioApis.has(url.pathname)) {
      const session = request.headers.get('cookie')?.split(';').map((part) => part.trim())
        .find((part) => part.startsWith(studioCookie));
      if (session) headers.set('cookie', session);
    }
    if (composing) {
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== url.origin) return new Response('Forbidden.', { status: 403 });
      const type = request.headers.get('content-type');
      if (type?.split(';')[0].trim() !== 'application/json') {
        return new Response('Expected JSON.', { status: 415 });
      }
      if (origin) headers.set('origin', origin);
      headers.set('content-type', type);
    }
    return fetch(upstream, { method: request.method, headers, body: composing ? request.body : undefined,
      redirect: 'manual', cache: 'no-store' });
  },
};
