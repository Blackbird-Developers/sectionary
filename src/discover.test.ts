// npm test: which new pages a site retake that looks for more pages captures (rankNew, pickChecked, chooseNew), how a
// candidate is checked (readPage, templateOf, checkPage), the store's sitemap (readSitemaps), and that a retake plan
// keeps what to look for (checkPlan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOf, checkPage, chooseNew, EXPLORE_CHECKS, EXPLORE_LIMITS, onStore, pickChecked, rankNew, readPage, readSitemaps, sitemapEntries, sitemapFiles, templateOf, type PageCheck, type PlacedLink } from './discover.js';
import type { Politeness } from './polite.js';
import { checkPlan } from './recipe.js';

const shopify = [
  'https://shop.example.com/',
  'https://shop.example.com/collections/new-in',
  'https://shop.example.com/collections/sale?sort_by=price',
  'https://shop.example.com/collections/dresses',
  'https://shop.example.com/products/linen-dress',
  'https://shop.example.com/products/linen-dress#reviews',
  'https://shop.example.com/products/silk-shirt',
  'https://shop.example.com/pages/about-us',
  'https://shop.example.com/pages/lookbook-spring',
  'https://shop.example.com/pages/privacy-policy',
  'https://shop.example.com/policies/terms-of-service',
  'https://shop.example.com/cart',
  'https://shop.example.com/account/login',
  'https://shop.example.com/search',
  'https://shop.example.com/blogs/news/a-story',
  'https://shop.example.com/pages/contact',
  'https://shop.example.com/customer_authentication/redirect?locale=en&region_country=US',
  'https://shop.example.com/pages/login',
  'https://shop.example.com/files/size-guide.pdf',
  'https://instagram.com/shop',
  'mailto:hi@example.com',
];

test('more: new collections and products only, none it has, no variants', () => {
  const got = chooseNew(shopify, { hosts: ['shop.example.com'], known: ['https://shop.example.com/', 'https://shop.example.com/collections/new-in/', 'https://shop.example.com/cart'], explore: 'more' });
  assert.deepEqual(got, [
    'https://shop.example.com/collections/dresses',
    'https://shop.example.com/products/linen-dress',
    'https://shop.example.com/products/silk-shirt',
  ]);
});

test('landing: /pages/ first, never legal, contact, cart, account, blog or files', () => {
  const got = chooseNew(shopify, { hosts: ['shop.example.com'], known: [], explore: 'landing' });
  assert.deepEqual(got, ['https://shop.example.com/pages/about-us', 'https://shop.example.com/pages/lookbook-spring']);
});

test('legal notices are never a new page, whatever they are called; a page that only shares a word with one is kept', () => {
  const paths = (list: string[]) => rankNew(list.map((p) => `https://ouraring.com${p}`), { hosts: ['ouraring.com'], known: [] });
  const notices = [
    '/intellectual-property-notice', '/declarations-of-conformity', '/trust-center', // what a retake captured, 15 Dec 2026
    '/intellectual-property', '/pages/declaration-of-conformity', '/eu-declaration-of-conformity/', '/en-gb/trust-centre', '/trustcenter/overview', '/patents', '/pages/trademarks',
    '/copyright-notice', '/dmca', '/regulatory-information', '/ccpa-notice', '/hipaa-notice', '/do-not-sell-my-info', '/notice-at-collection', '/pages/data-protection',
    '/modern-slavery-statement', '/california-supply-chains-act', '/whistleblowing', '/responsible-disclosure', '/pages/privacy-policy', '/legal/terms-of-use',
  ];
  assert.deepEqual(paths(notices), { collection: [], product: [], landing: [] });

  const pages = [
    '/collections/patent-leather', '/collections/property-of-allbirds', '/products/trust-me-serum', '/products/notice-me-lipstick', '/products/center-stage-dress',
    '/pages/why-people-trust-us', '/pages/our-supply-chain', '/pages/data-driven-sleep', '/pages/intellectual-wellness', '/pages/security-of-sleep',
    '/pages/learning-center', '/pages/slavery-free-chocolate', '/pages/disclosure-sale', '/why-oura', '/oura-ring-5', '/holiday-gift-guide',
  ];
  const kept = paths(pages);
  const taken = new Set([...kept.collection, ...kept.product, ...kept.landing].map((c) => new URL(c.url).pathname));
  assert.deepEqual(pages.filter((p) => !taken.has(p)), [], 'every one of these is still a candidate');
});

