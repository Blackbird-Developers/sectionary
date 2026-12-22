// Pinned versions of an A/B test (AB-09): the visits. The rules are in src/ab-pin.ts; this opens the pages.
//
// Only for npm run ab-capture -- --pin, after one width of a page has been captured as always (src/capture-page.ts):
// for the test the tests pass found (one a page), each version is opened in a browser of its own, with the same
// width and settings as the capture, the testing tool's reports stopped as in every capture (src/ab-guard.ts), and
// the tool's preview link (src/ab-pin.ts pinUrl). The page is made ready exactly as the capture made its own, with
// the preview widget hidden, and its blocks are found again and matched to the capture's. Once every version has
// been seen, the blocks the test changes are chosen and each version's picture of them is kept: a version that
// leaves a block as the capture shows it gets a copy of the capture's own picture. When the reading of the blocks
// sees no change, the blocks are chosen by their pictures instead (src/ab-pixels.ts choosePictured), and every
// version's picture is its visit's own. The entries are the same as the
// class-only path's (web/src/contracts/manifest.ts ManifestAbVersion): the capture's block ref, every version on
// one block, `captured` only for the version the capture's own picture shows.
//
// Before any visit, the script the capture's visit kept must still read both parameters and mark its reports as a
// preview (pinSupport); nothing is fetched for it. In every visit, before any picture: the reports the tool tried to
// send, as the guard stopped them, show a preview (reportsCheck), igTg has gone from the address (the script read it;
// a script that leaves it there passes only when its reports were marked as a preview, which says it read the
// address all the same: Aurabora, 9 Dec 2026) and no preview bar is left on the page: none at all is clean; one that
// will not hide, or something named like the bar that floats over the page (fixed, sticky or absolute), that the
// capture's own page did not have and that is named after the tool or spans half the screen (unknownBar: a bar under a
// name we do not know), is not, and is flagged. The bar is looked for again just before the pictures. One failure
// throws the visit away and stops pinning for the rest of the run (PinRun).
//
// A survey (ab-capture --survey, PinRun.survey): every check of every visit is run and written down, a failed one
// included, and none stops the run; every version is visited, the blocks are chosen once every visit was made, and
// nothing is kept: no picture, no version. The guard stops every report as always (PinRun.surveyed, surveyLines).
// Every block (up to PIXEL_LIMITS.blocks, those that read differently from the capture first) is pictured in each
// version, version 1's twice a few seconds apart, and the pictures are compared pixel by pixel once every version was
// seen (src/ab-pixels.ts): whether the test changes something on screen that the reading of the blocks misses. A
// survey lists what it found; a pinned run chooses by it when the reading finds nothing. The people on the page are
// blurred before its pictures, as in the capture's own (src/people-blur.ts); in a survey they are not, as its
// pictures are never kept.
// A test whose every change aims at a part of the page the capture did not find (src/ab-targets.ts) is not visited at
// that width: the tool would change nothing there (TARGET_GONE).
// A visit that ends on another page, or takes longer than AB_PIN_LIMITS.visitMs, is thrown away too. The bot page
// says the crawler does this (docs/bot-page.md; released together, BOT_VERSION 1.0).
//
// A "Can picture" answer (ab-capture --asked, Ben, 14 Dec 2026) may name the part the reviewer clicked on Blimp's
// picture of the page (PinAsk.parts): it is found again by its section id, else the same type nearest the same place
// (placeOfPart), pictured first on every visit, and it is the part chosen, whatever the reading says. With the
// reviewer's own pictures (PinAsk.pictures) and Claude (src/ab-claude.ts): when no part was clicked and nothing reads
// as changed, Claude says which part shows what the pictures show; and before anything is kept, Claude checks Blimp's
// pictures of each version show what the reviewer's do. On "no-match" nothing is kept (PinResult.check).
import type { BrowserContext, Page } from 'playwright';
import { copyFile, mkdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { AbExperiment } from '../web/src/contracts/ab-tests.js';
import type { ReportSeen, TestReports } from './ab-guard.js';
import { PIN_PREVIEW_PARAM, PIN_VERSION_PARAM, PREVIEW_WIDGET_SELECTORS } from './ab-tools.js';
import {
  AB_PIN_LIMITS, BAR_CANDIDATES, BAR_SCAN, PIN_STOPPED, barCandidates, barLine, reportsLine, chooseChanged, holdsHint, lookKey, matchBlocks, otherHints, pinnableHere, pinSupport, pinUrl, previewWidget, readLooks, samePage, testHints, unknownBar, widgetCss,
  reportsCheck, hasHints, readAimed, usedHints, type BarCandidate, type BlockLook, type BlockPlace, type Hints, type PinRun,
} from './ab-pin.js';
import { PIXEL_LIMITS, choosePictured, pictureDiff, pixelRow, type PictureBlock, type PixelShot } from './ab-pixels.js';
import { readTests, shoot, testKey, type CrawlerAbVersion, type TestScript } from './ab-versions.js';
import type { CollectResult } from './page-script.js';
import { blurLine, type BlurCount } from './people-blur.js';
import type { Lane, Politeness } from './polite.js';
import { TARGET_GONE, aimSelectors, type TargetCheck } from './ab-targets.js';
import type { AskedPart } from './ab-capture-plan.js';
import { FIND_CANDIDATES, type ClaudeLooks, type PictureFile } from './ab-claude.js';

type ViewportName = 'desktop' | 'mobile';

/**
 * What ab-capture asks of one page: the tests to pin (by the tool's id, from the tests pass), the run's state, and a
 * test whose versions are other pages, pictured whole (src/ab-page-versions.ts).
 */
export type PinAsk = {
  run: PinRun;
  tests: string[];
  pages?: AbExperiment[];
  /** Hints a person gave for a test, by its id: the words of a "Can picture" answer (ab-capture --asked, noteHints). */
  hints?: Readonly<Record<string, readonly string[]>>;
  /** The part a person clicked for a test, by its id (ab-capture --asked). */
  parts?: Readonly<Record<string, AskedPart>>;
  /** A person's pictures of a test's versions, by its id, on disk (ab-capture --asked downloads them). */
  pictures?: Readonly<Record<string, readonly { versionId: string; file: string }[]>>;
  /** Claude, to find the part from those pictures and check Blimp's against them; absent without a key. */
  claude?: ClaudeLooks | null;
};

/** What opening a page came to (src/capture-page.ts openAndSettle). */
export type Opened = { ok: true; status: number | null } | { ok: false; status: number | null; error: string };

/** The capture's own steps, handed in by src/capture-page.ts so a pinned page is made exactly as the capture's was. */
export type PinHooks = {
  /** A browser for one visit, as the capture's (captureContext): the same width and settings, the tool's reports stopped. */
  newContext: () => Promise<{ context: BrowserContext; reports: TestReports }>;
  /** Opens and readies the page as the capture does, with these style rules on it. */
  open: (page: Page, url: string, css: string) => Promise<Opened>;
  /** Finds the page's blocks with the capture's settings. */
  collect: (page: Page) => Promise<CollectResult>;
  /** Motion off for the pictures, as the capture's own. */
  stills: (page: Page) => Promise<void>;
  /**
   * Blurs the people on the page as the capture does (src/people-blur.ts): the whole page with no ref, one block just
   * before its picture. Null when the run does not blur or a step could not run.
   */
  people: (page: Page, ref: string | null) => Promise<BlurCount | null>;
};

/** A block of the capture: where it sits, and its picture. */
export type CapturedPlace = BlockPlace & { file: string | null; width: number; height: number; text: string; /** The element's own id (a Shopify section's). */ id?: string | null };

/**
 * The capture's part that is the one a person clicked: the section's id when it has one (the same at both widths),
 * else, at the width it was clicked at, the same type nearest its place, no more than two places away.
 */
export function placeOfPart(places: readonly CapturedPlace[], part: AskedPart, vp: ViewportName): CapturedPlace | null {
  if (part.elementId) {
    const byId = places.find((p) => p.id === part.elementId);
    if (byId) return byId;
  }
  if (part.viewport !== vp) return null;
  const near = (p: CapturedPlace) => Math.abs(p.index - part.index);
  const best = places.filter((p) => p.typeHint === part.type).sort((a, b) => near(a) - near(b) || Math.abs(a.top - part.top) - Math.abs(b.top - part.top))[0];
  return best && near(best) <= 2 ? best : null;
}

/** What Claude said of Blimp's pictures against a person's (PinAsk.pictures). */
export type PictureCheck = { experimentId: string; result: 'match' | 'no-match'; reason: string };

export type PinInput = {
  vp: ViewportName;
  host: string;
  pageDir: string;
  quality: number;
  lane?: Lane;
  polite: Politeness;
  /** Where the capture's own visit ended up: each version is asked for there. */
  pageUrl: string;
  /** The capture's blocks that have a picture, in page order. */
  blocks: CapturedPlace[];
  /** How they looked in the capture (src/capture-page.ts, read with readLooks). */
  looks: Record<string, BlockLook> | null;
  /** The testing tool's scripts as the capture's visit received them. */
  scripts: TestScript[];
  ask: PinAsk;
  hooks: PinHooks;
  visitMs?: number;
  /** Names for the preview bar given for this run (ab-capture --preview-bar), tried beside PREVIEW_WIDGET_SELECTORS. */
  barSelectors?: readonly string[];
  /**
   * What the capture's own page has that is named like the preview bar (barCandidates' selectors): the store's own,
   * never the bar. Null when it could not be read, and then anything named like the bar counts as new.
   */
  ownBars?: readonly string[] | null;
  /**
   * Whether the parts of the page each test changes were on the page as captured at this width (src/ab-targets.ts), by the
   * tool's id of the test. A test whose every part was missing is not visited: it can change nothing here.
   */
  targets?: Readonly<Record<string, TargetCheck>> | null;
};

export type PinResult = { versions: CrawlerAbVersion[]; notes: string[]; visits: number; check?: PictureCheck };

type Shot = { file: string; width: number; height: number; text: string; error?: string };
type Visit =
  | {
    ok: true; visited: true; looks: Record<string, BlockLook | undefined>; shots: Map<string, Shot>; people: BlurCount | null;
    /** The blocks that look different from the capture, the reports the guard stopped, and in a survey the checks that failed. */
    differ: number; reports: ReportSeen[]; problems: Fail[];
    /** Every block's picture by the capture's ref, version 1's with a second one (src/ab-pixels.ts). */
    pixels: Map<string, PixelShot & { again?: PixelShot }>;
    /** The tool's script left igTg in the address, and its reports were marked as a preview. */
    leftParam: boolean;
  }
  | Fail;
/** A visit thrown away, or in a survey a check that failed (`check` names it). */
type Fail = { ok: false; visited: boolean; error: string; check?: string; stop?: boolean; bar?: { reason: string; candidates: BarCandidate[] }; reports?: { reason: string; reports: ReportSeen[] } };

const fileOf = (vp: ViewportName, index: number, key: string, k: number) => `versions/${vp[0]}-${String(index).padStart(2, '0')}-${key}-${k + 1}.jpg`;
/** A survey's picture of a block (pass 'b': version 1's second one); never kept. */
const surveyFileOf = (vp: ViewportName, index: number, key: string, k: number, pass: 'a' | 'b') => `versions/s-${vp[0]}-${String(index).padStart(2, '0')}-${key}-${k + 1}${pass}.jpg`;

/** One version's visit (see the top of this file). Never throws; the browser is always closed. */
/** The test's own hints and a person's words, together. */
const withHints = (h: Hints, words: readonly string[] | undefined): Hints => (words?.length ? { ...h, texts: [...new Set([...h.texts, ...words])] } : h);

async function pinVisit(input: PinInput, test: AbExperiment, k: number, places: CapturedPlace[], hints: Hints, others: Hints, written: Set<string>, part: CapturedPlace | null): Promise<Visit> {
  const url = pinUrl(input.pageUrl, test, test.variations[k].id);
  // robots.txt and the block list, on the very address asked for.
  const verdict = await input.polite.allowed(url, input.lane);
  if (!verdict.ok) return { ok: false, visited: false, error: `not asked for (${verdict.reason})` };
  if (!input.ask.run.take(input.host)) {
    // Stopped by another page's visit while this one waited: say so, not that the store ran out of visits.
    const stopped = input.ask.run.stopped;
    return { ok: false, visited: false, error: stopped ? `${PIN_STOPPED}: ${stopped}` : 'no pinned visit left for this store today' };
  }
  let context: BrowserContext | null = null;
  let over = false;
  const started = Date.now();
  // A survey's pictures stop with this much of the visit's time left, so the visit is never thrown away for them.
  const timeLeft = () => Date.now() - started < (input.visitMs ?? AB_PIN_LIMITS.visitMs) - 15_000;
  let timer: NodeJS.Timeout | undefined;
  const stop = (check: string, error: string): Fail => ({ ok: false, visited: true, stop: true, error, check });
  // A failed check ends the visit; in a survey it is written down and the visit goes on.
  const problems: Fail[] = [];
  const failed = (fail: Fail | null): Fail | null => {
    if (!fail || !input.ask.run.survey) return fail;
    problems.push(fail);
    return null;
  };
  const inner = async (): Promise<Visit> => {
    const made = await input.hooks.newContext();
    context = made.context;
    if (over) return { ok: false, visited: true, error: 'visit-timeout' };
    let lone = 0;
    // igTg without ig-preview would count as a real visitor in that version: no page is ever opened so.
    await made.context.route(
      (u) => u.searchParams.has(PIN_VERSION_PARAM) && !u.searchParams.has(PIN_PREVIEW_PARAM),
      (route) => {
        if (route.request().resourceType() !== 'document') return route.fallback().catch(() => {});
        lone++;
        return route.abort('blockedbyclient').catch(() => {});
      },
    );
    const page = await made.context.newPage();
    page.setDefaultTimeout(45_000);
    const barNames = [...PREVIEW_WIDGET_SELECTORS, ...(input.barSelectors ?? [])];
    const opened = await input.hooks.open(page, url, widgetCss(barNames));
    if (lone) return stop('routing', `a page was asked for with ${PIN_VERSION_PARAM} and no ${PIN_PREVIEW_PARAM}`);
    if (!opened.ok) return { ok: false, visited: true, error: opened.error };
    if (!samePage(page.url(), input.pageUrl)) return { ok: false, visited: true, error: 'the version opened another page' };
    // Before any picture: the visit was a preview, as the tool's own reports say, the tool read the version from the
    // address, and no preview bar is left on the page.
    const reports = [...made.reports.reports];
    const unmarked = reportsCheck(reports);
    // Each report is listed at the end of the run, with why it stopped the visit (PinRun.flagReports).
    const notPreview = failed(unmarked ? (reports.length ? { ...stop('reports', unmarked), reports: { reason: unmarked, reports } } : stop('reports', unmarked)) : null);
    if (notPreview) return notPreview;
    // The script read igTg when it took it out of the address, or when it marked its reports as a preview, which it
    // does only for a version it read from the address (Aurabora's script leaves igTg where it is).
    const leftParam = new URL(page.url()).searchParams.has(PIN_VERSION_PARAM);
    const kept = failed(leftParam && (unmarked || !reports.length) ? stop('address', `the tool's script left ${PIN_VERSION_PARAM} in the address`) : null);
    if (kept) return kept;
    // A bar that is still there would be in the pictures: one by a name we know that will not hide, or, when none by
    // those names is on the page, something named like the bar (intelligems, preview, ig-) that floats over the page
    // (floats: a section in the page's flow is the page's own, as Gruns' buy box on 9 Dec 2026, which only one version
    // shows) and that the capture's own page did not have, a bar under a name we do not know. Either stops pinning like
    // any failed check, and is flagged with
    // what on the page may be the bar, so a person can name it (PinRun.flagBar, ab-capture --preview-bar). No bar at all
    // is clean (Ben, 9 Dec 2026: the first run's stores showed none). Fixed bars outside a block are also made
    // transparent in every block picture (page-script.ts hidePinned).
    const own = new Set(input.ownBars ?? []);
    const barLeft = async (check: string, when: string): Promise<Fail | null> => {
      const widget = await page.evaluate(previewWidget, barNames);
      const seen = await page.evaluate(barCandidates, BAR_SCAN).catch((): BarCandidate[] => []);
      const fresh = widget.found ? [] : seen.filter((c) => unknownBar(c, own));
      if (widget.hidden >= widget.found && !fresh.length) return null;
      const reason = widget.found > widget.hidden
        ? `${widget.found - widget.hidden} of ${widget.found} element(s) named like the preview bar would not hide${when}`
        : `${fresh.length} element(s) named like the preview bar that the capture's own page did not have${when}`;
      const candidates = [...fresh, ...seen.filter((c) => !fresh.includes(c))].slice(0, BAR_CANDIDATES);
      return { ...stop(check, `preview bar not removed: ${reason}`), bar: { reason, candidates } };
    };
    const left = failed(await barLeft('bar', ''));
    if (left) return left;

    const collected = await input.hooks.collect(page);
    const read = await page.evaluate(readLooks, collected.blocks.map((b) => b.ref));
    const match = matchBlocks(places, collected.blocks);
    const looks: Record<string, BlockLook | undefined> = {};
    // The blocks that hold what the test's own styles and edits name: its hint where it changes no text or picture.
    const aimed = new Set(hints.selectors?.length ? await page.evaluate(readAimed, { refs: collected.blocks.map((b) => b.ref), selectors: hints.selectors }).catch((): string[] => []) : []);
    for (const [mine, theirs] of match) looks[mine] = read[theirs] && aimed.has(theirs) ? { ...read[theirs], aimed: true } : read[theirs];
    // Pictures of the blocks that look different from the capture, before the blocks are chosen (which needs every
    // version): what the test says it changes first, then what no other test says it changes, in page order.
    const ordinary = input.looks!;
    const rank = (p: CapturedPlace) => {
      const l = [ordinary[p.ref], looks[p.ref]!];
      return l.some((x) => holdsHint(x, hints)) ? 0 : l.some((x) => holdsHint(x, others)) ? 2 : 1;
    };
    const differ = places
      .filter((p) => looks[p.ref] && lookKey(looks[p.ref]!) !== lookKey(ordinary[p.ref]))
      .sort((a, b) => rank(a) - rank(b) || a.index - b.index)
      .slice(0, AB_PIN_LIMITS.shotsPerVisit);
    const shots = new Map<string, Shot>();
    const pixels = new Map<string, PixelShot & { again?: PixelShot }>();
    let people: BlurCount | null = null;
    const counted = (c: BlurCount | null) => { if (c) people = people ? { names: people.names + c.names, photos: people.photos + c.photos, frames: people.frames + c.frames } : c; };
    const survey = input.ask.run.survey;
    // After the looks were read, as in the capture: the blur changes how a block looks, never which version it is.
    if (!survey) counted(await input.hooks.people(page, null));
    await input.hooks.stills(page);
    // Again, for a bar that arrived late.
    const late = failed(await barLeft('bar just before the pictures', ', just before the pictures'));
    if (late) return late;
    await mkdir(path.join(input.pageDir, 'versions'), { recursive: true });
    const key = testKey(test.id);
    // Every block, those that read differently first, so they are pictured whatever the time left; version 1's twice,
    // at least PIXEL_LIMITS.againMs apart (see the top of this file). A run's first pictures are the ones it may keep.
    // The part a person clicked before all, so it is pictured whatever the time left.
    const all = [...(part ? [part] : []), ...differ.filter((p) => p !== part), ...places.filter((p) => !differ.includes(p) && p !== part)].filter((p) => match.has(p.ref)).slice(0, PIXEL_LIMITS.blocks);
    let rescan = true;
    const pass = async (which: 'a' | 'b') => {
      for (const p of all) {
        if (over || !timeLeft()) break;
        if (which === 'b' && !pixels.has(p.ref)) continue;
        const file = survey || which === 'b' ? surveyFileOf(input.vp, p.index, key, k, which) : fileOf(input.vp, p.index, key, k);
        written.add(file);
        const ref = match.get(p.ref)!;
        if (!survey && which === 'a') {
          // A review widget that only loads once on screen: its people are blurred before the picture, as in the capture.
          await page.locator(`[data-secref="${ref}"]`).first().scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {});
          counted(await input.hooks.people(page, ref));
        }
        const shot = await shoot(page, ref, path.join(input.pageDir, file), input.quality, rescan);
        rescan = false;
        if (!survey && which === 'a') shots.set(p.ref, { file, ...shot });
        if (shot.error) continue;
        const taken = { file: path.join(input.pageDir, file), width: shot.width, height: shot.height };
        if (which === 'a') pixels.set(p.ref, taken);
        else pixels.get(p.ref)!.again = taken;
      }
    };
    const first = Date.now();
    await pass('a');
    if (k === 0 && pixels.size) {
      await page.waitForTimeout(Math.max(0, PIXEL_LIMITS.againMs - (Date.now() - first)));
      await pass('b');
    }
    return { ok: true, visited: true, looks, shots, people, differ: differ.length, reports, problems, pixels, leftParam };
  };
  const ceiling = new Promise<Visit>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, visited: true, error: 'visit-timeout' }), input.visitMs ?? AB_PIN_LIMITS.visitMs);
  });
  try {
    return await Promise.race([inner().catch((e: Error): Visit => ({ ok: false, visited: true, error: e.message.split('\n')[0] })), ceiling]);
  } finally {
    over = true;
    if (timer) clearTimeout(timer);
    await (context as BrowserContext | null)?.close().catch(() => {});
  }
}

