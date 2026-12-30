// Competitor Watch's one-page look (src/watch-look.ts) on made-up pages served from this computer only. Two local
// servers: the "store" on 127.0.0.1 and a second host on 127.0.0.2 that must never be contacted. No real store, no
// network beyond this computer.
process.env.CRAWLER_ALLOW_PRIVATE = '1';

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'playwright';
import { readWatchCapture, watchObservation, type WatchCapture, type WatchCaptureComplete } from '../web/src/contracts/watch-capture.js';
import { Politeness } from './polite.js';
import { sameStore, sanitise, servedMarket, watchLook } from './watch-look.js';

const PAGES = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'pages', 'beanpost');
const page = (name: string) => readFileSync(path.join(PAGES, name), 'utf8');

/** Which of Art's three versions the store's home page serves this "week". */
let homeVersion = 'home.html';
const storeHits: string[] = [];
const otherHits: string[] = [];
let store: Server, other: Server, browser: Browser, polite: Politeness;
let S = '', O = '';

const html = (res: ServerResponse, body: string, status = 200) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };
const tiny = (title: string, body: string, head = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}<style>section,header{min-height:200px;width:100%;display:block}</style></head><body>${body}</body></html>`;

function storeRoute(req: IncomingMessage, res: ServerResponse): void {
  const p = new URL(req.url ?? '/', S).pathname;
  storeHits.push(p);
  const go = (to: string, status = 302) => { res.writeHead(status, { location: to }); res.end(); };
  switch (p) {
    case '/robots.txt': res.writeHead(200, { 'content-type': 'text/plain' }); res.end('User-agent: *\nDisallow: /private-home\n'); return;
    case '/': return html(res, page(homeVersion));
    case '/go-home': return go('/', 301);
    case '/en-us/': return html(res, page('home.html'));
    case '/go-us': return go('/en-us/');
    case '/go-blocked': return go(`${O}/`);
    case '/go-elsewhere': return go(`http://127.0.0.3:${new URL(O).port}/`);
    case '/go-private-home': return go('/private-home');
    case '/go-closed-port': return go('http://127.0.0.1:1/');
    case '/loop': return go('/loop-again');
    case '/loop-again': return go('/loop');
    case '/private-home': return html(res, page('home.html'));
    case '/locked': return go('/password');
    case '/password': return html(res, tiny('Opening soon', '<section><h1>Opening soon</h1><form action="/password" method="post"><input type="password" name="password"></form></section>'));
    case '/closed': return html(res, tiny('Beanpost', '<section><h1>Opening soon</h1><form action="/password" method="post"><input type="password" name="password"><button>Enter</button></form></section>').replace('<body>', '<body class="template-password">'));
    case '/half': return html(res, tiny('Beanpost', '<header><span>Beanpost</span></header><section><div class="skeleton" style="height:300px;background:#eee"></div><p>Loading the rest of the page</p></section>'));
    case '/us-picker': return html(res, page('home.html').replace('</head>', "<script>window.Shopify = { country: 'US', currency: { active: 'USD' } };</script></head>"));
    case '/js-away': return html(res, page('home.html').replace('</body>', `<script>setTimeout(() => { location.href = '${O}/took-you-away'; }, 50);</script></body>`));
    case '/reload-always': return html(res, page('home.html').replace('</body>', '<script>setTimeout(() => location.reload(), 50);</script></body>'));
    case '/reload-once': return html(res, page('home.html').replace('</body>', "<script>if (!document.cookie.includes('seen=1')) { document.cookie = 'seen=1; path=/'; setTimeout(() => location.reload(), 50); }</script></body>"));
    case '/no-headings': return html(res, tiny('Beanpost', [
      '<section><div style="font-size:48px;font-weight:700">Roasted this week</div><p>Fresh beans at your door in two days.</p><a class="button" href="/collections/all">Choose your coffee</a></section>',
      '<section><div style="font-size:32px">How it works</div><p>Pick a roast, choose how often, pause whenever you like.</p></section>',
      '<section><div style="font-size:32px">Our farms</div><p>We buy from four farms we visit every year.</p></section>',
    ].join('')));
    case '/forbidden': return html(res, tiny('Forbidden', '<p>No.</p>'), 403);
    case '/gone': return html(res, tiny('Not here', '<p>Nothing.</p>'), 404);
    case '/broken': return html(res, tiny('Oops', '<p>Server trouble.</p>'), 500);
    case '/slow': return; // never answers
    default: return html(res, tiny('Not here', '<p>Nothing.</p>'), 404);
  }
}

