// What the capture after the tests pass does with files (src/ab-capture.ts): which captures it knows of, and how a
// new capture takes a page's place or is thrown away. In a folder of its own under the system's temp; no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CaptureAsk } from './ab-capture-plan.js';
import { archiveRoot, catalogPages, knownPages, nextSteps, settleCapture } from './ab-capture.js';
import type { PageResult } from './capture-page.js';

const HOST = 'shop.test';
const ask: CaptureAsk = { host: HOST, url: `https://${HOST}/`, tests: [{ experimentId: 'e1', name: null, variations: ['a', 'b'] }] };
const version = (variationId: string, file: string | null) => ({ tool: 'intelligems', experimentId: 'e1', variationId, viewport: 'desktop', ref: 'r1', captured: variationId === 'a', file, width: 100, height: 50, text: '' });

/** A page folder as the capture leaves it: its manifest, and one file to tell the captures apart. */
async function page(dir: string, url: string, mark: string, versions: ReturnType<typeof version>[] = []): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ site: { host: HOST, origin: `https://${HOST}` }, page: { url, type: 'home', slug: path.basename(dir), capturedAt: '2026-12-07T09:00:00.000Z' }, viewports: {}, blocks: [], ...(versions.length ? { abVersions: versions } : {}) }));
  await writeFile(path.join(dir, 'mark.txt'), mark);
}

const result = (over: Partial<PageResult> = {}): PageResult => ({
  url: ask.url, host: HOST, slug: 'home', type: 'home', status: 'captured', reason: null, blocks: 8, ms: {}, site: null, links: [],
  finalUrl: ask.url, emptyText: null, lines: [], ...over,
});

async function scratch(): Promise<{ root: string; out: string; staging: string; done: () => Promise<void> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ab-capture-'));
  const out = path.join(root, 'data');
  return { root, out, staging: path.join(archiveRoot(out), '.staging'), done: () => rm(root, { recursive: true, force: true }) };
}

test('the captures it knows of: the captures folder and the archive, whole stores and single pages, never its own staging', async () => {
  const s = await scratch();
  try {
    await page(path.join(s.out, HOST, 'home'), `https://${HOST}/`, 'now');
    await page(path.join(archiveRoot(s.out), 'replaced-2026-12-01', `${HOST}-1764579000000`, 'home'), `https://${HOST}/`, 'old', [version('a', 'versions/d-01-x-1.jpg'), version('b', null)]);
    await page(path.join(archiveRoot(s.out), 'replaced-2026-12-05', HOST, 'pages-summer'), `https://${HOST}/pages/summer`, 'old');
    await page(path.join(s.staging, HOST, 'home'), `https://${HOST}/`, 'staged', [version('a', 'f'), version('b', 'g')]);
    await page(path.join(archiveRoot(s.out), 'replaced-2026-12-05', 'other.test', 'home'), 'https://other.test/', 'other');
    const known = (await knownPages(s.out, [HOST])).map((k) => `${k.url} ${k.shots.map((x) => x.variationId).join(',')}`).sort();
    // The picture that failed (no file) does not count.
    assert.deepEqual(known, [`https://${HOST}/ `, `https://${HOST}/ a`, `https://${HOST}/pages/summer `]);
    assert.deepEqual(await knownPages(path.join(s.root, 'nothing-here'), [HOST]), []);
  } finally {
    await s.done();
  }
});

test('a capture that pictured the test takes the page\'s place; the last one moves to the archive, twice in a day too', async () => {
  const s = await scratch();
  try {
    await page(path.join(s.out, HOST, 'home'), ask.url, 'first');
    const day = '2026-12-07';
    for (const mark of ['second', 'third']) {
      await page(path.join(s.staging, HOST, 'home'), ask.url, mark, [version('a', 'versions/d-01-x-1.jpg'), version('b', 'versions/d-01-x-2.jpg')]);
      const r = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: result(), error: null, when: new Date(`${day}T10:00:00.000Z`) });
      assert.equal(r.kept, true);
      assert.equal(r.dir, path.join(s.out, HOST, 'home'));
      assert.deepEqual(r.lines.map((l) => [l.outcome, l.pictures, l.kept]), [['pictured', 2, true]]);
      assert.equal(await readFile(path.join(s.out, HOST, 'home', 'mark.txt'), 'utf8'), mark);
      assert.equal(existsSync(path.join(s.staging, HOST, 'home')), false);
    }
    const aside = path.join(archiveRoot(s.out), `replaced-${day}`, HOST);
    const moved = (await readdir(aside)).sort();
    assert.equal(moved.length, 2);
    assert.equal(moved[0], 'home');
    assert.match(moved[1], /^home-\d+$/);
    assert.equal(await readFile(path.join(aside, 'home', 'mark.txt'), 'utf8'), 'first');
    assert.equal(await readFile(path.join(aside, moved[1], 'mark.txt'), 'utf8'), 'second');
  } finally {
    await s.done();
  }
});