test('whole: shop pages then landing pages, within the limits', () => {
  const got = chooseNew(shopify, { hosts: ['shop.example.com'], known: [], explore: 'whole' });
  assert.equal(got.length, 6);
  assert.deepEqual(got.slice(-2), ['https://shop.example.com/pages/about-us', 'https://shop.example.com/pages/lookbook-spring']);
});

test('a store whose addresses say nothing (nike.com): numbered pages are products, the rest collections or landing pages', () => {
  const nike = [
    'https://www.nike.com/',
    'https://www.nike.com/w/mens-shoes-nik1zy7ok',
    'https://www.nike.com/w/new-3n82y',
    'https://www.nike.com/t/air-max-90-mens-shoes-6n3vKB/CN8490-002',
    'https://www.nike.com/t/pegasus-41-mens-road-running-shoes-M7rzSb/FD2722-002',
    'https://www.nike.com/jordan',
    'https://www.nike.com/help',
    'https://www.nike.com/cart',
    'https://www.nike.com/gb/w/sale-3yaep',
    'https://www.nike.com/retail',
    'https://www.nike.com/track-pants',
  ];
  const more = chooseNew(nike, { hosts: ['nike.com'], known: ['https://nike.com/', 'https://www.nike.com/cart'], explore: 'more' });
  assert.deepEqual(more, [
    'https://www.nike.com/w/mens-shoes-nik1zy7ok',
    'https://www.nike.com/w/new-3n82y',
    'https://www.nike.com/jordan',
    'https://www.nike.com/t/air-max-90-mens-shoes-6n3vKB/CN8490-002',
    'https://www.nike.com/t/pegasus-41-mens-road-running-shoes-M7rzSb/FD2722-002',
  ]);
  const whole = chooseNew(nike, { hosts: ['nike.com'], known: [], explore: 'whole' });
  assert.ok(whole.includes('https://www.nike.com/track-pants'), 'a word inside a segment is not a service page');
  assert.ok(!whole.includes('https://www.nike.com/help'));
  assert.ok(whole.length <= EXPLORE_LIMITS.whole.collections + EXPLORE_LIMITS.whole.products + EXPLORE_LIMITS.whole.landing);
  assert.equal(new Set(whole).size, whole.length);
});

test('another host is never followed; the host the store redirects to is', () => {
  const got = chooseNew(['https://other.com/collections/a', 'https://uk.store.com/collections/b'], { hosts: ['store.com', 'uk.store.com'], known: [], explore: 'more' });
  assert.deepEqual(got, ['https://uk.store.com/collections/b']);
});

test('a retake plan keeps what to look for and the pages the store has; an unknown reach is dropped', () => {
  const plan = checkPlan({
    version: 1, madeAt: '2026-12-10T10:00:00Z',
    pages: [
      { host: 'nike.com', url: 'https://www.nike.com/', pageType: 'home', attempt: 1, recipe: {}, retakes: ['a'], explore: 'whole', known: ['https://www.nike.com/', 7], knownTemplates: ['shopify:123', 'shopify:<b>', 9] },
      { host: 'b.com', url: 'https://b.com/', pageType: 'home', attempt: 1, recipe: {}, retakes: ['b'], explore: 'everything' },
    ],
  });
  assert.equal(plan.pages[0].explore, 'whole');
  assert.deepEqual(plan.pages[0].known, ['https://www.nike.com/']);
  assert.deepEqual(plan.pages[0].knownTemplates, ['shopify:123'], 'templates as templateOf writes them, nothing else');
  assert.equal(plan.pages[1].explore, undefined);
  assert.equal(plan.pages[1].known, undefined);
});

// ---- Where a link sits, and the store's subdomains ----------------------------------------------------------