before(async () => {
  store = createServer(storeRoute);
  other = createServer((req, res) => { otherHits.push(req.url ?? '/'); html(res, tiny('Elsewhere', '<section><h1>Elsewhere</h1></section>')); });
  await new Promise<void>((r) => store.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => other.listen(0, '127.0.0.2', r));
  S = `http://127.0.0.1:${(store.address() as AddressInfo).port}`;
  O = `http://127.0.0.2:${(other.address() as AddressInfo).port}`;
  polite = new Politeness({ blocklist: ['127.0.0.2'] });
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  store?.closeAllConnections();
  await new Promise((r) => store?.close(r));
  await new Promise((r) => other?.close(r));
});

const look = (p: string, more: { timeoutMs?: number; market?: string; shot?: { key: string; path: string } } = {}) =>
  watchLook(browser, polite, { url: `${S}${p}`, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: 'IE', simulated: true, ...more });
const lead = (c: WatchCaptureComplete) => c.sections.find((s) => s.headline)!;
const failed = (c: WatchCapture) => (c.outcome === 'failed' ? c : assert.fail(`expected a failure, got ${JSON.stringify(c).slice(0, 300)}`));
const complete = (c: WatchCapture) => (c.outcome === 'complete' ? c : assert.fail(`expected a complete look, got ${c.failure}: ${c.detail}`));

test('the home page comes back complete, in the contract, with its headline, button, address, market and screen', async () => {
  homeVersion = 'home.html';
  const c = complete(await look('/'));
  assert.ok(readWatchCapture(c).ok);
  assert.equal(c.effectiveUrl, `${S}/`);
  assert.equal(c.httpStatus, 200);
  // Euros fit Ireland but name no one country: the page does not say, so served stays unknown.
  assert.deepEqual(c.market, { requested: 'IE', worker: 'IE', served: null, servedFrom: 'none' });
  assert.deepEqual(c.viewport, { name: 'desktop', width: 1440, height: 900 });
  assert.equal(c.simulated, true);
  assert.equal(lead(c).headline, 'Roasted this week, at your door in two days');
  assert.equal(lead(c).button, 'Choose your coffee');
  assert.ok(c.sections.length >= 5, `${c.sections.length} sections`);
  assert.equal(watchObservation(c).compare, true);
});

test("Art's three versions: the edited copy changes exactly the headline and the button, the untouched copy nothing", async () => {
  homeVersion = 'home.html';
  const original = complete(await look('/'));
  homeVersion = 'home-edited.html';
  const edited = complete(await look('/'));
  homeVersion = 'home-copy.html';
  const copy = complete(await look('/'));
  homeVersion = 'home.html';

  assert.deepEqual(copy.sections, original.sections);
  assert.equal(edited.sections.length, original.sections.length);
  const changed: string[] = [];
  original.sections.forEach((s, i) => {
    const e = edited.sections[i];
    if (s.headline !== e.headline) changed.push(`headline: ${s.headline} -> ${e.headline}`);
    if (s.button !== e.button) changed.push(`button: ${s.button} -> ${e.button}`);
    if (s.type !== e.type) changed.push(`type ${i}`);
  });
  assert.deepEqual(changed, [
    'headline: Roasted this week, at your door in two days -> Fresh coffee, paused whenever you like',
    'button: Choose your coffee -> Pick your roast',
  ]);
});

