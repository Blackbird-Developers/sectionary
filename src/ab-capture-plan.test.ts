// Which pages the capture after the tests pass asks for, and what it makes of a capture (src/ab-capture-plan.ts).
// No browser and no file: src/ab-capture.ts does the visiting, and src/ab-capture.test.ts checks its files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AbExperiment, AbObservation, AbPageRule } from '../web/src/contracts/ab-tests.js';
import { AB_CAPTURE_LIMITS, askedUrl, brokenFor, judgeCapture, noteHints, nothingHere, notReallyTried, pagesNamed, pinnedVisits, planAsked, planCaptures, plainUrl, readAsked, visitsToday, worthKeeping, type AskedPage, type CaptureAsk, type CaptureTry, type KnownPage } from './ab-capture-plan.js';
import { runsHere } from './ab-versions.js';
import { targetsOf } from './ab-targets.js';

const experiment = (id: string, over: Partial<AbExperiment> = {}): AbExperiment => ({
  id, name: `Test ${id}`, type: 'content', toolType: 'content/onsiteEdits', preview: false, pages: [],
  audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
  variations: [
    { id: `${id}-a`, name: 'Control', control: true, share: 50, changes: [] },
    { id: `${id}-b`, name: 'New', control: false, share: 50, changes: [{ kind: 'class', on: 'html', className: `ig-${id}` }] },
  ],
  ...over,
});
const observation = (host: string, ...experiments: AbExperiment[]): AbObservation => ({
  host, observedAt: '2026-12-07T08:00:00.000Z', status: 'ok', pageUrl: `https://${host}/`, toolsSeen: ['intelligems'],
  reading: { tool: 'intelligems', build: null, scriptUrl: 'https://cdn.intelligems.io/esm/x/bundle.js', configHash: 'x', config: {}, experiments, traces: [] },
});
const on = (...pages: AbPageRule[]) => ({ pages });
const path = (match: string, value: string): AbPageRule => ({ on: 'path', match, value });
const tried = (experimentId: string, day: string, outcome: CaptureTry['outcome'], host = 'shop.test'): CaptureTry => ({ day, at: `${day}T09:00:00.000Z`, host, experimentId, url: `https://${host}/`, outcome, pictures: 0 });
const DAY = '2026-12-07';
const plan = (observations: AbObservation[], known: KnownPage[] = [], tries: CaptureTry[] = [], more: Partial<Parameters<typeof planCaptures>[0]> = {}) =>
  planCaptures({ observations, known, tries, day: DAY, ...more });
const urls = (asks: CaptureAsk[]) => asks.map((a) => `${a.url} ${a.tests.map((t) => t.experimentId).join(',')}`);

test('a live test whose versions are classes, never pictured: its store home page, once for all such tests there', () => {
  const p = plan([observation('shop.test', experiment('e1'), experiment('e2', on(path('equals', '/'))))]);
  assert.deepEqual(urls(p.asks), ['https://shop.test/ e1,e2']);
  assert.deepEqual(p.asks[0].tests[0], { experimentId: 'e1', name: 'Test e1', variations: ['e1-a', 'e1-b'] });
  assert.deepEqual(p.counts, { pictured: 0, givenUp: 0, today: 0, nowhere: 0, later: 0, broken: 0 });
});

test('only tests a capture could picture: never one in preview, a price, shipping or offer test, nor, without --pin, one that needs the tool', () => {
  const needsTool = experiment('e4');
  needsTool.variations[1].changes.push({ kind: 'script' });
  const tests = [experiment('e1', { preview: true }), experiment('e2', { type: 'price' }), experiment('e3', { type: 'shipping' }), needsTool];
  const p = plan([observation('shop.test', ...tests)]);
  assert.deepEqual(p.asks, []);
  assert.deepEqual(p.counts, { pictured: 0, givenUp: 0, today: 0, nowhere: 0, later: 0, broken: 0 });
  // With --pin, the one that needs the tool is pinned; the others still never are.
  const pinned = plan([observation('shop.test', ...tests)], [], [], { pin: true });
  assert.deepEqual(urls(pinned.asks), ['https://shop.test/ e4']);
  assert.equal(pinned.asks[0].tests[0].pinned, true);
  // A store that was not read, or without a tool: nothing.
  assert.deepEqual(plan([{ host: 'x.test', observedAt: DAY, status: 'no-tool', toolsSeen: [] }]).asks, []);
});

test('pictured already, by any capture of the store kept here or by an earlier try: not asked for again', () => {
  const every: KnownPage = { host: 'shop.test', url: 'https://shop.test/', shots: [{ experimentId: 'e1', variationId: 'e1-a' }, { experimentId: 'e1', variationId: 'e1-b' }] };
  assert.deepEqual(plan([observation('shop.test', experiment('e1'))], [every]).asks, []);
  assert.equal(plan([observation('shop.test', experiment('e1'))], [every]).counts.pictured, 1);
  // One version only: still wanted.
  const one: KnownPage = { ...every, shots: [every.shots[0]] };
  assert.deepEqual(urls(plan([observation('shop.test', experiment('e1'))], [one]).asks), ['https://shop.test/ e1']);
  // The ledger says so (the capture moved on since).
  assert.deepEqual(plan([observation('shop.test', experiment('e1'))], [], [tried('e1', '2026-12-01', 'pictured')]).asks, []);
});

