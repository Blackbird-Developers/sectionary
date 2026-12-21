// Tests that cannot show (src/ab-targets.ts): what each test aims at, as read from the tool's configuration, and what
// a capture makes of looking for it. The looking itself runs in a browser: npm run ab-pin-check checks it on the fake store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIM_SELECTORS_MAX, aimSelectors, bothWidths, daysBetween, goneAll, lookForTargets, targetsOf, type TargetSeen } from './ab-targets.js';

/** An Intelligems configuration with one test, its control and one version making these edits (and scripts). */
const reading = (edits: Record<string, unknown>[], more: { scripts?: Record<string, unknown>[]; redirects?: Record<string, unknown>[]; tool?: string } = {}) => ({
  tool: (more.tool ?? 'intelligems') as 'intelligems',
  config: {
    experiences: [{ id: 'e1' }],
    variations: [{ id: 'v-a', experienceId: 'e1', isControl: true }, { id: 'v-b', experienceId: 'e1', isControl: false }],
    onsiteEdits: edits.map((e, i) => ({ id: `ed${i}`, variationId: 'v-b', skip: false, ...e })),
    onsiteInjections: (more.scripts ?? []).map((s) => ({ variationId: 'v-b', ...s })),
    redirects: (more.redirects ?? []).map((r) => ({ variationId: 'v-b', ...r })),
  },
});

const ACT = '#ia-block-template--19339902287971__ia_main_product-AdzEvK01vaDNjcjUyM__ia_block_text_description > p';

test('a markup edit aims where its selectors point: actandacre\'s bullet points', () => {
  const t = targetsOf(reading([{ onsiteEditType: 'html', isHtml: false, querySelectors: [ACT], find: '', replace: '<p>Designed to detox</p><ul><li>+95% agree</li></ul>' }])).get('e1');
  assert.deepEqual(t?.parts, [{ selectors: [ACT], texts: [] }]);
  assert.match(t?.key ?? '', /^[0-9a-f]{8}$/);
});

test('a text edit aims at its text where its selectors point, its new text counting too (the capture may be dealt it)', () => {
  const t = targetsOf(reading([{ onsiteEditType: 'text', querySelectors: ['#promo'], find: '  Free shipping\nover $50 ', replace: 'Free returns' }])).get('e1');
  assert.deepEqual(t?.parts, [{ selectors: ['#promo'], texts: ['Free shipping over $50', 'Free returns'] }]);
  // No selector: the text, anywhere on the page.
  assert.deepEqual(targetsOf(reading([{ onsiteEditType: 'text', querySelectors: [], find: 'Free shipping', replace: 'Free returns' }])).get('e1')?.parts, [{ selectors: [], texts: ['Free shipping', 'Free returns'] }]);
  // A pattern, markup or an entity is not searched for as text: the selectors alone, and with none, nothing to tell.
  assert.deepEqual(targetsOf(reading([{ onsiteEditType: 'text', isRegex: true, querySelectors: ['#promo'], find: 'Free .* \\$50', replace: 'x' }])).get('e1')?.parts, [{ selectors: ['#promo'], texts: [] }]);
  assert.deepEqual(targetsOf(reading([{ onsiteEditType: 'text', querySelectors: ['#promo'], find: 'Tom &amp; Jo', replace: 'x' }])).get('e1')?.parts, [{ selectors: ['#promo'], texts: [] }]);
  assert.equal(targetsOf(reading([{ onsiteEditType: 'text', isRegex: true, querySelectors: [], find: 'Free .*', replace: 'x' }])).has('e1'), false);
});

test('a test that does anything that cannot be looked for is never called broken', () => {
  const edit = { onsiteEditType: 'text', querySelectors: ['#promo'], find: 'Free shipping', replace: 'Free returns' };
  assert.equal(targetsOf(reading([edit], { scripts: [{ customJs: 'document.body.classList.add("x")' }] })).has('e1'), false, 'a script');
  assert.equal(targetsOf(reading([edit], { redirects: [{ destinationUrl: '/b' }] })).has('e1'), false, 'a redirect');
  assert.equal(targetsOf(reading([edit, { onsiteEditType: 'hide', querySelectors: ['#banner'] }])).has('e1'), false, 'a hide: the part may be gone because it hid it');
  assert.equal(targetsOf(reading([edit, { remove: true, querySelectors: ['#banner'] }])).has('e1'), false, 'a removal');
  assert.equal(targetsOf(reading([edit, { isImage: true, imageSearchUrl: 'https://cdn/x.jpg', replace: 'https://cdn/y.jpg' }])).has('e1'), false, 'an image found by its address, not by a selector');
  assert.deepEqual(targetsOf(reading([{ isImage: true, querySelectors: ['.hero img'], imageSearchUrl: 'x', replace: 'y' }])).get('e1')?.parts, [{ selectors: ['.hero img'], texts: [] }], 'an image where a selector points');
  assert.equal(targetsOf(reading([])).has('e1'), false, 'no edit at all');
  // A script left out (skip) is not one; nor is a test of another tool.
  assert.equal(targetsOf(reading([edit], { scripts: [{ customJs: 'x', skip: true }] })).has('e1'), true);
  assert.equal(targetsOf(reading([edit], { tool: 'convert' })).size, 0);
  assert.equal(targetsOf(null).size, 0);
});