test('a menu link that says nothing is a collection first; one in the page\'s banners a landing page first', () => {
  const links: PlacedLink[] = [
    { url: 'https://ouraring.com/why-oura', place: 'menu' },
    { url: 'https://ouraring.com/how-it-works', place: 'menu' },
    { url: 'https://ouraring.com/holiday-gift-guide', place: 'body' },
    { url: 'https://ouraring.com/our-story', place: 'footer' },
    { url: 'https://ouraring.com/store/rings/oura-ring-5', place: 'body' },
  ];
  const r = rankNew(links, { hosts: ['ouraring.com'], known: [] });
  assert.deepEqual(r.collection.map((c) => new URL(c.url).pathname), ['/why-oura', '/how-it-works', '/holiday-gift-guide', '/store/rings/oura-ring-5', '/our-story']);
  assert.deepEqual(r.landing.map((c) => new URL(c.url).pathname), ['/holiday-gift-guide', '/store/rings/oura-ring-5', '/our-story', '/why-oura', '/how-it-works']);
  assert.ok(r.landing.every((c) => !c.sure), 'every one of them is a guess its check may correct');
});

test('/pages/ and the sitemap\'s pages are sure landing pages; the feed\'s products and collections are sure', () => {
  const links: PlacedLink[] = [
    { url: 'https://myzoobox.com/pages/zoo-store', place: 'menu' },
    { url: 'https://myzoobox.com/pages/black-friday', place: 'body' },
    { url: 'https://myzoobox.com/collections/subscriptions', place: 'feed' },
    { url: 'https://myzoobox.com/products/owl-edventure', place: 'feed' },
    { url: 'https://myzoobox.com/summer-camp', place: 'sitemap', kind: 'page' },
  ];
  const r = rankNew(links, { hosts: ['myzoobox.com'], known: [] });
  assert.deepEqual(r.landing, [
    { url: 'https://myzoobox.com/pages/black-friday', sure: true },
    { url: 'https://myzoobox.com/pages/zoo-store', sure: true },
    { url: 'https://myzoobox.com/summer-camp', sure: true },
  ]);
  assert.deepEqual(r.collection, [{ url: 'https://myzoobox.com/collections/subscriptions', sure: true }]);
  assert.deepEqual(r.product, [{ url: 'https://myzoobox.com/products/owl-edventure', sure: true }]);
});

test('the store\'s own subdomains count, but not checkout, help and the like, and never another store', () => {
  const hosts = new Set(['remarkable.com']);
  assert.ok(onStore('go.remarkable.com', hosts));
  assert.ok(onStore('www.remarkable.com', hosts));
  assert.ok(!onStore('checkout.remarkable.com', hosts));
  assert.ok(!onStore('support.remarkable.com', hosts));
  assert.ok(!onStore('notremarkable.com', hosts));
  const r = rankNew(['https://go.remarkable.com/', 'https://go.remarkable.com/paper-pro-offer', 'https://remarkable.com/paper-pro-offer', 'https://help.remarkable.com/hc'], { hosts: ['remarkable.com'], known: [] });
  assert.deepEqual(r.landing.map((c) => c.url), ['https://go.remarkable.com/paper-pro-offer'], 'a subdomain\'s front page is its home; one folder per path');
});

// ---- Checking a candidate -------------------------------------------------------------------------------------

const shopifyPage = (pageType: string, template: string, extra = '') =>
  `<html><head><script>var meta = {"product":{"id":1},"page":{"pageType":"${pageType}","resourceType":"${pageType}","resourceId":42}};</script></head>` +
  `<body class="gradient"><div id="shopify-section-sections--1__header"></div><section id="shopify-section-template--${template}__main"></section>${extra}${'x'.repeat(2000)}</body></html>`;

test('templateOf: Shopify\'s section ids, else the body\'s template classes, else none', () => {
  assert.equal(templateOf(shopifyPage('product', '27844559667294')), 'shopify:27844559667294');
  assert.equal(templateOf('<body class="template-product product-floss-refresh js">'), 'body:template-product');
  assert.equal(templateOf('<body class="page page-template page-template-landing-php">'), 'body:page-template page-template-landing-php');
  assert.equal(templateOf('<body class="home js">'), null);
});