test('a test is tried at most twice, never twice in a day', () => {
  const o = [observation('shop.test', experiment('e1'))];
  assert.equal(plan(o, [], [tried('e1', DAY, 'failed')]).counts.today, 1);
  assert.equal(plan(o, [], [tried('e1', DAY, 'failed')]).asks.length, 0);
  assert.equal(plan(o, [], [tried('e1', '2026-12-06', 'not-pictured')]).asks.length, 1);
  assert.equal(plan(o, [], [tried('e1', '2026-12-05', 'failed'), tried('e1', '2026-12-06', 'partly')]).counts.givenUp, 1);
  assert.equal(plan(o, [], [tried('e1', '2026-12-05', 'failed'), tried('e1', '2026-12-06', 'partly')]).asks.length, 0);
  // Another store's tries are its own.
  assert.equal(plan(o, [], [tried('e1', DAY, 'failed', 'other.test')]).asks.length, 1);
  assert.equal(AB_CAPTURE_LIMITS.tries, 2);
});

test('the page: home first, then the pages captured before, then a page the test names exactly; none where it does not run', () => {
  const known: KnownPage[] = [{ host: 'shop.test', url: 'https://shop.test/products/tee', shots: [] }];
  const p = plan([observation('shop.test',
    experiment('product', on(path('starts-with', '/products/'))),
    experiment('landing', on(path('equals', '/pages/summer'))),
    experiment('blog', on(path('starts-with', '/blogs/'))),
  )], known);
  assert.deepEqual(urls(p.asks), ['https://shop.test/products/tee product', 'https://shop.test/pages/summer landing']);
  assert.equal(p.counts.nowhere, 1); // no blog page known, and the rule names none
  // An address rule names a page too, on the store's own site only.
  const byUrl = plan([observation('shop.test', experiment('e1', on({ on: 'url', match: 'equals', value: 'https://www.shop.test/pages/x?ref=1' })), experiment('e2', on({ on: 'url', match: 'equals', value: 'other.test/pages/x' })))]);
  assert.deepEqual(urls(byUrl.asks), ['https://shop.test/pages/x e1']);
  // Never a checkout or a customer's own page.
  assert.deepEqual(plan([observation('shop.test', experiment('e1', on(path('equals', '/account'))), experiment('e2', on(path('equals', '/checkouts/cn/1'))))]).asks, []);
  // A test for phones only is still asked for: the capture takes both widths.
  assert.equal(plan([observation('shop.test', experiment('e1', { audience: { countries: [], excludedCountries: [], devices: ['mobile'], rules: [] } }))]).asks.length, 1);
});

test('a page Blimp knows keeps its own address: two spellings of one page are one page', () => {
  const known: KnownPage[] = [{ host: 'shop.test', url: 'https://www.shop.test/pages/summer/', shots: [] }];
  const p = plan([observation('shop.test', experiment('e1', on(path('equals', '/pages/summer'))))], known);
  assert.deepEqual(urls(p.asks), ['https://www.shop.test/pages/summer/ e1']);
  assert.equal(plainUrl('https://WWW.Shop.test/pages/summer/#top'), 'https://shop.test/pages/summer');
});

test('limits: two pages a store, forty a run, the rest left for the next run; a store on the block list is left alone', () => {
  const many = observation('shop.test', ...['a', 'b', 'c'].map((x) => experiment(x, on(path('equals', `/pages/${x}`)))));
  const p = plan([many]);
  assert.equal(p.asks.length, AB_CAPTURE_LIMITS.pagesPerStore);
  assert.equal(p.counts.later, 1);
  // Two pages a store a day, whichever run asked for them: a page tried today for another test counts.
  const again = plan([many], [], [{ ...tried('x', DAY, 'pictured'), url: 'https://shop.test/pages/x' }]);
  assert.deepEqual(urls(again.asks), ['https://shop.test/pages/a a']);
  assert.equal(again.counts.later, 2);
  assert.equal(plan([many], [], [{ ...tried('x', '2026-12-06', 'pictured'), url: 'https://shop.test/pages/x' }]).asks.length, 2, 'yesterday\'s do not');
  const stores = Array.from({ length: 5 }, (_, i) => observation(`s${i}.test`, experiment('e1')));
  const cut = plan(stores, [], [], { limits: { ...AB_CAPTURE_LIMITS, pages: 3 } });
  assert.deepEqual(cut.asks.map((a) => a.host), ['s0.test', 's1.test', 's2.test']);
  assert.equal(cut.counts.later, 2);
  assert.deepEqual(cut.notes, ['2 more page(s) left for the next run']);
  const blocked = plan([observation('shop.test', experiment('e1'))], [], [], { blocked: (h) => h === 'shop.test' });
  assert.deepEqual(blocked.asks, []);
  assert.deepEqual(blocked.notes, ['shop.test: on the block list, left alone']);
});

test('what a capture made: a line per test, and it is kept only when it pictured a version', () => {
  const ask: CaptureAsk = { host: 'shop.test', url: 'https://shop.test/', tests: [{ experimentId: 'e1', name: null, variations: ['a', 'b'] }, { experimentId: 'e2', name: null, variations: ['c', 'd'] }] };
  const when = new Date('2026-12-07T10:00:00.000Z');
  const lines = judgeCapture(ask, {
    status: 'captured', reason: null, blocks: 12, notes: ['desktop A/B versions: a test that changes no block of this page'],
    shots: [{ experimentId: 'e1', variationId: 'a' }, { experimentId: 'e1', variationId: 'b' }, { experimentId: 'e1', variationId: 'b' }],
  }, when);
  assert.deepEqual(lines.map((l) => [l.experimentId, l.outcome, l.pictures]), [['e1', 'pictured', 3], ['e2', 'not-pictured', 0]]);
  assert.equal(lines[1].reason, 'desktop A/B versions: a test that changes no block of this page');
  assert.equal(lines[0].day, '2026-12-07');
  assert.equal(worthKeeping(lines), true);
  const partly = judgeCapture({ ...ask, tests: [ask.tests[0]] }, { status: 'partial', reason: 'mobile: timeout', blocks: 6, notes: [], shots: [{ experimentId: 'e1', variationId: 'a' }] }, when);
  assert.deepEqual(partly.map((l) => [l.outcome, l.reason]), [['partly', 'mobile: timeout']]);
  assert.equal(worthKeeping(partly), true);
  // Nothing pictured, a page with no block, a failure, a page robots.txt keeps us from: thrown away.
  for (const [done, outcome] of [
    [{ status: 'captured', reason: null, blocks: 9, notes: [], shots: [] }, 'not-pictured'],
    [{ status: 'captured', reason: null, blocks: 0, notes: [], shots: [{ experimentId: 'e1', variationId: 'a' }] }, 'failed'],
    [{ status: 'failed', reason: 'page-timeout', blocks: 0, notes: [], shots: [] }, 'failed'],
    [{ status: 'skipped', reason: 'robots.txt', blocks: 0, notes: [], shots: [] }, 'skipped'],
  ] as const) {
    const l = judgeCapture({ ...ask, tests: [ask.tests[0]] }, { ...done, notes: [...done.notes], shots: [...done.shots] }, when);
    assert.equal(l[0].outcome, outcome, JSON.stringify(done));
    assert.equal(worthKeeping(l), false);
  }
});

