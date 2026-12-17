// Which tests the capture pictures version by version (src/ab-versions.ts), and how it tells the version the
// page showed. No browser: the step itself is checked on local pages by npm run ab-versions-check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AbExperiment, AbReading } from '../web/src/contracts/ab-tests.js';
import { readTests, runsHere, testClasses, testKey, versionOnPage, versionPlans, type VersionPlan } from './ab-versions.js';

const fixture = (host: string, file: string) => readFileSync(new URL(`../fixtures/ab-tests/${host}/${file}`, import.meta.url), 'utf8');
const SISTERLY = 'https://cdn.intelligems.io/esm/35ea50811ed0/bundle.js';

const experiment = (over: Partial<AbExperiment> = {}): AbExperiment => ({
  id: 'e1', name: null, type: 'content', toolType: 'content/onsiteEdits', preview: false, pages: [],
  audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
  variations: [
    { id: 'a', name: 'Control', control: true, share: 50, changes: [] },
    { id: 'b', name: 'New headline', control: false, share: 50, changes: [{ kind: 'class', on: 'html', className: 'ig-b' }] },
  ],
  ...over,
});
const reading = (...experiments: AbExperiment[]): AbReading => ({ tool: 'intelligems', build: null, scriptUrl: SISTERLY, configHash: 'x', config: {}, experiments, traces: [] });

test("Sisterly's headline test: read from the script the page loaded, both versions told apart by one class on <html>", () => {
  const r = readTests([{ url: 'https://cdn.intelligems.io/esm/35ea50811ed0/chunk-1.js', body: 'export const x=1;' }, { url: SISTERLY, body: fixture('sisterlylab.com', 'bundle.js') }]);
  assert.ok(r);
  const { plans, notes } = versionPlans(r, 'desktop', 'https://sisterlylab.com/');
  assert.deepEqual(notes, []);
  assert.deepEqual(plans, [{
    experimentId: 'bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0',
    variations: [
      { id: '797bc4d4-9bab-43af-a725-32dc086427d5', name: 'Control: Supplement', control: true, classes: [] },
      { id: 'a81f4391-d2da-43f7-b613-20a1e210da67', name: 'Multivitamin', control: false, classes: [{ on: 'html', className: 'ig-h1-b' }] },
    ],
  }]);
  // The test runs on the home page only: not on a product page.
  assert.deepEqual(versionPlans(r, 'mobile', 'https://sisterlylab.com/products/daily-multi').plans, []);
  // No script, or one without a configuration: nothing to read.
  assert.equal(readTests([]), null);
  assert.equal(readTests([{ url: SISTERLY, body: 'console.log(1)' }]), null);
});

test('only live content tests whose versions are nothing but classes, on this page and this kind of device', () => {
  const url = 'https://shop.test/';
  const plans = (e: AbExperiment, vp: 'desktop' | 'mobile' = 'desktop') => versionPlans(reading(e), vp, url);
  assert.equal(plans(experiment()).plans.length, 1);
  // Never in preview, never a price, shipping or offer test, nor a redirect or theme test (not on this page).
  for (const over of [{ preview: true }, { type: 'price' as const }, { type: 'shipping' as const }, { type: 'offer' as const }, { type: 'theme' as const }, { type: 'redirect' as const }, { type: 'unknown' as const }]) {
    assert.deepEqual(plans(experiment(over)), { plans: [], notes: [] }, JSON.stringify(over));
  }
  // A test for phones is not pictured on the desktop, and the other way round.
  assert.equal(plans(experiment({ audience: { countries: [], excludedCountries: [], devices: ['mobile'], rules: [] } })).plans.length, 0);
  assert.equal(plans(experiment({ audience: { countries: [], excludedCountries: [], devices: ['mobile'], rules: [] } }), 'mobile').plans.length, 1);
  // Countries do not matter: the picture shows the version as the page holds it.
  assert.equal(plans(experiment({ audience: { countries: ['IE', 'GB'], excludedCountries: [], devices: [], rules: [] } })).plans.length, 1);
  // A version that runs its own code, restyles the page or edits it needs the tool: left alone, and said so.
  for (const change of [{ kind: 'script' as const }, { kind: 'style' as const }, { kind: 'text' as const, from: ['Old'], to: ['New'] }, { kind: 'image' as const, from: null, to: null }]) {
    const e = experiment();
    e.variations[1].changes.push(change);
    assert.deepEqual(plans(e), { plans: [], notes: ['a test that needs the tool to show its versions left alone'] }, change.kind);
  }
  // Two versions with the same classes, or no classes at all, cannot be told apart.
  const same = experiment();
  same.variations[0].changes = [{ kind: 'class', on: 'html', className: 'ig-b' }];
  assert.deepEqual(plans(same).notes, ['a test whose versions its classes cannot tell apart left alone']);
  const none = experiment();
  none.variations[1].changes = [];
  assert.deepEqual(plans(none).notes, ['a test whose versions its classes cannot tell apart left alone']);
  // One version, or more than four: left alone.
  assert.deepEqual(plans(experiment({ variations: [experiment().variations[0]] })).notes, ['a test with 1 version(s) left alone']);
  // At most two tests a page.
  const many = versionPlans(reading(experiment({ id: 'e1' }), experiment({ id: 'e2' }), experiment({ id: 'e3' })), 'desktop', url);
  assert.deepEqual(many.plans.map((p) => p.experimentId), ['e1', 'e2']);
  assert.deepEqual(many.notes, ['1 more test(s) left for another day']);
});

