// Pictures of each version of an A/B test that needs the testing tool to show its versions (AB-09): the rules, with
// no browser, so src/ab-pin.test.ts checks them all. src/ab-pin-visit.ts makes the visits.
//
// A content test whose versions run the tool's own code (an edited text, a swapped image, a script of its own) cannot
// be shown by its classes in the page already open (src/ab-versions.ts). The owner said on 9 Dec 2026 that we may
// "pin" such a test instead (the brief's question 4): open the page once per version with the tool's preview link,
// ?ig-preview=<test id>&igTg=<version id>, so the tool shows that version and marks the visit as a preview, which its
// results leave out. Only when asked for (npm run ab-capture -- --pin), never in the crawl. Its rules
// (docs/AB-PINNING.md), each kept here or in src/ab-pin-visit.ts:
//
//   - never igTg alone, and only a live test, never one in preview: pinUrl, the one way a pinned address is made;
//   - the tracking block of src/ab-guard.ts stays on, in every visit;
//   - no preview bar is left on the page before any picture: one by a name in PREVIEW_WIDGET_SELECTORS
//     (src/ab-tools.ts) is hidden, and one that will not hide, or something named like it that floats over the page
//     (fixed, sticky or absolute: floats) and that the capture's own page did not have, stops pinning; no bar at all
//     is clean (9 Dec 2026, the first run's stores showed none), and a section in the page's flow is the page's own;
//   - the script must still read ig-preview and igTg and still mark what it reports as a preview: pinSupport before
//     any visit, and in each visit, before any picture, its reports show a preview (reportsCheck): every page view
//     marked, none that says it is not a preview, none the guard could not read; other kinds that never carry the
//     mark (consent, tracking events) may go without it (9 Dec 2026, Gruns' log);
//   - a test's audience is never got round: a device rule decides the widths visited, any other rule is written
//     down and the test left alone (audienceRule);
//   - other live tests on the page are dealt a version as usual: only the blocks the pinned test changes are pictured
//     (chooseChanged).
import type { AbChange, AbExperiment, AbReading } from '../web/src/contracts/ab-tests.js';
import type { ReportSeen } from './ab-guard.js';
import { PIN_PREVIEW_PARAM, PIN_VERSION_PARAM, TEST_REPORT_ADDRESSES, type PreviewMark } from './ab-tools.js';
import { classPlan, runsHere } from './ab-versions.js';

type ViewportName = 'desktop' | 'mobile';

/**
 * The most a pinned test gets: its versions (all of them are visited), the blocks it changes that are pictured, the
 * blocks that may change with no hint from the test of which ones it changes, the pictures one visit takes before the
 * blocks are chosen, the time for one visit, and how far apart (in block order) a block of the pinned page may be from
 * the capture's block it stands for.
 */
export const AB_PIN_LIMITS = { variations: 4, blocks: 2, unhinted: 3, shotsPerVisit: 4, visitMs: 90_000, matchReach: 3 };

/**
 * Changes never pinned: prices, shipping and offers are never shown (the brief, "What we show"), and a redirect, a
 * split address, a theme or a template is another page, not a block of this one.
 */
const NEVER_PINNED = new Set<AbChange['kind']>(['price', 'shipping', 'offer', 'redirect', 'theme', 'template']);

/** Whether a test may be pinned anywhere: yes, or a few words on why not. Where it runs and for whom is pinnableHere's. */
export function pinCheck(e: AbExperiment): { ok: true } | { note: string } {
  if (e.preview) return { note: 'a test in preview is never pinned' };
  if (e.type !== 'content') return { note: `a ${e.type} test is never pinned` };
  if (e.variations.length < 2 || e.variations.length > AB_PIN_LIMITS.variations) return { note: `a test with ${e.variations.length} version(s) left alone` };
  if (e.variations.some((v) => v.changes.some((c) => NEVER_PINNED.has(c.kind)))) {
    return { note: 'a test that changes prices, shipping, an offer, the address, the theme or the template is never pinned' };
  }
  // Classes alone: pictured on the page already open, with no visit (src/ab-versions.ts).
  if ('plan' in classPlan(e)) return { note: 'a test whose versions are classes only is pictured without the tool' };
  return { ok: true };
}

/**
 * A rule of the test's audience other than a device, in words, or null. Such a test is left alone: the crawler never
 * pretends to be elsewhere or someone else (docs/AB-PINNING.md), it writes the rule down instead.
 */
export function audienceRule(e: AbExperiment): string | null {
  const a = e.audience;
  const parts = [
    ...(a.countries.length ? [`visitors from ${a.countries.join(', ')} only`] : []),
    ...(a.excludedCountries.length ? [`not visitors from ${a.excludedCountries.join(', ')}`] : []),
    ...a.rules,
  ];
  return parts.length ? `audience: ${parts.join('; ')}` : null;
}

/** The widths a test runs at, so the widths visited for it: both, unless its audience names devices. */
export function pinViewports(e: AbExperiment): ViewportName[] {
  const devices = e.audience.devices.map((d) => d.toLowerCase());
  return (['desktop', 'mobile'] as const).filter((vp) => !devices.length || devices.includes(vp));
}

/**
 * The test to pin on this page at this width: the first of `wanted` (the tests the tests pass found pinnable, by
 * id) that the capture's own configuration carries, live, pinnable, running on this page, for every visitor, at
 * this width. Otherwise a few words on why none.
 */
