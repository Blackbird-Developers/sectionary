// npm test: the picture of a whole page (src/page-picture.ts), in a real browser on pages made here (no network).
// A page too heavy for one shot comes out whole, a section that only loads once it has been on screen is on the
// picture, and every block sits on it where the capture says. Without a browser to start, the tests say so and skip.
process.env.CRAWLER_ALLOW_PRIVATE = '1';

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import type { Manifest } from '../web/src/contracts/manifest.js';
import { capturePage, DEFAULT_CAPTURE } from './capture-page.js';
import { moved, PAGE_PICTURE, partsOf, takePagePicture } from './page-picture.js';
import { Politeness } from './polite.js';

test('the parts cover the page without a gap, and end where a block begins when one does', () => {
  assert.deepEqual(partsOf(1500), [{ top: 0, height: 1500 }], 'a short page is one shot');
  assert.deepEqual(partsOf(4500), [{ top: 0, height: 2000 }, { top: 2000, height: 2000 }, { top: 4000, height: 500 }]);
  assert.deepEqual(partsOf(4500, [0, 90, 950, 1800, 2600, 3900]), [{ top: 0, height: 1800 }, { top: 1800, height: 800 + 1200 }, { top: 3800, height: 700 }], '2600 is too near to end a part, 3900 too far');
  for (const tops of [[], [0, 1, 2, 999, 1000, 1001], [1999, 2000, 2001, 3000], [700.5, 1500.5]]) {
    const parts = partsOf(32_500, tops);
    let y = 0;
    for (const p of parts) {
      assert.equal(p.top, y);
      assert.ok(p.height > 0 && p.height <= PAGE_PICTURE.part && Number.isInteger(p.height));
      y += p.height;
    }
    assert.equal(y, 32_500);
  }
});

test('a page counts as moved when its height changes, or a block sits elsewhere or is gone', () => {
  const was = { height: 5000, places: { b1: { top: 0, height: 90 }, b2: { top: 90, height: 800 } } };
  assert.equal(moved(was, { height: 5001, places: { b1: { top: 0, height: 90 }, b2: { top: 91, height: 900 } } }), false);
  assert.equal(moved(was, { ...was, height: 5600 }), true);
  assert.equal(moved(was, { height: 5000, places: { b1: { top: 0, height: 90 }, b2: { top: 690, height: 800 } } }), true);
  assert.equal(moved(was, { height: 5000, places: { b1: { top: 0, height: 90 } } }), true);
});

let browser: Browser | null = null;
let server: http.Server | null = null;
let html = '';
let why = '';
let dir = '';
before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'page-picture-'));
  // The browser's only way out: whatever it asks for, this answers with the page under test, or not at all.
  server = http.createServer((req, res) => {
    const page = req.url === 'http://shop.test/';
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ? html : '');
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

const STRIPES = 'repeating-linear-gradient(90deg,#333 0 7px,#c63 7px 14px)';
/** See-through layers of their own over the whole page, as stores with many moving parts have: nothing to see, much to keep in memory. */
const LAYERS = '<i style="position:absolute;inset:0;will-change:transform;pointer-events:none;background:repeating-linear-gradient(0deg,rgba(0,0,0,.002) 0 3px,transparent 3px 9px)"></i>'.repeat(8);

/** How many of the picture's squares of 32 pixels are one flat colour, of those between two heights. */
async function flat(file: string, from = 0, to = Infinity): Promise<number> {
  const { data, info } = await sharp(file, { limitInputPixels: false }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  let all = 0;
  for (let y = Math.ceil(from / 32) * 32; y + 32 <= Math.min(to, info.height); y += 32) {
    for (let x = 0; x + 32 <= info.width; x += 32) {
      const at = (dx: number, dy: number, c: number) => data[((y + dy) * info.width + x + dx) * 3 + c];
      let same = true;
      for (let d = 1; d < 32 && same; d += 3) for (let c = 0; c < 3; c++) if (Math.abs(at(d, d, c) - at(0, 0, c)) > 12) same = false;
      all += 1;
      if (same) n += 1;
    }
  }
  return n / all;
}

async function open(body: string): Promise<Page> {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><html><head><style>*{margin:0;box-sizing:border-box}body{position:relative;background:#faf7f2}.s{height:500px;background:${STRIPES}}</style></head><body>${body}</body></html>`);
  return page;
}
const ask = (file: string, refs: string[]) => ({ path: path.join(dir, file), width: 1440, scale: 2, least: 900, most: 32_500, quality: 80, refs });

test('a page too heavy for one shot has no unpainted part', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const page = await open(Array.from({ length: 22 }, (_, i) => `<div class="s" data-secref="b${i}"></div>`).join('') + LAYERS);
  const got = await takePagePicture(page, ask('heavy.jpg', Array.from({ length: 22 }, (_, i) => `b${i}`)));
  assert.equal(got.height, 11_000);
  assert.deepEqual(got.places.b21, { top: 10_500, height: 500 });
  const { width, height } = await sharp(path.join(dir, 'heavy.jpg')).metadata();
  assert.deepEqual([width, height], [2880, 22_000]);
  assert.equal(await flat(path.join(dir, 'heavy.jpg')), 0, 'every square shows the stripes');
  await page.close();
});

test('parts taken one after another are painted, with three pages at once as in AWS', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const body = Array.from({ length: 22 }, (_, i) => `<div class="s" data-secref="b${i}"></div>`).join('') + LAYERS;
  for (let round = 0; round < 2; round++) {
    const pages = await Promise.all([0, 1, 2].map(() => open(body)));
    await Promise.all(pages.map((page, i) => takePagePicture(page, ask(`side-${i}.jpg`, []))));
    for (const i of [0, 1, 2]) assert.equal(await flat(path.join(dir, `side-${i}.jpg`)), 0, `page ${i} of round ${round} shows the stripes everywhere`);
    await Promise.all(pages.map((page) => page.close()));
  }
});

test('a page that stopped its own frames is still taken', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const page = await open(Array.from({ length: 3 }, (_, i) => `<div class="s" data-secref="b${i}"></div>`).join(''));
  await page.evaluate(() => { window.requestAnimationFrame = () => 0; });
  const got = await takePagePicture(page, ask('still.jpg', ['b2']));
  assert.deepEqual(got, { height: 1500, places: { b2: { top: 1000, height: 500 } }, sides: { b2: { left: 0, width: 1440 } } });
  assert.equal(await flat(path.join(dir, 'still.jpg')), 0);
  await page.close();
});

