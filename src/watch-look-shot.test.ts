// Competitor Watch's weekly picture shows what only draws while it is on screen (src/watch-look.ts, takeShot): a
// made-up page with a section of "embedded posts" that are there only while the section is on screen, served from this
// computer. Without the repair that section is an empty stretch on the picture.
process.env.CRAWLER_ALLOW_PRIVATE = '1';

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import sharp from 'sharp';
import { Politeness } from './polite.js';
import { watchLook } from './watch-look.js';

const HOME = readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'pages', 'beanpost', 'home.html'), 'utf8');
/** Twelve coloured cards that exist only while the section is on screen, as an embedded post does. */
const POSTS = `<section id="posts" style="display:block;width:100%;height:900px;background:#fff">
  <h2 style="font-size:32px">People who drink it</h2><div id="cards" style="display:flex;flex-wrap:wrap;gap:16px;padding:16px"></div>
  <script>
    const cards = document.getElementById('cards');
    const draw = () => { cards.innerHTML = Array.from({ length: 12 }, (_, i) => '<div style="width:300px;height:220px;background:repeating-linear-gradient(' + (i * 30) + 'deg,#234 0 14px,#e84 14px 28px,#fd6 28px 42px)"></div>').join(''); };
    // By where the page is scrolled to, not by what the browser says is on screen: a picture of the whole page
    // counts everything as on screen, and an embedded post still is not drawn in it.
    const posts = document.getElementById('posts');
    let on = false;
    setInterval(() => {
      const now = scrollY + 900 > posts.offsetTop + 200 && scrollY < posts.offsetTop + posts.offsetHeight;
      if (now !== on) { on = now; if (on) draw(); else cards.innerHTML = ''; }
    }, 50);
  </script></section>`;
// Far down the page, so it is off screen when the page is pictured from its top.
const PAGE = HOME.replace('</body>', `<section style="display:block;height:1600px"><h2>How we roast</h2><p>Slowly, in small batches, every Tuesday.</p></section>${POSTS}<section style="display:block;height:400px"><h2>Questions</h2><p>Write to us any time.</p></section></body>`);

let store: Server, browser: Browser | null = null, S = '';
before(async () => {
  store = createServer((req, res) => {
    if (req.url === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nAllow: /\n'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((r) => store.listen(0, '127.0.0.1', r));
  S = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  // The crawler's own browser, or one this computer has.
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    browser = await chromium.launch({ headless: true, ...extra }).catch(() => null);
    if (browser) break;
  }
});
after(async () => {
  await browser?.close();
  store.closeAllConnections();
  await new Promise((r) => store.close(r));
});

test('what only draws while it is on screen is on the weekly picture, and no block picture is left behind', async (t) => {
  if (!browser) return t.skip('no browser to start');
  const dir = mkdtempSync(path.join(tmpdir(), 'watch-shot-'));
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith('watch-blocks-')).length;
  const before = left();
  try {
    const file = path.join(dir, 'desktop.jpg');
    const c = await watchLook(browser, new Politeness({ blocklist: [] }), { url: `${S}/`, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: 'IE', simulated: true, shot: { key: 'watch/test-profile/2026-12-28/desktop.jpg', path: file } });
    assert.equal(c.outcome, 'complete', c.outcome === 'failed' ? c.detail : '');
    if (c.outcome !== 'complete') return;
    assert.ok(c.shot);
    const posts = c.sections.find((s) => s.headline === 'People who drink it');
    assert.ok(posts?.box, 'the section is on the picture');
    const meta = await sharp(file).metadata();
    assert.deepEqual([meta.width, meta.height], [c.shot.width, c.shot.height], 'the picture keeps its size');
    // Well under the heading, where the cards are: striped cards have a wide spread of tones, an empty stretch has none.
    // Cut out first: stats() measures the file it was given, whatever is asked of it afterwards.
    const cards = await sharp(await sharp(file).extract({ left: 0, top: posts.box.top + 500, width: 2000, height: 900 }).greyscale().png().toBuffer()).stats();
    assert.ok(cards.channels[0].stdev > 30, `the cards are on the picture (spread of tones ${cards.channels[0].stdev.toFixed(1)})`);
    assert.equal(left(), before, 'the blocks\' own pictures are thrown away');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