test('readPage: Shopify\'s own page type first, then og:type, structured data, then a grid\'s many product links', () => {
  const url = new URL('https://store.com/x');
  assert.deepEqual(readPage(shopifyPage('collection', '17185016447070'), url), { kind: 'collection', strong: true, template: 'shopify:17185016447070' });
  assert.equal(readPage(shopifyPage('page', '1'), url).kind, 'page', 'a Shopify page with a product grid is still a landing page');
  assert.equal(readPage(shopifyPage('searchresults', '1'), url).kind, 'other');
  const pad = 'x'.repeat(2500);
  assert.deepEqual(readPage(`<meta content="product" property="og:type">${pad}`, url), { kind: 'product', strong: true, template: null });
  assert.equal(readPage(`<script type="application/ld+json">{"@context":"https://schema.org","@type":"ItemList","itemListElement":[]}</script>${pad}`, url).kind, 'collection');
  assert.equal(readPage(`<script type="application/ld+json">{"@graph":[{"@type":["Product"]},{"@type":"BreadcrumbList"}]}</script>${pad}`, url).kind, 'product');
  const grid = Array.from({ length: 14 }, (_, i) => `<a href="/products/p${i}">p</a>`).join('') + pad;
  assert.deepEqual(readPage(grid, url), { kind: 'collection', strong: false, template: null });
  assert.deepEqual(readPage(`<h1>Why us</h1>${pad}`, url), { kind: 'page', strong: false, template: null });
  assert.equal(readPage('<div id="root"></div>', url).kind, null, 'an empty shell says nothing');
});

const answers = (pages: Record<string, PageCheck>) => {
  const asked: string[] = [];
  return { asked, check: async (url: string) => { asked.push(url); return pages[url] ?? { state: 'ok', kind: null, strong: false, template: null }; } };
};
const ok = (kind: PageCheck['kind'], template: string | null = null, strong = true): PageCheck => ({ state: 'ok', kind, strong, template });

test('no two collections or products on one template, nor on one the store has (cocofloss, myzoobox)', async () => {
  const links: PlacedLink[] = [
    { url: 'https://cocolab.com/collections/floss', place: 'menu' },
    { url: 'https://cocolab.com/collections/bundles', place: 'menu' },
    { url: 'https://cocolab.com/collections/gifts', place: 'menu' },
    { url: 'https://cocolab.com/products/cherry-dental-floss', place: 'body' },
    { url: 'https://cocolab.com/products/mint-floss', place: 'body' },
    { url: 'https://cocolab.com/products/floss-refresh-trio', place: 'feed' },
  ];
  const { check, asked } = answers({
    'https://cocolab.com/collections/floss': ok('collection', 'shopify:17185016447070'),
    'https://cocolab.com/collections/bundles': ok('collection', 'shopify:17185016447070'),
    'https://cocolab.com/collections/gifts': ok('collection', 'shopify:555'),
    'https://cocolab.com/products/cherry-dental-floss': ok('product', 'shopify:27844559667294'),
    'https://cocolab.com/products/mint-floss': ok('product', 'shopify:27844559667294'),
    'https://cocolab.com/products/floss-refresh-trio': ok('product', 'shopify:99'),
  });
  const r = rankNew(links, { hosts: ['cocolab.com'], known: [] });
  const fresh = await pickChecked(r, { explore: 'more', check });
  assert.deepEqual(fresh.urls.map((u) => new URL(u).pathname), ['/collections/floss', '/collections/gifts', '/products/cherry-dental-floss', '/products/floss-refresh-trio']);
  assert.equal(fresh.sameTemplate, 2);
  assert.equal(asked.length, 6);
  const known = await pickChecked(r, { explore: 'more', check, knownTemplates: ['shopify:17185016447070', 'shopify:27844559667294'] });
  assert.deepEqual(known.urls.map((u) => new URL(u).pathname), ['/collections/gifts', '/products/floss-refresh-trio'], 'only templates the store does not have');
});

// ---- Pages that name no template: how they are built ----

/** A page of a store's own code: a header and a footer every page shares, and `names` as the styles of what is between them. */
const ownCode = (names: string[], words = 'Charge your ring wherever you are. '.repeat(12)) =>
  `<html><body class="nojs"><header class="top bar"><nav class="menu wide"><a class="link" href="/">Home</a></nav></header><main class="main">${names.map((n, i) => `<section class="${n}"><p class="text-${i % 3}">${i % 5 ? '' : words}</p></section>`).join('')}</main><footer class="foot"></footer><script>var a = '<div class="not-on-the-page">'</script></body></html>`;
const styles = (from: number, n: number) => Array.from({ length: n }, (_, i) => `part-${String.fromCharCode(97 + Math.floor((from + i) / 26))}${String.fromCharCode(97 + ((from + i) % 26))}`);

