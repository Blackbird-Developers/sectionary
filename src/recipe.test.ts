// npm test: what the crawler makes of the files the platform hands it (src/recipe.ts): a retake plan and the
// stores' recipes, checked field by field, and what a recipe adds to a capture's time limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkBook, checkPlan, checkRecipe, hideRules, IMAGE_WAIT_TOTAL_MS, recipeExtraMs, recipeFor, recipeWords, SLOW_SCROLL_MS } from './recipe.js';

test('a recipe keeps what the contract has, within its limits, and nothing else', () => {
  assert.deepEqual(checkRecipe({
    settleMs: 90_000, scroll: 'slow', imageWaitMs: 2500.4, recheckOverlays: true, hide: [' .promo ', '.promo', 'a{} body{display:none}', '#chat /* x */', 'div > .modal'],
    hideAt: [{ viewport: 'mobile', x: 1.4, y: 812.6 }, { viewport: 'tablet', x: 0.5, y: 10 }, { x: 0.5 }], cut: 'semantic', minHeight: 5000, extra: 'ignored',
  }), {
    settleMs: 20_000, scroll: 'slow', imageWaitMs: 2500, recheckOverlays: true, hide: ['.promo', 'div > .modal'],
    hideAt: [{ viewport: 'mobile', x: 1, y: 813 }], cut: 'semantic', minHeight: 400,
  });
  for (const nothing of [null, 'slow', [], { scroll: 'fast', cut: 'grid', settleMs: -1, recheckOverlays: 'yes' }]) assert.deepEqual(checkRecipe(nothing), {});
});

test('a plan keeps its pages with a store and a web address, once each, and says what it left out', () => {
  const plan = checkPlan({
    version: 1, madeAt: '2026-12-02T10:00:00.000Z',
    pages: [
      { host: 'WWW.Brand.com', url: 'https://us.brand.com/products/mug', pageType: 'product', platform: 'shopify', attempt: 2, why: 'Blank, try 2', recipe: { scroll: 'slow' }, retakes: ['r1', 7] },
      { host: 'brand.com', url: 'https://us.brand.com/products/mug', recipe: {} },
      { host: 'brand.com', url: 'ftp://brand.com/x' },
      { url: 'https://nobody.test/' },
    ],
  });
  assert.equal(plan.madeAt, '2026-12-02T10:00:00.000Z');
  assert.deepEqual(plan.pages, [{ host: 'brand.com', url: 'https://us.brand.com/products/mug', pageType: 'product', platform: 'shopify', attempt: 2, why: 'Blank, try 2', recipe: { scroll: 'slow' }, retakes: ['r1'] }]);
  assert.deepEqual(plan.dropped, ['ftp://brand.com/x: no store or no web address', 'https://nobody.test/: no store or no web address']);
  assert.throws(() => checkPlan({ pages: [] }), /not a retake plan/);
});

test("a store's recipe is the one for every page with its page type's on top, and never a place on one page", () => {
  const book = checkBook({
    version: 1, madeAt: '2026-12-02T10:00:00.000Z',
    recipes: [
      { host: 'brand.com', pageType: null, recipe: { settleMs: 4000, hide: ['#chat'], hideAt: [{ viewport: 'desktop', x: 0.5, y: 900 }] } },
      { host: 'brand.com', pageType: 'product', recipe: { settleMs: 2000, scroll: 'slow', hide: ['.size-popup'], cut: 'flow' } },
      { host: 'empty.test', pageType: null, recipe: { nonsense: true } },
    ],
  });
  assert.deepEqual([...book.keys()], ['brand.com']);
  assert.deepEqual(recipeFor(book, 'www.brand.com', 'product'), { settleMs: 4000, hide: ['#chat', '.size-popup'], scroll: 'slow', cut: 'flow' });
  assert.deepEqual(recipeFor(book, 'brand.com', 'home'), { settleMs: 4000, hide: ['#chat'] });
  assert.equal(recipeFor(book, 'other.test', 'home'), undefined);
  assert.equal(recipeFor(null, 'brand.com', 'home'), undefined);
});

test('hidden elements get one style rule each, so a selector the browser does not know drops only itself', () => {
  assert.equal(hideRules(['.promo', '#chat']), '.promo { display: none !important; visibility: hidden !important; }\n#chat { display: none !important; visibility: hidden !important; }');
});

test("a recipe adds its waits to a viewport's time limit, and nothing without one", () => {
  assert.equal(recipeExtraMs(undefined), 0);
  assert.equal(recipeExtraMs({}), 0);
  assert.equal(recipeExtraMs({ settleMs: 4000, scroll: 'slow', imageWaitMs: 10_000, recheckOverlays: true, hideAt: [{ viewport: 'desktop', x: 0.5, y: 1 }] }), 6000 + SLOW_SCROLL_MS + IMAGE_WAIT_TOTAL_MS + 30_000 + 5000);
  assert.equal(recipeWords({ settleMs: 4000, scroll: 'slow', cut: 'semantic' }), 'settle 4000ms, slow scroll, cut semantic');
  assert.equal(recipeWords(undefined), 'no recipe');
});