/**
 * Each block's picture in each version against version 1's, version 1's against its second one, and the capture's own
 * against each version's (src/ab-pixels.ts), with whether the reading found the block different and whether it holds
 * what this test or another changes. A picture that cannot be read counts as not taken.
 */
async function comparePictures(input: PinInput, places: CapturedPlace[], visits: Visit[], hints: Hints, others: Hints): Promise<PictureBlock[]> {
  const base = visits[0];
  if (!base?.ok) return [];
  const diff = (a: PixelShot | undefined, b: PixelShot | undefined) => (a && b ? pictureDiff(a, b).catch(() => null) : Promise.resolve(null));
  const out: PictureBlock[] = [];
  for (const p of places) {
    const a = base.pixels.get(p.ref);
    if (!a) continue;
    const diffs = await Promise.all(visits.map((v, k) => (k > 0 && v.ok ? diff(a, v.pixels.get(p.ref)) : Promise.resolve(null))));
    const own = p.file ? { file: path.join(input.pageDir, p.file), width: p.width, height: p.height } : undefined;
    const capture = await Promise.all(visits.map((v) => (v.ok ? diff(own, v.pixels.get(p.ref)) : Promise.resolve(null))));
    const mine = base.looks[p.ref];
    const seen = visits.map((v, k) => k > 0 && v.ok && !!mine && !!v.looks[p.ref] && lookKey(v.looks[p.ref]!) !== lookKey(mine));
    const looks = [input.looks?.[p.ref], ...visits.map((v) => (v.ok ? v.looks[p.ref] : undefined))].filter((l): l is BlockLook => !!l);
    out.push({
      ref: p.ref, index: p.index, typeHint: p.typeHint, text: p.text, diffs, again: await diff(a, a.again), seen, capture,
      hinted: looks.some((l) => holdsHint(l, hints)), other: looks.some((l) => holdsHint(l, others)),
    });
  }
  return out;
}

