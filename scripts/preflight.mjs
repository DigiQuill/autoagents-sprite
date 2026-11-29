import { createProvider } from '../src/provider.mjs';
import { createTools } from '../src/tools.mjs';

const provider = createProvider();
const tools = createTools('/unused');
const signal = AbortSignal.timeout(90_000);
const outcomes = await Promise.allSettled([
  provider.complete({
    messages: [{ role: 'user', content: 'Return the JSON object {"ready":true} and no other content.' }],
    role: 'coordinator',
    signal,
  }).then((content) => {
    if (JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')).ready !== true) {
      throw new Error('The provider did not return the verification object.');
    }
    return provider.name;
  }),
  Promise.resolve().then(async () => {
    if (tools.github_read) {
      const result = await tools.github_read.run({ path: process.argv[2] || 'README.md' }, { signal });
      return { connector: result.connector, repository: result.repository, path: result.path, sha: result.sha };
    }
    if (tools.fly_inventory) return tools.fly_inventory.run({}, { signal });
    throw new Error('Configure a native Sprites connector first.');
  }),
]);

for (const [index, outcome] of outcomes.entries()) {
  const name = ['Model', 'Sprites connector'][index];
  console.log(name + ' ' + (outcome.status === 'fulfilled' ? 'OK ' + JSON.stringify(outcome.value)
    : 'blocked: ' + outcome.reason.message));
}
if (outcomes.some((outcome) => outcome.status === 'rejected')) process.exitCode = 1;