/** A live content test whose second version edits a text: it needs the tool (AB-09). */
const needsTool = (id: string, over: Partial<AbExperiment> = {}): AbExperiment => {
  const e = experiment(id, over);
  e.variations[1].changes = [{ kind: 'text', from: [`Old ${id}`], to: [`New ${id}`] }];
  return e;
};

test('with --pin: one pinned test a page, beside the class tests, while the store\'s eight pinned visits a day last', () => {
  const o = observation('shop.test', experiment('c1'), needsTool('p1'), needsTool('p2', on(path('equals', '/pages/x'))), needsTool('p3'));
  const p = plan([o], [], [], { pin: true });
  // p1 takes the home page with c1 (4 visits: two versions, two widths), p2 its own page (4 more); p3 waits.
  assert.deepEqual(urls(p.asks), ['https://shop.test/ c1,p1', 'https://shop.test/pages/x p2']);
  assert.deepEqual(p.asks[0].tests.map((t) => [t.experimentId, t.pinned === true]), [['c1', false], ['p1', true]]);
  assert.equal(p.counts.later, 1);
  assert.equal(AB_CAPTURE_LIMITS.pinnedVisitsPerStore, 8);
  // Visits the ledger counts for today come off: two left, too few for any of them.
  const used: CaptureTry = { ...tried('old', DAY, 'pictured'), visits: 6 };
  const late = plan([o], [], [used], { pin: true });
  assert.deepEqual(urls(late.asks), ['https://shop.test/ c1']);
  assert.equal(late.counts.later, 3);
  // Yesterday's do not.
  assert.equal(plan([o], [], [{ ...used, day: '2026-12-06' }], { pin: true }).asks.length, 2);
  assert.deepEqual([...visitsToday([used, { ...used, host: 'www.shop.test', visits: 1 }, { ...used, day: '2026-12-06' }], DAY)], [['shop.test', 7]]);
});

test('with --pin: a device rule picks the widths visited; a country or any other rule skips the test, written down', () => {
  const phone = needsTool('m1', { audience: { countries: [], excludedCountries: [], devices: ['mobile'], rules: [] } });
  assert.equal(pinnedVisits(phone), 2);
  assert.equal(pinnedVisits(needsTool('p1')), 4);
  const geo = needsTool('geo', { audience: { countries: ['IE', 'GB'], excludedCountries: [], devices: [], rules: [] } });
  const tablet = needsTool('tab', { audience: { countries: [], excludedCountries: [], devices: ['tablet'], rules: [] } });
  const p = plan([observation('shop.test', phone, geo, tablet)], [], [], { pin: true, at: '2026-12-07T09:30:00.000Z' });
  assert.deepEqual(urls(p.asks), ['https://shop.test/ m1']);
  assert.deepEqual(p.skips.map((l) => [l.experimentId, l.outcome, l.reason, l.at]), [
    ['geo', 'skipped', 'audience: visitors from IE, GB only', '2026-12-07T09:30:00.000Z'],
    ['tab', 'skipped', 'audience: tablet only, a width the crawler does not take', '2026-12-07T09:30:00.000Z'],
  ]);
  // Without --pin they are not looked at at all.
  assert.deepEqual(plan([observation('shop.test', phone, geo, tablet)]).skips, []);
  // Skipped twice: given up, like any test tried twice.
  assert.equal(plan([observation('shop.test', geo)], [], [tried('geo', '2026-12-05', 'skipped'), tried('geo', '2026-12-06', 'skipped')], { pin: true }).skips.length, 0);
});

test('a pinned test a stopped run never visited gets its try back; one whose own visit stopped it does not', () => {
  const o = [observation('shop.test', needsTool('p1'))];
  // As the 9 Dec 2026 run wrote them: the page never visited, and a page whose own pinned visit stopped pinning.
  const unvisited: CaptureTry = { ...tried('p1', DAY, 'skipped'), reason: 'pinning stopped for this run: preview bar not removed: none of the names the preview bar may go by is on the page' };
  const visited: CaptureTry = { ...tried('p1', DAY, 'not-pictured'), reason: 'desktop A/B pinned versions: pinning stopped for this run: preview bar not removed', visits: 1 };
  // A page with a class test too: captured, but its pinned test was never visited.
  const beside: CaptureTry = { ...tried('p1', DAY, 'not-pictured'), reason: 'desktop A/B pinned versions: pinning stopped for this run: preview bar not removed' };
  assert.equal(notReallyTried(unvisited), true);
  assert.equal(notReallyTried(beside), true);
  assert.equal(notReallyTried(visited), false);
  // Skipped for any other reason (a country rule, robots.txt) is a try like any other.
  assert.equal(notReallyTried({ ...tried('p1', DAY, 'skipped'), reason: 'audience: visitors from IE, GB only' }), false);
  // Asked for again the same day, and the try is not spent.
  assert.deepEqual(urls(plan(o, [], [unvisited], { pin: true }).asks), ['https://shop.test/ p1']);
  assert.deepEqual(urls(plan(o, [], [beside], { pin: true }).asks), ['https://shop.test/ p1']);
  assert.equal(plan(o, [], [visited], { pin: true }).counts.today, 1);
  const earlier = { ...tried('p1', '2026-12-05', 'failed') };
  assert.deepEqual(urls(plan(o, [], [earlier, { ...unvisited, day: '2026-12-06' }], { pin: true }).asks), ['https://shop.test/ p1']);
  assert.equal(plan(o, [], [earlier, { ...visited, day: '2026-12-06' }], { pin: true }).counts.givenUp, 1);
});

