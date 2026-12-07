// npm test: waiting for a block to load before its picture (src/block-settle.ts, src/page-script.ts blockLoadState),
// in a real browser on pages made here (no network). A list that asks for its products late is waited for; a skeleton
// or a 1-pixel stand-in holds the picture back; a hidden spinner does not; a block that never stops changing is taken
// once its time is up. Without a browser to start, the tests say so and skip.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import { SETTLE, waitUntilLoaded, watchRequests } from './block-settle.js';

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
  // tsx wraps the functions it compiles in __name(), which only exists in Node (as in capture-page.ts).
  await page.addInitScript('globalThis.__name = globalThis.__name || ((f) => f)');
  await page.setContent(`<!doctype html><html><head><style>body{margin:0;font:16px sans-serif}</style></head><body>${html}</body></html>`);
  await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
  return page;
}

/** A picture with a real size, made here: an SVG of 400 by 300. */
const PHOTO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#c96"/></svg>')}`;
/** The 1-pixel stand-in lazy loaders show first. */
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

test('a product list that asks the store for its products once it is on screen is waited for', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  // A store made here: its page, and its products answered 1.5 s after they are asked for.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript('globalThis.__name = globalThis.__name || ((f) => f)');
  await page.route('https://shop.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/products.json') {
      await new Promise((done) => setTimeout(done, 1500));
      return route.fulfill({ json: Array.from({ length: 8 }, (_, i) => `Jacket ${i}`) });
    }
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body style="margin:0">
        <div style="height:1200px">Hero</div>
        <section data-secref="list" style="min-height:300px"><h2>New in</h2><div id="grid"></div></section>
        <script>
          new IntersectionObserver(async (seen, o) => {
            if (!seen[0].isIntersecting) return;
            o.disconnect();
            const names = await (await fetch('/products.json')).json();
            document.getElementById('grid').innerHTML = names.map((n) => '<div class="card" style="display:inline-block;width:300px"><img width="300" height="225" src="${PHOTO}"><p>' + n + '</p></div>').join('');
          }).observe(document.querySelector('[data-secref="list"]'));
        </script></body>`,
    });
  });
  await page.goto('https://shop.test/');
  const net = watchRequests(page, []);
  try {
    await page.locator('[data-secref="list"]').scrollIntoViewIfNeeded();
    const r = await waitUntilLoaded(page, 'list', SETTLE.blockMs, net);
    assert.equal(r.loaded, true, r.why ?? '');
    assert.ok(r.ms >= 1400, `waited ${r.ms} ms`);
    assert.equal(await page.locator('[data-secref="list"] .card').count(), 8, 'the products are there when the picture is taken');
  } finally {
    net.stop();
    await page.close();
  }
});

test('analytics calls and a request that stays open do not hold a block back', async (t) => {
  if (!browser) return t.skip(`no browser could start: ${why}`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript('globalThis.__name = globalThis.__name || ((f) => f)');
  await page.route('https://stats.test/**', (route) => route.fulfill({ body: '' }));
  await page.route('https://shop.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/live') return; // a long poll: never answered
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><body style="margin:0"><section data-secref="hero" style="height:400px"><h1>Hello</h1></section>
        <script>fetch('/live').catch(() => {}); setInterval(() => fetch('https://stats.test/ping').catch(() => {}), 200);</script></body>`,
    });
  });
  await page.goto('https://shop.test/');
  const net = watchRequests(page, ['stats.test']);
  try {
    await page.waitForTimeout(SETTLE.longRequestMs + 200);
    const r = await waitUntilLoaded(page, 'hero', SETTLE.blockMs, net);
    assert.equal(r.loaded, true, r.why ?? '');
    assert.ok(r.ms < 1500, `waited ${r.ms} ms`);
  } finally {
    net.stop();
    await page.close();
  }
});

test('a block that is already there is taken after a short quiet moment', async (t) => {
  const page = await open(t, `<section data-secref="hero" style="height:400px"><h1>Hello</h1><img width="400" height="300" src="${PHOTO}"></section>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'hero', SETTLE.blockMs);
  assert.equal(r.loaded, true, r.why ?? '');
  assert.ok(r.ms < 1500, `waited ${r.ms} ms`);
});

test('a skeleton that can be seen holds the picture back until its time is up, and says so', async (t) => {
  const page = await open(t, `<section data-secref="list" style="height:400px"><div class="product-card-skeleton" style="width:300px;height:300px;background:#eee"></div></section>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'list', 1200);
  assert.equal(r.loaded, false);
  assert.match(r.why ?? '', /still showing div\.product-card-skeleton/);
});

test('a skeleton that goes away is waited for, and a hidden spinner is not a loading sign', async (t) => {
  const page = await open(t, `
    <section data-secref="list" style="height:400px">
      <div id="sk" class="skeleton" style="width:300px;height:300px;background:#eee"></div>
      <div class="loading-overlay__spinner" style="display:none;width:40px;height:40px"></div>
      <button aria-busy="false" style="width:120px;height:40px">Add</button>
    </section>
    <script>setTimeout(() => { document.getElementById('sk').remove(); }, 1000);</script>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'list', SETTLE.blockMs);
  assert.equal(r.loaded, true, r.why ?? '');
  assert.ok(r.ms >= 1000, `waited ${r.ms} ms`);
});

test('a 1-pixel stand-in counts as loading until the real picture replaces it', async (t) => {
  const page = await open(t, `
    <section data-secref="cards" style="height:400px"><img id="p" class="lazyload" width="400" height="300" src="${PIXEL}"></section>
    <script>setTimeout(() => { document.getElementById('p').src = '${PHOTO}'; }, 1200);</script>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'cards', SETTLE.blockMs);
  assert.equal(r.loaded, true, r.why ?? '');
  assert.ok(r.ms >= 1200, `waited ${r.ms} ms`);
});

test('a block that never stops changing is taken once its time is up', async (t) => {
  const page = await open(t, `
    <section data-secref="ticker" style="height:120px"><div id="t"></div></section>
    <script>let n = 0; setInterval(() => { const s = document.createElement('span'); s.textContent = String(n++); document.getElementById('t').append(s); }, 100);</script>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'ticker', 1000);
  assert.equal(r.loaded, false);
  assert.equal(r.why, 'still changing');
  assert.ok(r.ms < 1600, `waited ${r.ms} ms`);
});

test('a block taller than the screen is walked through, so its lazy part further down loads', async (t) => {
  const page = await open(t, `
    <section data-secref="long" style="height:3000px;position:relative">
      <div id="low" style="position:absolute;top:2400px;width:400px;height:300px"></div>
    </section>
    <script>
      new IntersectionObserver((seen, o) => {
        if (!seen[0].isIntersecting) return;
        o.disconnect();
        document.getElementById('low').innerHTML = '<img class="late" width="400" height="300" src="${PHOTO}">';
      }).observe(document.getElementById('low'));
    </script>`);
  if (!page) return;
  const r = await waitUntilLoaded(page, 'long', SETTLE.blockMs);
  assert.equal(r.loaded, true, r.why ?? '');
  assert.equal(await page.locator('img.late').count(), 1, 'the part further down was scrolled to');
  assert.equal(await page.evaluate(() => Math.round(window.scrollY)), 0, 'and the page is back at the block top');
});