export function pinnableHere(reading: AbReading, wanted: readonly string[], vp: ViewportName, pageUrl: string): { test: AbExperiment } | { note: string } {
  for (const id of wanted) {
    const e = reading.experiments.find((x) => x.id === id);
    if (!e) continue;
    const check = pinCheck(e);
    if ('note' in check) return check;
    if (!runsHere(e.pages, pageUrl)) return { note: 'a test that does not run on this page' };
    const rule = audienceRule(e);
    if (rule) return { note: `${rule}: left alone` };
    if (!pinViewports(e).includes(vp)) return { note: `a test for ${e.audience.devices.join(', ')} only: no visit at this width` };
    return { test: e };
  }
  return { note: wanted.length ? "the test is not live in the page's own configuration" : 'no test to pin' };
}

/**
 * The one way a pinned address is made: the page, with both parameters, the test's id and the version's. Throws for a
 * test in preview (its link would show work the store has not released) and for a version that is not the test's.
 */
export function pinUrl(pageUrl: string, test: Pick<AbExperiment, 'id' | 'preview' | 'variations'>, variationId: string): string {
  if (test.preview) throw new Error('a test in preview is never pinned');
  if (!test.id || !variationId || !test.variations.some((v) => v.id === variationId)) throw new Error('not a version of this test');
  const u = new URL(pageUrl);
  u.hash = '';
  u.searchParams.delete(PIN_PREVIEW_PARAM);
  u.searchParams.delete(PIN_VERSION_PARAM);
  u.searchParams.set(PIN_PREVIEW_PARAM, test.id);
  u.searchParams.set(PIN_VERSION_PARAM, variationId);
  return u.href;
}

/**
 * Whether the tool's script, as the capture's own visit received it, still reads both parameters and still marks
 * what it reports as a preview (it changes with every build). Read from the bodies the browser kept; nothing is
 * fetched. Missing anything: no pinned visit.
 */
export function pinSupport(scripts: readonly { body: string }[]): { ok: true } | { missing: string[] } {
  const body = scripts.map((s) => s.body).join('\n');
  const missing: string[] = [];
  if (!body.includes(PIN_PREVIEW_PARAM)) missing.push(`it no longer reads ${PIN_PREVIEW_PARAM}`);
  if (!body.includes(PIN_VERSION_PARAM)) missing.push(`it no longer reads ${PIN_VERSION_PARAM}`);
  const reports = TEST_REPORT_ADDRESSES.some((a) => body.includes(a.slice(a.indexOf('/') + 1)));
  if (!reports || !/["'`]?\bpreview["'`]?\s*:/.test(body)) missing.push('its reports carry no preview mark');
  return missing.length ? { missing } : { ok: true };
}

/** The page asked for, and no other: the same host (www or not) and the same path. */
export function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const host = (u: URL) => u.hostname.toLowerCase().replace(/^www\./, '');
    const page = (u: URL) => (u.pathname.replace(/\/+$/, '') || '/').toLowerCase();
    return host(x) === host(y) && page(x) === page(y);
  } catch {
    return false;
  }
}

// ---- What a block shows ----

/**
 * What a block shows, as far as a version can change it (readLooks): its visible text, its visible pictures, the
 * colours and type of its headings, buttons and links, and the embedded frames it shows, by their host (`frames`,
 * 21 Dec 2026: alyahealth's test hides a doctor-endorsement badge another company serves in a frame, which has no
 * text, picture or colour of the page's own, so both versions read alike). `aimed`: the block holds a part of the
 * page the test's own styles or edits name (readAimed), in a pinned rendering only.
 */
export type BlockLook = { text: string; pictures: string[]; style: string; frames?: string[]; aimed?: boolean };

const UNIT = String.raw`\d+\s*(?:d|h|m|s|hrs?|hours?|mins?|minutes?|secs?|seconds?|days?)\b`;
const CLOCK = /\b\d{1,2}(?:\s*:\s*\d{2}){1,2}\b/g;
const COUNTDOWN = new RegExp(String.raw`\b${UNIT}(?:[\s:,]*${UNIT})+`, 'gi');

/** A clock or a countdown's digits masked, so a block whose timer moved between two visits is not a change. "30 days" alone stays. */
export const maskClock = (text: string) => text.replace(CLOCK, '#:#').replace(COUNTDOWN, '#');

/** A picture by its file, whatever size the store's CDN serves it at: ".../hero_1200x.jpg?v=3" is "hero.jpg". */
export function pictureName(src: string): string {
  const s = src.trim();
  if (/^data:/i.test(s)) return 'data';
  let p = s;
  try {
    p = new URL(s, 'https://picture.invalid/').pathname;
  } catch {
    // as it is
  }
  const base = p.split('/').filter(Boolean).pop() ?? '';
  return base.toLowerCase().replace(/_(?:\d+x\d*|x\d+)(?=(?:@\dx)?\.\w+$)/, '').replace(/@\dx(?=\.\w+$)/, '');
}

/** A block's look as one string, two of which are equal when a shopper would see the same thing. */
export const lookKey = (l: BlockLook) => `${maskClock(l.text)}\n${l.pictures.map(pictureName).join(' ')}\n${l.style}${l.frames?.length ? `\n${l.frames.join(' ')}` : ''}`;

/** Where a block sits on its page, to find it again on another rendering of the page. */
export type BlockPlace = { ref: string; index: number; typeHint: string; top: number };

