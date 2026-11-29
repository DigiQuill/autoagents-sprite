import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const [command, value, ...options] = process.argv.slice(2);
const origin = process.env.AUTOAGENTS_ORIGIN || 'http://127.0.0.1:' + (process.env.OPERATOR_PORT || 8081);
const token = process.env.OPERATOR_TOKEN;
if (!token) throw new Error('Set OPERATOR_TOKEN in the operator environment.');

async function request(path, method = 'GET', body) {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error || 'HTTP ' + response.status);
  return reply;
}

if (command === 'start' && value) {
  const goal = await readFile(value, 'utf8');
  const deliverablePath = options.find((option) => option !== '--live');
  const deliverable = deliverablePath ? JSON.parse(await readFile(deliverablePath, 'utf8')) : undefined;
  console.log(JSON.stringify(await request('/api/runs', 'POST', {
    goal, deliverable, broadcast: options.includes('--live'),
  }), null, 2));
} else if (command === 'inspect' && value) {
  const deadline = Date.now() + 13 * 60_000;
  let reply;
  do {
    reply = await request('/api/runs/' + encodeURIComponent(value));
    if (!options.includes('--wait') || reply.run.status !== 'running' || Date.now() >= deadline) break;
    await sleep(1000);
  } while (true);
  console.log(JSON.stringify(reply, null, 2));
} else if (command === 'publish' && value) {
  console.log(JSON.stringify(await request('/api/runs/' + encodeURIComponent(value) + '/publish', 'POST'), null, 2));
} else {
  throw new Error('Usage: npm run operator -- start GOAL_FILE [DELIVERABLE_JSON] [--live] | inspect RUN_ID [--wait] | publish RUN_ID');
}