test('the page is asked for once: the walk and the browser share one answer', async () => {
  homeVersion = 'home.html';
  storeHits.length = 0;
  complete(await look('/go-home'));
  assert.deepEqual(storeHits.filter((p) => p !== '/robots.txt' && !p.startsWith('/collections') && !p.startsWith('/pages')), ['/go-home', '/']);
});

test('a redirect into a blocked destination stops before contact', async () => {
  otherHits.length = 0;
  const c = failed(await look('/go-blocked'));
  assert.equal(c.failure, 'redirected-away');
  assert.equal(c.retry, false);
  assert.match(c.detail, /on the block list: stopped before contacting it/);
  assert.equal(c.httpStatus, 302);
  assert.deepEqual(otherHits, [], 'the blocked host was never asked for anything, not even robots.txt');
});

test('a redirect to another site stops before contact', async () => {
  const c = failed(await look('/go-elsewhere'));
  assert.equal(c.failure, 'redirected-away');
  assert.match(c.detail, /another site: stopped before contacting it/);
});

test('a redirect to a page robots.txt refuses stops before asking for it', async () => {
  storeHits.length = 0;
  const c = failed(await look('/go-private-home'));
  assert.equal(c.failure, 'redirected-away');
  assert.match(c.detail, /refused by its robots\.txt/);
  assert.ok(!storeHits.includes('/private-home'));
});

test('an address robots.txt refuses is not contacted at all', async () => {
  storeHits.length = 0;
  const c = failed(await look('/private-home'));
  assert.equal(c.failure, 'refused-by-us');
  assert.equal(c.effectiveUrl, null);
  assert.equal(c.httpStatus, null);
  assert.ok(!storeHits.includes('/private-home'));
});

test('a redirect the store cannot answer is an error tried again, not the end of the week', async () => {
  const c = failed(await look('/go-closed-port'));
  assert.deepEqual([c.failure, c.retry], ['error', true]);
});

test('an address with a #part is still asked for once', async () => {
  homeVersion = 'home.html';
  storeHits.length = 0;
  const c = complete(await look('/#top'));
  assert.equal(storeHits.filter((p) => p === '/').length, 1);
  assert.equal(c.effectiveUrl, `${S}/#top`);
});

test('a redirect loop stops after five redirects', async () => {
  const c = failed(await look('/loop'));
  assert.equal(c.failure, 'redirected-away');
  assert.match(c.detail, /more than 5 redirects/);
});

test('a script that sends the page to another site is stopped', async () => {
  otherHits.length = 0;
  const c = failed(await look('/js-away'));
  assert.equal(c.failure, 'redirected-away');
  assert.deepEqual(otherHits, []);
});

test('password pages, by address and by the page itself, are never a quiet week', async () => {
  for (const p of ['/locked', '/closed']) {
    const c = failed(await look(p));
    assert.equal(c.failure, 'password', p);
    assert.equal(c.retry, false);
    assert.equal(watchObservation(c).compare, false);
  }
});

test('a half-loaded page is partial, tried again, and never compared', async () => {
  const c = failed(await look('/half'));
  assert.equal(c.failure, 'partial');
  assert.equal(c.retry, true);
  assert.match(c.detail, /still loading/);
  assert.equal(watchObservation(c).compare, false);
});

test('a page that reloads itself gets one more try, then fails as an error tried again later, never redirected-away', async () => {
  storeHits.length = 0;
  const c = failed(await look('/reload-always'));
  assert.deepEqual([c.failure, c.retry], ['error', true]);
  assert.match(c.detail, /reloads itself every time it loads/);
  assert.equal(storeHits.filter((p) => p === '/reload-always').length, 2, 'asked for twice: the look and one more try');
  assert.equal(watchObservation(c).compare, false);
});

test('a page that reloads itself once reads fine on the second try', async () => {
  storeHits.length = 0;
  const c = complete(await look('/reload-once'));
  assert.equal(lead(c).headline, 'Roasted this week, at your door in two days');
  assert.equal(storeHits.filter((p) => p === '/reload-once').length, 2);
});