/**
 * The block of a pinned rendering that stands for each block of the capture, as the time machine finds one (the same
 * type, then the nearest index, then the nearest position), one for one and in page order: the second banner of the
 * capture is never paired with the first of the rendering while the second goes to the first. Only the same type, and
 * no further than `reach` places away: no match beats pairing a hero with a footer. Keyed by the capture's refs.
 */
export function matchBlocks(ordinary: readonly BlockPlace[], pinned: readonly BlockPlace[], reach = AB_PIN_LIMITS.matchReach): Map<string, string> {
  const out = new Map<string, string>();
  for (const type of new Set(ordinary.map((b) => b.typeHint))) {
    const o = ordinary.filter((b) => b.typeHint === type).sort((a, b) => a.index - b.index);
    const p = pinned.filter((b) => b.typeHint === type).sort((a, b) => a.index - b.index);
    // The most pairs in order, then the least distance (index first, position second): best[i][j] for o[i..] and p[j..].
    type Best = { pairs: number; cost: number; step: 'o' | 'p' | 'pair' | null };
    const best: Best[][] = Array.from({ length: o.length + 1 }, () => Array.from({ length: p.length + 1 }, () => ({ pairs: 0, cost: 0, step: null })));
    const better = (a: { pairs: number; cost: number }, b: { pairs: number; cost: number }) => a.pairs > b.pairs || (a.pairs === b.pairs && a.cost < b.cost);
    for (let i = o.length - 1; i >= 0; i--) {
      for (let j = p.length - 1; j >= 0; j--) {
        let pick: Best = { ...best[i + 1][j], step: 'o' };
        if (better(best[i][j + 1], pick)) pick = { ...best[i][j + 1], step: 'p' };
        const di = Math.abs(o[i].index - p[j].index);
        if (di <= reach) {
          const pair = { pairs: best[i + 1][j + 1].pairs + 1, cost: best[i + 1][j + 1].cost + di * 1e6 + Math.abs(o[i].top - p[j].top), step: 'pair' as const };
          if (better(pair, pick)) pick = pair;
        }
        best[i][j] = pick;
      }
    }
    for (let i = 0, j = 0; i < o.length && j < p.length; ) {
      const step = best[i][j].step;
      if (step === 'pair') out.set(o[i++].ref, p[j++].ref);
      else if (step === 'p') j++;
      else i++;
    }
  }
  return out;
}

// ---- Which blocks the test changes ----

/**
 * What a test says it changes, where its configuration says so: texts (lower case, at most 80 characters), pictures
 * (by file), and the parts of the page its own styles and edits name, as CSS selectors (src/ab-targets.ts
 * aimSelectors): a block holds those when a pinned rendering found one of them in it (BlockLook.aimed).
 */
export type Hints = { texts: string[]; pictures: string[]; selectors?: string[] };

/** Whether a test says anything about what it changes. */
export const hasHints = (h: Hints): boolean => h.texts.length + h.pictures.length + (h.selectors?.length ?? 0) > 0;

const hintText = (s: string) => s.replace(/…$/, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80);

export function testHints(e: AbExperiment): Hints {
  const texts = new Set<string>();
  const pictures = new Set<string>();
  for (const v of e.variations) {
    for (const c of v.changes) {
      if (c.kind === 'text') for (const t of [...c.from, ...c.to]) if (hintText(t).length >= 4) texts.add(hintText(t));
      if (c.kind === 'image') for (const s of [c.from, c.to]) if (s && pictureName(s) && pictureName(s) !== 'data') pictures.add(pictureName(s));
    }
  }
  return { texts: [...texts], pictures: [...pictures] };
}

/** What the page's other live tests say they change, less anything the pinned test says too. */
export function otherHints(reading: AbReading, pinned: AbExperiment, pageUrl: string): Hints {
  const mine = testHints(pinned);
  const texts = new Set<string>();
  const pictures = new Set<string>();
  for (const e of reading.experiments) {
    if (e.id === pinned.id || e.preview || !runsHere(e.pages, pageUrl)) continue;
    const h = testHints(e);
    for (const t of h.texts) if (!mine.texts.includes(t)) texts.add(t);
    for (const p of h.pictures) if (!mine.pictures.includes(p)) pictures.add(p);
  }
  return { texts: [...texts], pictures: [...pictures] };
}

/**
 * The hints to choose by, once every version was read: a test's selectors count only when a rendering found one of
 * their parts in a block. Where none did, they are dropped, so a test whose only hint they were is chosen as one
 * that says nothing (the no-hint rules, and its pictures compared without asking for a hinted block).
 */
export function usedHints(h: Hints, looks: readonly (BlockLook | undefined)[]): Hints {
  return !h.selectors?.length || looks.some((l) => l?.aimed === true) ? h : { ...h, selectors: [] };
}

export function holdsHint(l: BlockLook, h: Hints): boolean {
  const text = l.text.replace(/\s+/g, ' ').toLowerCase();
  const names = l.pictures.map(pictureName);
  return h.texts.some((t) => text.includes(t)) || h.pictures.some((p) => names.includes(p)) || (!!h.selectors?.length && l.aimed === true);
}

export type ChangedInput = {
  /** The capture's pictured blocks, in page order. */
  refs: readonly string[];
  /** How each looked in the capture. */
  ordinary: Readonly<Record<string, BlockLook>>;
  /** How each looked in each version's pinned rendering, in the test's order of versions; missing where no block stood for it. */
  pinned: readonly Readonly<Record<string, BlockLook | undefined>>[];
  hints: Hints;
  /** What the page's other live tests change (otherHints). */
  others: Hints;
  limits?: { blocks: number; unhinted: number };
};