test('a survey: pinned tests only, tried today or given up too, never one pictured; its own lines are never tries', () => {
  const o = observation('shop.test', experiment('c1'), needsTool('p1'), needsTool('p2', on(path('equals', '/pages/x'))), needsTool('p3'));
  // p1 tried today, p2 tried twice before, p3 pictured: p1 and p2 are surveyed, p3 and the class test c1 are not. The home
  // page was visited today already, so it is not one more page of the store's day: p2 still gets its own page.
  const lines = [tried('p1', DAY, 'not-pictured'), tried('p2', '2026-12-05', 'failed'), tried('p2', '2026-12-06', 'failed'), tried('p3', '2026-12-06', 'pictured')];
  const s = plan([o], [], lines, { survey: true });
  assert.deepEqual(urls(s.asks), ['https://shop.test/ p1', 'https://shop.test/pages/x p2']);
  assert.ok(s.asks.every((a) => a.tests.every((t) => t.pinned)));
  assert.equal(s.counts.pictured, 1);
  // Without a survey, as before: p1 waits for tomorrow, p2 is given up.
  assert.deepEqual(urls(plan([o], [], lines, { pin: true }).asks), ['https://shop.test/ c1']);
  // A survey's line is never a try: the same day a pinned run still asks for p1. Its visits come off the store's day:
  // after six, too few are left to pin p1 (four), and the class test goes alone.
  const surveyed: CaptureTry = { ...tried('p1', DAY, 'not-pictured'), visits: 6, survey: true };
  const after = plan([o], [], [surveyed], { pin: true });
  assert.deepEqual(urls(after.asks), ['https://shop.test/ c1']);
  assert.equal(after.counts.today, 0);
  assert.deepEqual(urls(plan([o], [], [{ ...surveyed, visits: 2 }], { pin: true }).asks), ['https://shop.test/ c1,p1']);
  assert.equal(visitsToday([surveyed], DAY).get('shop.test'), 6);
  // Two pages a store a day hold in a survey too: two other pages visited today leave none.
  const full = [{ ...tried('x', DAY, 'failed'), url: 'https://shop.test/pages/a' }, { ...tried('y', DAY, 'failed'), url: 'https://shop.test/pages/b' }];
  assert.deepEqual(plan([o], [], full, { survey: true }).asks, []);
});

test("with --pin: a pinned test's visits go on its own ledger line", () => {
  const ask: CaptureAsk = { host: 'shop.test', url: 'https://shop.test/', tests: [{ experimentId: 'c1', name: null, variations: ['a', 'b'] }, { experimentId: 'p1', name: null, variations: ['c', 'd'], pinned: true }] };
  const lines = judgeCapture(ask, { status: 'captured', reason: null, blocks: 8, notes: ['desktop A/B pinned versions: 4 picture(s) of 2 versions, 1 block(s), 2 visits'], shots: [{ experimentId: 'p1', variationId: 'c' }, { experimentId: 'p1', variationId: 'd' }], visits: 4 }, new Date('2026-12-07T10:00:00.000Z'));
  assert.deepEqual(lines.map((l) => [l.experimentId, l.outcome, l.visits]), [['c1', 'not-pictured', undefined], ['p1', 'pictured', 4]]);
  assert.ok(!('visits' in lines[0]));
});

test('pages a test names: exactly, by the start of a page path (contains, starts-with), or a product by its handle (ends-with)', () => {
  const named = (...pages: AbPageRule[]) => pagesNamed(experiment('e', { pages }), 'shop.test');
  // Act+Acre, Walk Fulton, Gruns, Once Upon a Farm and Ilia on 7 Dec 2026.
  assert.deepEqual(named(path('contains', '/products/apple-stem-cell-serum')), ['https://shop.test/products/apple-stem-cell-serum']);
  assert.deepEqual(named(path('contains', 'products/stem-cell-peptide-treatment')), ['https://shop.test/products/stem-cell-peptide-treatment']);
  assert.deepEqual(named(path('contains', '/pages/science')), ['https://shop.test/pages/science']);
  assert.deepEqual(named(path('starts-with', '/pages/bundle-builder')), ['https://shop.test/pages/bundle-builder']);
  assert.deepEqual(named(path('ends-with', 'super-serum-skin-tint-spf-40-tinted-moisturizer')), ['https://shop.test/products/super-serum-skin-tint-spf-40-tinted-moisturizer']);
  assert.deepEqual(named({ on: 'url', match: 'contains', value: 'https://www.shop.test/products/the-house-shoe?x=1' }), ['https://shop.test/products/the-house-shoe']);
  assert.deepEqual(named(path('equals', '/pages/surprise/'), path('equals', '/pages/surprise')), ['https://shop.test/pages/surprise']);
  // A path rule given as a whole address (Ilia's shade finder), and the test runs there.
  const finder = path('equals', 'https://shop.test/pages/foundation-shade-finder');
  assert.deepEqual(named(finder), ['https://shop.test/pages/foundation-shade-finder']);
  assert.equal(runsHere([finder], 'https://shop.test/pages/foundation-shade-finder'), true);
  // A rule that names no one page, leaves pages out, names a private page or another site: none.
  assert.deepEqual(named(path('contains', '/collections/'), path('contains', '/products/'), path('not-contains', '/products/gift-card'), path('ends-with', '/x/y')), []);
  assert.deepEqual(named(path('equals', '/account/orders'), path('contains', '/products/a b'), { on: 'url', match: 'equals', value: 'https://other.test/pages/x' }), []);
});

