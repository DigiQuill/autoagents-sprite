import { request } from 'node:http';

const socketPath = '/.sprite/api.sock';

function taskRequest(method, name, body) {
  return new Promise((resolve, reject) => {
    const path = '/v1/tasks' + (method === 'POST' ? '' : '/' + encodeURIComponent(name));
    const message = body === undefined ? '' : JSON.stringify(body);
    const req = request({
      socketPath,
      path,
      method,
      headers: { host: 'sprite', 'content-type': 'application/json', 'content-length': Buffer.byteLength(message) },
    }, (response) => {
      response.resume();
      response.once('error', reject);
      response.once('end', () => {
        const status = response.statusCode;
        if (status >= 200 && status < 300) resolve();
        else reject(new Error('Sprite Tasks API returned HTTP ' + status + '.'));
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('Sprite Tasks API timed out.')));
    req.once('error', reject);
    req.end(message);
  });
}

export async function holdSprite(runId) {
  if (process.env.SPRITE_TASK_HOLD !== '1') return async () => {};
  const name = 'autoagents-' + runId;
  await taskRequest('POST', name, { name, expire: '15m' });
  const timer = setInterval(() => {
    taskRequest('PUT', name, { expire: '15m' }).catch((error) => console.error(error.message));
  }, 300_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await taskRequest('DELETE', name).catch((error) => console.error(error.message));
  };
}