/**
 * The version whose pinned rendering looks like the capture on every one of these blocks: the one the capture's own
 * visit was dealt. Null when none does, or more than one.
 */
export function dealtVersion(refs: readonly string[], ordinary: ChangedInput['ordinary'], pinned: ChangedInput['pinned']): number | null {
  if (!refs.length) return null;
  const alike = pinned.flatMap((p, k) => (refs.every((r) => p[r] && ordinary[r] && lookKey(p[r]!) === lookKey(ordinary[r])) ? [k] : []));
  return alike.length === 1 ? alike[0] : null;
}

/**
 * The blocks the pinned test changes, at most `blocks`, and the version the capture shows (dealtVersion), or a few
 * words on why none. A block changes when it looks different in one version's rendering from another's. Then:
 *
 *   - when the test says what it changes (a text, a picture), only blocks that hold it;
 *   - otherwise blocks that hold what another live test changes are left out (that test was dealt again on each
 *     visit), and more than `unhinted` changing blocks leave the test alone: no telling which are its own;
 *   - what changes for another reason (another test dealt again, something that moves by itself) looks different from
 *     the capture even in the version the capture was dealt, so it is dropped: the versions that look like the capture
 *     on the most blocks lead, and only blocks where every leader looks like the capture are kept. When no version
 *     looks like the capture anywhere, nothing can be told apart and the test is left alone.
 */
export function chooseChanged(input: ChangedInput): { refs: string[]; dealt: number | null; note: string | null } {
  const limits = input.limits ?? { blocks: AB_PIN_LIMITS.blocks, unhinted: AB_PIN_LIMITS.unhinted };
  const { ordinary, pinned } = input;
  const none = (note: string) => ({ refs: [], dealt: null, note });
  const keyOf = new Map<BlockLook, string>();
  const key = (l: BlockLook) => keyOf.get(l) ?? (keyOf.set(l, lookKey(l)), keyOf.get(l)!);
  let cands = input.refs.filter((r) => ordinary[r] && pinned.length > 1 && pinned.every((p) => p[r]) && new Set(pinned.map((p) => key(p[r]!))).size > 1);
  if (!cands.length) return none('a test that changes no block of this page');
  const holds = (h: Hints) => (r: string) => [ordinary[r], ...pinned.map((p) => p[r]!)].some((l) => holdsHint(l, h));
  if (hasHints(input.hints)) {
    cands = cands.filter(holds(input.hints));
    if (!cands.length) return none('no block that changes holds what the test changes');
  } else {
    cands = cands.filter((r) => !holds(input.others)(r));
    if (!cands.length) return none('a test that changes only blocks another test changes');
    if (cands.length > limits.unhinted) return none(`${cands.length} blocks change and the test does not say which are its own: left alone`);
  }
  const same = (k: number, r: string) => key(pinned[k][r]!) === key(ordinary[r]);
  const matches = pinned.map((_, k) => cands.filter((r) => same(k, r)).length);
  const best = Math.max(...matches);
  if (best === 0) return none('no version looks like the page as captured: left alone');
  const leaders = matches.flatMap((m, k) => (m === best ? [k] : []));
  const kept = cands.filter((r) => leaders.every((k) => same(k, r)));
  if (!kept.length) return none("the test's blocks cannot be told from others that change: left alone");
  const refs = kept.slice(0, limits.blocks);
  return { refs, dealt: dealtVersion(refs, ordinary, pinned), note: null };
}

// ---- One run's pinned visits ----

const storeOf = (host: string) => host.trim().toLowerCase().replace(/^www\./, '');

/**
 * What a pinned test that was not visited because pinning had stopped says, in the ledger and the log. The capture
 * plan reads it back: such a test gets its try back (src/ab-capture-plan.ts notReallyTried).
 */
export const PIN_STOPPED = 'pinning stopped for this run';

/**
 * What one run of ab-capture may still pin: visits left for each store today (AB_CAPTURE_LIMITS.pinnedVisitsPerStore,
 * less those the ledger counts for today), and whether pinning stopped. One failed safety check in any visit stops it
 * for the rest of the run, every store included, and `stopped` says why.
 *
 * A survey (ab-capture --survey, Ben, 9 Dec 2026: one run that shows every problem at once): no check stops it; every
 * check of every visit is written down in `surveyed`, and ab-capture lists them at the end (surveyLines). Nothing a
 * survey makes is kept and no try is spent; the visits still count against each store's day, and the guard stops
 * every report as always.
 */
export class PinRun {
  stopped: string | null = null;
  private readonly left = new Map<string, number>();
  /** Every check of every visit of a survey, in the order made. */
  readonly surveyed: SurveyRow[] = [];

  constructor(readonly perStore: number, usedToday: ReadonlyMap<string, number> = new Map(), readonly survey = false) {
    for (const [host, used] of usedToday) this.left.set(storeOf(host), Math.max(0, perStore - used));
  }

  noteSurvey(row: SurveyRow): void {
    this.surveyed.push(row);
  }

  visitsLeft(host: string): number {
    return this.stopped ? 0 : (this.left.get(storeOf(host)) ?? this.perStore);
  }

  /** One visit about to be made: false when none is left. */
  take(host: string): boolean {
    const n = this.visitsLeft(host);
    if (n <= 0) return false;
    this.left.set(storeOf(host), n - 1);
    return true;
  }