test("a rule of the tool's own with nothing in it says nothing either way", () => {
  // Negative Underwear's product page test, 7 Dec 2026.
  const rules: AbPageRule[] = [path('contains', '/products/'), path('not-contains', '/products/digital-gift-card'), { on: 'other', match: 'equals', value: '' }];
  assert.equal(runsHere(rules, 'https://shop.test/products/robe'), true);
  assert.equal(runsHere(rules, 'https://shop.test/'), false);
  assert.equal(runsHere(rules, 'https://shop.test/products/digital-gift-card'), false);
  // One with something in it still cannot be told from the address.
  assert.equal(runsHere([path('contains', '/products/'), { on: 'other', match: 'equals', value: 'x' }], 'https://shop.test/products/robe'), false);
  assert.equal(runsHere([{ on: 'other', match: 'equals', value: ' ' }], 'https://shop.test/'), true);
});

test('with --pin: a test on a page its rules name loosely is tried there', () => {
  const pinned = (id: string, pages: AbPageRule[]) => {
    const e = experiment(id, { pages });
    e.variations[1].changes = [{ kind: 'script' }];
    return e;
  };
  const p = plan([observation('shop.test', pinned('e1', [path('contains', '/products/apple-stem-cell-serum')]))], [], [], { pin: true });
  assert.deepEqual(urls(p.asks), ['https://shop.test/products/apple-stem-cell-serum e1']);
  // Any product page: one Blimp knows (or found in the catalogue) where the rules certainly hold.
  const any = pinned('e2', [path('contains', '/products/'), { on: 'other', match: 'equals', value: '' }]);
  assert.equal(plan([observation('shop.test', any)], [], [], { pin: true }).counts.nowhere, 1);
  const known: KnownPage = { host: 'shop.test', url: 'https://shop.test/products/robe', shots: [] };
  assert.deepEqual(urls(plan([observation('shop.test', any)], [known], [], { pin: true }).asks), ['https://shop.test/products/robe e2']);
});

test('with --pin: a try that found nothing on its page sends the next to another page, and is not one of the tries', () => {
  const e = experiment('e1');
  e.variations[1].changes = [{ kind: 'script' }];
  const o = [observation('shop.test', e)];
  const known: KnownPage[] = ['collections/all-tops', 'products/robe', 'products/tee'].map((p) => ({ host: 'shop.test', url: `https://shop.test/${p}`, shots: [] }));
  const empty = (day: string, url: string): CaptureTry => ({ ...tried('e1', day, 'not-pictured'), url, visits: 4, reason: 'desktop A/B pinned versions: a test that changes no block of this page (2 visits); mobile A/B pinned versions: a test that changes no block of this page (2 visits)' });
  assert.equal(nothingHere(empty(DAY, 'https://shop.test/')), true);
  assert.equal(nothingHere({ ...tried('e1', DAY, 'not-pictured'), reason: 'desktop A/B versions: a test that changes no block of this page' }), false, 'a class test: not pinned');
  // Home found nothing, then the collection page: the next product page, though two tries were made.
  const twice = [empty('2026-12-05', 'https://shop.test/'), empty('2026-12-06', 'https://shop.test/collections/all-tops')];
  assert.deepEqual(urls(plan(o, known, twice, { pin: true }).asks), ['https://shop.test/products/robe e1']);
  // A try that found something but no picture still counts: with one such, one more try is left.
  const failed = { ...tried('e1', '2026-12-04', 'not-pictured'), reason: 'desktop A/B pinned versions: no version looks like the page as captured: left alone' };
  assert.deepEqual(urls(plan(o, known, [failed, ...twice], { pin: true }).asks), ['https://shop.test/products/robe e1']);
  assert.equal(plan(o, known, [failed, { ...failed, day: '2026-12-03' }, ...twice], { pin: true }).counts.givenUp, 1);
  // At most AB_CAPTURE_LIMITS.pagesPerTest pages.
  const four = [...twice, empty('2026-12-04', 'https://shop.test/products/robe'), empty('2026-12-03', 'https://shop.test/products/tee')];
  assert.equal(AB_CAPTURE_LIMITS.pagesPerTest, 4);
  assert.equal(plan(o, known, four, { pin: true }).counts.givenUp, 1);
  // Every page it runs on found nothing: on no page left.
  assert.equal(plan(o, known.slice(0, 1), twice, { pin: true }).counts.nowhere, 1);
});

test('with --pin: a test whose versions are other pages, on the page it runs on; its visits count as pinned visits; never in a survey', () => {
  const moves = experiment('r1', { type: 'redirect', toolType: 'redirect' });
  moves.variations[0].changes = [];
  moves.variations[1].changes = [{ kind: 'redirect', from: 'https://shop.test/pages/old', to: 'https://shop.test/pages/new' }];
  const o = [observation('shop.test', moves)];
  assert.deepEqual(plan(o).asks, [], 'not without --pin');
  const p = plan(o, [], [], { pin: true });
  assert.deepEqual(urls(p.asks), ['https://shop.test/pages/old r1']);
  assert.equal(p.asks[0].tests[0].pages, true);
  assert.equal(p.asks[0].tests[0].pinned, undefined);
  assert.deepEqual(plan(o, [], [], { survey: true }).asks, []);
  // Four visits (two versions, two widths) of the store's eight: none left after two such days' worth.
  assert.equal(plan(o, [], [{ ...tried('x', DAY, 'pictured'), visits: 6 }], { pin: true }).asks.length, 0);
  // Pictured by an earlier capture of its page: not asked for again.
  const shot: KnownPage = { host: 'shop.test', url: 'https://shop.test/pages/old', shots: [{ experimentId: 'r1', variationId: 'r1-a' }, { experimentId: 'r1', variationId: 'r1-b' }] };
  assert.equal(plan(o, [shot], [], { pin: true }).counts.pictured, 1);
});

