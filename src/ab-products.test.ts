// The pages of the products a test runs on (src/ab-products.ts): read from Intelligems' product targeting, found in
// the store's product list. No network: the list is a fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AbExperiment, AbReading } from '../web/src/contracts/ab-tests.js';
import { chosenProductIds } from './ab-intelligems.js';
import { AB_PRODUCT_LIMITS, chosenProductPages, handlesIn, testsOnChosenProducts, withProductPages } from './ab-products.js';
import type { Politeness } from './polite.js';

const EXP = '995347a8-cb88-4613-b4aa-9919c1c92d01';
// Cocofloss's product targeting, 13 Dec 2026 (eleven ids; three kept here).
const targeting = (value: string, filter = 'includes', experienceId = EXP) => ({
  id: 't1', target: 'productPage', experienceId,
  expression: [{ query: { key: 'productId', type: 'productId', value, filter } }],
});

const experiment = (over: Partial<AbExperiment> = {}): AbExperiment => ({
  id: EXP, name: null, type: 'theme', toolType: 'content/template', preview: false,
  pages: [{ on: 'product', match: 'equals', value: 'chosen products' }],
  audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
  variations: [
    { id: 'c', name: 'Control Group', control: true, share: 50, changes: [{ kind: 'template', template: 'product', view: null }] },
    { id: 'n', name: 'New Group 1', control: false, share: 50, changes: [{ kind: 'template', template: 'product', view: 'floss-refresh' }] },
  ],
  ...over,
});
const reading = (experiments: AbExperiment[], productTargeting: unknown[] = [targeting('4642248360030,4654339391582, 4654379106398')]): AbReading => ({
  tool: 'intelligems', build: null, scriptUrl: 'https://cdn.intelligems.io/x.js', configHash: 'h',
  config: { experienceProductTargeting: productTargeting }, experiments, traces: [],
});

test("a test's chosen products: Shopify's product ids, only when the tool lists the products it is on", () => {
  assert.deepEqual(chosenProductIds({ experienceProductTargeting: [targeting('4642248360030,4654339391582, 4654339391582,x')] }, EXP), ['4642248360030', '4654339391582']);
  assert.equal(chosenProductIds({ experienceProductTargeting: [targeting('4642248360030', 'excludes')] }, EXP), null, 'a test that leaves products out');
  assert.equal(chosenProductIds({ experienceProductTargeting: [targeting('4642248360030', 'includes', 'other')] }, EXP), null, "another test's");
  assert.equal(chosenProductIds({ experienceProductTargeting: [targeting('')] }, EXP), null, 'no id');
  assert.equal(chosenProductIds({}, EXP), null);
});

test('only tests that could be pictured: no prices, shipping or offers, none in preview, none without chosen products', () => {
  assert.equal(testsOnChosenProducts(reading([experiment()])).length, 1);
  assert.equal(testsOnChosenProducts(reading([experiment({ type: 'price' })])).length, 0);
  assert.equal(testsOnChosenProducts(reading([experiment({ preview: true })])).length, 0);
  assert.equal(testsOnChosenProducts(reading([experiment({ variations: [{ id: 'c', name: 'C', control: true, share: 50, changes: [] }, { id: 'n', name: 'N', control: false, share: 50, changes: [{ kind: 'offer' }] }] })])).length, 0);
  assert.equal(testsOnChosenProducts(reading([experiment({ pages: [{ on: 'path', match: 'equals', value: '/' }] })])).length, 0);
});