  /** A survey never stops: what failed is in `surveyed` instead. */
  stop(why: string): void {
    if (this.survey) return;
    this.stopped ??= why;
  }

  /**
   * Set when a pinned page's preview bar could not be taken out of the pictures (9 Dec 2026, Ben: "flag it so we know
   * that it failed to remove the bar. That way we can assist it"). That visit also stops pinning, as every failed check
   * does; ab-capture then flags it at the end of the run with what on the page may be the bar (previewBarFlagLines),
   * so a person can name it with --preview-bar. The first one is kept.
   */
  bar: PreviewBarFlag | null = null;

  flagBar(flag: PreviewBarFlag): void {
    this.bar ??= flag;
  }

  /**
   * Set when a visit's reports did not all say preview (9 Dec 2026, Ben: say why each one lacked the mark): ab-capture
   * lists every report of that visit at the end of the run (previewReportLines). The first one is kept.
   */
  reports: ReportsFlag | null = null;

  flagReports(flag: ReportsFlag): void {
    this.reports ??= flag;
  }
}

// ---- Reports of a visit that were not all marked as a preview ----

/** Where a visit's reports did not show a preview, why (reportsCheck), and every report of it as the guard stopped it. */
export type ReportsFlag = { host: string; url: string; vp: ViewportName; reason: string; reports: ReportSeen[] };

/** What each mark means, in the log's words. */
export const MARK_WORDS: Record<PreviewMark, string> = {
  preview: 'marked as a preview',
  'not-preview': 'says it is not a preview',
  'no-mark': 'with no preview mark',
  unreadable: 'not readable as JSON or a form',
  'no-body': 'with no body the browser could hand over',
};

/** The name Intelligems gives the report of a page view: the one report that always carries the preview mark. */
const PAGE_VIEW = /^page_?view$/i;

/** True for a report of a page view (it names the event). */
export const isPageView = (r: ReportSeen): boolean => r.events.some((e) => PAGE_VIEW.test(e));

/**
 * Why one report stops a pinned visit, in the log's words, or null when it lets it go on. Marked: goes on. Says it is
 * not a preview, or a body the guard could not read: stops. With no preview field: a page view stops, and so does a
 * report that names no kind of event; another kind goes on, because those never carry the field. On Gruns (9 Dec
 * 2026) the 3 page views of a pinned visit were marked and its 27 consent and tracking reports had no field at all.
 */
export function reportStops(r: ReportSeen): string | null {
  if (r.mark === 'preview') return null;
  if (r.mark !== 'no-mark') return MARK_WORDS[r.mark];
  if (isPageView(r)) return 'a page view with no preview mark';
  return r.events.length ? null : 'with no preview mark and no kind of event named';
}

/** The reports that stop a visit, counted by why: "2 a page view with no preview mark, 1 says it is not a preview". */
export function unmarkedSummary(reports: ReportSeen[]): string {
  const counts = new Map<string, number>();
  for (const r of reports) {
    const why = reportStops(r);
    if (why) counts.set(why, (counts.get(why) ?? 0) + 1);
  }
  return [...counts].map(([why, n]) => `${n} ${why}`).join(', ');
}

/**
 * Whether a visit's reports show it was a preview (Ben, 9 Dec 2026): at least one marked, and none that stops it
 * (reportStops). Null when they do, else why not. The guard stops every report either way: this only decides whether
 * the visit's pictures may be used.
 */
export function reportsCheck(reports: ReportSeen[]): string | null {
  if (!reports.length) return "no report of the visit to read the preview mark from (the tool's script may have changed)";
  const stops = reports.filter((r) => reportStops(r) !== null).length;
  if (stops) return `${stops} of ${reports.length} report(s) of the visit not marked as a preview (${unmarkedSummary(reports)})`;
  if (!reports.some((r) => r.mark === 'preview')) return `none of the ${reports.length} report(s) of the visit marked as a preview`;
  return null;
}

/** How many reports a flag lists. */
export const REPORTS_LISTED = 20;

/**
 * The flag ab-capture prints at the end of a run stopped because a visit's reports did not show a preview
 * (reportsCheck): a GitHub annotation (only our words and the store's host), then every report of the visit, in the
 * order stopped, with what it says about preview, whether it stopped the visit, and what tells its kind: never its body.
 */
export function previewReportLines(flag: ReportsFlag): string[] {
  const lines = [
    `::warning title=Reports not marked as a preview::${flag.host} (${flag.vp}): pinning stopped because the reports the testing tool tried to send did not show the visit was a preview. The guard stopped every one. The end of the log lists them.`,
    '',
    'FLAG: reports not marked as a preview, so pinning stopped for this run. The guard stopped every report: none reached the testing tool.',
    `  Page:  ${logSafe(flag.url, 200)} (${flag.vp})`,
    `  Why:   ${logSafe(flag.reason, 200)}`,
    '  The reports of the visit, in the order the guard stopped them:',
  ];
  flag.reports.slice(0, REPORTS_LISTED).forEach((r, i) => {
    const why = reportStops(r);
    const said = why ? `STOPS: ${why}` : r.mark === 'preview' ? MARK_WORDS.preview : 'no preview field, allowed: not a page view';
    lines.push(`    ${i + 1}. ${said} · ${logSafe(r.method, 10)} ${logSafe(r.where, 80)} · stopped by ${r.how === 'route' ? 'the route' : "the browser's list"} · ${logSafe(r.type, 60) || 'no content type'} · ${r.bytes} bytes${r.events.length ? ` · events: ${r.events.map((e) => logSafe(e, 40)).join(', ')}` : ''}`);
  });
  if (flag.reports.length > REPORTS_LISTED) lines.push(`    and ${flag.reports.length - REPORTS_LISTED} more`);
  lines.push(
    '  What it means: a page view must say preview; other kinds (consent, tracking events) never carry the field and may go',
    '  without it. "Says it is not a preview" means the tool counted the visit as a shopper\'s (docs/AB-PINNING.md).',
  );
  return lines;
}

