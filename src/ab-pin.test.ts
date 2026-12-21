// The rules of pinned versions (AB-09, src/ab-pin.ts), with no browser: which tests, the one way a pinned address is
// made, the checks on the tool's script and its reports, and how the blocks a test changes are told from the rest.
// The visits themselves are checked by npm run ab-pin-check (src/ab-pin-check.ts), on local pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AbChange, AbExperiment, AbObservation, AbReading } from '../web/src/contracts/ab-tests.js';
import { pinnableTests } from './ab-capture-plan.js';
import {
  audienceRule, chooseChanged, dealtVersion, floats, hasHints, holdsHint, reportsLine, surveyLines, lookKey, maskClock, matchBlocks, otherHints, pictureName, pinCheck, pinnableHere, PinRun, pinSupport, pinUrl,
  pinViewports, barKey, previewBarFlagLines, previewReportLines, reportsCheck, reportStops, samePage, testHints, usedHints, unknownBar, unmarkedSummary, type BarCandidate, type BlockLook,
} from './ab-pin.js';
import type { ReportSeen } from './ab-guard.js';
import { PIN_PREVIEW_PARAM, PIN_VERSION_PARAM, previewMarked, previewMarkOf, reportEvents } from './ab-tools.js';

const NOBODY = { countries: [], excludedCountries: [], devices: [], rules: [] };
/** A live content test of two versions; the second changes what `change` says (a text edit unless told). */
const experiment = (id: string, change: AbChange[] = [{ kind: 'text', from: ['Free shipping over $50'], to: ['Free returns, always'] }], over: Partial<AbExperiment> = {}): AbExperiment => ({
  id, name: null, type: 'content', toolType: 'content/onsiteEdits', preview: false, pages: [], audience: NOBODY,
  variations: [
    { id: `${id}-a`, name: 'Control', control: true, share: 50, changes: [] },
    { id: `${id}-b`, name: 'New', control: false, share: 50, changes: change },
  ],
  ...over,
});
const reading = (...experiments: AbExperiment[]): AbReading => ({ tool: 'intelligems', build: null, scriptUrl: 'https://cdn.intelligems.io/esm/x/bundle.js', configHash: 'x', config: {}, experiments, traces: [] });

test('which tests may be pinned: live content tests that need the tool, of 2 to 4 versions, never prices, offers or other pages', () => {
  assert.deepEqual(pinCheck(experiment('e1')), { ok: true });
  assert.deepEqual(pinCheck(experiment('e1', [{ kind: 'script' }])), { ok: true });
  assert.deepEqual(pinCheck(experiment('e1', [{ kind: 'image', from: 'a.jpg', to: 'b.jpg' }])), { ok: true });
  // Classes alone: pictured on the page already open, with no visit.
  assert.match((pinCheck(experiment('e1', [{ kind: 'class', on: 'html', className: 'ig-b' }])) as { note: string }).note, /classes only/);
  assert.match((pinCheck(experiment('e1', undefined, { preview: true })) as { note: string }).note, /in preview/);
  for (const type of ['price', 'shipping', 'offer', 'redirect', 'theme', 'unknown'] as const) assert.ok('note' in pinCheck(experiment('e1', undefined, { type })), type);
  for (const change of [{ kind: 'price' }, { kind: 'offer' }, { kind: 'shipping' }, { kind: 'redirect', from: '/', to: '/b' }, { kind: 'theme', theme: 'x' }, { kind: 'template', template: 'y' }] as AbChange[]) {
    assert.match((pinCheck(experiment('e1', [{ kind: 'script' }, change])) as { note: string }).note, /never pinned/, change.kind);
  }
  const many = experiment('e1');
  many.variations = Array.from({ length: 5 }, (_, i) => ({ ...many.variations[1], id: `v${i}` }));
  assert.match((pinCheck(many) as { note: string }).note, /5 version/);
  assert.match((pinCheck({ ...experiment('e1'), variations: [experiment('e1').variations[0]] }) as { note: string }).note, /1 version/);
  // From a tests pass: only the pinnable ones, only from a store that was read.
  const o: AbObservation = { host: 'shop.test', observedAt: '2026-12-09T08:00:00.000Z', status: 'ok', toolsSeen: ['intelligems'], reading: reading(experiment('p'), experiment('c', [{ kind: 'class', on: 'html', className: 'x' }]), experiment('q', undefined, { preview: true })) };
  assert.deepEqual(pinnableTests(o).map((e) => e.id), ['p']);
  assert.deepEqual(pinnableTests({ ...o, status: 'error', reading: undefined }), []);
});

test("a test's audience is never got round: a device rule picks the widths, any other rule is written down", () => {
  assert.equal(audienceRule(experiment('e1')), null);
  assert.equal(audienceRule(experiment('e1', undefined, { audience: { ...NOBODY, countries: ['IE', 'GB'] } })), 'audience: visitors from IE, GB only');
  assert.equal(audienceRule(experiment('e1', undefined, { audience: { ...NOBODY, excludedCountries: ['US'] } })), 'audience: not visitors from US');
  assert.equal(audienceRule(experiment('e1', undefined, { audience: { ...NOBODY, rules: ['UTM source equals tiktok'] } })), 'audience: UTM source equals tiktok');
  assert.equal(audienceRule(experiment('e1', undefined, { audience: { ...NOBODY, devices: ['mobile'] } })), null);
  assert.deepEqual(pinViewports(experiment('e1')), ['desktop', 'mobile']);
  assert.deepEqual(pinViewports(experiment('e1', undefined, { audience: { ...NOBODY, devices: ['Mobile'] } })), ['mobile']);
  assert.deepEqual(pinViewports(experiment('e1', undefined, { audience: { ...NOBODY, devices: ['tablet'] } })), []);
});

