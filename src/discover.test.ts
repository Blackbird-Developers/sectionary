// npm test: which new pages a site retake that looks for more pages captures (chooseNew), and that a retake plan
// keeps what to look for (checkPlan).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseNew, EXPLORE_LIMITS } from './discover.js';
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
      { host: 'nike.com', url: 'https://www.nike.com/', pageType: 'home', attempt: 1, recipe: {}, retakes: ['a'], explore: 'whole', known: ['https://www.nike.com/', 7] },
      { host: 'b.com', url: 'https://b.com/', pageType: 'home', attempt: 1, recipe: {}, retakes: ['b'], explore: 'everything' },
    ],
  });
  assert.equal(plan.pages[0].explore, 'whole');
  assert.deepEqual(plan.pages[0].known, ['https://www.nike.com/']);
  assert.equal(plan.pages[1].explore, undefined);
  assert.equal(plan.pages[1].known, undefined);
});