// ---- A survey (ab-capture --survey) ----

/**
 * One line of a survey (PinRun.surveyed): a pinned visit ("version 1 of 2"), what came of a test before any visit or
 * once every version was seen ("which blocks"), each check that failed as `<check>: <why>`, and what helps read it.
 */
export type SurveyRow = {
  host: string; url: string; vp: ViewportName; what: string; problems: string[]; details: string[];
  /** Printed instead of PASS: the "pictures" row's verdict (src/ab-pixels.ts pixelRow). */
  verdict?: string;
  pixels?: PixelVerdict;
};

/** What comparing the pictures of a test's versions came to (src/ab-pixels.ts pixelRow). */
export type PixelVerdict = 'unseen' | 'seen' | 'moving' | 'same' | 'not-compared';

/** The survey's summary of the "pictures" rows, by verdict. */
const PIXEL_SUMMARY: Record<PixelVerdict, string> = {
  unseen: 'a block looks different on screen and the reading saw no change',
  seen: 'blocks look different on screen and the reading saw them',
  moving: 'only blocks that change on their own look different',
  same: 'no block looks different on screen',
  'not-compared': 'not compared',
};

/** A visit's reports in one line: how many marked, how many of another kind with no preview field, how many stop it. */
export function reportsLine(reports: ReportSeen[]): string {
  const marked = reports.filter((r) => r.mark === 'preview').length;
  const stopping = reports.filter((r) => reportStops(r) !== null);
  const kinds = [...new Set(stopping.flatMap((r) => (r.events.length ? r.events.slice(0, 2) : ['no event named'])))].slice(0, 5);
  return `reports: ${reports.length}, ${marked} marked as a preview, ${reports.length - marked - stopping.length} of another kind with no preview field, ${stopping.length} stopping${kinds.length ? ` (${kinds.map((k) => logSafe(k, 40)).join(', ')})` : ''}`;
}

/** One element that may be the preview bar, in one line. */
export const barLine = (c: BarCandidate): string => `${logSafe(c.selector, 120)} · ${c.position} · ${c.box}${c.named ? ' · named like the tool' : ''}`;

/**
 * The table ab-capture prints at the end of a survey: a GitHub notice with the counts (our words only), then each page
 * and width, each visit with PASS or FAIL and every check that failed, and how often each check failed.
 */
