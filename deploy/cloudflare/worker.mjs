export const DOMAIN = 'axisagent.cc';
const ORIGIN = 'https://mcp-autoagents-hacksgiving-b4yjd.sprites.app';
const publicApis = new Set(['/api/studio', '/api/studio/events', '/api/review']);
const upstreamHeaders = ['accept', 'if-modified-since', 'if-none-match', 'last-event-id', 'range'];

export default {
  fetch(request) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed.', { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    const url = new URL(request.url);
    if (url.hostname === 'www.' + DOMAIN || (url.hostname === DOMAIN && url.protocol !== 'https:')) {
      const canonical = new URL('https://' + DOMAIN);
      canonical.pathname = url.pathname;
      canonical.search = url.search;
      return Response.redirect(canonical, 308);
    }
    if (url.hostname !== DOMAIN || (/^\/api(?:\/|$)/i.test(url.pathname) && !publicApis.has(url.pathname))) {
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
    return fetch(upstream, { method: request.method, headers, redirect: 'manual', cache: 'no-store' });
  },
};