test('buildOf: the styles between header and footer, a product\'s own number left out; a shell a script fills in says nothing', () => {
  const build = buildOf(ownCode([...styles(0, 50), 'post-48213 featured']))!;
  assert.ok(build.includes('part-aa') && build.includes('post-#') && build.includes('featured'));
  for (const name of ['top', 'menu', 'link', 'foot', 'nojs', 'not-on-the-page']) assert.ok(!build.includes(name), `${name} is not part of it`);
  assert.deepEqual(buildOf(ownCode([...styles(0, 50), 'post-99 featured'].reverse()))!.filter((n) => !/^post/.test(n)), build.filter((n) => !/^post/.test(n)), 'the order says nothing');
  assert.equal(buildOf('<html><body class="app"><div id="root"></div></body></html>'), null);
  assert.equal(buildOf(ownCode(styles(0, 12))), null, 'too few names to tell pages apart');
  assert.equal(buildOf(ownCode(styles(0, 60), '')), null, 'grey boxes without a word: the page is not there yet');
});

test('two products built the same way count as one template where no template is named, also when taken as landing pages (ouraring.com, 15 Dec 2026)', async () => {
  const shop = 'https://ouraring.com/store';
  const pages: Record<string, string> = {
    [`${shop}/accessories/oura-ring-4-charging-case`]: ownCode(styles(0, 60)),
    [`${shop}/accessories/oura-ring-5-charging-case`]: ownCode([...styles(0, 58), 'badge-new']),
    [`${shop}/rings/oura-ring-4`]: ownCode(styles(200, 90)),
    [`${shop}/accessories/oura-ring-4-charger`]: ownCode(styles(30, 60)),
  };
  const asked: string[] = [];
  const check = async (url: string): Promise<PageCheck> => {
    asked.push(new URL(url).pathname.split('/').pop()!);
    const r = readPage(pages[url], new URL(url));
    return { state: 'ok', ...r, build: r.template ? null : buildOf(pages[url]) };
  };
  const links: PlacedLink[] = Object.keys(pages).map((url) => ({ url, place: 'menu' }));
  const pick = (known: string[]) => pickChecked(rankNew(links, { hosts: ['ouraring.com'], known }), { explore: 'whole', check, known });
  const last = (urls: string[]) => urls.map((u) => new URL(u).pathname.split('/').pop());
  const got = await pick([]);
  assert.deepEqual(last(got.urls), ['oura-ring-4-charging-case', 'oura-ring-4', 'oura-ring-4-charger'], 'one charging case, the ring and the charger');
  assert.equal(got.sameTemplate, 1);
  assert.equal(asked.length, 4);

  // The store has one charging case already: it is read again beside the first new accessory, and the other is left out.
  asked.length = 0;
  const later = await pick(['https://ouraring.com/', `${shop}/accessories/oura-ring-5-charging-case`]);
  assert.deepEqual(last(later.urls), ['oura-ring-4', 'oura-ring-4-charger']);
  assert.equal(later.sameTemplate, 1);
  assert.deepEqual(asked, ['oura-ring-4-charging-case', 'oura-ring-5-charging-case', 'oura-ring-4', 'oura-ring-4-charger'], 'and only that one, once');
});

test('the store\'s own pages read again to compare are few, and count as checks', async () => {
  const known = ['a', 'b', 'c', 'd', 'e'].flatMap((f) => Array.from({ length: 5 }, (_, i) => `https://shop.test/${f}/known-${i}`));
  const links = ['a', 'b', 'c', 'd', 'e'].map((f) => ({ url: `https://shop.test/${f}/new`, place: 'menu' as const }));
  let n = 0;
  const { asked, check } = answers({});
  const got = await pickChecked(rankNew(links, { hosts: ['shop.test'], known }), {
    explore: 'whole', known, check: async (url) => ({ ...(await check(url)), build: styles(100 * n++, 50) }),
  });
  const mine = asked.filter((u) => /known/.test(u));
  assert.equal(mine.length, EXPLORE_CHECKS.ownMax);
  assert.ok(mine.filter((u) => u.includes('/a/')).length === EXPLORE_CHECKS.ownBeside);
  assert.equal(got.checks, asked.length);
});

test('a store whose pages name their template is never read again to compare', async () => {
  const { asked, check } = answers({ 'https://cocolab.com/products/new': ok('product', 'shopify:1') });
  await pickChecked(rankNew(['https://cocolab.com/products/new'], { hosts: ['cocolab.com'], known: ['https://cocolab.com/products/old'] }), { explore: 'more', known: ['https://cocolab.com/products/old'], check });
  assert.deepEqual(asked, ['https://cocolab.com/products/new']);
});

