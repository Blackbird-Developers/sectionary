// npm test: what a recipe does inside a page (src/page-script.ts), in a real browser on pages made here (no
// network). At a place people marked, the layer floating there is hidden and the page's own content is not;
// a cut a recipe asks for wins when it finds blocks; a thicker smallest block leaves the thin strips out.
// Without a browser to start (Playwright's own not downloaded, no Chrome or Edge), the tests say so and skip.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import { collectBlocks, hideFloatingAt } from './page-script.js';

let browser: Browser | null = null;
let why = '';
before(async () => {
  for (const extra of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      browser = await chromium.launch({ headless: true, ...extra });
      return;
    } catch (e) {
      why = (e as Error).message.split('\n')[0];
    }
  }
});
after(async () => {
  await browser?.close();
});

async function open(t: TestContext, html: string): Promise<Page | null> {
  if (!browser) {
    t.skip(`no browser could start: ${why}`);
    return null;
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.setContent(`<!doctype html><html><head><style>body{margin:0;font:16px sans-serif} section{display:block}</style></head><body>${html}</body></html>`);
  // tsx wraps the functions it compiles in __name(), which only exists in Node (as in capture-page.ts).
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  return page;
}

const rows = (n: number, height: number) =>
  Array.from({ length: n }, (_, i) => `<div class="shopify-section"><section style="height:${height}px;background:#eee;border-top:1px solid #999"><h2>Section ${i + 1}</h2><p>Words about the products in section ${i + 1}, enough to count as content.</p><button>Shop now</button></section></div>`).join('');

test('at a marked place the popup floating there goes, and a pinned menu, a badge and the page stay', async (t) => {
  const page = await open(t, `
    <header id="menu" style="position:fixed;top:0;left:0;right:0;height:80px;background:#fff;z-index:50">${Array.from({ length: 6 }, (_, i) => `<a href="#${i}">Link ${i}</a> `).join('')}</header>
    <main style="padding-top:80px">${rows(5, 700)}
      <div style="position:relative;height:300px"><span id="badge" style="position:absolute;top:10px;left:600px;z-index:20;width:60px;height:24px;background:red">Sale</span></div>
    </main>
    <div id="nl-popup" class="newsletter-modal" style="position:fixed;top:25%;left:30%;width:40%;height:50%;background:#fff;z-index:1000">Sign up for 10% off</div>`);
  if (!page) return;
  const badgeTop = await page.evaluate(() => document.getElementById('badge')!.getBoundingClientRect().top + window.scrollY + 12);
  const hid = await page.evaluate(hideFloatingAt, {
    points: [
      { x: 0.5, y: 1400 }, // the popup, over the third section
      { x: 0.1, y: 40 }, // the menu pinned at the top
      { x: 0.42, y: badgeTop }, // a small badge laid over a card: not a popup
    ],
  });
  assert.equal(hid.length, 1, hid.join('; '));
  assert.match(hid[0], /^div#nl-popup\.newsletter-modal at 50% across, 1400px down$/);
  const shown = await page.evaluate(() => ['nl-popup', 'menu', 'badge'].map((id) => getComputedStyle(document.getElementById(id)!).display));
  assert.deepEqual(shown, ['none', 'block', 'block']);
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'the page is back at the top');
  // With nothing floating at a place, nothing is hidden.
  assert.deepEqual(await page.evaluate(hideFloatingAt, { points: [{ x: 0.5, y: 2200 }] }), []);
  await page.close();
});

test('a cut a recipe asks for wins when it finds blocks; the usual choice stands otherwise', async (t) => {
  const page = await open(t, `<main>${rows(5, 700)}</main>`);
  if (!page) return;
  const usual = await page.evaluate(collectBlocks, { minHeight: 80, maxBlocks: 40 });
  const asked = await page.evaluate(collectBlocks, { minHeight: 80, maxBlocks: 40, prefer: 'semantic' });
  const nothing = await page.evaluate(collectBlocks, { minHeight: 80, maxBlocks: 40, prefer: 'not-a-way' });
  assert.equal(usual.strategy.replace(/\+refine$/, ''), 'shopify-sections');
  assert.equal(asked.strategy.replace(/\+refine$/, ''), 'semantic');
  assert.equal(nothing.strategy, usual.strategy);
  await page.close();
});

test('a thicker smallest block leaves thin strips out', async (t) => {
  const page = await open(t, `<main>${rows(4, 700)}<div class="shopify-section"><section style="height:120px"><p>A thin strip of words that is still content.</p></section></div>${rows(1, 700)}</main>`);
  if (!page) return;
  const heights = async (minHeight: number) => (await page.evaluate(collectBlocks, { minHeight, maxBlocks: 40 })).blocks.map((b) => Math.round(b.height));
  assert.ok((await heights(80)).includes(120), 'the strip is a block by default');
  assert.ok(!(await heights(160)).includes(120), 'and left out with 160px');
  await page.close();
});