export function surveyLines(rows: SurveyRow[]): string[] {
  const visits = rows.filter((r) => r.what.startsWith('version '));
  const failed = visits.filter((r) => r.problems.length).length;
  const stores = new Set(rows.map((r) => r.host));
  const lines = [
    `::notice title=Pinning survey::${visits.length} pinned visit(s) on ${stores.size} store(s): ${visits.length - failed} passed every check, ${failed} failed one or more. The end of the log lists every check.`,
    '',
    'SURVEY: every check of every pinned visit, written down; none stopped the run. No picture was kept and no try was used.',
  ];
  if (!rows.length) lines.push('  No pinned test was surveyed.');
  const groups = new Map<string, SurveyRow[]>();
  for (const r of rows) {
    const key = `${r.host} ${r.url} ${r.vp}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  for (const group of groups.values()) {
    lines.push(`  ${logSafe(group[0].url, 200)} (${group[0].vp})`);
    for (const r of group) {
      lines.push(`    ${logSafe(r.what, 40)}: ${r.problems.length ? `FAIL ${r.problems.map((p) => logSafe(p, 220)).join(' | ')}` : r.verdict ? logSafe(r.verdict, 220) : 'PASS'}`);
      for (const d of r.details) lines.push(`      ${logSafe(d, 220)}`);
    }
  }
  const by = new Map<string, { times: number; stores: Set<string> }>();
  for (const r of rows) {
    for (const p of r.problems) {
      const check = p.split(':')[0];
      const seen = by.get(check) ?? { times: 0, stores: new Set<string>() };
      seen.times++;
      seen.stores.add(r.host);
      by.set(check, seen);
    }
  }
  if (by.size) lines.push(`  Failed, by check: ${[...by].map(([check, s]) => `${logSafe(check, 40)} ${s.times} time(s) on ${s.stores.size} store(s)`).join('; ')}`);
  else if (rows.length) lines.push('  Every check passed.');
  // The pictures of each test's versions, compared pixel by pixel: by verdict, with the pages and widths.
  const pictured = rows.filter((r) => r.pixels);
  if (pictured.length) {
    lines.push(`  Pictures compared, by test (${pictured.length}):`);
    for (const v of Object.keys(PIXEL_SUMMARY) as PixelVerdict[]) {
      const these = pictured.filter((r) => r.pixels === v);
      if (these.length) lines.push(`    ${PIXEL_SUMMARY[v]}: ${these.length} (${these.map((r) => `${logSafe(r.host, 60)} ${r.vp}`).join(', ')})`);
    }
  }
  return lines;
}

// ---- A preview bar that was not removed ----

/** An element of a pinned page that may be the testing tool's preview bar (barCandidates, in the page). */
export type BarCandidate = {
  selector: string; position: string; box: string; z: string; text: string;
  /** Named like the tool or a preview (intelligems, preview, ig-), and among those, after the tool itself (intelligems). */
  named: boolean; tool: boolean;
  /** At least half as wide as the screen, as a bar across it is. */
  wide: boolean;
  /**
   * Laid in the page (absolute) wholly below its first screen: it scrolls with the page, as a video or a picture does,
   * and a preview bar, which sits on the screen, never does (Act + Acre's YouTube video, 10 Dec 2026). Missing in a
   * candidate read before 10 Dec 2026.
   */
  below?: boolean;
};

/** Where and why a preview bar was not removed, and what on the page may be it. */
export type PreviewBarFlag = { host: string; url: string; vp: ViewportName; reason: string; candidates: BarCandidate[] };

/**
 * Out of the page's flow, as a preview bar is: fixed or stuck to the screen, or laid over the page. Something named
 * like the bar that only a version shows counts as a bar under a name we do not know only when it floats: a section in
 * the page's flow is the page's own (Gruns, 9 Dec 2026: the buy box a test changes, 2128 pixels tall, static).
 */
export const floats = (c: Pick<BarCandidate, 'position'>): boolean => c.position === 'fixed' || c.position === 'sticky' || c.position === 'absolute';

/**
 * Something on a pinned page taken for the preview bar under a name we do not know: named like the bar, floating on
 * the screen (not laid far down the page, below), not on the capture's own page (barKey), and either named after
 * the tool itself or at least half as wide as the screen. A small button named like a preview is the store's own
 * (Magic Mind's chat bubble, #kodif-chat-widget, 90x90, 9 Dec 2026), and a fixed one outside a block is made
 * transparent in every block picture anyway (page-script.ts hidePinned).
 */
export const unknownBar = (c: BarCandidate, own: ReadonlySet<string>): boolean =>
  c.named && floats(c) && !c.below && (c.tool || c.wide) && ![...own].some((s) => barKey(s) === barKey(c.selector));

/**
 * A candidate's selector without the numbers in it, to tell it from the capture's own page: a store names some things
 * afresh on each load (Act + Acre's video, #youtube-7037 on one visit and another number on the next, 10 Dec 2026),
 * and the same thing under a new number is still the page's own.
 */
export const barKey = (selector: string): string => selector.replace(/\d+/g, '0');

/** How many elements a flag lists, the likeliest first. */
export const BAR_CANDIDATES = 8;
/** How many elements barCandidates reads when they are compared with the capture's own page (named ones come first). */
export const BAR_SCAN = 60;

/** Page text and names as one short line of the log: no line breaks or control characters, at most `max` long. */
const logSafe = (s: string, max: number) => {
  const t = s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * The flag ab-capture prints at the end of a run whose preview bar was not removed. The first line is a GitHub
 * annotation: the Crawler workflow prints the task's log as it comes (.github/workflows/crawler.yml), so the flag also
 * shows on the run's summary page. It holds only our own words and the store's host, never page text.
 */
export function previewBarFlagLines(flag: PreviewBarFlag): string[] {
  const lines = [
    `::warning title=Preview bar not removed::${flag.host} (${flag.vp}): pinning stopped because the testing tool's preview bar could not be taken out of the pictures. The end of the log lists what may be the bar.`,
    '',
    'FLAG: the preview bar was not removed, so pinning stopped for this run and no pinned pictures were kept.',
    `  Page:  ${logSafe(flag.url, 200)} (${flag.vp})`,
    `  Why:   ${logSafe(flag.reason, 200)}`,
    '  What on the page may be the bar, likeliest first:',
  ];
  if (!flag.candidates.length) lines.push('    nothing fixed to the screen and nothing named after the tool or a preview');
  flag.candidates.forEach((c, i) => {
    const text = logSafe(c.text, 60);
    lines.push(`    ${i + 1}. ${logSafe(c.selector, 120)} · ${c.position} · ${c.box} · z ${c.z}${c.named ? ' · named like the tool' : ''}${text ? ` · "${text}"` : ''}`);
  });
  lines.push(
    `  To help it: pick the bar's selector above, run ab-capture again with --pin --preview-bar "<selector>", and add`,
    '  the selector to PREVIEW_WIDGET_SELECTORS in src/ab-tools.ts so later runs know it (docs/AB-PINNING.md).',
  );
  return lines;
}

// ---- In the page (shipped to the browser with page.evaluate: self-contained) ----

/**
 * What on a page may be the testing tool's preview bar: visible
 * elements fixed or stuck to the screen, and any whose tag, id or class is named like the tool or a preview, the
 * outermost of each, likeliest first (named, then higher on the screen's stack). Read only; nothing on the page changes.
 */