test('landing pages are never compared by template; a "Landing pages" retake never takes a grid or a product', async () => {
  const links: PlacedLink[] = [
    { url: 'https://www.nike.com/ie/w/best-76m50', place: 'body' },
    { url: 'https://www.nike.com/ie/jordan', place: 'menu' },
    { url: 'https://www.nike.com/ie/pages/air-max-day', place: 'body' },
    { url: 'https://www.nike.com/ie/pages/membership-week', place: 'body' },
  ];
  const { check } = answers({
    'https://www.nike.com/ie/w/best-76m50': ok('collection'),
    'https://www.nike.com/ie/jordan': ok('page', 'body:template-page'),
    'https://www.nike.com/ie/pages/air-max-day': ok('page', 'body:template-page'),
    'https://www.nike.com/ie/pages/membership-week': ok('product'),
  });
  const got = await pickChecked(rankNew(links, { hosts: ['nike.com'], known: [] }), { explore: 'landing', check });
  assert.deepEqual(got.urls.map((u) => new URL(u).pathname), ['/ie/pages/air-max-day', '/ie/jordan']);
});

test('a guess moves to the slot its check says; a sure address outweighs a weak guess from the HTML', async () => {
  const links: PlacedLink[] = [
    { url: 'https://ouraring.com/why-oura', place: 'menu' },
    { url: 'https://ouraring.com/collections/rings', place: 'menu' },
    { url: 'https://ouraring.com/shop-rings', place: 'body' },
  ];
  const { check } = answers({
    'https://ouraring.com/why-oura': ok('page', null, false),
    'https://ouraring.com/collections/rings': ok('page', null, false),
    'https://ouraring.com/shop-rings': ok('collection', null, true),
  });
  const got = await pickChecked(rankNew(links, { hosts: ['ouraring.com'], known: [] }), { explore: 'whole', check });
  assert.deepEqual(got.urls.map((u) => new URL(u).pathname), ['/collections/rings', '/shop-rings', '/why-oura']);
  assert.equal(got.moved, 1, '/shop-rings was put forward as a landing page and is a grid');
});

test('a page that is gone is left out; a store that refuses plain requests is then taken by address, with no more requests', async () => {
  const links = ['https://store.com/collections/a', 'https://store.com/collections/b', 'https://store.com/collections/c', 'https://store.com/collections/d', 'https://store.com/collections/e'];
  const gone = answers({ 'https://store.com/collections/a': { state: 'gone', kind: null, strong: false, template: null, reason: 'http-404' } });
  const one = await pickChecked(rankNew(links, { hosts: ['store.com'], known: [] }), { explore: 'more', check: gone.check });
  assert.deepEqual(one.urls, links.slice(1, 4));
  assert.equal(one.gone, 1);
  const refused = answers(Object.fromEntries(links.map((u) => [u, { state: 'unchecked', kind: null, strong: false, template: null, reason: 'http-403' } as PageCheck])));
  const two = await pickChecked(rankNew(links, { hosts: ['store.com'], known: [] }), { explore: 'more', check: refused.check });
  assert.deepEqual(two.urls, links.slice(0, 3));
  assert.equal(refused.asked.length, EXPLORE_CHECKS.refusedInARow);
  assert.ok(!two.blind || two.checks === EXPLORE_CHECKS.refusedInARow);
});

test('no more than the most checks a retake may make', async () => {
  const links = Array.from({ length: 40 }, (_, i) => `https://store.com/collections/c${i}`);
  const same = answers(Object.fromEntries(links.map((u) => [u, ok('collection', 'shopify:1')])));
  const got = await pickChecked(rankNew(links, { hosts: ['store.com'], known: [] }), { explore: 'more', check: same.check });
  assert.equal(same.asked.length, EXPLORE_CHECKS.max);
  assert.deepEqual(got.urls, [links[0]]);
});

// ---- A candidate's request, and the sitemap --------------------------------------------------------------------

