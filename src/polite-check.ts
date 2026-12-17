// Checks for the polite-crawler rules (SEC-6). Run: npm run polite-check
//   1. robots.txt parsing on a fixed sample (no network)
//   2. the block list, including subdomains
//   3. a live check against myzoobox.com's real robots.txt, treated as a
//      third-party site for the test (own-sites bypass disabled)
//   5. the A/B tests pass: no request it makes is one these rules would refuse
import { BOT_NAME, BOT_TOKEN, Politeness, botUserAgent, DESKTOP_BASE_UA, robotsParser, type Lane, type Verdict } from './polite.js';
import { observeStore } from './ab-observe.js';
import { AB_PRODUCT_LIMITS } from './ab-products.js';

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (!ok) failures++;
}

// 1. Parsing
const sample = `User-agent: *
Disallow: /cart
Disallow: /checkout
Disallow: /account
Disallow: /collections/*sort_by*
Crawl-delay: 2

User-agent: SectionaryBot
Disallow: /private/
`;
const r = robotsParser('https://example-store.com/robots.txt', sample);
check('sample: /products/x allowed for our bot', r.isAllowed('https://example-store.com/products/x', BOT_NAME) === true);
check('sample: /private/ disallowed for our bot (specific group wins)', r.isAllowed('https://example-store.com/private/a', BOT_NAME) === false);
check('sample: /cart disallowed for everyone else', r.isAllowed('https://example-store.com/cart', 'Mozilla/5.0') === false);
check('sample: wildcard rule /collections/*sort_by*', r.isAllowed('https://example-store.com/collections/all?sort_by=price', '*') === false);
check('UA token carries the bot name', botUserAgent(DESKTOP_BASE_UA).endsWith(BOT_TOKEN) && BOT_TOKEN.startsWith('SectionaryBot/'));

// 2. Block list
const p = new Politeness({ blocklist: ['blocked-shop.example'], ownSites: ['myzoobox.com'] });
check('blocklist: exact host', p.isBlocked('blocked-shop.example'));
check('blocklist: subdomain', p.isBlocked('shop.blocked-shop.example'));
check('blocklist: www stripped', p.isBlocked('www.blocked-shop.example'));
check('blocklist: other host not blocked', !p.isBlocked('open-shop.example'));
check('own site: recognised', p.isOwn('www.myzoobox.com'));
check('blocklist beats own-site', (await new Politeness({ blocklist: ['myzoobox.com'], ownSites: ['myzoobox.com'] }).allowed('https://myzoobox.com/')).ok === false);

// 3. Live robots.txt on a real Shopify store, treated as third-party
const live = new Politeness();
const results: Record<string, string> = {};
for (const u of ['https://myzoobox.com/', 'https://myzoobox.com/collections/edventures', 'https://myzoobox.com/products/zoo-club', 'https://myzoobox.com/cart', 'https://myzoobox.com/checkout', 'https://myzoobox.com/account']) {
  const v = await live.allowed(u);
  results[new URL(u).pathname] = v.ok ? 'allowed' : v.reason;
}
console.log('live myzoobox.com verdicts:', JSON.stringify(results));
check('live: home allowed', results['/'] === 'allowed');
check('live: product allowed', results['/products/zoo-club'] === 'allowed');
check('live: /checkout disallowed by the store robots.txt', results['/checkout'] === 'robots');
check('live: /account disallowed by the store robots.txt', results['/account'] === 'robots');
console.log(`      (/cart is ${results['/cart']} on this store; Shopify lets merchants edit robots.txt, so it varies)`);

// 4. Pacing: two waits on one host must be at least ~1 s apart
const t0 = Date.now();
await live.wait('pace-test.example');
await live.wait('pace-test.example');
await live.wait('pace-test.example');
const elapsed = Date.now() - t0;
check('pacing: 3 slots on one host take >= 2 s', elapsed >= 1900, `${elapsed} ms`);

// 5. The A/B tests pass (A/B test tracking brief): it asks for nothing but through
// Politeness.fetch, at most twice per store, and a refusal is recorded, not worked around.
class Watched extends Politeness {
  asked: string[] = [];
  override async fetch(url: string, init: RequestInit = {}, lane: Lane = 'other'): Promise<Response> {
    this.asked.push(url);
    return super.fetch(url, init, lane);
  }
}
const blockedPass = new Watched({ blocklist: ['blocked-shop.example'] });
check('tests pass: a blocked store is not asked anything and leaves no record',
  (await observeStore(blockedPass, { host: 'www.shop.blocked-shop.example' })) === null && blockedPass.asked.length === 0);
class SaysNo extends Watched {
  override async allowed(): Promise<Verdict> {
    return { ok: false, reason: 'robots' };
  }
}
const noPass = new SaysNo();
const refusedObs = await observeStore(noPass, { host: 'robots-says-no.example' });
// Politeness.fetch refuses before any network request; the pass records that and asks nothing more.
check('tests pass: a robots.txt refusal is recorded as refused, and the pass stops there', refusedObs?.status === 'refused' && refusedObs.reason === 'robots' && noPass.asked.length === 1);
// Live, on our own store treated as a third party (myzoobox.com loads Intelligems).
const livePass = new Watched();
const zoo = await observeStore(livePass, { host: 'myzoobox.com', platform: 'shopify' });
const verdicts = await Promise.all(livePass.asked.map((u) => livePass.allowed(u)));
console.log(`live tests pass on myzoobox.com: ${zoo?.status}${zoo?.reason ? ` (${zoo.reason})` : ''}, asked ${livePass.asked.join(' then ')}`);
// Plus, only when a test runs on chosen products, up to two pages of the store's product list (src/ab-products.ts).
const lists = livePass.asked.filter((u) => /\/products\.json\?/.test(u)).length;
check('tests pass: at most two requests for one store, and its product list only as far as the limit', livePass.asked.length - lists >= 1 && livePass.asked.length - lists <= 2 && lists <= AB_PRODUCT_LIMITS.lists, `${livePass.asked.length - lists} + ${lists}`);
check('tests pass: every request it made is one the rules allow', verdicts.every((v) => v.ok));
check('tests pass: the record keeps no storefront token', !/storefrontToken/i.test(JSON.stringify(zoo)));

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll polite-crawler checks passed.');
process.exit(failures ? 1 : 0);
