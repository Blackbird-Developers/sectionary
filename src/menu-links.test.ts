// npm test: the links only an open menu holds (src/menu-links.ts), in a real browser on a page made here (no network).
// Without a browser to start (Playwright's own not downloaded, no Chrome or Edge), the tests say so and skip.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import { openedMenuLinks, MENU_LIMITS } from './menu-links.js';
import { collectPlacedLinks } from './page-script.js';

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
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('https://ring.test/');
  return page;
}

// A header as ouraring.com builds one: buttons whose links come into the page on a press, one that opens on hover, and
// the controls that must be left alone.
const HTML = `<!doctype html><body style="margin:0">
<header style="display:flex;gap:20px;height:60px">
  <a href="/">Ring</a>
  <button id="shop" aria-expanded="false">Shop</button>
  <button id="health">Your Health</button>
  <a id="gifts" aria-haspopup="true" href="/gifts">Gifts</a>
  <button id="search">Search</button><button id="cart" aria-label="Open cart">2</button>
  <nav><a href="/why-ring">Why Ring</a></nav>
</header>
<main style="height:3000px"><a href="/holiday">Holiday</a><button id="buy">Buy now</button></main>
<footer><button id="more">Company</button><a href="/careers">Careers</a></footer>
<script>
  window.pressed = [];
  const panel = (links) => { document.querySelector('#panel')?.remove(); const d = document.createElement('div'); d.id = 'panel'; d.innerHTML = links.map((l) => '<a href="' + l + '">x</a>').join(''); document.querySelector('header').append(d); };
  document.addEventListener('click', (e) => { const b = e.target.closest('button,a'); if (b) pressed.push(b.id || b.getAttribute('href')); });
  shop.onclick = () => panel(['/store/ring-4', '/store/ring-5']);
  health.onclick = () => panel(['/heart-health', '/sleep', '/why-ring']);
  gifts.onmouseenter = () => panel(['/gift-cards-for-her']);
</script>`;

test('opens each menu of the header for its links, and presses no link, search, cart, buy button or the footer', async (t) => {
  const page = await open(t, HTML);
  if (!page) return;
  const have = await page.evaluate(collectPlacedLinks, MENU_LIMITS.links);
  assert.deepEqual(have.map((l) => new URL(l.url).pathname), ['/', '/gifts', '/why-ring', '/holiday', '/careers']);
  const more = await openedMenuLinks(page, have, page.url());
  assert.deepEqual(more.map((l) => [new URL(l.url).pathname, l.place]), [['/store/ring-4', 'menu'], ['/store/ring-5', 'menu'], ['/heart-health', 'menu'], ['/sleep', 'menu'], ['/gift-cards-for-her', 'menu']]);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { pressed: string[] }).pressed), ['shop', 'health']);
  await page.close();
});

test('a menu button that leaves the page ends the search with what was found, and a page that moved on is left alone', async (t) => {
  const page = await open(t, HTML.replace('health.onclick = () =>', "health.onclick = () => { location.href = '/sale'; }; const never = () =>"));
  if (!page) return;
  const more = await openedMenuLinks(page, await page.evaluate(collectPlacedLinks, MENU_LIMITS.links), page.url());
  assert.deepEqual(more.map((l) => new URL(l.url).pathname), ['/store/ring-4', '/store/ring-5']);
  assert.deepEqual(await openedMenuLinks(page, [], 'https://ring.test/'), [], 'already elsewhere');
  await page.close();
});