test('a survey keeps nothing, not even a capture that pictured the test; its lines say so', async () => {
  const s = await scratch();
  try {
    await page(path.join(s.out, HOST, 'home'), ask.url, 'first');
    const day = '2026-12-07';
    await page(path.join(s.staging, HOST, 'home'), ask.url, 'surveyed', [version('a', 'versions/d-01-x-1.jpg'), version('b', 'versions/d-01-x-2.jpg')]);
    const r = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: result(), error: null, when: new Date(`${day}T10:00:00.000Z`), survey: true });
    assert.equal(r.kept, false);
    assert.equal(r.dir, null);
    assert.deepEqual(r.lines.map((l) => [l.kept, l.survey]), [[false, true]]);
    assert.equal(await readFile(path.join(s.out, HOST, 'home', 'mark.txt'), 'utf8'), 'first');
    assert.equal(existsSync(path.join(s.staging, HOST, 'home')), false);
    assert.equal(existsSync(path.join(archiveRoot(s.out), `replaced-${day}`)), false);
  } finally {
    await s.done();
  }
});

test('a capture that pictured nothing, failed or never started is thrown away: the page keeps its last capture', async () => {
  const s = await scratch();
  try {
    await page(path.join(s.out, HOST, 'home'), ask.url, 'first');
    const day = '2026-12-07';
    const when = new Date(`${day}T10:00:00.000Z`);
    await page(path.join(s.staging, HOST, 'home'), ask.url, 'nothing');
    const none = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: result({ lines: ['  desktop A/B versions: a test that changes no block of this page'] }), error: null, when });
    assert.deepEqual(none.lines.map((l) => [l.outcome, l.reason, l.kept]), [['not-pictured', 'desktop A/B versions: a test that changes no block of this page', false]]);
    assert.equal(none.dir, null);
    await page(path.join(s.staging, HOST, 'home'), ask.url, 'empty', [version('a', 'f'), version('b', 'g')]);
    const empty = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: result({ blocks: 0 }), error: null, when });
    assert.equal(empty.lines[0].outcome, 'failed');
    const thrown = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: null, error: 'browser: gone', when });
    assert.deepEqual(thrown.lines.map((l) => [l.outcome, l.reason]), [['failed', 'browser: gone']]);
    const robots = await settleCapture({ out: s.out, staging: s.staging, day, ask, result: result({ status: 'skipped', reason: 'robots.txt disallows', blocks: 0 }), error: null, when });
    assert.equal(robots.lines[0].outcome, 'skipped');
    assert.equal(await readFile(path.join(s.out, HOST, 'home', 'mark.txt'), 'utf8'), 'first');
    assert.equal(existsSync(path.join(s.staging, HOST, 'home')), false);
    assert.equal(existsSync(path.join(archiveRoot(s.out), `replaced-${day}`)), false);
    // A page captured for the first time takes its place with nothing to move.
    await page(path.join(s.staging, HOST, 'pages-summer'), `https://${HOST}/pages/summer`, 'new', [version('a', 'f'), version('b', 'g')]);
    const fresh = await settleCapture({ out: s.out, staging: s.staging, day, ask: { ...ask, url: `https://${HOST}/pages/summer` }, result: result({ url: `https://${HOST}/pages/summer`, slug: 'pages-summer' }), error: null, when });
    assert.equal(fresh.kept, true);
    assert.equal(await readFile(path.join(s.out, HOST, 'pages-summer', 'mark.txt'), 'utf8'), 'new');
  } finally {
    await s.done();
  }
});

test('what to run next names the pages kept, from the repository root and from platform/, under one run label', () => {
  const dirs = [path.join('data', HOST, 'home'), path.resolve('data', HOST, 'pages-summer'), path.join('my data', HOST, 'home')];
  assert.deepEqual(nextSteps(dirs, '2026-12-07'), [
    `npm run image-process -- data/${HOST}/home`,
    `npm run image-process -- data/${HOST}/pages-summer`,
    `npm run image-process -- "my data/${HOST}/home"`,
    'cd platform',
    `npm run import -- ../data/${HOST}/home --run "ab-capture 2026-12-07"`,
    `npm run import -- ../data/${HOST}/pages-summer --run "ab-capture 2026-12-07"`,
    `npm run import -- "../my data/${HOST}/home" --run "ab-capture 2026-12-07"`,
  ]);
});

test('catalogue pages: none looked up for a store whose product and collection pages Blimp has, or with no pinned test', async () => {
  const polite = { fetch: () => { throw new Error('looked up'); }, allowed: () => { throw new Error('looked up'); } } as never;
  const script = { kind: 'script' as const };
  const e = { id: 'e1', name: null, type: 'content', toolType: 'content/onsiteEdits', preview: false, pages: [], audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
    variations: [{ id: 'a', name: 'A', control: true, share: 50, changes: [] }, { id: 'b', name: 'B', control: false, share: 50, changes: [script] }] };
  const o = { host: 'shop.test', observedAt: '2026-12-09T08:00:00.000Z', status: 'ok' as const, pageUrl: 'https://shop.test/', toolsSeen: ['intelligems'],
    reading: { tool: 'intelligems' as const, build: null, scriptUrl: 'x', configHash: 'x', config: {}, experiments: [e], traces: [] } };
  const known = [{ host: 'shop.test', url: 'https://shop.test/products/robe', shots: [] }, { host: 'shop.test', url: 'https://shop.test/collections/tops', shots: [] }];
  assert.deepEqual(await catalogPages(polite, [o as never], known), []);
  // No pinned test (its versions are classes only): nothing looked up either.
  const classes = { ...o, reading: { ...o.reading, experiments: [{ ...e, variations: e.variations.map((v) => ({ ...v, changes: v.control ? [] : [{ kind: 'class' as const, on: 'html' as const, className: 'x' }] })) }] } };
  assert.deepEqual(await catalogPages(polite, [classes as never], []), []);
});