type Reply = { status?: number; type?: string; url?: string; body?: string };
const fakePolite = (replies: Record<string, Reply>, sitemaps: string[] = []) => {
  const asked: string[] = [];
  const polite = {
    sitemaps: async () => sitemaps,
    fetch: async (url: string) => {
      asked.push(url);
      const r = replies[url] ?? { status: 404 };
      const status = r.status ?? 200;
      return { status, ok: status >= 200 && status < 300, url: r.url ?? url, headers: new Headers({ 'content-type': r.type ?? 'text/html' }), body: null, text: async () => r.body ?? '' } as unknown as Response;
    },
  } as unknown as Politeness;
  return { polite, asked };
};

test('checkPage: 404 and a page that sends visitors home are gone; a refused request is unchecked; a page is read', async () => {
  const { polite } = fakePolite({
    'https://store.com/pages/old-sale': { url: 'https://store.com/' },
    'https://store.com/pages/walled': { status: 403 },
    'https://store.com/pages/summer': { body: shopifyPage('page', '7') },
    'https://store.com/pages/files': { type: 'application/pdf' },
  });
  assert.equal((await checkPage(polite, 'https://store.com/pages/missing', 'shopify')).state, 'gone');
  assert.deepEqual(await checkPage(polite, 'https://store.com/pages/old-sale', 'shopify'), { state: 'gone', kind: null, strong: false, template: null, reason: 'sends visitors to /' });
  assert.equal((await checkPage(polite, 'https://store.com/pages/walled', 'shopify')).state, 'unchecked');
  assert.equal((await checkPage(polite, 'https://store.com/pages/files', 'shopify')).state, 'gone');
  assert.deepEqual(await checkPage(polite, 'https://store.com/pages/summer', 'shopify'), { state: 'ok', kind: 'page', strong: true, template: 'shopify:7', build: null });
});

test('sitemapEntries: the most recently changed first; sitemapFiles: an index\'s files', () => {
  const xml = `<urlset>
    <url><loc>https://store.com/pages/about</loc><lastmod>2024-01-01T00:00:00Z</lastmod></url>
    <url><loc>https://store.com/pages/no-date</loc></url>
    <url><loc>https://store.com/pages/black-friday?a=1&amp;b=2&amp;c=&amp;lt;</loc><lastmod>2026-11-20</lastmod></url>
  </urlset>`;
  assert.deepEqual(sitemapEntries(xml), ['https://store.com/pages/black-friday?a=1&b=2&c=&lt;', 'https://store.com/pages/about', 'https://store.com/pages/no-date'], 'unescaped once');
  assert.deepEqual(sitemapFiles('<sitemapindex><sitemap><loc><![CDATA[https://store.com/sitemap_pages_1.xml]]></loc></sitemap></sitemapindex>'), ['https://store.com/sitemap_pages_1.xml']);
});

test('readSitemaps: Shopify\'s index, then its file of pages only; at most three files; never another host', async () => {
  const index = `<sitemapindex>
    <sitemap><loc>https://store.com/sitemap_products_1.xml?from=1&amp;to=9</loc></sitemap>
    <sitemap><loc>https://store.com/sitemap_pages_1.xml?from=1&amp;to=9</loc></sitemap>
    <sitemap><loc>https://store.com/sitemap_collections_1.xml?from=1&amp;to=9</loc></sitemap>
    <sitemap><loc>https://store.com/sitemap_blogs_1.xml</loc></sitemap>
  </sitemapindex>`;
  const pages = `<urlset><url><loc>https://store.com/pages/quiz</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://elsewhere.com/pages/x</loc></url></urlset>`;
  const { polite, asked } = fakePolite({
    'https://store.com/sitemap.xml': { type: 'application/xml', body: index },
    'https://store.com/sitemap_pages_1.xml?from=1&to=9': { type: 'application/xml', body: pages },
  }, ['https://store.com/sitemap.xml']);
  const got = await readSitemaps(polite, 'https://store.com', { pages: true, collections: false }, 'shopify', ['store.com']);
  assert.deepEqual(got, [{ url: 'https://store.com/pages/quiz', place: 'sitemap', kind: 'page' }]);
  assert.deepEqual(asked, ['https://store.com/sitemap.xml', 'https://store.com/sitemap_pages_1.xml?from=1&to=9']);
  const flat = fakePolite({ 'https://shop.com/sitemap.xml': { type: 'application/xml', body: '<urlset><url><loc>https://shop.com/pages/a</loc></url><url><loc>https://shop.com/p/123</loc></url><url><loc>https://shop.com/category/shoes</loc></url></urlset>' } });
  assert.deepEqual((await readSitemaps(flat.polite, 'https://shop.com', { pages: true, collections: true }, 'other', ['shop.com'])).map((l) => l.url), ['https://shop.com/pages/a', 'https://shop.com/category/shoes'], 'one file: only what the addresses say');
  const none = fakePolite({});
  assert.deepEqual(await readSitemaps(none.polite, 'https://x.com', { pages: true, collections: false }, 'other', ['x.com']), []);
});