test('a version is pictured only on a page the test certainly runs on', () => {
  const rule = (on: 'path' | 'url' | 'query' | 'product' | 'other', match: string, value: string) => ({ on, match, value });
  assert.equal(runsHere([], 'https://shop.test/anything'), true);
  assert.equal(runsHere([rule('path', 'equals', '/')], 'https://shop.test/'), true);
  assert.equal(runsHere([rule('path', 'equals', '/')], 'https://shop.test/?utm_source=x'), true);
  assert.equal(runsHere([rule('path', 'equals', '/')], 'https://shop.test/pages/about'), false);
  assert.equal(runsHere([rule('path', 'starts-with', '/products/')], 'https://shop.test/products/sock'), true);
  assert.equal(runsHere([rule('url', 'equals', 'https://www.shop.test/collections/all/')], 'https://shop.test/collections/all'), true);
  // Any one rule; a "not" rule leaves its pages out.
  assert.equal(runsHere([rule('path', 'equals', '/a'), rule('path', 'equals', '/')], 'https://shop.test/'), true);
  assert.equal(runsHere([rule('path', 'not-contains', 'sale')], 'https://shop.test/collections/sale'), false);
  assert.equal(runsHere([rule('path', 'not-contains', 'sale')], 'https://shop.test/'), true);
  // Gruns' menu test, 16 Dec 2026: everywhere but under /a/ and on a few pages.
  const gruns = [rule('path', 'not-starts-with', '/a/'), rule('path', 'not-equals', '/pages/member-homepage'), rule('other', 'equals', '')];
  assert.equal(runsHere(gruns, 'https://gruns.test/'), true);
  assert.equal(runsHere(gruns, 'https://gruns.test/a/account/login'), false);
  assert.equal(runsHere(gruns, 'https://gruns.test/pages/member-homepage'), false);
  assert.equal(runsHere([rule('path', 'not-ends-with', '-bundle')], 'https://shop.test/products/tea-bundle'), false);
  assert.equal(runsHere([rule('path', 'not-ends-with', '-bundle')], 'https://shop.test/products/tea'), true);
  // What the address cannot tell is not certain: chosen products, links, patterns.
  assert.equal(runsHere([rule('product', 'equals', 'sock')], 'https://shop.test/products/sock'), false);
  assert.equal(runsHere([rule('query', 'contains', 'utm')], 'https://shop.test/?utm=1'), false);
  assert.equal(runsHere([rule('path', 'matches', '^/$')], 'https://shop.test/'), false);
});

test('the version the page showed, from the classes the tool left on <html> and <body>', () => {
  const plan: VersionPlan = {
    experimentId: 'e1',
    variations: [
      { id: 'a', name: 'Control', control: true, classes: [] },
      { id: 'b', name: 'B', control: false, classes: [{ on: 'html', className: 'ig-b' }] },
      { id: 'c', name: 'C', control: false, classes: [{ on: 'html', className: 'ig-b' }, { on: 'body', className: 'ig-c' }] },
    ],
  };
  const on = (html: string[], body: string[] = []) => versionOnPage(plan, { html: ['js', ...html], body: ['template-index', ...body] });
  assert.equal(on([]), 0);
  assert.equal(on(['ig-b']), 1);
  assert.equal(on(['ig-b'], ['ig-c']), 2);
  // A class of the test with no version it fully makes: cannot tell.
  assert.equal(on([], ['ig-c']), null);
  assert.deepEqual(testClasses(plan), [{ on: 'html', className: 'ig-b' }, { on: 'body', className: 'ig-c' }]);
  // No version without classes: none of them on the page cannot be told.
  const allClassed: VersionPlan = { experimentId: 'e2', variations: [plan.variations[1], { ...plan.variations[2], classes: [{ on: 'body', className: 'ig-c' }] }] };
  assert.equal(versionOnPage(allClassed, { html: [], body: [] }), null);
  // The file name carries a short key of the test, never its id.
  assert.match(testKey('bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0'), /^[0-9a-f]{8}$/);
  assert.equal(testKey('e1'), testKey('e1'));
});
