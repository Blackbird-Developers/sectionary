// Ten made-up store homepages (fixtures/watch/pages/<store>/, labels in fixtures/watch/pages/labels.json), each in the
// markup habits of one ecommerce platform, in three versions: the original, a copy with a real edit, and a copy a person
// would see no change in (only the noise a page has from one week to the next). Each version is captured by the real
// browser check (src/watch-look.ts) and compared by Watch's own rules (web/src/server/watch-compare.ts); the result is
// checked against what the labels say a person would see (BLIMP-67, for W10 and W11).
//
// The pages are served from this computer only, on 127.0.0.1: no store is contacted.
//
//   npm run watch-look:pages                 one line a store, then what did not agree
//   npm run watch-look:pages -- --out <dir>  also save the thirty captures as JSON (small, made-up samples)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { captureBrowser } from './capture-browser.js';
import { Politeness } from './polite.js';
import { watchLook } from './watch-look.js';
import { watchObservation, type WatchCapture } from '../web/src/contracts/watch-capture.js';
import { compareChecks, type DraftFinding } from '../web/src/server/watch-compare.js';

export const PAGES = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'pages');

type Truth = { kind: DraftFinding['kind']; before: string | null; after: string | null };
type Version = { what: string; truth: Truth[] };
export type Label = { store: string; folder: string; platform: string; simulated: true; edited: Version; copy: Version };

export const labels = (dir = PAGES, file = 'labels.json'): Label[] => (JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as { stores: Label[] }).stores;

const has = (said: string | null, part: string | null) =>
  part === null ? said === null : said !== null && said.toLowerCase().includes(part.toLowerCase());

/** What Watch said against what a person would: the labels found, the ones missed, and findings nobody would make. */
export function agree(truth: Truth[], findings: DraftFinding[]): { found: Truth[]; missed: Truth[]; extra: DraftFinding[] } {
  const left = [...findings];
  const found: Truth[] = [], missed: Truth[] = [];
  for (const t of truth) {
    const i = left.findIndex((f) => f.kind === t.kind && has(f.before, t.before) && has(f.after, t.after));
    if (i >= 0) { found.push(t); left.splice(i, 1); } else missed.push(t);
  }
  return { found, missed, extra: left };
}

export type PairResult = {
  version: 'edited' | 'copy';
  outcome: string;
  findings: DraftFinding[];
  found: Truth[];
  missed: Truth[];
  extra: DraftFinding[];
  ok: boolean;
};
export type StoreResult = { label: Label; origin: string; captures: Record<'original' | 'edited' | 'copy', WatchCapture>; pairs: PairResult[] };

