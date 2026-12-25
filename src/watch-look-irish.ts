// One made-up Irish homepage (Corrlough, fixtures/watch/irish/corrlough/) for BLIMP-92, in three versions: the page as
// it is, a copy a week later with only noise (a new cache number, session token and basket count), and the page with
// only its main button reworded. Served from this computer only, on 127.0.0.1: no store is contacted.
//
//   npm run watch-look:irish                         each version through the real browser check (src/watch-look.ts),
//                                                    market IE, desktop, then through Watch's comparison. Expected:
//                                                    the copy unchanged, the button version one finding, the button.
//   npm run watch-look:irish -- --out <dir>          also save the three captures as JSON
//   npm run watch-look:irish -- --serve [--port 4192] [--version original|copy|button]
//                                                    no check: keep one version open at http://127.0.0.1:4192/ for the
//                                                    weekly run to read (BLIMP-92), until Ctrl+C. Another version is
//                                                    served from then on after http://127.0.0.1:4192/_blimp/version/button
//                                                    (or /original, /copy), so a test clock can move the page on a week.
//
// A look at 127.0.0.1 is refused unless CRAWLER_ALLOW_PRIVATE=1 is set in the process making it; this command sets it
// for its own check, and a weekly run reading the served page must set it too.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { watchObservation, type WatchCapture } from '../web/src/contracts/watch-capture.js';
import { compareChecks, type Observation } from '../web/src/server/watch-compare.js';

export const PAGES = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'irish', 'corrlough');
export const VERSIONS = { original: 'home.html', copy: 'home-copy.html', button: 'home-button.html' } as const;
export type Version = keyof typeof VERSIONS;
const isVersion = (v: string | undefined): v is Version => !!v && Object.hasOwn(VERSIONS, v);

/** A server on 127.0.0.1 with Corrlough at `/` in the version `current()` names, robots.txt allowing everything. */
export function corrloughServer(current: () => Version, setVersion?: (v: Version) => void, log?: (line: string) => void): Server {
  return createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
    const switchTo = /^\/_blimp\/version\/([a-z]+)$/.exec(p)?.[1];
    if (setVersion && switchTo !== undefined) {
      if (!isVersion(switchTo)) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end(`no version ${switchTo}: original, copy or button\n`); return; }
      setVersion(switchTo);
      res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`serving ${switchTo}\n`);
      return;
    }
    if (p === '/') {
      log?.(`${new Date().toISOString()} served ${current()} to ${req.headers['user-agent'] ?? 'no user agent'}`);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(readFileSync(path.join(PAGES, VERSIONS[current()])));
      return;
    }
    res.writeHead(404); res.end();
  });
}

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };

async function serve() {
  const asked = arg('version') ?? 'original';
  if (!isVersion(asked)) throw new Error(`--version ${asked}: original, copy or button`);
  let version: Version = asked;
  const port = Number(arg('port') ?? 4192);
  const server = corrloughServer(() => version, (v) => { version = v; console.log(`${new Date().toISOString()} now serving ${v}`); }, console.log);
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  console.log(`Corrlough, a made-up Irish homepage, at ${at} (this computer only). Serving: ${version}.`);
  console.log(`Move it on: ${at}_blimp/version/copy or ${at}_blimp/version/button (or /original). Ctrl+C stops it.`);
  console.log(`A weekly run reading it must set CRAWLER_ALLOW_PRIVATE=1, or its look refuses 127.0.0.1.`);
  await new Promise<void>((r) => process.once('SIGINT', r));
  server.close();
}

async function check() {
  process.env.CRAWLER_ALLOW_PRIVATE = '1'; // the local server below only
  const { chromium } = await import('playwright');
  const { captureBrowser } = await import('./capture-browser.js');
  const { Politeness } = await import('./polite.js');
  const { watchLook } = await import('./watch-look.js');

  let serving: Version = 'original';
  const server = corrloughServer(() => serving);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const out = arg('out');
  const polite = new Politeness();
  const browser = await chromium.launch({ ...captureBrowser(), headless: true });
  const seen = {} as Record<Version, WatchCapture>;
  try {
    for (const v of Object.keys(VERSIONS) as Version[]) {
      serving = v;
      seen[v] = await watchLook(browser, polite, { url, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: 'IE', simulated: true });
    }
  } finally {
    await browser.close();
    server.close();
  }

  const quote = (s: string | null | undefined) => (s ? `"${s}"` : '-');
  console.log('Corrlough, a made-up Irish homepage, in three versions, each captured by the real browser check on this computer.');
  console.log(`Market IE, desktop, settings 1. The worker's country is given as IE, not measured (simulated).\n`);
  const obs: Partial<Record<Version, Observation>> = {};
  let ok = true;
  for (const v of Object.keys(VERSIONS) as Version[]) {
    const c = seen[v];
    if (c.outcome !== 'complete') { console.log(`${v.padEnd(9)} FAILED ${c.failure}: ${c.detail}`); ok = false; continue; }
    const lead = c.sections.find((s) => s.headline);
    console.log(`${v.padEnd(9)} complete, ${c.sections.length} sections, served ${c.market.served ?? 'unknown'} (${c.market.servedFrom}), headline ${quote(lead?.headline)}, button ${quote(lead?.button)}`);
    const o = watchObservation(c);
    if (o.compare) obs[v] = o.observation; else ok = false;
  }
  if (out) {
    mkdirSync(out, { recursive: true });
    for (const v of Object.keys(VERSIONS) as Version[]) writeFileSync(path.join(out, `corrlough-${v}.json`), `${JSON.stringify(seen[v], null, 2)}\n`);
    console.log(`\nSaved the three captures in ${out}`);
  }

  console.log('');
  const expected: Record<'copy' | 'button', string[]> = { copy: [], button: ['button'] };
  for (const later of ['copy', 'button'] as const) {
    if (!obs.original || !obs[later]) continue;
    const r = compareChecks(obs.original, obs[later]!);
    const kinds = r.findings.map((f) => f.kind);
    const agrees = kinds.join(',') === expected[later].join(',');
    if (!agrees) ok = false;
    console.log(`original -> ${later}: ${r.outcome}, ${r.findings.length} finding${r.findings.length === 1 ? '' : 's'}${agrees ? '' : `  (expected: ${expected[later].join(', ') || 'none'})`}`);
    for (const f of r.findings) console.log(`  ${f.kind}: ${f.fact}`);
  }
  console.log(ok ? '\nAs expected.' : '\nNOT as expected.');
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await (process.argv.includes('--serve') ? serve() : check());
