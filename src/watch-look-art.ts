// Art's three versions of one made-up home page (BLIMP-67), run through the real browser check (src/watch-look.ts)
// and then through Watch's own comparison (web/src/server/watch-compare.ts). The pages are served from this computer
// only, on 127.0.0.1: no store is contacted. Expected: the edited copy shows exactly two changes (the headline and the
// button), the untouched copy none.
//
//   npm run watch-look:art                 print the result
//   npm run watch-look:art -- --out <dir>  also save the three captures as JSON

process.env.CRAWLER_ALLOW_PRIVATE = '1'; // the local server below only

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';
import { captureBrowser } from './capture-browser.js';
import { Politeness } from './polite.js';
import { watchLook } from './watch-look.js';
import { watchObservation, type WatchCapture } from '../web/src/contracts/watch-capture.js';
import { compareChecks, type Observation } from '../web/src/server/watch-compare.js';

const PAGES = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'pages', 'beanpost');
const VERSIONS = [
  { name: 'original', file: 'home.html' },
  { name: 'edited', file: 'home-edited.html' },
  { name: 'untouched', file: 'home-copy.html' },
] as const;

let serving: string = VERSIONS[0].file;
const server = createServer((req, res) => {
  const p = new URL(req.url ?? '/', 'http://x').pathname;
  if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
  if (p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(readFileSync(path.join(PAGES, serving))); return; }
  res.writeHead(404); res.end();
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

const outAt = process.argv.indexOf('--out');
const out = outAt > 0 ? process.argv[outAt + 1] : null;
const polite = new Politeness();
const browser = await chromium.launch({ ...captureBrowser(), headless: true });
const seen: Record<string, WatchCapture> = {};
try {
  for (const v of VERSIONS) {
    serving = v.file;
    seen[v.name] = await watchLook(browser, polite, { url, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: 'IE', simulated: true });
  }
} finally {
  await browser.close();
  server.close();
}

const quote = (s: string | null) => (s ? `"${s}"` : '-');
console.log(`Art's three versions of one made-up home page (Beanpost), each captured by the real browser check on this computer.`);
console.log(`Market IE, desktop 1440x900, settings 1. The worker's country is given as IE, not measured (simulated).\n`);
const obs: Record<string, Observation> = {};
for (const v of VERSIONS) {
  const c = seen[v.name];
  if (c.outcome !== 'complete') { console.log(`${v.name.padEnd(10)} FAILED ${c.failure}: ${c.detail}`); process.exitCode = 1; continue; }
  const lead = c.sections.find((s) => s.headline);
  console.log(`${v.name.padEnd(10)} ${c.outcome}, ${c.sections.length} sections, headline ${quote(lead?.headline ?? null)}, button ${quote(lead?.button ?? null)}`);
  const o = watchObservation(c);
  if (o.compare) obs[v.name] = o.observation;
}
if (out) {
  mkdirSync(out, { recursive: true });
  for (const v of VERSIONS) writeFileSync(path.join(out, `beanpost-${v.name}.json`), `${JSON.stringify(seen[v.name], null, 2)}\n`);
  console.log(`\nSaved the three captures in ${out}`);
}

console.log('');
for (const later of ['edited', 'untouched'] as const) {
  if (!obs.original || !obs[later]) continue;
  const r = compareChecks(obs.original, obs[later]);
  const n = r.findings.length;
  console.log(`original -> ${later}: ${r.outcome}, ${n} finding${n === 1 ? '' : 's'}`);
  for (const f of r.findings) console.log(`  ${f.kind}: ${f.fact}`);
}