test('a finished page with no heading tags is partial but not tried again this week; its blocks are kept for staff', async () => {
  const c = failed(await look('/no-headings'));
  assert.deepEqual([c.failure, c.retry], ['partial', false]);
  assert.match(c.detail, /none has a heading: the page has no heading tags/);
  assert.ok(c.seen && c.seen.length >= 3 && c.seen.every((s) => s.headline === null));
  assert.deepEqual(watchObservation(c), { compare: false, skip: 'partial', problem: 'empty-page', retry: false });
});

test('the wrong market is skipped, from the country picker and from the address', async () => {
  const picker = failed(await look('/us-picker'));
  assert.equal(picker.failure, 'other-market');
  assert.deepEqual([picker.market.served, picker.market.servedFrom], ['US', 'country-picker']);
  assert.ok(picker.seen && picker.seen.length > 0);
  const address = failed(await look('/go-us'));
  assert.equal(address.failure, 'other-market');
  assert.equal(address.effectiveUrl, `${S}/en-us/`);
  assert.deepEqual([address.market.served, address.market.servedFrom], ['US', 'address']);
  const euros = failed(await look('/', { market: 'GB' }));
  assert.equal(euros.failure, 'other-market');
  assert.match(euros.detail, /asked for GB, but the page is priced in euros/);
  assert.deepEqual([euros.market.served, euros.market.servedFrom], [null, 'none']);
});

test('refused, missing, broken and slow pages each come back as their own failure', async () => {
  const forbidden = failed(await look('/forbidden'));
  assert.deepEqual([forbidden.failure, forbidden.retry, forbidden.httpStatus], ['blocked', false, 403]);
  const gone = failed(await look('/gone'));
  assert.deepEqual([gone.failure, gone.retry, gone.httpStatus], ['not-found', false, 404]);
  const broken = failed(await look('/broken'));
  assert.deepEqual([broken.failure, broken.retry, broken.httpStatus], ['error', true, 500]);
  const slow = failed(await look('/slow', { timeoutMs: 2000 }));
  assert.deepEqual([slow.failure, slow.retry], ['timeout', true]);
});

test('a look without a measured worker country is never compared', async () => {
  const c = complete(await watchLook(browser, polite, { url: `${S}/`, market: 'IE', viewport: 'desktop', settingsVersion: 1, workerMarket: null, simulated: true }));
  assert.deepEqual(watchObservation(c), { compare: false, skip: 'unverified-market', problem: 'error', retry: true });
});