test('the chosen-products rule becomes a rule on each found product page, in the order the tool lists them', () => {
  const handles = new Map([['4654339391582', 'cherry-dental-floss'], ['4642248360030', 'mint-floss']]);
  const out = withProductPages(reading([experiment({ pages: [{ on: 'product', match: 'equals', value: 'chosen products' }, { on: 'query', match: 'equals', value: 'utm=x' }] })]), handles);
  assert.deepEqual(out.experiments[0].pages, [
    { on: 'query', match: 'equals', value: 'utm=x' },
    { on: 'path', match: 'equals', value: '/products/mint-floss' },
    { on: 'path', match: 'equals', value: '/products/cherry-dental-floss' },
  ]);
  // None found: the rule stays.
  const none = withProductPages(reading([experiment()]), new Map());
  assert.deepEqual(none.experiments[0].pages, [{ on: 'product', match: 'equals', value: 'chosen products' }]);
  // At most AB_PRODUCT_LIMITS.rules pages.
  const many = Array.from({ length: 40 }, (_, k) => String(1000 + k));
  const big = withProductPages(reading([experiment()], [targeting(many.join(','))]), new Map(many.map((id) => [id, `p-${id}`])));
  assert.equal(big.experiments[0].pages.length, AB_PRODUCT_LIMITS.rules);
});

test('ids and handles from the product list; nothing from anything else', () => {
  assert.deepEqual(handlesIn({ products: [{ id: 4654339391582, handle: 'cherry-dental-floss' }, { id: 'x', handle: 'a' }, { id: 1, handle: 'a/b' }, { handle: 'c' }] }), [{ id: '4654339391582', handle: 'cherry-dental-floss' }]);
  for (const junk of [null, {}, { products: 'no' }, []]) assert.deepEqual(handlesIn(junk), []);
});

/** A fake of the polite fetcher: each address asked, and the product list it answers with. */
function fakePolite(pages: unknown[][], refuse = false) {
  const asked: string[] = [];
  const polite = {
    async fetch(url: string) {
      asked.push(url);
      if (refuse) throw new Error('robots');
      const n = Number(new URL(url).searchParams.get('page'));
      return new Response(JSON.stringify({ products: pages[n - 1] ?? [] }), { headers: { 'content-type': 'application/json; charset=utf-8' } });
    },
  } as unknown as Politeness;
  return { polite, asked };
}

test("the store's product list is read only for such a test, page by page, until every product is found", async () => {
  const full = Array.from({ length: AB_PRODUCT_LIMITS.perList }, (_, k) => ({ id: 9000 + k, handle: `filler-${k}` }));
  // Found on the second page: two requests.
  const two = fakePolite([full, [{ id: 4654339391582, handle: 'cherry-dental-floss' }]]);
  const r = await chosenProductPages(two.polite, 'https://cocolab.com', reading([experiment()]), 'shopify');
  assert.deepEqual(two.asked, ['https://cocolab.com/products.json?limit=250&page=1', 'https://cocolab.com/products.json?limit=250&page=2']);
  assert.deepEqual(r.experiments[0].pages, [{ on: 'path', match: 'equals', value: '/products/cherry-dental-floss' }]);
  // Every product on the first page: one request.
  const one = fakePolite([[{ id: 4642248360030, handle: 'a' }, { id: 4654339391582, handle: 'b' }, { id: 4654379106398, handle: 'c' }, ...full.slice(3)]]);
  await chosenProductPages(one.polite, 'https://cocolab.com', reading([experiment()]), 'shopify');
  assert.equal(one.asked.length, 1);
  // Never more than the limit.
  const long = fakePolite([full, full, full, full]);
  await chosenProductPages(long.polite, 'https://cocolab.com', reading([experiment()]), 'shopify');
  assert.equal(long.asked.length, AB_PRODUCT_LIMITS.lists);
  // No test on chosen products: nothing asked.
  const quiet = fakePolite([full]);
  const plain = reading([experiment({ pages: [] })]);
  assert.equal(await chosenProductPages(quiet.polite, 'https://cocolab.com', plain, 'shopify'), plain);
  assert.equal(quiet.asked.length, 0);
  // Refused or failed: the rules stay as they were.
  const no = fakePolite([], true);
  const kept = await chosenProductPages(no.polite, 'https://cocolab.com', reading([experiment()]), 'shopify');
  assert.deepEqual(kept.experiments[0].pages, [{ on: 'product', match: 'equals', value: 'chosen products' }]);
});