export function barCandidates(max: number): BarCandidate[] {
  const skip = /^(?:script|style|link|meta|template|noscript|br|html|body|head)$/i;
  const found: { el: Element; c: BarCandidate; z: number }[] = [];
  for (const el of Array.from(document.querySelectorAll('body *'))) {
    if (skip.test(el.tagName) || found.some((f) => f.el.contains(el))) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) continue;
    const tag = el.tagName.toLowerCase();
    const cls = (el.getAttribute('class') ?? '').trim();
    const label = `${tag} ${el.id} ${cls}`;
    const src = tag === 'iframe' ? el.getAttribute('src') ?? '' : '';
    const tool = /intelligems/i.test(label) || /intelligems/i.test(src);
    const named = tool || /preview/i.test(label) || /(?:^|[\s_-])ig(?:[\s_-]|[A-Z]|$)/.test(label) || /preview/i.test(src);
    const stuck = cs.position === 'fixed' || cs.position === 'sticky';
    if (!named && !stuck) continue;
    const esc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v);
    const selector = el.id ? `#${esc(el.id)}` : `${tag}${cls ? cls.split(/\s+/).slice(0, 2).map((k) => `.${esc(k)}`).join('') : ''}`;
    const z = Number(cs.zIndex);
    found.push({
      el, z: Number.isFinite(z) ? z : 0,
      c: {
        selector, position: cs.position, z: cs.zIndex, named, tool, wide: r.width >= window.innerWidth / 2,
        below: cs.position === 'absolute' && r.top + window.scrollY >= window.innerHeight,
        box: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`,
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      },
    });
  }
  return found.sort((a, b) => Number(b.c.named) - Number(a.c.named) || b.z - a.z).slice(0, max).map((f) => f.c);
}

/** What each block shows (BlockLook): visible text, visible pictures by their address, the look of its headings, buttons and links, and the frames it shows. */
export function readLooks(refs: string[]): Record<string, { text: string; pictures: string[]; style: string; frames?: string[] }> {
  const out: Record<string, { text: string; pictures: string[]; style: string; frames?: string[] }> = {};
  const sig = (e: Element) => {
    const cs = getComputedStyle(e);
    return [cs.color, cs.backgroundColor, cs.fontSize, cs.fontWeight, cs.fontFamily.split(',')[0].trim(), cs.textTransform].join('/');
  };
  for (const ref of refs) {
    const el = document.querySelector<HTMLElement>(`[data-secref="${ref}"]`);
    if (!el) continue;
    const pictures = Array.from(el.querySelectorAll('img'))
      .filter((img) => {
        const r = img.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(img).visibility !== 'hidden';
      })
      .map((img) => img.getAttribute('src') || img.currentSrc || '')
      .filter(Boolean);
    const parts = [`block:${getComputedStyle(el).backgroundColor}`];
    for (const e of Array.from(el.querySelectorAll('h1,h2,h3,h4,h5,h6,button,a,[role="button"],input[type="submit"],input[type="button"]'))) {
      if (parts.length > 16) break;
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) parts.push(`${e.tagName.toLowerCase()}:${sig(e)}`);
    }
    // Frames a shopper sees (a badge, a reviews widget, a video another company serves), by host: what is in them
    // cannot be read from here, but whether one is shown can. Smaller than 8px is a tracker, not something shown.
    const frames = Array.from(el.querySelectorAll('iframe, embed, object'))
      .filter((f) => {
        const r = f.getBoundingClientRect();
        if (r.width < 8 || r.height < 8 || getComputedStyle(f).visibility === 'hidden') return false;
        // Opacity is not inherited: a wrapper at 0 hides the frame all the same, up to the block itself.
        for (let e: Element | null = f; e; e = e === el ? null : e.parentElement) if (getComputedStyle(e).opacity === '0') return false;
        return true;
      })
      .map((f) => {
        const src = f.getAttribute('src') || f.getAttribute('data') || '';
        try {
          return new URL(src, location.href).hostname.toLowerCase() || 'frame';
        } catch {
          return 'frame';
        }
      })
      .sort()
      .slice(0, 12);
    out[ref] = { text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 2000), pictures, style: parts.join(' '), ...(frames.length ? { frames } : {}) };
  }
  return out;
}

/**
 * The blocks that hold a part of the page the test's own styles or edits name (Hints.selectors): the block is that
 * part, holds it, or lies in it. A part a version hides is still on the page, so it is found in every version. A
 * selector this browser cannot read is passed over; one that takes in the whole page (it matches <html> or <body>)
 * says nothing about where.
 */
export function readAimed(input: { refs: string[]; selectors: string[] }): string[] {
  const parts: Element[] = [];
  for (const s of input.selectors) {
    try {
      for (const el of Array.from(document.querySelectorAll(s))) if (el !== document.documentElement && el !== document.body) parts.push(el);
    } catch {
      // a selector this browser does not take
    }
  }
  if (!parts.length) return [];
  return input.refs.filter((ref) => {
    const el = document.querySelector(`[data-secref="${ref}"]`);
    return !!el && parts.some((p) => p === el || el.contains(p) || p.contains(el));
  });
}

/** The preview widget's elements on the page, and how many of them are hidden. */
export function previewWidget(selectors: string[]): { found: number; hidden: number } {
  const els = new Set<Element>();
  for (const s of selectors) {
    try {
      for (const el of Array.from(document.querySelectorAll(s))) if (!/^(?:script|style|link|meta|template|noscript)$/i.test(el.tagName)) els.add(el);
    } catch {
      // a selector this browser does not take
    }
  }
  let hidden = 0;
  for (const el of els) if (getComputedStyle(el).display === 'none' || !el.getClientRects().length) hidden++;
  return { found: els.size, hidden };
}

/** The style rule that hides the preview widget, put on a pinned page before its blocks are found. */
export const widgetCss = (selectors: readonly string[]) => `${selectors.join(',\n')} { display: none !important; }`;