test('helpers: same store, served market, sanitised words', () => {
  assert.equal(sameStore('https://brand.com/', 'https://us.brand.com/en/'), true);
  assert.equal(sameStore('https://brand.co.uk/', 'https://shop.brand.co.uk/'), true);
  assert.equal(sameStore('https://brand.com/', 'https://amazon.com/brand'), false);
  assert.equal(sameStore('http://127.0.0.1:1/', 'http://127.0.0.2:1/'), false);
  // On a platform that gives each store its own subdomain, the whole host is the store (BLIMP-67, Buna's note 1).
  assert.equal(sameStore('https://brand.myshopify.com/', 'https://other.myshopify.com/'), false);
  assert.equal(sameStore('https://brand.webflow.io/', 'https://other.webflow.io/'), false);
  assert.equal(sameStore('https://brand.wixsite.com/shop', 'https://other.wixsite.com/shop'), false);
  assert.equal(sameStore('https://brand.squarespace.com/', 'https://other.squarespace.com/'), false);
  assert.equal(sameStore('https://brand.myshopify.com/', 'https://brand.myshopify.com/collections/all'), true);
  assert.equal(sameStore('https://www.brand.webflow.io/', 'https://BRAND.webflow.io/'), true);
  assert.equal(sameStore('https://brand.myshopify.com/', 'https://brand.com/'), false);
  assert.equal(sameStore('https://myshopify.com/', 'https://brand.myshopify.com/'), false);
  // A store's own domain that only ends like a platform is not one.
  assert.equal(sameStore('https://notmyshopify.com/', 'https://us.notmyshopify.com/'), true);
  assert.deepEqual(servedMarket('IE', 'https://brand.com/', { picker: null, currency: 'EUR' }), { served: null, servedFrom: 'none' });
  assert.deepEqual(servedMarket('GB', 'https://brand.com/', { picker: null, currency: 'EUR' }), { served: null, servedFrom: 'none', notRequested: 'the page is priced in euros' });
  assert.deepEqual(servedMarket('IE', 'https://brand.com/', { picker: null, currency: 'GBP' }), { served: 'GB', servedFrom: 'currency' });
  assert.deepEqual(servedMarket('IE', 'https://brand.com/en-gb/', { picker: null, currency: 'EUR' }), { served: 'GB', servedFrom: 'address' });
  assert.deepEqual(servedMarket('IE', 'https://uk.brand.com/', { picker: null, currency: null }), { served: 'GB', servedFrom: 'address' });
  assert.deepEqual(servedMarket('IE', 'https://brand.com/', { picker: 'IE', currency: 'USD' }), { served: 'IE', servedFrom: 'country-picker' });
  assert.deepEqual(servedMarket('IE', 'https://brand.com/', { picker: null, currency: null }), { served: null, servedFrom: 'none' });
  assert.equal(sanitise('Write to anna@example.com or call +353 87 123 4567 for 20% off'), 'Write to [email] or call [phone] for 20% off');
  assert.equal(sanitise('Save EUR 13.50 on 2 bags'), 'Save EUR 13.50 on 2 bags');
});

test('asked for the picture, a complete look writes one JPEG and says where each section sits on it', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'watch-shot-'));
  try {
    homeVersion = 'home.html';
    const file = path.join(dir, 'desktop.jpg');
    const c = complete(await look('/', { shot: { key: 'watch/test-profile/2026-12-21/desktop.jpg', path: file } }));
    assert.equal(c.contract, 'watch-capture/2');
    assert.ok(c.shot, 'the capture names its picture');
    assert.equal(c.shot.key, 'watch/test-profile/2026-12-21/desktop.jpg');
    const meta = await sharp(file).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.deepEqual([meta.width, meta.height], [c.shot.width, c.shot.height], 'the size said is the size of the file');
    assert.equal(c.shot.width, 2880, 'the desktop screen at the sharpness the library uses');
    const boxes = c.sections.map((s) => s.box);
    assert.ok(boxes.every(Boolean), 'every section of this page is on the picture');
    for (const b of boxes) assert.ok(b!.top >= 0 && b!.height > 0 && b!.top + b!.height <= c.shot.height, 'each box lies on the picture');
    assert.deepEqual(boxes.map((b) => b!.top), boxes.map((b) => b!.top).sort((x, y) => x - y), 'top to bottom, as the sections are');
    assert.ok(readWatchCapture(c).ok);
    const seen = watchObservation(c);
    assert.ok(seen.compare && seen.observation.shot?.key === c.shot.key, 'the picture goes on to the weekly job');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('not asked for the picture, a look takes none', async () => {
  homeVersion = 'home.html';
  const c = complete(await look('/'));
  assert.equal(c.shot, undefined);
  assert.ok(c.sections.every((s) => s.box === undefined));
});

test('a look that did not work leaves no picture behind', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'watch-shot-'));
  try {
    for (const p of ['/go-blocked', '/password', '/gone', '/no-headings']) {
      const file = path.join(dir, 'desktop.jpg');
      const c = failed(await look(p, { shot: { key: 'watch/test-profile/2026-12-21/desktop.jpg', path: file } }));
      assert.equal('shot' in c, false, `${p}: a failed capture names no picture`);
      assert.equal(existsSync(file), false, `${p}: no file was written`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