// ---- ab-capture --asked: the tests a person answered "Can picture" (Ben, 10 Dec 2026) ----

const answer = (experimentId: string, over: Partial<AskedPage> = {}): AskedPage => ({
  host: 'shop.test', experimentId, url: 'https://shop.test/products/serum', note: null, at: `${DAY}T08:30:00.000Z`, ...over,
});
const planAsk = (observations: AbObservation[], asked: AskedPage[], tries: CaptureTry[] = [], known: KnownPage[] = []) =>
  planAsked({ observations, known, tries, asked, day: DAY });

test('asked: the file is read leniently, and the page is the store\'s own host, without the tool\'s preview', () => {
  const file = { version: 1, asked: [answer('p1'), { host: 'shop.test' }, { host: 'shop.test', experimentId: 'p2', url: 'not a page' }, 'x'] };
  assert.deepEqual(readAsked(file).map((a) => a.experimentId), ['p1']);
  assert.deepEqual(readAsked([answer('p1', { host: 'WWW.Shop.test' })]).map((a) => a.host), ['shop.test']);
  assert.deepEqual(readAsked(null), []);
  // actandacre.co.uk is the same store as actandacre.com: the crawler asks for the host the pass knows.
  assert.equal(askedUrl('https://actandacre.co.uk/products/stem-cell-scalp-serum-3-pack?ig-preview=x&igTg=y&variant=1', 'actandacre.com'), 'https://actandacre.com/products/stem-cell-scalp-serum-3-pack?variant=1');
  assert.equal(askedUrl('https://shop.test/checkout', 'shop.test'), null, 'never a private page');
  assert.equal(askedUrl('nonsense', 'shop.test'), null);
});

test('asked: the words of the answer are hints, a few words at a time', () => {
  const hints = noteHints('Under reviews, under 95%would recommend these products - images are smaller vs bigger.');
  assert.ok(hints.includes('95% would recommend'), hints.join(' | '));
  assert.ok(hints.includes('recommend these products'));
  assert.ok(!hints.some((h) => h.includes('bigger')), 'too short a run of words is no hint');
  assert.deepEqual(noteHints(null), []);
  assert.deepEqual(noteHints('top'), []);
});

test('asked: each answered test on its own page, pinned, with its hints; guessing having given up does not matter', () => {
  const phone = needsTool('p1', { audience: { countries: [], excludedCountries: [], devices: ['mobile'], rules: [] } });
  const o = observation('shop.test', experiment('c1'), phone, needsTool('p2'));
  const gaveUp = [tried('p1', '2026-12-05', 'not-pictured'), tried('p1', '2026-12-06', 'not-pictured')];
  const p = planAsk([o], [answer('p1', { note: 'the photos under 95% would recommend' }), answer('nope')], gaveUp);
  assert.deepEqual(urls(p.asks), ['https://shop.test/products/serum p1'], 'only the answered test, never the others of the store');
  assert.equal(p.asks[0].tests[0].pinned, true);
  assert.ok(p.asks[0].tests[0].hints?.includes('under 95% would'));
  assert.equal(p.counts.nowhere, 1, 'an answer about a test the pass does not have');
  // A test whose versions are classes is captured plainly on that page.
  assert.deepEqual(planAsk([o], [answer('c1')]).asks[0].tests.map((t) => [t.experimentId, t.pinned === true]), [['c1', false]]);
});

test('asked: once a day, two tries an answer, counted from the answer; pictured tests and the store\'s day are respected', () => {
  const o = observation('shop.test', needsTool('p1'));
  const there = (day: string, at = `${day}T09:00:00.000Z`): CaptureTry => ({ ...tried('p1', day, 'not-pictured'), url: 'https://shop.test/products/serum', at });
  assert.equal(planAsk([o], [answer('p1')], [there(DAY)]).counts.today, 1);
  const twice = [there('2026-12-05'), there('2026-12-06')];
  // Both tries came before the answer: it is tried afresh.
  assert.equal(planAsk([o], [answer('p1')], twice).asks.length, 1);
  const after = answer('p1', { at: '2026-12-04T00:00:00.000Z' });
  const given = planAsk([o], [after], twice);
  assert.equal(given.asks.length, 0);
  assert.equal(given.counts.givenUp, 1);
  assert.match(given.notes.join(' '), /change the answer/);
  assert.equal(planAsk([o], [answer('p1')], [tried('p1', '2026-12-01', 'pictured')]).counts.pictured, 1);
  // Act + Acre, 10 Dec 2026: today's try was cut short by the bar check: not the answer's, so it is tried again today.
  const cut: CaptureTry = { ...there(DAY), visits: 1, reason: 'mobile A/B pinned versions: pinning stopped for this run: preview bar not removed: 1 element(s)' };
  assert.equal(planAsk([o], [answer('p1')], [cut]).asks.length, 1);
  // The store's pinned visits for the day: six used, four needed.
  assert.equal(planAsk([o], [answer('p1')], [{ ...tried('old', DAY, 'pictured'), visits: 6 }]).counts.later, 1);
  // A country rule is never got round: skipped and written down.
  const ie = observation('shop.test', needsTool('p1', { audience: { countries: ['IE'], excludedCountries: [], devices: [], rules: [] } }));
  assert.equal(planAsk([ie], [answer('p1')]).skips.length, 1);
});

