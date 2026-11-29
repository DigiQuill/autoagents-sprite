import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { DOMAIN } from './worker.mjs';

const root = new URL('./.cloudflare/output/v1/', import.meta.url);
const worker = new URL('workers/default/', root);
const bundle = new URL('bundle/', worker);
const entry = 'worker.mjs';

await mkdir(bundle, { recursive: true });
await copyFile(new URL(entry, import.meta.url), new URL(entry, bundle));
await writeFile(new URL('config.json', root), JSON.stringify({ buildContext: { isPreview: false } }));
await writeFile(new URL('worker.config.json', worker), JSON.stringify({
  name: 'axisagent-site',
  compatibilityDate: '2026-11-29',
  domains: [DOMAIN, 'www.' + DOMAIN],
  workersDev: false,
  previewUrls: false,
  manifest: { type: 'complete', mainModule: entry, modules: { [entry]: { type: 'esm' } } },
}));