/** Captures and compares every store's three versions: the ten stores here, or another set of stores laid out the same way. */
export async function checkPages(only?: string[], set: { dir: string; labels: Label[] } = { dir: PAGES, labels: labels() }): Promise<StoreResult[]> {
  process.env.CRAWLER_ALLOW_PRIVATE = '1'; // the local server below only
  const stores = set.labels.filter((l) => !only || only.includes(l.folder));
  const serving = new Map<string, string>();
  const server = createServer((req, res) => {
    const p = new URL(req.url ?? '/', 'http://x').pathname;
    if (p === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
    const folder = /^\/([a-z-]+)\/$/.exec(p)?.[1];
    const file = folder && serving.get(folder);
    if (file) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(readFileSync(path.join(set.dir, folder, file))); return; }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not here');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const polite = new Politeness();
  const browser = await chromium.launch({ ...captureBrowser(), headless: true });
  const results: StoreResult[] = [];
  try {
    for (const label of stores) {
      const captures = {} as StoreResult['captures'];
      for (const [name, file] of [['original', 'home.html'], ['edited', 'home-edited.html'], ['copy', 'home-copy.html']] as const) {
        serving.set(label.folder, file);
        captures[name] = await watchLook(browser, polite, {
          url: `${origin}/${label.folder}/`, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: 'IE', simulated: true,
        });
      }
      const before = watchObservation(captures.original);
      const pairs: PairResult[] = (['edited', 'copy'] as const).map((version) => {
        const after = watchObservation(captures[version]);
        if (!before.compare || !after.compare) {
          const why = !before.compare ? `original skipped (${before.skip})` : `${version} skipped (${(after as { skip: string }).skip})`;
          return { version, outcome: why, findings: [], found: [], missed: label[version].truth, extra: [], ok: false };
        }
        const r = compareChecks(before.observation, after.observation);
        const a = agree(label[version].truth, r.findings);
        const outcome = r.outcome === 'not-comparable' ? `not comparable (${r.problem})` : r.outcome;
        const expected = label[version].truth.length ? 'changed' : 'unchanged';
        return { version, outcome, findings: r.findings, ...a, ok: r.outcome === expected && !a.missed.length && !a.extra.length };
      });
      results.push({ label, origin, captures, pairs });
    }
  } finally {
    await browser.close();
    server.close();
  }
  return results;
}

const kinds = (xs: { kind: string }[]) => xs.map((x) => x.kind).join(', ');
export function summary(p: PairResult): string {
  if (p.ok) return p.findings.length ? `agrees: ${kinds(p.findings)}` : 'agrees: no change';
  const bits = [p.outcome];
  if (p.missed.length) bits.push(`missed ${kinds(p.missed)}`);
  if (p.extra.length) bits.push(`also said ${kinds(p.extra)}`);
  return `DIFFERS: ${bits.join('; ')}`;
}

async function main(): Promise<void> {
  const outAt = process.argv.indexOf('--out');
  const out = outAt > 0 ? process.argv[outAt + 1] : null;
  const results = await checkPages();
  console.log('Ten made-up store homepages (simulated), each version captured by the real browser check on this computer (127.0.0.1 only).');
  console.log("Market IE, desktop 1440x900, settings 1. The worker's country is given as IE (simulated), not measured.\n");
  const w = Math.max(...results.map((r) => r.label.folder.length)) + 2;
  for (const r of results) {
    const [e, c] = r.pairs;
    const failed = Object.entries(r.captures).filter(([, x]) => x.outcome !== 'complete').map(([n, x]) => `${n} failed (${(x as { failure: string }).failure})`);
    console.log(`${r.label.folder.padEnd(w)}${r.label.platform}`);
    console.log(`${''.padEnd(w)}edited: ${summary(e)}`);
    console.log(`${''.padEnd(w)}copy:   ${summary(c)}${failed.length ? `  [${failed.join(', ')}]` : ''}`);
  }
  const off = results.flatMap((r) => r.pairs.filter((p) => !p.ok).map((p) => ({ r, p })));
  if (off.length) {
    console.log('\nWhere Watch and the labels differ:');
    for (const { r, p } of off) {
      console.log(`\n${r.label.folder}, ${p.version}: ${r.label[p.version].what}`);
      for (const t of p.missed) console.log(`  missed  ${t.kind}: ${t.before ?? '-'} -> ${t.after ?? '-'}`);
      for (const f of p.extra) console.log(`  extra   ${f.fact}`);
      for (const f of p.findings.filter((f) => !p.extra.includes(f))) console.log(`  found   ${f.fact}`);
    }
  }
  const agreed = results.reduce((n, r) => n + r.pairs.filter((p) => p.ok).length, 0);
  console.log(`\n${agreed} of ${results.length * 2} pairs agree with the labels.`);
  if (out) {
    mkdirSync(out, { recursive: true });
    // As samples, each capture names the store's made-up address, not this computer's (127.0.0.1 and a passing port).
    for (const r of results) {
      for (const [n, c] of Object.entries(r.captures)) {
        const json = JSON.stringify({ ...c, host: r.label.store }, null, 2).split(`${r.origin}/${r.label.folder}/`).join(`https://${r.label.store}/`);
        writeFileSync(path.join(out, `${r.label.folder}-${n}.json`), `${json}\n`);
      }
    }
    console.log(`Saved the ${results.length * 3} captures in ${out}`);
  }
  if (off.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