// ---- What a script-built store hides (ouraring.com, 15 Dec 2026) --------------------------------------------------

test('readSitemaps: an index whose files say nothing is read all the same, each address for what it is', async () => {
  const set = (...paths: string[]) => `<urlset>${paths.map((p) => `<url><loc>https://ring.com${p}</loc></url>`).join('')}</urlset>`;
  const { polite, asked } = fakePolite({
    'https://ring.com/sitemap.xml': { body: '<sitemapindex><sitemap><loc>https://ring.com/sitemap-0.xml</loc></sitemap><sitemap><loc>https://ring.com/growth/sitemap.xml</loc></sitemap><sitemap><loc>https://ring.com/blog/sitemap.xml</loc></sitemap><sitemap><loc>https://ring.com/all.xml.gz</loc></sitemap></sitemapindex>' },
    'https://ring.com/sitemap-0.xml': { body: set('/') },
    'https://ring.com/growth/sitemap.xml': { body: set('/membership', '/heart-health', '/products/ring', '/collections/rings', '/blog/sleep', '/pages/gift') },
  }, ['https://ring.com/sitemap.xml', 'https://ring.com/growth/sitemap.xml']);
  const paths = (l: PlacedLink[]) => l.map((x) => new URL(x.url).pathname);
  const all = await readSitemaps(polite, 'https://ring.com', { pages: true, collections: true, products: true }, 'other', ['ring.com']);
  assert.deepEqual(paths(all), ['/membership', '/heart-health', '/products/ring', '/collections/rings', '/pages/gift']);
  assert.ok(all.every((l) => l.kind === undefined), 'guesses: the file did not say what they are');
  assert.deepEqual(asked.map((u) => new URL(u).pathname), ['/sitemap.xml', '/growth/sitemap.xml', '/sitemap-0.xml'], 'three requests, each file once, never the blog\'s or a packed one');
  assert.deepEqual(paths(await readSitemaps(polite, 'https://ring.com', { pages: true, collections: false }, 'other', ['ring.com'])), ['/membership', '/heart-health', '/pages/gift'], 'only what was asked for');
});

test('what a sitemap lists comes after the store\'s own links; a colour of a page after the pages; only its languages', () => {
  const links: PlacedLink[] = [
    ...['/store/rings/ring-4/silver', '/store/rings/ring-4', '/sleep', '/fr/sleep-fr', '/lp/summer'].map((p): PlacedLink => ({ url: `https://ring.com${p}`, place: 'sitemap' })),
    { url: 'https://ring.com/membership', place: 'menu' },
    { url: 'https://ring.com/gift-guide', place: 'body' },
  ];
  const r = rankNew(links, { hosts: ['ring.com'], known: ['https://ring.com/'] });
  assert.deepEqual(r.landing.map((c) => new URL(c.url).pathname), ['/gift-guide', '/membership', '/store/rings/ring-4', '/sleep', '/lp/summer', '/store/rings/ring-4/silver']);
});

test('membership is a page; tax, compliance and licence texts and the error page are not; and what was left out is counted', () => {
  const tally = { pages: 0, known: 0, skipped: 0 };
  const links = ['/membership', '/uk-tax-strategy', '/fcc-compliance-statements/oa11', '/psti-soc', '/social-use-agreement', '/guidelines-for-commercial-use', '/404', '/about-us', '/about-us/', '/pages/tax-free-weekend'].map((p) => `https://ring.com${p}`);
  const r = rankNew(links, { hosts: ['ring.com'], known: ['https://ring.com/', 'https://ring.com/about-us'], tally });
  assert.deepEqual(r.landing.map((c) => new URL(c.url).pathname), ['/pages/tax-free-weekend', '/membership']);
  assert.deepEqual(tally, { pages: 9, known: 1, skipped: 6 });
});