test('asked: what came of each answer is said, for whoever sent it (ab-run)', () => {
  const ie = needsTool('p5', { audience: { countries: ['IE'], excludedCountries: [], devices: [], rules: [] } });
  const o = observation('shop.test', needsTool('p1'), needsTool('p2'), needsTool('p3'), needsTool('p4'), ie);
  const there = (id: string): CaptureTry => ({ ...tried(id, DAY, 'not-pictured'), url: 'https://shop.test/products/other', at: `${DAY}T09:00:00.000Z` });
  const a = (id: string, over: Partial<AskedPage> = {}) => answer(id, { answerId: `a-${id}`, ...over });
  const said = (p: ReturnType<typeof planAsk>) => (p.answers ?? []).map((x) => `${x.answerId} ${x.state}`);
  // p2 asks for the page p1 takes: the next run; p3 was tried today; p5 is for other shoppers; p9 is not live.
  const p = planAsk([o], [a('p1'), a('p2'), a('p3', { url: 'https://shop.test/products/other' }), a('p5'), a('p9')], [there('p3')]);
  assert.deepEqual(said(p), ['a-p1 asked', 'a-p2 again', 'a-p3 today', 'a-p5 skipped', 'a-p9 nowhere']);
  assert.equal(p.skips[0].answer, 'a-p5', 'why it was skipped goes on its card');
  assert.match(p.answers?.at(-1)?.note ?? '', /not show this test as live/);
  // The store's visits for the day are used up.
  const full = planAsk([o], [a('p1')], [{ ...tried('old', DAY, 'pictured'), visits: 6 }]);
  assert.deepEqual(said(full), ['a-p1 later']);
  assert.match(full.answers?.[0].note ?? '', /visits to this store for the day/);
  // Pictured by an earlier run: done, unless Blimp says it does not show the pictures.
  const was = [tried('p1', '2026-12-01', 'pictured')];
  assert.deepEqual(said(planAsk([o], [a('p1')], was)), ['a-p1 pictured']);
  assert.deepEqual(said(planAsk([o], [a('p1', { fresh: true })], was)), ['a-p1 asked']);
  assert.equal(readAsked([a('p1', { fresh: true })])[0].fresh, true);
});

test('asked: a redirect answered "Can picture" is pictured page by page, on the page it runs on, whatever page the answer gave', () => {
  // Craftmix, 13 Dec 2026: /pages/variety-bundle sends half its visitors to /products/variety-pack.
  const moves = experiment('r1', { type: 'redirect', toolType: 'redirect' });
  moves.variations[0].changes = [];
  moves.variations[1].changes = [{ kind: 'redirect', from: 'https://shop.test/pages/old', to: 'https://shop.test/pages/new' }];
  const o = observation('shop.test', moves);
  const p = planAsk([o], [answer('r1', { url: 'https://shop.test/', note: 'the whole page is another one' })]);
  assert.deepEqual(urls(p.asks), ['https://shop.test/pages/old r1']);
  assert.equal(p.asks[0].tests[0].pages, true);
  assert.equal(p.asks[0].tests[0].pinned, undefined);
  assert.equal(p.asks[0].tests[0].hints, undefined, 'each version is its own page: no hints');
  assert.equal(p.counts.nowhere, 0);
  // Its visits are the store's pinned visits: six used, four needed.
  assert.equal(planAsk([o], [answer('r1')], [{ ...tried('old', DAY, 'pictured'), visits: 6 }]).counts.later, 1);
  // Tried on its own page today: not again today.
  const there: CaptureTry = { ...tried('r1', DAY, 'not-pictured'), url: 'https://shop.test/pages/old', at: `${DAY}T09:00:00.000Z` };
  assert.equal(planAsk([o], [answer('r1')], [there]).counts.today, 1);
  // Pictured by an earlier capture of its page: done.
  const shot: KnownPage = { host: 'shop.test', url: 'https://shop.test/pages/old', shots: [{ experimentId: 'r1', variationId: 'r1-a' }, { experimentId: 'r1', variationId: 'r1-b' }] };
  assert.equal(planAsk([o], [answer('r1')], [], [shot]).counts.pictured, 1);
  // A redirect from no address the crawler can tell stays on no page.
  const lost = experiment('r2', { type: 'redirect', toolType: 'redirect' });
  lost.variations[0].changes = [];
  lost.variations[1].changes = [{ kind: 'redirect', from: 'rmktest', to: 'https://shop.test/pages/new' }];
  const none = planAsk([observation('shop.test', lost)], [answer('r2')]);
  assert.deepEqual(none.asks, []);
  assert.equal(none.counts.nowhere, 1);
});

// ---- Tests that cannot show (src/ab-targets.ts, Ben, 11 Dec 2026) ----

/** A pinned test on its product page, whose version's one edit aims at `selector`, as the tests pass reads it. */
function brokenStore(selector = '#ia-block-template--1__description > p') {
  const e = experiment('e1', on(path('contains', 'products/serum')));
  e.variations[1].changes = [{ kind: 'text', from: [], to: ['+95% agree'] }];
  const o = observation('shop.test', e);
  o.reading!.config = {
    experiences: [{ id: 'e1' }],
    variations: [{ id: 'e1-a', experienceId: 'e1', isControl: true }, { id: 'e1-b', experienceId: 'e1', isControl: false }],
    onsiteEdits: [{ id: 'ed1', variationId: 'e1-b', onsiteEditType: 'html', querySelectors: [selector], find: '', replace: '<p>x</p><ul><li>+95% agree</li></ul>' }],
  };
  return o;
}
const KEY = () => targetsOf(brokenStore().reading).get('e1')!.key;
const gone = (day: string, more: Partial<CaptureTry> = {}): CaptureTry => ({ ...tried('e1', day, 'not-pictured'), url: 'https://shop.test/products/serum', reason: 'desktop A/B pinned versions: the part of the page the test changes is not on it: not visited', target: { key: KEY(), gone: true }, ...more });

