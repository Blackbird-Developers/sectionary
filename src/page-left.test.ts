// npm test: a page that moves by itself while it is read (src/capture-page.ts, captureViewport), in a real browser on pages
// made here (no network). A page that reloads once (www.nike.com/ie/retail on 21 Dec 2026 lost its web version that way)
// is opened once more and captured; one that keeps doing it fails with that reason in Blimp's words, and so does one that
// goes elsewhere; a page that stays where it is is visited once. Without a browser to start, the tests say so and skip.
process.env.CRAWLER_ALLOW_PRIVATE = '1';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import type { Manifest } from '../web/src/contracts/manifest.js';
import { inPartNote, pageLeftError, pageLeftInWords, widthMissing } from '../web/src/lib/capture-failure.js';
import { capturePage, DEFAULT_CAPTURE } from './capture-page.js';
import { Politeness } from './polite.js';

let browser: Browser | null = null;
let server: http.Server | null = null;
let why = '';
let dir = '';
/** What the page does once the crawler has cut it into blocks (it marks them with data-secref). */
let mode: 'stay' | 'once' | 'always' | 'away' = 'stay';
/** How often each address was asked for. */
const asked = new Map<string, number>();

const page = () => {
  const sections = [0, 1, 2, 3, 4]
    .map((i) => `<section id="shopify-section-s${i}" class="shopify-section" style="height:500px;background:hsl(${i * 60},50%,40%);color:#fff"><h2>Section number ${i}</h2><p>Words about this part of the page, enough of them to count.</p></section>`)
    .join('');
  // The cut marks the blocks; the page answers that as a store's script might: by loading again, once or every time, or by going elsewhere.
  const move =
    mode === 'stay'
      ? ''
      : `<script>new MutationObserver((_, o) => { o.disconnect(); ${
          mode === 'once' ? "if (!document.cookie.includes('seen=1')) { document.cookie = 'seen=1; path=/'; location.reload(); }" : mode === 'always' ? 'location.reload();' : "location.href = '/elsewhere?token=abc';"
        } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-secref'] });</script>`;
  return `<!doctype html><html><head><title>Shop test</title><style>*{margin:0;box-sizing:border-box}body{font:18px sans-serif}</style></head><body>
<div id="shopify-section-header" class="shopify-section"><header style="height:90px;background:#222;color:#fff">Shop test <a href="/">Home</a></header></div><main>${sections}</main>${move}</body></html>`;
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'page-left-'));
  // The browser's only way out: whatever it asks for, this answers with the page under test, the place it goes, or nothing.
  server = http.createServer((req, res) => {
    const address = req.url ?? '';
    asked.set(address, (asked.get(address) ?? 0) + 1);
    if (address === 'http://shop.test/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page());
    if (address.startsWith('http://shop.test/elsewhere')) return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Elsewhere</title><p>Somewhere else.</p>');
    res.writeHead(404).end('');
  });
  server.on('connect', (_req, socket) => { socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const proxy = { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bypass: '<-loopback>' };
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      browser = await chromium.launch({ headless: true, proxy, ...extra });
      return;
    } catch (e) {
      why = (e as Error).message.split('\n')[0];
    }
  }
});
after(async () => {
  await browser?.close();
  server?.close();
  await rm(dir, { recursive: true, force: true });
});

async function capture(m: typeof mode) {
  mode = m;
  asked.clear();
  const out = path.join(dir, m);
  const r = await capturePage(browser!, 'http://shop.test/', { ...DEFAULT_CAPTURE, out, only: 'desktop', host: 'shop.test', lane: 'other' }, new Politeness({ ownSites: ['shop.test'] }));
  return { r, out, visits: asked.get('http://shop.test/') ?? 0 };
}

test('the words: a reload, a move elsewhere without its query, the browser words of an older crawler, and both tries', () => {
  assert.equal(pageLeftError('https://www.nike.com/ie/retail', 'https://www.nike.com/ie/retail/?x=1#top'), 'page-left: reloaded itself');
  assert.equal(pageLeftError('https://shop.test/', 'https://shop.test/elsewhere?token=abc'), 'page-left: went to https://shop.test/elsewhere');
  assert.equal(pageLeftError('https://shop.test/', 'about:blank'), 'page-left: left the page');
  assert.equal(pageLeftInWords('page-left: reloaded itself, on both tries'), 'the page reloaded itself while Blimp was reading it, on both tries');
  assert.equal(pageLeftInWords('page-left: went to https://shop.test/x'), 'the page moved to https://shop.test/x while Blimp was reading it');
  assert.equal(pageLeftInWords('page.evaluate: Execution context was destroyed, most likely because of a navigation'), 'the page reloaded or moved while Blimp was reading it');
  assert.equal(pageLeftInWords('page-timeout'), null);
  assert.equal(widthMissing('desktop', 'page.evaluate: Execution context was destroyed, most likely because of a navigation'), 'The web version did not capture: the page reloaded or moved while Blimp was reading it. A retake opens it again.');
  assert.equal(widthMissing('mobile', 'page-timeout'), 'The mobile version did not capture: the page took too long (page-timeout).');
  assert.equal(widthMissing('desktop', null), null);
  assert.equal(inPartNote('desktop: page-left: reloaded itself, on both tries'), 'Captured in part: the web version did not capture (the page reloaded itself while Blimp was reading it, on both tries).');
  assert.equal(inPartNote(null), 'Captured in part.');
});

test('a page that stays where it is is visited once', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const { r, visits } = await capture('stay');
  assert.equal(r.status, 'captured', r.reason ?? undefined);
  assert.equal(visits, 1);
  assert.ok(!r.lines.some((l) => /opened it once more/.test(l)), r.lines.join('\n'));
});

test('a page that loads again once it is cut up is opened once more, in the same browser, and captured', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const { r, out, visits } = await capture('once');
  assert.equal(r.status, 'captured', r.reason ?? undefined);
  assert.ok(r.lines.some((l) => /desktop: page-left: reloaded itself while it was read .*; opened it once more: captured/.test(l)), r.lines.join('\n'));
  // The first visit, the page's own reload, and the second visit, which the cookie of the first kept from reloading.
  assert.equal(visits, 3);
  const manifest = JSON.parse(await readFile(path.join(out, 'shop.test', r.slug, 'manifest.json'), 'utf8')) as Manifest;
  const blocks = manifest.blocks.filter((b) => b.viewport === 'desktop' && /Section number/.test(b.headline ?? ''));
  assert.equal(blocks.length, 5);
  assert.ok(blocks.every((b) => b.file), 'every block has its picture');
});

test('a page that loads again every time fails after two visits, saying so', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const { r, visits } = await capture('always');
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'desktop: page-left: reloaded itself, on both tries');
  assert.ok(r.lines.some((l) => /opened it once more: failed again/.test(l)), r.lines.join('\n'));
  // Each visit and each reload it set off: never a third visit.
  assert.ok(visits <= 4, `${visits} visits`);
});

test('a page that goes elsewhere once it is cut up names where, without the query', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const { r } = await capture('away');
  assert.equal(r.status, 'failed');
  assert.equal(r.reason, 'desktop: page-left: went to http://shop.test/elsewhere, on both tries');
});