test('a page that grows while it is taken is taken again', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const page = await open(Array.from({ length: 8 }, (_, i) => `<div class="s" data-secref="b${i}"></div>`).join(''));
  // The first shot makes the third section taller, once, as a list that arrives late does.
  const shoot = page.screenshot.bind(page);
  let shots = 0;
  page.screenshot = (async (o: Parameters<Page['screenshot']>[0]) => {
    const shot = await shoot(o);
    if (++shots === 1) await page.evaluate(() => { (document.querySelector('[data-secref="b2"]') as HTMLElement).style.height = '1400px'; });
    return shot;
  }) as Page['screenshot'];
  const got = await takePagePicture(page, ask('grows.jpg', ['b2', 'b3']));
  assert.equal(got.height, 4900);
  assert.deepEqual(got.places, { b2: { top: 1000, height: 1400 }, b3: { top: 2400, height: 500 } });
  assert.equal((await sharp(path.join(dir, 'grows.jpg')).metadata()).height, 9800);
  assert.equal(await flat(path.join(dir, 'grows.jpg')), 0);
  await page.close();
});

test('a capture: the section that loads late is on the page picture, and the blocks sit on it where the capture says', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const colours = ['#1b5e20', '#0d47a1', '#b71c1c', '#4a148c', '#e65100', '#006064', '#33691e', '#880e4f', '#1a237e', '#3e2723', '#827717', '#004d40'];
  const section = (i: number) => `<section id="shopify-section-template--1__s${i}" class="shopify-section"${i === 4 ? ' data-late' : ''} style="height:${i === 4 ? 120 : 900}px;background:${i === 4 ? '#faf7f2' : colours[i]};color:#fff"><h2>Section number ${i}</h2><p>Words about this part of the page, enough of them to count.</p></section>`;
  // The fifth section is a low empty strip until it has been on screen for a second and a half: then its list comes, and it is tall.
  html = `<!doctype html><html><head><title>Shop test</title><style>*{margin:0;box-sizing:border-box}body{position:relative;background:#faf7f2;font:18px sans-serif}</style></head><body>
<div id="shopify-section-header" class="shopify-section"><header style="height:90px;background:#222;color:#fff">Shop test <a href="/">Home</a></header></div><main>${colours.map((_, i) => section(i)).join('')}</main>
<div id="shopify-section-footer" class="shopify-section"><footer style="height:260px;background:#333;color:#fff">Footer links</footer></div>${LAYERS}
<script>const late=document.querySelector('[data-late]');let timer;new IntersectionObserver(([e])=>{clearTimeout(timer);if(e.isIntersecting)timer=setTimeout(()=>{late.style.height='1300px';late.style.background='${colours[4]}'},1500)}).observe(late)</script></body></html>`;
  const r = await capturePage(browser, 'http://shop.test/', { ...DEFAULT_CAPTURE, out: dir, only: 'desktop', host: 'shop.test', lane: 'other' }, new Politeness({ ownSites: ['shop.test'] }));
  assert.equal(r.status, 'captured', r.reason ?? undefined);
  const at = path.join(dir, 'shop.test', r.slug);
  const manifest = JSON.parse(await readFile(path.join(at, 'manifest.json'), 'utf8')) as Manifest;
  const view = manifest.viewports.desktop as { file: string; fullHeight: number };
  assert.equal(view.fullHeight, 90 + 11 * 900 + 1300 + 260, 'the page as tall as it is once the list came');
  const picture = path.join(at, view.file);
  assert.equal((await sharp(picture).metadata()).height, view.fullHeight * 2);
  const blocks = manifest.blocks.filter((b) => b.viewport === 'desktop' && /Section number/.test(b.headline ?? ''));
  assert.equal(blocks.length, 12);
  for (const b of blocks) {
    const n = Number(/number (\d+)/.exec(b.headline!)![1]);
    assert.deepEqual([b.top, b.height], n === 4 ? [90 + 4 * 900, 1300] : [90 + n * 900 + (n > 4 ? 400 : 0), 900], `section ${n} is measured with the picture`);
    const want = [1, 3, 5].map((k) => parseInt(colours[n].slice(k, k + 2), 16));
    for (const edge of [b.top + 200, b.top + b.height - 10]) {
      const { data } = await sharp(picture, { limitInputPixels: false }).extract({ left: 2000, top: edge * 2, width: 8, height: 8 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      want.forEach((c, k) => assert.ok(Math.abs(data[k] - c) < 16, `section ${n} at ${edge}px shows ${[...data.subarray(0, 3)]}, not ${want}`));
    }
  }
});

// Picture repair (src/picture-repair.ts) is off unless a run asks for it (crawl --picture-repair): a capture with it off
// is as before, one with it on puts the block's own picture where the page's picture missed it.
test('a section that only draws while on screen: the page picture gets it from its own picture, only with picture repair on', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const colours = ['#1b5e20', '#0d47a1', '#b71c1c', '#4a148c', '#e65100', '#006064', '#33691e', '#880e4f'];
  const section = (i: number) => `<section id="shopify-section-template--1__s${i}" class="shopify-section"${i === 6 ? ' data-onscreen' : ''} style="height:700px;background:${i === 6 ? '#faf7f2' : colours[i]};color:#fff"><h2>Section number ${i}</h2><p>Words about this part of the page, enough of them to count.</p></section>`;
  // The seventh section draws its stripes only while it is on screen, as an embedded post or a video player does.
  html = `<!doctype html><html><head><title>Shop test</title><style>*{margin:0;box-sizing:border-box}body{position:relative;background:#faf7f2;font:18px sans-serif}</style></head><body>
<div id="shopify-section-header" class="shopify-section"><header style="height:90px;background:#222;color:#fff">Shop test <a href="/">Home</a></header></div><main>${colours.map((_, i) => section(i)).join('')}</main>
<div id="shopify-section-footer" class="shopify-section"><footer style="height:260px;background:#333;color:#fff">Footer links</footer></div>
<script>const s=document.querySelector('[data-onscreen]');new IntersectionObserver(([e])=>{s.style.background=e.isIntersecting?'${STRIPES}':'#faf7f2'}).observe(s)</script></body></html>`;
  for (const repair of [false, true]) {
    const out = path.join(dir, repair ? 'repair-on' : 'repair-off');
    const r = await capturePage(browser, 'http://shop.test/', { ...DEFAULT_CAPTURE, out, only: 'desktop', host: 'shop.test', lane: 'other', pictureRepair: repair }, new Politeness({ ownSites: ['shop.test'] }));
    assert.equal(r.status, 'captured', r.reason ?? undefined);
    assert.equal(r.lines.some((l) => /pictures: 1 block place\(s\) on the page picture filled/.test(l)), repair, `the capture's log, with repair ${repair ? 'on' : 'off'}: ${r.lines.join(' | ')}`);
    const at = path.join(out, 'shop.test', r.slug);
    const manifest = JSON.parse(await readFile(path.join(at, 'manifest.json'), 'utf8')) as Manifest;
    const view = manifest.viewports.desktop as { file: string };
    const block = manifest.blocks.find((b) => b.viewport === 'desktop' && /Section number 6/.test(b.headline ?? ''))!;
    const empty = await flat(path.join(at, view.file), block.top * 2, (block.top + block.height) * 2);
    assert.ok(repair ? empty < 0.2 : empty > 0.8, `with repair ${repair ? 'on' : 'off'}, ${Math.round(empty * 100)}% of the section's place on the page picture is flat`);
  }
});