test('the key changes when the store edits where the test aims, not when it reorders it', () => {
  const a = { onsiteEditType: 'html', querySelectors: ['#one > p'], find: '', replace: '<p>x</p>' };
  const b = { onsiteEditType: 'text', querySelectors: ['#two'], find: 'Old', replace: 'New' };
  const key = (edits: Record<string, unknown>[]) => targetsOf(reading(edits)).get('e1')?.key;
  assert.equal(key([a, b]), key([b, a]));
  assert.notEqual(key([a, b]), key([{ ...a, querySelectors: ['#one-new > p'] }, b]));
  assert.equal(key([a]), key([{ ...a, replace: '<p>other words</p>' }]), 'new words in the same place: the same place');
});

test('broken at a width only when every part was looked for and none is there; both widths only when both say so', () => {
  assert.equal(goneAll(['missing', 'missing']), true);
  assert.equal(goneAll(['missing', 'found']), false, 'one part works: the test changes something');
  assert.equal(goneAll(['missing', 'unknown']), false, 'a selector the browser could not read: not told');
  assert.equal(goneAll([]), false);
  assert.deepEqual(bothWidths(undefined, { key: 'k', gone: true }), { key: 'k', gone: true });
  assert.deepEqual(bothWidths({ key: 'k', gone: true }, { key: 'k', gone: false }), { key: 'k', gone: false });
  assert.deepEqual(bothWidths({ key: 'k', gone: false }, { key: 'k', gone: true }), { key: 'k', gone: false });
  assert.equal(daysBetween('2026-12-04', '2026-12-11'), 7);
});

test('lookForTargets asks the page once for every part, and gives each test its own answer', async () => {
  const r = reading([{ onsiteEditType: 'html', querySelectors: ['#gone > p'], find: '', replace: '<p>x</p>' }]);
  r.config.experiences.push({ id: 'e2' });
  r.config.variations.push({ id: 'w-a', experienceId: 'e2', isControl: true }, { id: 'w-b', experienceId: 'e2', isControl: false });
  r.config.onsiteEdits.push({ id: 'ed-w', variationId: 'w-b', skip: false, onsiteEditType: 'text', querySelectors: ['#promo'], find: 'Old', replace: 'New' } as never);
  const asked: number[] = [];
  const seen = await lookForTargets(r, async (parts) => {
    asked.push(parts.length);
    return parts.map((p): TargetSeen => (p.selectors[0] === '#promo' ? 'found' : 'missing'));
  });
  assert.deepEqual(asked, [2]);
  assert.equal(seen.e1.gone, true);
  assert.equal(seen.e2.gone, false);
  // The page could not be asked: nothing is said of any test.
  assert.deepEqual(await lookForTargets(r, async () => { throw new Error('page closed'); }), {});
  assert.deepEqual(await lookForTargets(r, async () => ['missing']), {}, 'an answer that does not fit');
});

test("the parts a test's own styles and edits name: alyahealth's hidden endorsement badge", () => {
  const css = '/* FrontrowMD holdout: hide all FrontrowMD elements */ .shopify-section-oddit-frontrow-testimonials, #iframe-frontrow-brand-sticker,\n #frontrow-badge { display: none !important; } @media (max-width: 480px) { .oddit-cart-drawer__trust-badge { display: none } } html { scroll-behavior: auto } * { margin: 0 }';
  const r = reading([{ onsiteEditType: 'hide', querySelectors: ['#promo', '#promo'] }], { scripts: [{ customCss: css }] });
  assert.deepEqual(aimSelectors(r, 'e1'), ['.shopify-section-oddit-frontrow-testimonials', '#iframe-frontrow-brand-sticker', '#frontrow-badge', '.oddit-cart-drawer__trust-badge', '#promo']);
  // Another test's, a skipped one's, another tool's, no reading: nothing.
  assert.deepEqual(aimSelectors(r, 'e2'), []);
  assert.deepEqual(aimSelectors(reading([], { scripts: [{ customCss: css, skip: true }] }), 'e1'), []);
  assert.deepEqual(aimSelectors(reading([], { scripts: [{ customCss: css }], tool: 'other' }), 'e1'), []);
  assert.deepEqual(aimSelectors(null, 'e1'), []);
  // A pseudo-element or a state is never matched when looked for: the part it hangs on is what the test names.
  assert.deepEqual(aimSelectors(reading([], { scripts: [{ customCss: ".card::after { content: 'Bestseller' } .btn:hover, a.cta:focus-visible { color: red } .list > ::before { content: '' } ::selection { color: red } li:not(.x):nth-child(2) { color: red }" }] }), 'e1'), ['.card', '.btn', 'a.cta', '.list', 'li:not(.x):nth-child(2)']);
  // A stylesheet pasted whole names every part of the page: only so many are kept.
  const many = Array.from({ length: 200 }, (_, i) => `.c${i} { color: red }`).join(' ');
  assert.equal(aimSelectors(reading([], { scripts: [{ css: many }] }), 'e1').length, AIM_SELECTORS_MAX);
});