/**
 * Pictures of each version of the page's pinned test at this width (see the top of this file), with a few words on
 * what came of it and the visits made. Never throws.
 */
export async function pinViewport(input: PinInput): Promise<PinResult> {
  const { vp, host, ask } = input;
  const survey = ask.run.survey;
  const row = (what: string, problems: string[], details: string[] = []) => ask.run.noteSurvey({ host, url: input.pageUrl, vp, what, problems, details });
  const none = (note: string, visits = 0): PinResult => {
    if (survey) row('before any visit', [`before any visit: ${note}`]);
    return { versions: [], notes: [note], visits };
  };
  if (ask.run.stopped) return none(`${PIN_STOPPED}: ${ask.run.stopped}`);
  const reading = readTests(input.scripts);
  if (!reading) return none("no testing tool's configuration on the page");
  const here = pinnableHere(reading, ask.tests, vp, input.pageUrl);
  if ('note' in here) return none(here.note);
  const test = here.test;
  if (input.targets?.[test.id]?.gone) return none(`${TARGET_GONE}: not visited`);
  const support = pinSupport(input.scripts);
  if ('missing' in support) return none(`script changed: ${support.missing.join(', ')}; not visited`);
  if (!input.looks) return none('could not read the page as captured');
  const left = ask.run.visitsLeft(host);
  if (left < test.variations.length) return none(`${test.variations.length} visits needed and ${left} left for this store today: left for another day`);

  const ordinary = input.looks;
  const places = input.blocks.filter((b) => ordinary[b.ref]);
  const aims = aimSelectors(reading, test.id);
  const hints: Hints = { ...withHints(testHints(test), ask.hints?.[test.id]), ...(aims.length ? { selectors: aims } : {}) };
  const others = otherHints(reading, test, input.pageUrl);
  const asked = ask.parts?.[test.id];
  const part = asked ? placeOfPart(places, asked, vp) : null;
  const theirs = ask.pictures?.[test.id] ?? [];
  const written = new Set<string>();
  const used = new Set<string>();
  const visits: Visit[] = [];
  const versions: CrawlerAbVersion[] = [];
  const notes: string[] = [];
  try {
    for (const k of test.variations.keys()) {
      const visit = await pinVisit(input, test, k, places, hints, others, written, part);
      visits.push(visit);
      if (survey) {
        // Every version, whatever the one before came to, unless a visit could not be made at all.
        const said = (x: Fail) => `${x.check ?? 'visit'}: ${x.error}`;
        const bars = (x: Fail) => (x.bar ? x.bar.candidates.slice(0, 3).map((c) => `may be the bar: ${barLine(c)}`) : []);
        const what = `version ${k + 1} of ${test.variations.length}`;
        const param = visit.ok && visit.leftParam ? [`the tool's script left ${PIN_VERSION_PARAM} in the address; its reports were marked as a preview, so it read the version`] : [];
        if (visit.ok) row(what, visit.problems.map(said), [reportsLine(visit.reports), ...param, ...visit.problems.flatMap(bars), `${visit.differ} block(s) look different from the capture`]);
        else row(what, [said(visit)], [...(visit.reports ? [reportsLine(visit.reports.reports)] : []), ...bars(visit)]);
        if (!visit.visited) break;
        continue;
      }
      if (visit.ok) continue;
      if (visit.stop) {
        ask.run.stop(visit.error);
        if (visit.bar) ask.run.flagBar({ host, url: input.pageUrl, vp, ...visit.bar });
        if (visit.reports) ask.run.flagReports({ host, url: input.pageUrl, vp, ...visit.reports });
        notes.push(`${PIN_STOPPED}: ${visit.error}`);
      } else {
        notes.push(`version ${k + 1} of ${test.variations.length}: ${visit.error}; not pictured`);
      }
      break;
    }
    const made = visits.filter((v) => v.visited).length;
    const every = visits.length === test.variations.length && visits.every((v) => v.ok);
    const pictures = visits.length > 1 && visits[0].ok ? await comparePictures(input, places, visits, hints, others) : [];
    // The blocks the test changes, by the reading; when it sees none, by the pictures (see the top of this file).
    // The test's own styles are a hint only where a rendering found one of their parts in a block (Ben, 21 Dec 2026):
    // styles that land in no block (a cart drawer, a pop-up, a part shown at another width, a ::after) say nothing
    // about which block, and the test is chosen as one that says nothing, pictures included.
    const landed = usedHints(hints, visits.flatMap((v) => (v.ok ? Object.values(v.looks) : [])));
    const choose = () => {
      const reading = chooseChanged({ refs: places.map((p) => p.ref), ordinary, pinned: (visits as Extract<Visit, { ok: true }>[]).map((v) => v.looks), hints: landed, others });
      // The part a person clicked, whatever the reading says: they saw it change.
      if (part) return { ...reading, refs: [part.ref], note: null, by: 'part' as const };
      if (reading.refs.length) return { ...reading, by: 'reading' as const };
      const pixels = choosePictured(pictures, { hints: hasHints(landed), blocks: AB_PIN_LIMITS.blocks, unhinted: AB_PIN_LIMITS.unhinted });
      if (pixels.refs.length) return { ...pixels, by: 'pictures' as const };
      return { ...reading, note: [reading.note ?? 'nothing to picture', pixels.note].filter(Boolean).join('; '), by: 'reading' as const };
    };
    if (survey) {
      // Which blocks would be pictured, once every version was seen. Nothing is kept: the pictures go (finally).
      if (every) {
        const choice = choose();
        const how = choice.by === 'pictures' ? ', chosen by their pictures' : '';
        if (choice.refs.length) row('which blocks', [], [`${choice.refs.length} block(s) the test changes would be pictured${how}${choice.dealt === null ? '' : `, the capture shows version ${choice.dealt + 1}`}`]);
        else row('which blocks', [`which blocks: ${choice.note}`]);
      }
      // The pictures of each version, compared pixel by pixel with version 1's (src/ab-pixels.ts).
      if (visits.length > 1) {
        const p = pixelRow(pictures);
        ask.run.noteSurvey({ host, url: input.pageUrl, vp, what: 'pictures', problems: [], details: p.details, verdict: p.verdict, pixels: p.pixels });
      }
      return { versions: [], notes: [`survey: ${made} visit(s), every check written down, nothing kept`], visits: made };
    }
    if (!every) return { versions, notes, visits: made };
    const seen = visits as Extract<Visit, { ok: true }>[];
    const pinned = seen.map((v) => v.looks);
    let choice: ReturnType<typeof choose> | (Omit<ReturnType<typeof choose>, 'by'> & { by: 'claude' }) = choose();
    const lost = asked && !part ? 'the part you clicked was not found on the page' : null;
    const shotOf = (k: number, ref: string): PictureFile | null => {
      const shot = seen[k].shots.get(ref);
      const file = shot && !shot.error ? shot.file : places.find((p) => p.ref === ref)?.file;
      return file ? { label: test.variations[k].name, file: path.join(input.pageDir, file) } : null;
    };
    const mine = (k: number): PictureFile[] => theirs.filter((t) => t.versionId === test.variations[k].id).map((t) => ({ label: test.variations[k].name, file: t.file }));
    // No part clicked, none read as changed: Claude looks for the one the person's pictures show, in a version that changes.
    if (!choice.refs.length && !part && theirs.length && input.ask.claude?.findPart) {
      const k = Math.max(0, test.variations.findIndex((v) => !v.control && theirs.some((t) => t.versionId === v.id)));
      const candidates = places.flatMap((p) => { const f = shotOf(k, p.ref); return f ? [{ ...f, ref: p.ref }] : []; }).slice(0, FIND_CANDIDATES);
      const found = await input.ask.claude.findPart({ test: test.name ?? test.id, idea: null, reviewer: theirs.map((t) => ({ label: test.variations.find((v) => v.id === t.versionId)?.name ?? t.versionId, file: t.file })), candidates });
      if (found?.ref) choice = { ...choice, refs: [found.ref], note: null, by: 'claude' };
      else if (found) notes.push(`Claude found no part like your pictures: ${found.reason}`);
    }
    if (!choice.refs.length) return { versions, notes: [`${[lost, choice.note].filter(Boolean).join('; ')} (${made} visits)`], visits: made };
    // Blimp's pictures against the person's, before anything is kept.
    let check: PictureCheck | undefined;
    if (theirs.length && input.ask.claude?.check) {
      const ref = choice.refs[0];
      const said = await input.ask.claude.check({ test: test.name ?? test.id, idea: null, versions: test.variations.map((v, k) => ({ name: v.name, reviewer: mine(k), blimp: shotOf(k, ref) })) });
      if (said) check = { experimentId: test.id, result: said.match ? 'match' : 'no-match', reason: said.reason };
      if (check?.result === 'no-match') return { versions: [], notes: [`Claude: Blimp’s pictures did not match yours: ${check.reason} (${made} visits)`], visits: made, check };
    }
    const key = testKey(test.id);
    for (const [k, v] of test.variations.entries()) {
      for (const ref of choice.refs) {
        const place = places.find((p) => p.ref === ref)!;
        const file = fileOf(vp, place.index, key, k);
        const base = { tool: 'intelligems' as const, experimentId: test.id, variationId: v.id, viewport: vp, ref, captured: choice.dealt === k };
        if (choice.by === 'reading' && lookKey(pinned[k][ref]!) === lookKey(ordinary[ref])) {
          // This version leaves the block as the capture shows it: the capture's own picture of it.
          written.add(file);
          const copied = place.file ? await copyFile(path.join(input.pageDir, place.file), path.join(input.pageDir, file)).then(() => true, () => false) : false;
          if (copied) used.add(file);
          versions.push({ ...base, file: copied ? file : null, width: place.width, height: place.height, text: place.text.slice(0, 400), ...(copied ? {} : { error: 'the capture has no picture of this block' }) });
          continue;
        }
        const shot = seen[k].shots.get(ref);
        if (shot && !shot.error) used.add(file);
        versions.push({
          ...base, file: shot && !shot.error ? file : null, width: shot?.width ?? 0, height: shot?.height ?? 0, text: shot?.text ?? '',
          ...(shot && !shot.error ? {} : { error: shot?.error ?? 'not pictured: the visit ran out of time before this block' }),
        });
      }
    }
    const pictured = versions.filter((x) => x.file).length;
    // The most any one visit blurred (each visit sees the same people), only when there were some.
    const total = (c: BlurCount | null) => (c ? c.names + c.photos + c.frames : 0);
    const most = seen.map((v) => v.people).reduce<BlurCount | null>((a, b) => (total(b) > total(a) ? b : a), null);
    const left = seen.some((v) => v.leftParam) ? `, the tool's script left ${PIN_VERSION_PARAM} in the address (its reports marked as a preview)` : '';
    const by = choice.by === 'pictures' ? ' chosen by their pictures' : choice.by === 'part' ? ' (the part you clicked)' : choice.by === 'claude' ? ' (found by Claude from your pictures)' : '';
    notes.push(`${pictured} picture(s) of ${test.variations.length} versions, ${choice.refs.length} block(s)${by}${check ? `, Claude: ${check.result}` : ''}, ${made} visits${choice.dealt === null ? '' : `, the capture shows "${test.variations[choice.dealt].name}"`}${most && total(most) ? `, people: ${blurLine(most)}` : ''}${left}`);
    return { versions, notes, visits: made, ...(check ? { check } : {}) };
  } catch (e) {
    used.clear();
    notes.push(`failed: ${(e as Error).message.split('\n')[0]}`);
    return { versions: [], notes, visits: visits.filter((v) => v.visited).length };
  } finally {
    // The pictures taken of blocks that were not chosen, and of a visit thrown away, go.
    for (const f of written) if (!used.has(f)) await rm(path.join(input.pageDir, f), { force: true }).catch(() => {});
    await rmdir(path.join(input.pageDir, 'versions')).catch(() => {}); // only when empty
  }
}