test('the test to pin on a page: the one the pass asked for, live in the page\'s own configuration, on this page, at this width', () => {
  const phone = experiment('m', undefined, { audience: { ...NOBODY, devices: ['mobile'] } });
  const r = reading(experiment('e1'), phone, experiment('blog', undefined, { pages: [{ on: 'path', match: 'starts-with', value: '/blogs/' }] }), experiment('geo', undefined, { audience: { ...NOBODY, countries: ['IE'] } }));
  assert.equal(('test' in pinnableHere(r, ['e1'], 'desktop', 'https://shop.test/')) && (pinnableHere(r, ['e1'], 'desktop', 'https://shop.test/') as { test: AbExperiment }).test.id, 'e1');
  assert.match((pinnableHere(r, ['m'], 'desktop', 'https://shop.test/') as { note: string }).note, /mobile only: no visit at this width/);
  assert.ok('test' in pinnableHere(r, ['m'], 'mobile', 'https://shop.test/'));
  assert.match((pinnableHere(r, ['blog'], 'desktop', 'https://shop.test/') as { note: string }).note, /does not run on this page/);
  assert.match((pinnableHere(r, ['geo'], 'desktop', 'https://shop.test/') as { note: string }).note, /^audience: visitors from IE only/);
  assert.match((pinnableHere(r, ['gone'], 'desktop', 'https://shop.test/') as { note: string }).note, /not live in the page's own configuration/);
  // In preview on the page now, though live in the pass: never pinned.
  assert.match((pinnableHere(reading(experiment('e1', undefined, { preview: true })), ['e1'], 'desktop', 'https://shop.test/') as { note: string }).note, /in preview/);
});

test('a pinned address always carries both parameters, and is never made for a test in preview', () => {
  const e = experiment('exp-1');
  const u = new URL(pinUrl('https://shop.test/pages/x?ref=a#top', e, 'exp-1-b'));
  assert.equal(u.searchParams.get(PIN_PREVIEW_PARAM), 'exp-1');
  assert.equal(u.searchParams.get(PIN_VERSION_PARAM), 'exp-1-b');
  assert.equal(u.searchParams.get('ref'), 'a');
  assert.equal(u.hash, '');
  assert.equal(u.pathname, '/pages/x');
  // Parameters already in the address are replaced, never doubled or left alone.
  const again = new URL(pinUrl(`https://shop.test/?${PIN_VERSION_PARAM}=other&${PIN_PREVIEW_PARAM}=other`, e, 'exp-1-a'));
  assert.deepEqual(again.searchParams.getAll(PIN_VERSION_PARAM), ['exp-1-a']);
  assert.deepEqual(again.searchParams.getAll(PIN_PREVIEW_PARAM), ['exp-1']);
  assert.throws(() => pinUrl('https://shop.test/', { ...e, preview: true }, 'exp-1-b'), /in preview/);
  assert.throws(() => pinUrl('https://shop.test/', e, 'someone-else'), /not a version/);
  assert.throws(() => pinUrl('https://shop.test/', e, ''), /not a version/);
});

test("the tool's script must still read both parameters and mark its reports as a preview", () => {
  const good = { body: `const p=new URLSearchParams(location.search);p.get("ig-preview");p.get("igTg");fetch("https://api.intelligems.io/v3/track",{body:JSON.stringify({preview:isP?"true":"false"})})` };
  assert.deepEqual(pinSupport([good]), { ok: true });
  // Across the scripts the page loaded: the bundle and a part of it.
  assert.deepEqual(pinSupport([{ body: 'x("ig-preview")' }, { body: 'y("igTg");post("v3/track",{"preview":1})' }]), { ok: true });
  assert.deepEqual(pinSupport([{ body: good.body.replace('"ig-preview"', '"igp"') }]), { missing: ['it no longer reads ig-preview'] });
  assert.deepEqual(pinSupport([{ body: good.body.replace('"igTg"', '"tg"') }]), { missing: ['it no longer reads igTg'] });
  assert.deepEqual(pinSupport([{ body: good.body.replace('preview:', 'p:') }]), { missing: ['its reports carry no preview mark'] });
  assert.deepEqual(pinSupport([]), { missing: ['it no longer reads ig-preview', 'it no longer reads igTg', 'its reports carry no preview mark'] });
});

test("a report of the visit is a preview's only when it says so, every time it says it", () => {
  assert.equal(previewMarked(JSON.stringify({ Detail: { eventType: 'page_view', preview: 'true' } })), true);
  assert.equal(previewMarked(JSON.stringify({ preview: true })), true);
  assert.equal(previewMarked(JSON.stringify({ Detail: { eventType: 'page_view', preview: 'false' } })), false);
  assert.equal(previewMarked(JSON.stringify({ Detail: { eventType: 'page_view' } })), false, 'no mark: not a preview');
  assert.equal(previewMarked(JSON.stringify([{ preview: 'true' }, { preview: 'true' }])), true);
  assert.equal(previewMarked(JSON.stringify([{ preview: 'true' }, { preview: 'false' }])), false);
  assert.equal(previewMarked(JSON.stringify([{ preview: 'true' }, { eventType: 'x' }])), true, 'one copy of the mark, and it says true');
  assert.equal(previewMarked(JSON.stringify({ payload: JSON.stringify({ preview: 'true' }) })), true, 'a JSON string inside JSON');
  assert.equal(previewMarked('eventType=page_view&preview=true'), true);
  assert.equal(previewMarked('eventType=page_view&preview=false'), false);
  assert.equal(previewMarked(null, 'https://api.intelligems.io/v3/track?preview=true'), true);
  assert.equal(previewMarked(JSON.stringify({ preview: 'true' }), 'https://api.intelligems.io/v3/track?preview=false'), false);
  assert.equal(previewMarked(null), false);
  assert.equal(previewMarked(''), false);
  assert.equal(previewMarked('\u0000binary'), false);
});

test('a report that lacks the mark says why: says not a preview, no mark, not readable, no body', () => {
  assert.equal(previewMarkOf(JSON.stringify({ Detail: { eventType: 'page_view', preview: 'true' } })), 'preview');
  assert.equal(previewMarkOf(JSON.stringify({ Detail: { eventType: 'page_view', preview: 'false' } })), 'not-preview');
  assert.equal(previewMarkOf(JSON.stringify([{ preview: 'true' }, { preview: 'false' }])), 'not-preview');
  assert.equal(previewMarkOf(JSON.stringify({ Detail: { eventType: 'heartbeat' } })), 'no-mark');
  assert.equal(previewMarkOf('eventType=heartbeat'), 'no-mark');
  assert.equal(previewMarkOf('eventType=page_view&preview=true'), 'preview');
  assert.equal(previewMarkOf('\u0000binary'), 'unreadable');
  assert.equal(previewMarkOf('{"cut off'), 'unreadable');
  assert.equal(previewMarkOf(null), 'no-body');
  assert.equal(previewMarkOf('  '), 'no-body');
  assert.equal(previewMarkOf(null, 'https://api.intelligems.io/v3/track?preview=true'), 'preview', 'the mark in the address');
  assert.equal(previewMarkOf(null, 'https://api.intelligems.io/v3/track?preview=false'), 'not-preview');
  // The kinds of event a report names, and nothing else out of it.
  assert.deepEqual(reportEvents(JSON.stringify({ Detail: { eventType: 'page_view', email: 'a@b.test' } })), ['page_view']);
  assert.deepEqual(reportEvents(JSON.stringify([{ event: 'a' }, { type: 'b' }, { event_type: 'c' }, { name: 'Jane Doe' }])), ['a', 'b', 'c']);
  assert.deepEqual(reportEvents(JSON.stringify({ payload: JSON.stringify({ eventType: 'inner' }) })), ['inner']);
  assert.deepEqual(reportEvents('eventType=heartbeat&preview=true'), ['heartbeat']);
  assert.deepEqual(reportEvents(JSON.stringify({ eventType: 'has spaces, so not an event name' })), []);
  assert.deepEqual(reportEvents(null), []);
});

const seen = (mark: ReportSeen['mark'], events: string[], how: ReportSeen['how'] = 'route'): ReportSeen =>
  ({ mark, where: 'api.intelligems.io/v3/track', method: 'POST', how, type: 'application/json', bytes: 120, events });

test('a pinned visit is used when every page view says preview; consent and tracking reports may go without the mark', () => {
  // Gruns, 9 Dec 2026: 3 page views marked, 27 consent and tracking reports with no preview field at all.
  const gruns = [seen('preview', ['page_view']), seen('no-mark', ['consent']), seen('no-mark', ['custom_event', 'track', 'scrollDepth']), seen('preview', ['page_view'])];
  assert.equal(reportsCheck(gruns), null);
  assert.equal(reportStops(gruns[1]), null);
  // A page view with no mark, one that says it is not a preview, one the guard could not read: each stops it.
  assert.equal(reportsCheck([...gruns, seen('no-mark', ['page_view'])]), '1 of 5 report(s) of the visit not marked as a preview (1 a page view with no preview mark)');
  assert.equal(reportsCheck([...gruns, seen('not-preview', ['consent'])]), '1 of 5 report(s) of the visit not marked as a preview (1 says it is not a preview)');
  assert.equal(reportsCheck([...gruns, seen('unreadable', [])]), '1 of 5 report(s) of the visit not marked as a preview (1 not readable as JSON or a form)');
  assert.equal(reportsCheck([...gruns, seen('no-body', [])]), '1 of 5 report(s) of the visit not marked as a preview (1 with no body the browser could hand over)');
  assert.equal(reportsCheck([...gruns, seen('no-mark', [])]), '1 of 5 report(s) of the visit not marked as a preview (1 with no preview mark and no kind of event named)');
  assert.equal(reportStops(seen('no-mark', ['PageView'])), 'a page view with no preview mark', 'however the page view is spelled');
  // Nothing marked at all, or nothing to read: stops.
  assert.equal(reportsCheck([seen('no-mark', ['consent']), seen('no-mark', ['track'])]), 'none of the 2 report(s) of the visit marked as a preview');
  assert.equal(reportsCheck([]), "no report of the visit to read the preview mark from (the tool's script may have changed)");
});

test('a visit\'s reports in one line for the survey: marked, another kind with no field, stopping and why', () => {
  const gruns = [seen('preview', ['page_view']), seen('no-mark', ['consent']), seen('no-mark', ['custom_event', 'track']), seen('preview', ['page_view'])];
  assert.equal(reportsLine(gruns), 'reports: 4, 2 marked as a preview, 2 of another kind with no preview field, 0 stopping');
  assert.equal(reportsLine([...gruns, seen('no-mark', ['page_view']), seen('no-body', [])]), 'reports: 6, 2 marked as a preview, 2 of another kind with no preview field, 2 stopping (page_view, no event named)');
});

test('a bar under a name we do not know floats over the page; a section in its flow is the page\'s own', () => {
  for (const position of ['fixed', 'sticky', 'absolute']) assert.equal(floats({ position }), true, position);
  // Gruns, 9 Dec 2026: the buy box a test changes, static, 2128 pixels tall.
  for (const position of ['static', 'relative']) assert.equal(floats({ position }), false, position);
});

test("a bar under a name we do not know: named after the tool, or across half the screen; never a small button or the capture's own", () => {
  const c = (over: Partial<BarCandidate>): BarCandidate => ({ selector: '#x', position: 'fixed', box: '0,0 1280x48', z: '9', text: '', named: true, tool: false, wide: true, ...over });
  const none = new Set<string>();
  assert.equal(unknownBar(c({}), none), true, 'a wide bar named like a preview');
  assert.equal(unknownBar(c({ tool: true, wide: false, box: '0,0 120x40' }), none), true, 'named after the tool, however small');
  // Magic Mind, 9 Dec 2026: the chat bubble, fixed, 90x90.
  assert.equal(unknownBar(c({ selector: '#kodif-chat-widget', wide: false, box: '1346,806 90x90' }), none), false);
  assert.equal(unknownBar(c({ named: false }), none), false, 'not named like the bar');
  assert.equal(unknownBar(c({ position: 'static' }), none), false, "in the page's flow");
  assert.equal(unknownBar(c({}), new Set(['#x'])), false, "the capture's own page has it");
  // Act + Acre, 10 Dec 2026: a YouTube video named like a preview, far down the page, named afresh on each load.
  const video = c({ selector: '#youtube-7037', position: 'absolute', box: '15,2861 360x203', below: true });
  assert.equal(unknownBar(video, none), false, 'below the first screen, scrolling with the page');
  assert.equal(unknownBar({ ...video, below: false }, new Set(['#youtube-1234'])), false, 'the same thing under another number');
  assert.equal(unknownBar({ ...video, below: false }, none), true);
  assert.equal(unknownBar(c({ position: 'fixed', below: false }), new Set(['#y'])), true, 'still a bar: the page had nothing like it');
  assert.equal(barKey('div.gorgias-chat-key-16r9nbg'), 'div.gorgias-chat-key-0r0nbg');
});

test('a survey never stops; its table lists every visit, PASS or FAIL with every check, and counts by check', () => {
  const run = new PinRun(8, new Map(), true);
  run.stop('reports: 1 of 4 report(s) of the visit not marked as a preview');
  assert.equal(run.stopped, null);
  assert.equal(run.visitsLeft('shop.test'), 8);
  const at = { host: 'shop.test', url: 'https://shop.test/', vp: 'desktop' as const };
  run.noteSurvey({ ...at, what: 'version 1 of 2', problems: [], details: ['reports: 4, 4 marked as a preview, 0 of another kind with no preview field, 0 stopping'] });
  run.noteSurvey({ ...at, what: 'version 2 of 2', problems: ['bar: preview bar not removed: 1 element(s) named like the preview bar', 'reports: 1 of 4 report(s)'], details: ['may be the bar: #x · fixed · 0,0 1440x40'] });
  run.noteSurvey({ ...at, what: 'which blocks', problems: [], details: ['1 block(s) the test changes would be pictured'] });
  run.noteSurvey({ host: 'other.test', url: 'https://other.test/\n::error::x', vp: 'mobile', what: 'version 1 of 2', problems: ['reports: none of the 2 report(s) of the visit marked as a preview'], details: [] });
  const lines = surveyLines(run.surveyed);
  assert.equal(lines[0], '::notice title=Pinning survey::3 pinned visit(s) on 2 store(s): 1 passed every check, 2 failed one or more. The end of the log lists every check.');
  assert.ok(lines.includes('  https://shop.test/ (desktop)'));
  assert.ok(lines.includes('    version 1 of 2: PASS'));
  assert.ok(lines.some((l) => l.startsWith('    version 2 of 2: FAIL bar: preview bar not removed') && l.includes(' | reports: 1 of 4')));
  assert.ok(lines.includes('      may be the bar: #x · fixed · 0,0 1440x40'));
  assert.ok(lines.includes('    which blocks: PASS'));
  assert.equal(lines.at(-1), '  Failed, by check: bar 1 time(s) on 1 store(s); reports 2 time(s) on 2 store(s)');
  // Whatever a store's page holds never starts a line or breaks one.
  for (const l of lines.slice(1)) assert.ok(!l.startsWith('::') && !l.includes('\n'), l);
  assert.equal(surveyLines([]).at(-1), '  No pinned test was surveyed.');
  // Not a survey: one failed check stops the run, every store included.
  const real = new PinRun(8);
  real.stop('why');
  assert.equal(real.stopped, 'why');
  assert.equal(real.visitsLeft('other.test'), 0);
});

test("a survey's pictures rows: the verdict instead of PASS, and the tests counted by verdict with their pages", () => {
  const run = new PinRun(8, new Map(), true);
  const at = { url: 'https://shop.test/', problems: [] as string[], what: 'pictures' };
  run.noteSurvey({ ...at, host: 'shop.test', vp: 'desktop', what: 'version 1 of 2', details: [] });
  run.noteSurvey({ ...at, host: 'shop.test', vp: 'desktop', details: ['block 3 (banner): version 2 differs in 4.2% of the picture'], verdict: '1 block(s) look different between the versions on screen and the reading saw no change', pixels: 'unseen' });
  run.noteSurvey({ ...at, host: 'shop.test', vp: 'mobile', details: [], verdict: 'no block looks different between the versions on screen', pixels: 'same' });
  run.noteSurvey({ ...at, host: 'other.test\n::error::x', vp: 'desktop', details: [], verdict: 'no block looks different between the versions on screen', pixels: 'same' });
  const lines = surveyLines(run.surveyed);
  assert.ok(lines.includes('    pictures: 1 block(s) look different between the versions on screen and the reading saw no change'));
  assert.ok(lines.includes('      block 3 (banner): version 2 differs in 4.2% of the picture'));
  assert.ok(!lines.some((l) => l === '    pictures: PASS'));
  // Not a visit: the counts at the top are the visits'.
  assert.ok(lines[0].includes('::1 pinned visit(s) on 2 store(s): 1 passed every check'));
  const at2 = lines.indexOf('  Pictures compared, by test (3):');
  assert.ok(at2 > 0);
  assert.deepEqual(lines.slice(at2 + 1), [
    '    a block looks different on screen and the reading saw no change: 1 (shop.test desktop)',
    '    no block looks different on screen: 2 (shop.test mobile, other.test ::error::x desktop)',
  ]);
  for (const l of lines.slice(1)) assert.ok(!l.startsWith('::') && !l.includes('\n'), l);
});

test('reports not all marked: flagged once, every report listed with why, never its body', () => {
  const reports = [seen('preview', ['page_view']), seen('no-mark', ['heartbeat']), seen('preview', ['page_view'], 'list'), seen('no-body', [], 'list'), seen('no-mark', ['page_view', 'x\n::error::y'])];
  assert.equal(unmarkedSummary(reports), '1 with no body the browser could hand over, 1 a page view with no preview mark');
  const reason = reportsCheck(reports)!;
  assert.equal(reason, '2 of 5 report(s) of the visit not marked as a preview (1 with no body the browser could hand over, 1 a page view with no preview mark)');
  const run = new PinRun(8);
  const flag = { host: 'shop.test', url: 'https://shop.test/', vp: 'desktop' as const, reason, reports };
  run.flagReports(flag);
  run.flagReports({ ...flag, host: 'other.test' });
  assert.equal(run.reports?.host, 'shop.test', 'the first flag is kept');
  const lines = previewReportLines(run.reports!);
  assert.ok(lines[0].startsWith('::warning title=Reports not marked as a preview::shop.test (desktop): pinning stopped because'));
  assert.ok(lines.some((l) => l === `  Why:   ${reason}`));
  assert.ok(lines.some((l) => l.includes('1. marked as a preview · POST api.intelligems.io/v3/track · stopped by the route · application/json · 120 bytes · events: page_view')));
  assert.ok(lines.some((l) => l.includes('2. no preview field, allowed: not a page view · POST api.intelligems.io/v3/track · stopped by the route') && l.includes('events: heartbeat')));
  assert.ok(lines.some((l) => l.includes("4. STOPS: with no body the browser could hand over · POST api.intelligems.io/v3/track · stopped by the browser's list")));
  assert.ok(lines.some((l) => l.includes('5. STOPS: a page view with no preview mark')));
  // Whatever a report holds never starts a line or breaks one.
  for (const l of lines.slice(1)) assert.ok(!l.startsWith('::') && !l.includes('\n'), l);
});

test('a visit is kept only on the page asked for', () => {
  assert.equal(samePage('https://www.shop.test/pages/x/?ig-preview=1', 'https://shop.test/pages/x'), true);
  assert.equal(samePage('https://shop.test/pages/elsewhere', 'https://shop.test/pages/x'), false);
  assert.equal(samePage('https://other.test/pages/x', 'https://shop.test/pages/x'), false);
  assert.equal(samePage('not an address', 'https://shop.test/'), false);
});

test("what a block shows: a clock's digits do not count, a picture is its file whatever its size", () => {
  assert.equal(maskClock('Sale ends in 02:14:33'), 'Sale ends in #:#');
  assert.equal(maskClock('Ends in 2d 4h 13m 05s'), 'Ends in #');
  assert.equal(maskClock('02 Days 14 Hours 33 Minutes 05 Seconds left'), '# left');
  assert.equal(maskClock('Free returns within 30 days'), 'Free returns within 30 days', 'a number of days alone is content');
  assert.equal(pictureName('https://shop.test/cdn/shop/files/hero_1200x.jpg?v=3'), 'hero.jpg');
  assert.equal(pictureName('//cdn.shopify.com/s/files/1/hero_800x600@2x.JPG'), 'hero.jpg');
  assert.equal(pictureName('/files/hero.jpg?width=750'), 'hero.jpg');
  assert.equal(pictureName('data:image/gif;base64,R0lGOD'), 'data');
  const l: BlockLook = { text: 'Ends in 02:10', pictures: ['/a_400x.jpg'], style: 'h1:red' };
  assert.equal(lookKey(l), lookKey({ ...l, text: 'Ends in 02:09', pictures: ['/a_800x.jpg?v=2'] }));
  assert.notEqual(lookKey(l), lookKey({ ...l, style: 'h1:green' }));
  assert.notEqual(lookKey(l), lookKey({ ...l, pictures: ['/b.jpg'] }));
});

test('a block of a pinned rendering stands for the capture\'s: same type, then the nearest index, then the nearest position', () => {
  const b = (ref: string, index: number, typeHint: string, top: number) => ({ ref, index, typeHint, top });
  const ordinary = [b('b1', 1, 'header', 0), b('b2', 2, 'hero', 90), b('b3', 3, 'banner', 700), b('b4', 4, 'banner', 900), b('b5', 5, 'footer', 2000)];
  // The same page: each its own.
  assert.deepEqual([...matchBlocks(ordinary, ordinary)], ordinary.map((o) => [o.ref, o.ref]));
  // A block more at the top of the pinned page (its order shifted by one): matched by type and place, one for one.
  const shifted = [b('p1', 1, 'header', 0), b('p2', 2, 'announcement', 90), b('p3', 3, 'hero', 130), b('p4', 4, 'banner', 740), b('p5', 5, 'banner', 940), b('p6', 6, 'footer', 2040)];
  assert.deepEqual(Object.fromEntries(matchBlocks(ordinary, shifted)), { b1: 'p1', b2: 'p3', b3: 'p4', b4: 'p5', b5: 'p6' });
  // Two of a type, one left on the pinned page: the nearer one.
  assert.deepEqual(Object.fromEntries(matchBlocks(ordinary, [b('p1', 4, 'banner', 905)])), { b4: 'p1' });
  // Never another type, never too far away.
  assert.deepEqual([...matchBlocks([b('b1', 1, 'hero', 0)], [b('p1', 1, 'footer', 0)])], []);
  assert.deepEqual([...matchBlocks([b('b1', 1, 'hero', 0)], [b('p9', 9, 'hero', 0)])], []);
});

const look = (text: string, pictures: string[] = [], style = 's'): BlockLook => ({ text, pictures, style });
const HINTS = testHints(experiment('e1'));
const NONE = { texts: [], pictures: [] };

test("a frame shown in one version and not the other is a change, and the test's own styles say which block is its own", () => {
  // Alyahealth, 21 Dec 2026: the test hides a badge another company serves in a frame. No text, picture or colour differs.
  const hero = look('One Ingredient Naturally Potent.');
  const badge: BlockLook = { ...hero, frames: ['app.thefrontrowhealth.com'] };
  assert.notEqual(lookKey(badge), lookKey(hero));
  assert.equal(lookKey({ ...hero, frames: [] }), lookKey(hero));
  // A block read before frames were (an older capture's) keeps the key it had.
  assert.equal(lookKey(hero), 'One Ingredient Naturally Potent.\n\ns');
  const ordinary = { b1: look('Header'), b2: badge, b3: look('Rotating reviews 1') };
  const pinned = [{ b1: look('Header'), b2: { ...badge, aimed: true }, b3: look('Rotating reviews 2') }, { b1: look('Header'), b2: { ...hero, aimed: true }, b3: look('Rotating reviews 3') }];
  const aims = { texts: [], pictures: [], selectors: ['#iframe-frontrow-brand-sticker'] };
  assert.equal(hasHints(aims), true);
  assert.equal(hasHints(NONE), false);
  assert.deepEqual(chooseChanged({ refs: ['b1', 'b2', 'b3'], ordinary, pinned, hints: aims, others: NONE }), { refs: ['b2'], dealt: 0, note: null });
  // With a person's words that are nowhere on the page (the run of 16 Dec 2026): the styles still say which block.
  assert.deepEqual(chooseChanged({ refs: ['b1', 'b2', 'b3'], ordinary, pinned, hints: { ...aims, texts: ['the clinical choice badges are hidden'] }, others: NONE }).refs, ['b2']);
  // Styles that land in no block (a cart drawer, a ::after): no hint at all, so the test is chosen as one that says
  // nothing, as before there were selectors (Ben, 21 Dec 2026).
  const plain = { refs: ['b1', 'b2'], ordinary: { b1: look('Hero A'), b2: look('Reviews') }, pinned: [{ b1: look('Hero A'), b2: look('Reviews') }, { b1: look('Hero B'), b2: look('Reviews') }], others: NONE };
  const drawer = { texts: [], pictures: [], selectors: ['.cart-drawer'] };
  const landed = usedHints(drawer, plain.pinned.flatMap((p) => Object.values(p)));
  assert.deepEqual(landed, { texts: [], pictures: [], selectors: [] });
  assert.equal(hasHints(landed), false);
  assert.deepEqual(chooseChanged({ ...plain, hints: landed }), { refs: ['b1'], dealt: 0, note: null });
  assert.deepEqual(chooseChanged({ ...plain, hints: landed }), chooseChanged({ ...plain, hints: NONE }));
  // Found in a block somewhere: kept, with whatever else the test says. No selectors: the hints as they were.
  assert.equal(usedHints(aims, pinned.flatMap((p) => Object.values(p))), aims);
  assert.equal(usedHints(HINTS, []), HINTS);
  assert.deepEqual(usedHints({ ...drawer, texts: ['free shipping'] }, [look('x'), undefined]), { texts: ['free shipping'], pictures: [], selectors: [] });
  // Being aimed at is a hint, not a look: a block is not changed by it, and it means nothing without selectors.
  assert.equal(lookKey({ ...hero, aimed: true }), lookKey(hero));
  assert.equal(holdsHint({ ...hero, aimed: true }, NONE), false);
  assert.equal(holdsHint(hero, aims), false);
});

test("the blocks a test changes: those that hold what it says it changes, and what another test changes is left out", () => {
  assert.deepEqual(HINTS, { texts: ['free shipping over $50', 'free returns, always'], pictures: [] });
  assert.equal(holdsHint(look('Header  FREE SHIPPING over $50 today'), HINTS), true);
  assert.deepEqual(testHints(experiment('e1', [{ kind: 'image', from: 'https://x/hero_600x.jpg', to: 'https://x/new.jpg?v=1' }])).pictures, ['hero.jpg', 'new.jpg']);
  const ordinary = { b1: look('Header'), b2: look('Free shipping over $50'), b3: look('Rotating reviews 1') };
  // Version 1 (the control) is what the capture was dealt; b3 moves by itself in every visit.
  const pinned = [{ b1: look('Header'), b2: look('Free shipping over $50'), b3: look('Rotating reviews 2') }, { b1: look('Header'), b2: look('Free returns, always'), b3: look('Rotating reviews 3') }];
  assert.deepEqual(chooseChanged({ refs: ['b1', 'b2', 'b3'], ordinary, pinned, hints: HINTS, others: NONE }), { refs: ['b2'], dealt: 0, note: null });
  // No block that changes holds the test's text: nothing, rather than the wrong block.
  assert.match(chooseChanged({ refs: ['b1', 'b3'], ordinary, pinned, hints: HINTS, others: NONE }).note!, /holds what the test changes/);
  // A test that says nothing (its own script): another test's block is left out, and that test was dealt again.
  const others = { texts: ['10% off your first order'], pictures: [] };
  const o2 = { b1: look('Old headline'), b3: look('10% off your first order') };
  const p2 = [{ b1: look('Old headline'), b3: look('Welcome back') }, { b1: look('New headline'), b3: look('10% off your first order') }];
  assert.deepEqual(chooseChanged({ refs: ['b1', 'b3'], ordinary: o2, pinned: p2, hints: NONE, others }), { refs: ['b1'], dealt: 0, note: null });
  // Without that hint, the two cannot be told apart: left alone rather than guessed.
  assert.match(chooseChanged({ refs: ['b1', 'b3'], ordinary: o2, pinned: p2, hints: NONE, others: NONE }).note!, /cannot be told/);
});

test('more than three blocks change with no hint: left alone; at most two are pictured; nothing alike: left alone', () => {
  const refs = ['b1', 'b2', 'b3', 'b4'];
  const ordinary = Object.fromEntries(refs.map((r) => [r, look(`${r} a`)]));
  const pinned = [ordinary, Object.fromEntries(refs.map((r) => [r, look(`${r} b`)]))];
  assert.match(chooseChanged({ refs, ordinary, pinned, hints: NONE, others: NONE }).note!, /4 blocks change/);
  assert.deepEqual(chooseChanged({ refs: refs.slice(0, 3), ordinary, pinned, hints: NONE, others: NONE }), { refs: ['b1', 'b2'], dealt: 0, note: null });
  // The test changes nothing at all.
  assert.match(chooseChanged({ refs, ordinary, pinned: [ordinary, ordinary], hints: NONE, others: NONE }).note!, /changes no block/);
  // No version looks like the capture (it was read in another state): nothing can be told apart.
  const strange = Object.fromEntries(refs.map((r) => [r, look(`${r} c`)]));
  assert.match(chooseChanged({ refs: ['b1'], ordinary: strange, pinned, hints: NONE, others: NONE }).note!, /no version looks like the page as captured/);
  // A block with no counterpart in one rendering is not compared.
  assert.match(chooseChanged({ refs: ['b1'], ordinary, pinned: [ordinary, {}], hints: NONE, others: NONE }).note!, /changes no block/);
});

test('the version the capture shows: the one alike on every chosen block, and only when exactly one is', () => {
  const ordinary = { b1: look('A'), b2: look('X') };
  assert.equal(dealtVersion(['b1', 'b2'], ordinary, [{ b1: look('B'), b2: look('Y') }, { b1: look('A'), b2: look('X') }]), 1);
  // Three versions, two of them alike on the block: the capture shows one of them, which one cannot be told.
  const three = [{ b1: look('A') }, { b1: look('A') }, { b1: look('C') }];
  assert.equal(dealtVersion(['b1'], ordinary, three), null);
  assert.deepEqual(chooseChanged({ refs: ['b1'], ordinary, pinned: three, hints: NONE, others: NONE }), { refs: ['b1'], dealt: null, note: null });
  assert.equal(dealtVersion([], ordinary, three), null);
  assert.equal(dealtVersion(['b1'], ordinary, [{ b1: look('B') }, { b1: look('C') }]), null);
});

test("other tests' hints leave out what the pinned test also says, and tests in preview or elsewhere", () => {
  const mine = experiment('e1');
  const r = reading(
    mine,
    experiment('e2', [{ kind: 'text', from: ['Free shipping over $50'], to: ['Shop the sale'] }]),
    experiment('e3', [{ kind: 'text', from: ['Preview only text'], to: ['x y z w'] }], { preview: true }),
    experiment('e4', [{ kind: 'text', from: ['On blogs'], to: ['Blog words'] }], { pages: [{ on: 'path', match: 'starts-with', value: '/blogs/' }] }),
  );
  assert.deepEqual(otherHints(r, mine, 'https://shop.test/'), { texts: ['shop the sale'], pictures: [] });
});

test("a run's pinned visits: eight a store a day less those the ledger counts, and a failed check stops them all", () => {
  const run = new PinRun(8, new Map([['www.shop.test', 6]]));
  assert.equal(run.visitsLeft('shop.test'), 2);
  assert.equal(run.visitsLeft('other.test'), 8);
  assert.equal(run.take('SHOP.test'), true);
  assert.equal(run.take('shop.test'), true);
  assert.equal(run.take('shop.test'), false);
  assert.equal(run.visitsLeft('shop.test'), 0);
  run.stop('no preview widget found');
  run.stop('a later reason');
  assert.equal(run.stopped, 'no preview widget found');
  assert.equal(run.visitsLeft('other.test'), 0, 'every store, for the rest of the run');
  assert.equal(run.take('other.test'), false);
});

test('a preview bar that was not removed: flagged once, as an annotation and a list of what may be the bar, page text kept to one safe line', () => {
  const run = new PinRun(8);
  const flag = {
    host: 'shop.test', url: 'https://shop.test/', vp: 'desktop' as const, reason: "1 element(s) named like the preview bar that the capture's own page did not have",
    candidates: [
      { selector: '#shop-preview-strip', position: 'fixed', box: '0,0 1280x48', z: '99999', text: 'Intelligems preview\n::error::not a command', named: true, tool: true, wide: true },
      { selector: 'div.sticky-header', position: 'sticky', box: '0,0 1280x90', z: '10', text: '', named: false, tool: false, wide: true },
    ],
  };
  run.flagBar(flag);
  run.flagBar({ ...flag, host: 'other.test' });
  assert.equal(run.bar?.host, 'shop.test', 'the first flag is kept');
  const lines = previewBarFlagLines(run.bar!);
  assert.ok(lines[0].startsWith('::warning title=Preview bar not removed::shop.test (desktop):'));
  assert.ok(!lines[0].includes('Intelligems preview'), 'the annotation holds no page text');
  assert.ok(lines.some((l) => l.includes('1. #shop-preview-strip · fixed · 0,0 1280x48 · z 99999 · named like the tool')));
  assert.ok(lines.some((l) => l.includes('2. div.sticky-header · sticky')));
  // Page text never starts a line, and never carries a line break into the log.
  for (const l of lines.slice(1)) assert.ok(!l.startsWith('::') && !l.includes('\n'), l);
  assert.ok(lines.some((l) => l.includes('--preview-bar "<selector>"')));
  assert.ok(previewBarFlagLines({ ...flag, candidates: [] }).some((l) => l.includes('nothing fixed to the screen')));
});

test('a part a person clicked is found again: by its section id at any width, else the same type nearest its place at its own width', async () => {
  const { placeOfPart } = await import('./ab-pin-visit.js');
  const place = (ref: string, index: number, typeHint: string, top: number, id: string | null = null) => ({ ref, index, typeHint, top, id, file: null, width: 1440, height: 400, text: '' });
  const places = [place('a', 0, 'header', 0), place('b', 1, 'hero', 120, 'shopify-section-hero'), place('c', 2, 'product', 700), place('d', 5, 'product', 2400)];
  const part = (over: object) => ({ viewport: 'desktop' as const, elementId: null, type: 'product', index: 2, top: 700, text: '', ...over });
  assert.equal(placeOfPart(places, part({ elementId: 'shopify-section-hero', type: 'x' }), 'mobile')?.ref, 'b', 'its id, at the other width too');
  assert.equal(placeOfPart(places, part({ index: 3 }), 'desktop')?.ref, 'c', 'the nearest of its type');
  assert.equal(placeOfPart(places, part({}), 'mobile'), null, 'by place only at the width it was clicked at');
  assert.equal(placeOfPart(places, part({ index: 9 }), 'desktop'), null, 'never one far from where it was');
  assert.equal(placeOfPart(places, part({ type: 'footer' }), 'desktop'), null);
});