test('a test whose parts were all missing is left alone for a week, then looked for again', () => {
  const o = [brokenStore()];
  const fresh = plan(o, [], [gone('2026-12-05')], { pin: true });
  assert.deepEqual(fresh.asks, []);
  assert.equal(fresh.counts.broken, 1);
  // A week on: looked for again, on its page.
  assert.deepEqual(urls(plan(o, [], [gone('2026-11-30')], { pin: true }).asks), ['https://shop.test/products/serum e1']);
  // A survey leaves it alone too, and a survey's own finding counts.
  assert.equal(plan(o, [], [gone('2026-12-05')], { survey: true }).counts.broken, 1);
  assert.equal(plan(o, [], [gone('2026-12-05', { survey: true })], { pin: true }).counts.broken, 1);
});

test('a broken test is looked for again at once when the store edits it, or a newer look found its parts', () => {
  const edited = [brokenStore('#ia-block-template--2__description > p')];
  assert.deepEqual(urls(plan(edited, [], [gone('2026-12-05')], { pin: true }).asks), ['https://shop.test/products/serum e1']);
  const found = { ...gone('2026-12-06'), target: { key: KEY(), gone: false }, reason: 'desktop A/B pinned versions: a test that changes no block of this page' };
  assert.equal(brokenFor([gone('2026-12-05'), found], KEY(), DAY), false);
  const later = { ...gone('2026-12-06'), at: '2026-12-06T10:00:00.000Z' };
  assert.equal(brokenFor([found, later], KEY(), DAY), true, 'the newest look wins');
  assert.equal(brokenFor([gone('2026-12-05')], undefined, DAY), true, 'what it aims at now unknown: the finding stands');
});

test('looks that found the parts missing are not tries: the test is not given up for them', () => {
  const o = [brokenStore()];
  const twice = [gone('2026-11-20'), gone('2026-11-27')];
  assert.deepEqual(urls(plan(o, [], twice, { pin: true }).asks), ['https://shop.test/products/serum e1']);
});

test('the ledger line says what the capture found of the test\'s parts', () => {
  const ask: CaptureAsk = { host: 'shop.test', url: 'https://shop.test/products/serum', tests: [{ experimentId: 'e1', name: null, variations: ['e1-a', 'e1-b'], pinned: true }, { experimentId: 'e2', name: null, variations: ['e2-a', 'e2-b'] }] };
  const [line, other] = judgeCapture(ask, { status: 'captured', reason: null, blocks: 9, notes: ['desktop A/B pinned versions: the part of the page the test changes is not on it: not visited'], shots: [], targets: { e1: { key: 'abcd1234', gone: true } } }, new Date('2026-12-11T09:00:00Z'));
  assert.deepEqual(line.target, { key: 'abcd1234', gone: true });
  assert.equal(line.outcome, 'not-pictured');
  assert.equal(line.visits, undefined, 'no pinned visit was made');
  assert.equal(other.target, undefined);
});

test('asked: the answer, the part clicked and the pictures ride with the test, and each ledger line names the answer and Claude\'s check', () => {
  const id = '6b7c6fb9-0000-4000-8000-0000000000aa';
  const key = `ab-review/shop.test/${id}/${id.replace('aa', 'bb')}.png`;
  const part = { viewport: 'desktop', elementId: 'shopify-section-buy', type: 'product', index: 3, top: 640, text: 'Add to cart' } as const;
  const file = { version: 2, picturesBucket: 'pictures', asked: [
    { ...answer('p1'), answerId: id, part, pictures: [{ versionId: 'p1-b', key }, { versionId: 'p1-b', key: '../../etc/passwd' }] },
    { ...answer('p2'), part: { viewport: 'tablet', type: 'x', index: 1, top: 0 } },
  ] };
  const read = readAsked(file);
  assert.deepEqual(read[0].part, part);
  assert.deepEqual(read[0].pictures, [{ versionId: 'p1-b', key }], 'only keys of the review pictures');
  assert.equal(read[1].part, undefined, 'a part that is not one is left out');
  const p = planAsk([observation('shop.test', needsTool('p1'))], read);
  const t = p.asks[0].tests[0];
  assert.deepEqual([t.answer, t.part, t.pictures], [id, part, [{ versionId: 'p1-b', key }]]);
  const lines = judgeCapture(p.asks[0], { status: 'captured', reason: null, blocks: 9, notes: [], shots: [], checks: { p1: 'no-match' } }, new Date(`${DAY}T09:00:00Z`));
  assert.deepEqual([lines[0].answer, lines[0].check], [id, 'no-match']);
});

test('asked: a template test that names no page is pictured page by page on the answer\'s page, where its template shows', () => {
  // Art, 30 Dec 2026: a product template on every product page had no page to picture, so its answer went nowhere.
  const pdp = experiment('t1', { type: 'theme', toolType: 'theme' });
  pdp.variations[0].changes = [{ kind: 'template', template: 'product', view: null }];
  pdp.variations[1].changes = [{ kind: 'template', template: 'product', view: 'pdp-v2' }];
  const o = [observation('shop.test', pdp)];
  const out = planAsk(o, [answer('t1', { url: 'https://www.shop.test/products/serum?ig-preview=x&igTg=y', answerId: 'a1' })]);
  assert.deepEqual(urls(out.asks), ['https://shop.test/products/serum t1']);
  assert.equal(out.asks[0].tests[0].pages, true);
  assert.equal(out.asks[0].tests[0].pinned, undefined);
  assert.deepEqual(out.answers, [{ answerId: 'a1', state: 'asked', note: null }]);
  // On a page the template cannot show on, nowhere: the card asks for a product page.
  const home = planAsk(o, [answer('t1', { url: 'https://shop.test/', answerId: 'a2' })]);
  assert.equal(home.asks.length, 0);
  assert.equal(home.counts.nowhere, 1);
});
