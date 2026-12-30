// Which pages to capture so that each live A/B test's versions are pictured once (src/ab-capture.ts runs the
// plan). Pure: it reads no file and visits nothing, so src/ab-capture.test.ts checks it without a browser.
//
// A test is wanted when it is live, of the one type the app shows (content), and the capture can picture its
// versions somewhere (src/ab-versions.ts classPlan: every version nothing but classes on <html> or <body>),
// while no capture Blimp has of the store pictures every one of its versions yet and the ledger does not say
// it was given up. The page for it: the first, in this order, where the capture would picture it (versionPlans,
// the same rules the capture itself follows, at either width): the store's home page, the pages Blimp captured
// before (and, with --pin, a few product and collection pages found in the store's catalogue: src/ab-capture.ts),
// then a page the test's own rules name (pagesNamed: exactly, or as the start of a page's address such as
// "contains /products/<handle>"). One page can do for several tests.
//
// A pinned try that found the test changes nothing on its page (nothingHere: the change is on another page, or not
// on the home page that a test running everywhere was first tried on) sends the next try to another page the test
// runs on, and is not one of the test's tries; a test is tried on AB_CAPTURE_LIMITS.pagesPerTest pages at most
// (Ben, 9 Dec 2026).
//
// A pinned try that found every part of the page the test changes missing (src/ab-targets.ts: the store changed its page
// after the test was made, so the test changes nothing) is not one of the test's tries either; the test is left alone
// for AB_TARGET_RECHECK_DAYS, or until the store edits it, then looked for again (brokenFor, counts.broken). platform's
// `npm run ab-broken` turns those lines into Blimp's own answer on /review/ab (Ben, 11 Dec 2026).
//
// With --pin (AB-09), a live content test whose versions need the tool is wanted too (src/ab-pin.ts pinCheck): one such
// test a page, on the first of those pages its rules certainly take in, while the store's pinned visits for the day
// last (one per version and width). A device rule decides the widths; any other audience rule (a country, say) is
// written to the ledger as the reason the test is skipped, and the test is never asked for. A pinned test that was not
// visited because pinning had stopped earlier in the run gets its try back (notReallyTried).
//
// A survey (ab-capture --survey) asks only for pinned tests: every one not pictured yet, also one tried today or given
// up, on the same pages and within the same limits a day (two pages a store, a page visited today again not counted
// twice, eight pinned visits a store). Its ledger lines are never tries: only their visits and pages count for the day.
import type { AbExperiment, AbObservation } from '../web/src/contracts/ab-tests.js';
import { audienceRule, PIN_STOPPED, pinCheck, pinViewports } from './ab-pin.js';
import { AB_TARGET_RECHECK_DAYS, daysBetween, targetsOf, type TargetCheck } from './ab-targets.js';
import { classPlan, runsHere, versionPlans } from './ab-versions.js';
import { pagePlan, samePageAddress } from './ab-page-versions.js';

const VIEWPORTS = ['desktop', 'mobile'] as const;

/**
 * The most it asks for: pages of one store in a day (the bot page says two), pages in one run, tries for one test
 * (never two on one day), and with --pin, visits to one store in a day to picture pinned versions (one per version
 * and width, so two tests of two versions at both widths), counted in the ledger's `visits`.
 */
export const AB_CAPTURE_LIMITS = { pagesPerStore: 2, pages: 40, tries: 2, pinnedVisitsPerStore: 8, pagesPerTest: 4 };

/** One picture a capture made of one version (a manifest's abVersions entry that has a file). */
export type Shot = { experimentId: string; variationId: string };

/** A page Blimp has a capture of, in the captures folder or its archive: its address and its version pictures. */
export type KnownPage = { host: string; url: string; shots: Shot[] };

/** One try to picture a test on a page: a line of the ledger, <out>/ab-captures.jsonl. */
export type CaptureTry = {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  at: string;
  host: string;
  experimentId: string;
  url: string;
  /**
   * pictured: every version has a picture; partly: some have; not-pictured: none (the capture's own words are
   * the reason); failed: the page could not be captured; skipped: it was never asked for (robots.txt, say).
   */
  outcome: 'pictured' | 'partly' | 'not-pictured' | 'failed' | 'skipped';
  /** Pictures of this test the capture made. */
  pictures: number;
  reason?: string;
  /** Whether the new capture was kept: only one that pictured a version replaces the page's last capture. */
  kept?: boolean;
  /** Visits made to picture this test's pinned versions (AB-09). Absent when none was made. */
  visits?: number;
  /**
   * A survey's line (ab-capture --survey): never a try, and nothing it made was kept. Its visits count against the
   * store's pinned visits for the day, and its page against the store's pages for the day.
   */
  survey?: true;
  /**
   * With --pin, where the test's parts could be looked for on the page (src/ab-targets.ts): the key of what it aims at,
   * and whether every part was missing at every width captured (gone: the test changes nothing there).
   */
  target?: TargetCheck;
  /** With --asked, the "Can picture" answer this try was for (ab_test_reviews.id): ab-outcomes keeps how it went. */
  answer?: string;
  /** With the reviewer's pictures, whether Claude found Blimp's pictures of the versions look like them (src/ab-claude.ts). */
  check?: 'match' | 'no-match';
};

/** A page to capture, for these tests. */
export type CaptureAsk = {
  host: string;
  url: string;
  tests: {
    experimentId: string; name: string | null; variations: string[]; pinned?: boolean; pages?: boolean; hints?: string[];
    /** With --asked: the answer, the part the reviewer clicked, and their pictures of the versions (AskedPage). */
    answer?: string; part?: AskedPart; pictures?: AskedPicture[];
  }[];
};

export type CapturePlan = {
  asks: CaptureAsk[];
  /**
   * Tests not asked for, by why: pictured already; tried as often as allowed; tried today; on no page where the
   * capture would picture them; past this run's limits (left for the next run).
   */
  counts: { pictured: number; givenUp: number; today: number; nowhere: number; later: number; broken: number };
  notes: string[];
  /** Ledger lines for tests skipped without a visit: with --pin, a test whose audience the crawler never gets round. */
  skips: CaptureTry[];
  /** With --asked: what came of each answer in the plan, for whoever sent it (ab-capture --report, platform/src/ab-run.ts). */
  answers?: AskedState[];
};

/**
 * An answer in an asked run's plan: `asked` for (its ledger line says how that went); `pictured` already; `today` tried
 * already, or `givenUp` after its tries; `nowhere` (not live in the pass, or on no page the capture can picture) or
 * `blocked`; `skipped`, as the crawler is not in its audience; `later`, as its store's pages or visits for the day are
 * used; `again`, as this run is full or its page is taken by another test: the next run may take it the same day.
 */
export type AskedState = {
  answerId: string;
  state: 'asked' | 'pictured' | 'today' | 'givenUp' | 'nowhere' | 'blocked' | 'skipped' | 'later' | 'again';
  note: string | null;
};

export const plainHost = (h: string) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');

/** An address in one spelling, to tell two addresses of one page apart from two pages: no www, no fragment, no trailing slash. */
export function plainUrl(u: string): string {
  try {
    const url = new URL(u);
    url.hash = '';
    url.protocol = 'https:';
    url.hostname = plainHost(url.hostname);
    url.pathname = url.pathname.replace(/\/+$/, '') || '/';
    return url.href;
  } catch {
    return u;
  }
}

/** A store's live tests whose versions a capture could picture on some page (src/ab-versions.ts). */
export function picturableTests(o: AbObservation): AbExperiment[] {
  if (o.status !== 'ok' || !o.reading) return [];
  return o.reading.experiments.filter((e) => !e.preview && e.type === 'content' && 'plan' in classPlan(e));
}

/** The host a store's home page landed on when the tests pass read it, when it is another (beamtlc.com is shopbeam.com). */
const landedOn = (o: AbObservation): string[] => {
  try {
    return o.pageUrl ? [new URL(o.pageUrl).hostname] : [];
  } catch {
    return [];
  }
};

/**
 * With --pin: a store's live tests whose versions are other pages (a redirect, a template, a theme), pictured whole
 * by opening each version's page with the tool kept off (src/ab-page-versions.ts), with the page each runs on.
 */
export function pageTests(o: AbObservation): { test: AbExperiment; page: string }[] {
  if (o.status !== 'ok' || !o.reading) return [];
  return o.reading.experiments.flatMap((e) => {
    const plan = pagePlan(e, plainHost(o.host), landedOn(o));
    return 'note' in plan ? [] : [{ test: e, page: plan.page }];
  });
}

/** A test of other pages that names none of its own, on the page a person answered with: a template test on a page its template shows on. */
function askedPageTest(o: AbObservation, e: AbExperiment, answered: string): { test: AbExperiment; page: string } | undefined {
  const at = askedUrl(answered, plainHost(o.host));
  if (!at) return undefined;
  const plan = pagePlan(e, plainHost(o.host), landedOn(o), undefined, at);
  return 'note' in plan ? undefined : { test: e, page: plan.page };
}

/** With --pin: a store's live tests whose versions need the tool, which a capture could picture by pinning them (src/ab-pin.ts). */
export function pinnableTests(o: AbObservation): AbExperiment[] {
  if (o.status !== 'ok' || !o.reading) return [];
  return o.reading.experiments.filter((e) => 'ok' in pinCheck(e));
}

/**
 * A ledger line for a pinned test that was never visited because a failed safety check had stopped pinning earlier
 * in the run (src/ab-pin.ts PIN_STOPPED): the test gets its try back (Ben, 9 Dec 2026). It counts neither as a try
 * nor as tried today. A test whose own visit stopped pinning made a visit, and that try counts.
 */
export const notReallyTried = (t: CaptureTry) =>
  !t.visits && (t.outcome === 'skipped' || t.outcome === 'not-pictured') && (t.reason ?? '').includes(`${PIN_STOPPED}:`);

/**
 * A pinned try whose versions changed no block of the page it was tried on (src/ab-pin.ts chooseChanged): the
 * change is elsewhere. The test's next try goes to another page, and this one is not counted as a try.
 */
export const nothingHere = (t: CaptureTry) => /pinned versions: a test that changes no block of this page/.test(t.reason ?? '');

/** A try that found every part of the page the test changes missing (src/ab-targets.ts): not one of its tries either. */
export const targetGone = (t: CaptureTry) => !!t.target?.gone;

/**
 * Whether a test is broken on the store for now (src/ab-targets.ts): the newest line that looked for its parts, a survey's
 * included, found them all missing, fewer than AB_TARGET_RECHECK_DAYS ago, and the store has not edited the test since
 * (`key`, what it aims at now; unknown keeps the finding).
 */
export function brokenFor(lines: CaptureTry[], key: string | undefined, day: string): boolean {
  const last = lines.filter((t) => t.target).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!last?.target?.gone) return false;
  if (key && key !== last.target.key) return false;
  return daysBetween(last.day, day) < AB_TARGET_RECHECK_DAYS;
}

/** Pinned visits each store had on this day, as the ledger counts them. */
export function visitsToday(tries: CaptureTry[], day: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of tries) if (t.day === day && t.visits) out.set(plainHost(t.host), (out.get(plainHost(t.host)) ?? 0) + t.visits);
  return out;
}

/** The visits a pinned test takes: one per version, at each width it runs at. */
export const pinnedVisits = (e: AbExperiment) => e.variations.length * pinViewports(e).length;

/** Every version of the test has a picture in these. */
export const picturesAll = (shots: Shot[], e: Pick<AbExperiment, 'id' | 'variations'>) =>
  e.variations.every((v) => shots.some((s) => s.experimentId === e.id && s.variationId === v.id));

/** Never asked for, whatever a test's rules say: a store's checkout, its search and its customers' own pages (docs/bot-page.md). */
const PRIVATE = /^\/(checkouts?|account|login|signin|register|password|orders|search)(\/|$)/i;

/** The start of a loosely named page's path: a product, a collection, a page, or a blog post. */
const PAGE_PATH = /^\/?((?:products|collections|pages)\/[^/?#\s]+|blogs\/[^/?#\s]+\/[^/?#\s]+)(?:\/|$)/i;
/** A product's handle alone, as a rule ending a product's address gives it. */
const HANDLE = /^[a-z0-9][a-z0-9-]*$/i;

/**
 * Pages a test's own rules name, on the store's own site: a path or an address that equals; one a rule names by
 * the start of its path (contains or starts-with "/products/<handle>", "/pages/<handle>", ...); and a product a
 * rule names by the end of its address (ends-with "<handle>": /products/<handle>, the address every Shopify store
 * gives a product). Whether the test runs there is still runsHere's to say, as for any page.
 */
export function pagesNamed(e: AbExperiment, host: string): string[] {
  const out: string[] = [];
  for (const r of e.pages) {
    if (r.on !== 'path' && r.on !== 'url') continue;
    let value = r.value.trim().replace(/[?#].*$/, '');
    if (r.on === 'url' && r.match !== 'equals') value = value.replace(/^(?:https?:\/\/)?[^/]+/i, '');
    // A path rule given as a whole address: its path (runsHere reads it so too).
    if (r.on === 'path') value = value.replace(/^https?:\/\/[^/]+/i, '');
    if (r.match !== 'equals') {
      const m = PAGE_PATH.exec(value);
      if ((r.match === 'contains' || r.match === 'starts-with' || r.match === 'ends-with') && m) value = `/${m[1]}`;
      else if (r.match === 'ends-with' && HANDLE.test(value)) value = `/products/${value}`;
      else continue;
    }
    let url: URL;
    try {
      url = r.on === 'path' || r.match !== 'equals' ? new URL(value.startsWith('/') ? value : `/${value}`, `https://${host}`) : new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      continue;
    }
    if (plainHost(url.hostname) !== host || PRIVATE.test(url.pathname)) continue;
    const page = `https://${host}${url.pathname.replace(/\/+$/, '') || '/'}`;
    if (!out.includes(page)) out.push(page);
  }
  return out;
}

export function planCaptures(input: {
  observations: AbObservation[];
  known: KnownPage[];
  tries: CaptureTry[];
  /** Today, UTC, YYYY-MM-DD. */
  day: string;
  blocked?: (host: string) => boolean;
  limits?: typeof AB_CAPTURE_LIMITS;
  /** Tests whose versions need the tool are wanted too (ab-capture --pin). */
  pin?: boolean;
  /** A survey (ab-capture --survey): pinned tests only, tried today or given up too (see the top of this file). */
  survey?: boolean;
  /** When, for the ledger lines of tests skipped (skips). Default: the start of `day`. */
  at?: string;
}): CapturePlan {
  const limits = input.limits ?? AB_CAPTURE_LIMITS;
  const counts = { pictured: 0, givenUp: 0, today: 0, nowhere: 0, later: 0, broken: 0 };
  const notes: string[] = [];
  const asks: CaptureAsk[] = [];
  const skips: CaptureTry[] = [];
  // Tries that never happened are left out (notReallyTried). A survey's lines are never tries, but their visits and
  // pages count for the day.
  const lines = input.tries.filter((t) => !notReallyTried(t));
  const tries = lines.filter((t) => !t.survey);
  const used = visitsToday(lines, input.day);
  const knownBy = new Map<string, KnownPage[]>();
  for (const k of input.known) knownBy.set(plainHost(k.host), [...(knownBy.get(plainHost(k.host)) ?? []), k]);
  const triesBy = new Map<string, CaptureTry[]>();
  // Every line that looked for a test's parts, a survey's too (brokenFor).
  const checksBy = new Map<string, CaptureTry[]>();
  // The pages of each store tried today already count against its pages for the day, whichever run tried them.
  const todayBy = new Map<string, Set<string>>();
  for (const t of lines) {
    const key = `${plainHost(t.host)} ${t.experimentId}`;
    if (!t.survey) triesBy.set(key, [...(triesBy.get(key) ?? []), t]);
    if (t.target) checksBy.set(key, [...(checksBy.get(key) ?? []), t]);
    if (t.day === input.day) todayBy.set(plainHost(t.host), (todayBy.get(plainHost(t.host)) ?? new Set()).add(plainUrl(t.url)));
  }

  const seen = new Set<string>();
  for (const o of input.observations) {
    const host = plainHost(o.host);
    if (!host || seen.has(host)) continue;
    seen.add(host);
    const pinnable = input.pin || input.survey ? pinnableTests(o) : [];
    const pins = new Set(pinnable.map((e) => e.id));
    // Tests whose versions are other pages, with the page each runs on; never in a survey, which is about pinning.
    const pageable = input.pin && !input.survey ? pageTests(o) : [];
    const paging = new Map(pageable.map((p) => [p.test.id, p.page]));
    const tests = input.survey ? pinnable : [...picturableTests(o), ...pinnable, ...pageable.map((p) => p.test)];
    if (!tests.length || !o.reading) continue;
    if (input.blocked?.(host)) {
      notes.push(`${host}: on the block list, left alone`);
      continue;
    }
    const pages = knownBy.get(host) ?? [];
    const aims = targetsOf(o.reading);
    const wanted = tests.filter((e) => {
      const tried = triesBy.get(`${host} ${e.id}`) ?? [];
      // Tries that found the test's parts missing (targetGone) count neither as tries nor as pages tried.
      const counted = tried.filter((t) => !targetGone(t));
      if (tried.some((t) => t.outcome === 'pictured') || pages.some((p) => picturesAll(p.shots, e))) counts.pictured++;
      // Broken on the store for now (src/ab-targets.ts): looked for again after a week, or once the store edits it.
      else if (brokenFor(checksBy.get(`${host} ${e.id}`) ?? [], aims.get(e.id)?.key, input.day)) counts.broken++;
      else if (input.survey) return true;
      else if (tried.some((t) => t.day === input.day)) counts.today++;
      // A try that found nothing on its page is not one of the test's tries (nothingHere), up to pagesPerTest pages.
      else if (counted.filter((t) => !nothingHere(t)).length >= limits.tries || new Set(counted.map((t) => plainUrl(t.url))).size >= limits.pagesPerTest) counts.givenUp++;
      else return true;
      return false;
    });
    // The pages where a pinned try found the test changes nothing: not asked for that test again.
    const emptyAt = (e: AbExperiment) => new Set((triesBy.get(`${host} ${e.id}`) ?? []).filter(nothingHere).map((t) => plainUrl(t.url)));
    // A pinned test's audience is never got round (docs/AB-PINNING.md): a rule other than a device, or devices the
    // crawler does not take, is written down as the reason, and the test is not asked for.
    const askable = wanted.filter((e) => {
      if (!pins.has(e.id)) return true;
      const rule = audienceRule(e) ?? (pinViewports(e).length ? null : `audience: ${e.audience.devices.join(', ')} only, a width the crawler does not take`);
      if (!rule) return true;
      skips.push({ day: input.day, at: input.at ?? `${input.day}T00:00:00.000Z`, host, experimentId: e.id, url: `https://${host}/`, outcome: 'skipped', pictures: 0, reason: rule });
      return false;
    });
    if (!askable.length) continue;

    // Where the capture would picture each wanted test, page by page, in the order they are tried.
    const reading = o.reading;
    const urls: string[] = [];
    const spelled = new Set<string>();
    for (const url of [`https://${host}/`, ...pages.map((p) => p.url).sort(), ...askable.flatMap((e) => pagesNamed(e, host)), ...askable.flatMap((e) => (paging.has(e.id) ? [paging.get(e.id)!] : []))]) {
      if (spelled.has(plainUrl(url))) continue;
      spelled.add(plainUrl(url));
      urls.push(url);
    }
    const reach = urls.map((url) => ({
      url,
      ids: new Set(VIEWPORTS.flatMap((vp) => versionPlans(reading, vp, url).plans.map((p) => p.experimentId))),
      // Pinned where its page rules certainly take the page in, as the capture checks again (src/ab-pin.ts pinnableHere).
      pinned: new Set(askable.filter((e) => pins.has(e.id) && runsHere(e.pages, url) && !emptyAt(e).has(plainUrl(url))).map((e) => e.id)),
      // A test whose versions are other pages: on the page it runs on (a redirect's "from" page) only.
      paged: new Set(askable.filter((e) => paging.has(e.id) && samePageAddress(paging.get(e.id)!, url)).map((e) => e.id)),
    }));
    const left = new Set(askable.map((e) => e.id));
    const today = todayBy.get(host) ?? new Set<string>();
    let taken = today.size;
    let budget = Math.max(0, limits.pinnedVisitsPerStore - (used.get(host) ?? 0));
    for (const { url, ids, pinned, paged } of reach) {
      if (!left.size) break;
      // A survey may go back to a page visited today: that is not one more page of the store's day.
      const again = !!input.survey && today.has(plainUrl(url));
      if (!again && taken >= limits.pagesPerStore) {
        if (input.survey) continue;
        break;
      }
      const these = askable.filter((e) => left.has(e.id) && !pins.has(e.id) && ids.has(e.id));
      // One pinned test a page, while the store's pinned visits for the day last.
      // Or, on a page with no pinned test, one test whose versions are other pages: its visits count the same.
      const pin = askable.find((e) => left.has(e.id) && pinned.has(e.id) && pinnedVisits(e) <= budget)
        ?? askable.find((e) => left.has(e.id) && paged.has(e.id) && pinnedVisits(e) <= budget);
      if (!these.length && !pin) continue;
      const ask = (e: AbExperiment, visited: boolean) => ({ experimentId: e.id, name: e.name, variations: e.variations.map((v) => v.id), ...(visited ? (paging.has(e.id) ? { pages: true } : { pinned: true }) : {}) });
      asks.push({ host, url, tests: [...these.map((e) => ask(e, false)), ...(pin ? [ask(pin, true)] : [])] });
      if (!again) taken++;
      for (const e of these) left.delete(e.id);
      if (pin) {
        left.delete(pin.id);
        budget -= pinnedVisits(pin);
      }
    }
    for (const id of left) {
      if (reach.some((r) => r.ids.has(id) || r.pinned.has(id) || r.paged.has(id))) counts.later++;
      else counts.nowhere++;
    }
  }

  if (asks.length > limits.pages) {
    const cut = asks.splice(limits.pages);
    counts.later += cut.reduce((n, a) => n + a.tests.length, 0);
    notes.push(`${cut.length} more page(s) left for the next run`);
  }
  return { asks, counts, notes, skips };
}

/** What a capture made of one page, as src/ab-capture.ts reads it back. */
export type CaptureDone = {
  status: 'captured' | 'partial' | 'failed' | 'skipped';
  reason: string | null;
  blocks: number;
  /** The capture's own words about the tests' versions (its "A/B versions" lines). */
  notes: string[];
  /** The version pictures in the new manifest. */
  shots: Shot[];
  /** Visits made to picture pinned versions (AB-09): counted on the line of the test pinned. */
  visits?: number;
  /** With --pin, the tests whose parts were looked for, by the tool's id (src/capture-page.ts PageResult.abTargets). */
  targets?: Record<string, TargetCheck>;
  /** With the reviewer's pictures, Claude's check of Blimp's pictures against them, by the tool's id (src/ab-claude.ts). */
  checks?: Record<string, 'match' | 'no-match'>;
};

/** One ledger line for each test the page was asked for. */
export function judgeCapture(ask: CaptureAsk, done: CaptureDone, when: Date): CaptureTry[] {
  const day = when.toISOString().slice(0, 10);
  const at = when.toISOString();
  return ask.tests.map((t): CaptureTry => {
    const target = done.targets?.[t.experimentId];
    const check = done.checks?.[t.experimentId];
    const base = {
      day, at, host: ask.host, experimentId: t.experimentId, url: ask.url, ...((t.pinned || t.pages) && done.visits ? { visits: done.visits } : {}), ...(target ? { target } : {}),
      ...(t.answer ? { answer: t.answer } : {}), ...(check ? { check } : {}),
    };
    if (done.status === 'skipped') return { ...base, outcome: 'skipped', pictures: 0, reason: done.reason ?? 'not asked for' };
    if (done.status === 'failed' || done.blocks === 0) return { ...base, outcome: 'failed', pictures: 0, reason: done.reason ?? 'no block could be captured' };
    const mine = done.shots.filter((s) => s.experimentId === t.experimentId);
    const versions = t.variations.filter((v) => mine.some((s) => s.variationId === v)).length;
    if (versions === t.variations.length) return { ...base, outcome: 'pictured', pictures: mine.length };
    return { ...base, outcome: versions ? 'partly' : 'not-pictured', pictures: mine.length, reason: done.notes.join('; ') || done.reason || 'no picture was made' };
  });
}

/** Only a capture that pictured a version of a test it was asked for replaces the page's last capture. */
export const worthKeeping = (lines: CaptureTry[]) => lines.some((l) => l.outcome === 'pictured' || l.outcome === 'partly');

// ---- Tests a person answered "Can picture" (Ben, 10 Dec 2026) ----
//
// On /review/ab a person opens each live test, finds where its change shows, and answers "Can picture" with the
// page and, in their own words, where on it. `npm run ab-asked` (platform/src/ab-asked.ts) writes the newest such
// answer of each live test to a file, and `ab-capture --asked <file>` pictures those tests on those pages: pinned
// as any pinned test (src/ab-pin-visit.ts), with the words of the answer as hints to which block is the test's.
// A test whose versions are other pages (a redirect) is pictured page by page on the page it runs on, as with --pin.

/**
 * The part of the page a reviewer clicked on Blimp's picture of it (web/src/lib/ab-review.ts AbPart): kept by its
 * place, as Blimp's parts have no id that lasts from one capture to the next. The crawler finds it again by the
 * section's id when the store gives one, else the same type nearest the same place (src/ab-pin-visit.ts placeOfPart).
 */
export type AskedPart = { viewport: 'desktop' | 'mobile'; elementId: string | null; type: string; index: number; top: number; text: string };

/** A reviewer's picture of one version: where it is kept in the private bucket of review pictures. */
export type AskedPicture = { versionId: string; key: string };

/** One "Can picture" answer, as platform/src/ab-asked.ts writes it. */
export type AskedPage = {
  /** The store, as the tests pass knows it (actandacre.com). */
  host: string;
  /** The tool's id of the test (an AbExperiment's id). */
  experimentId: string;
  /** The page the person gave. It may be on another of the store's domains (actandacre.co.uk). */
  url: string;
  /** Where on the page, in their words. */
  note: string | null;
  /** When they answered: tries before it do not count against it. */
  at: string;
  /** The answer's id (since 14 Dec 2026): the ledger's lines name it. */
  answerId?: string;
  part?: AskedPart | null;
  pictures?: AskedPicture[];
  /** Blimp does not show every version's picture (platform/src/ab-run.ts checks): one an earlier run made, and that never reached it, does not end the test. */
  fresh?: boolean;
};

const partOf = (v: unknown): AskedPart | null => {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  if (p.viewport !== 'desktop' && p.viewport !== 'mobile') return null;
  if (typeof p.type !== 'string' || !p.type || typeof p.index !== 'number' || typeof p.top !== 'number') return null;
  return { viewport: p.viewport, elementId: typeof p.elementId === 'string' && p.elementId ? p.elementId : null, type: p.type, index: p.index, top: p.top, text: typeof p.text === 'string' ? p.text : '' };
};
const picturesOf = (v: unknown): AskedPicture[] =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is { versionId: string; key: string } => !!x && typeof x === 'object' && typeof (x as AskedPicture).versionId === 'string' && typeof (x as AskedPicture).key === 'string')
    // Only keys ab-review writes: no way out of the bucket's own folder.
    .filter((x) => /^ab-review\/[a-z0-9.-]+\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(?:png|jpg|webp)$/i.test(x.key))
    .map((x) => ({ versionId: x.versionId, key: x.key }));

/** The file ab-asked writes, read leniently: anything that is not an answer is left out. */
export function readAsked(raw: unknown): AskedPage[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { asked?: unknown }).asked) ? (raw as { asked: unknown[] }).asked : [];
  const out: AskedPage[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    if (typeof r.host !== 'string' || typeof r.experimentId !== 'string' || typeof r.url !== 'string' || !/^https?:\/\//i.test(r.url)) continue;
    const extra = {
      ...(typeof r.answerId === 'string' && r.answerId ? { answerId: r.answerId } : {}),
      ...(partOf(r.part) ? { part: partOf(r.part) } : {}),
      ...(picturesOf(r.pictures).length ? { pictures: picturesOf(r.pictures) } : {}),
      ...(r.fresh === true ? { fresh: true } : {}),
    };
    out.push({ host: plainHost(r.host), experimentId: r.experimentId, url: r.url, note: typeof r.note === 'string' ? r.note : null, at: typeof r.at === 'string' ? r.at : '', ...extra });
  }
  return out;
}

/**
 * The person's page on the store's own host, as the pass and the capture know the store: the same path and query,
 * without the tool's preview parameters. A store's other domain (actandacre.co.uk) is the same store and the same
 * tests; the crawler asks for the host it knows, and lands wherever the store sends it.
 */
export function askedUrl(url: string, host: string): string | null {
  try {
    const u = new URL(url);
    for (const k of ['ig-preview', 'igTg', 'preview_theme_id']) u.searchParams.delete(k);
    if (PRIVATE.test(u.pathname)) return null;
    return `https://${plainHost(host)}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
  } catch {
    return null;
  }
}

/**
 * Short runs of words from the person's note, as hints to the block the test changes (src/ab-pin.ts holdsHint
 * matches a hint as a piece of a block's text). "Under reviews, under 95%would recommend these products" gives
 * "95% would recommend", "would recommend these", ... : any of them in a block's text says that is the block.
 */
export function noteHints(note: string | null): string[] {
  if (!note) return [];
  const clean = note.toLowerCase().replace(/(\d)\s*%\s*(?=[a-z])/g, '$1% ').replace(/[“”"']/g, ' ');
  const out = new Set<string>();
  for (const phrase of clean.split(/[,.;:!?()\-\u2013\u2014/]|\bvs\.?\b|\bversus\b/)) {
    const words = phrase.split(/\s+/).filter(Boolean);
    for (let i = 0; i + 3 <= words.length; i++) {
      const gram = words.slice(i, i + 3).join(' ');
      if (gram.length >= 10) out.add(gram.slice(0, 80));
    }
  }
  return [...out].slice(0, 16);
}

/**
 * The plan for an asked run (ab-capture --asked): each answered test of the day's pass on the page its answer gives,
 * pinned where its versions need the tool, captured plainly where the capture pictures them unpinned, and, where its
 * versions are other pages (a redirect), each version's page from the page the test runs on. Answered tests
 * are tried even where guessing gave up; an answer gets its own tries (AB_CAPTURE_LIMITS.tries on its page, once a
 * day), counted from when it was given, so a changed answer is tried afresh. A try a failed safety check cut short
 * is not counted against the answer. The store's pages and pinned visits for
 * the day are shared with every other run, and the test's audience is never got round, as in planCaptures.
 */
export function planAsked(input: {
  observations: AbObservation[];
  known: KnownPage[];
  tries: CaptureTry[];
  asked: AskedPage[];
  day: string;
  blocked?: (host: string) => boolean;
  limits?: typeof AB_CAPTURE_LIMITS;
  at?: string;
}): CapturePlan {
  const limits = input.limits ?? AB_CAPTURE_LIMITS;
  const counts = { pictured: 0, givenUp: 0, today: 0, nowhere: 0, later: 0, broken: 0 };
  const notes: string[] = [];
  const asks: CaptureAsk[] = [];
  const skips: CaptureTry[] = [];
  const lines = input.tries.filter((t) => !notReallyTried(t));
  const used = visitsToday(lines, input.day);
  const byHost = new Map(input.observations.map((o) => [plainHost(o.host), o]));
  const pagesToday = new Map<string, Set<string>>();
  for (const t of lines) if (t.day === input.day) pagesToday.set(plainHost(t.host), (pagesToday.get(plainHost(t.host)) ?? new Set()).add(plainUrl(t.url)));
  const budget = new Map<string, number>();
  const done = new Set<string>();
  const answers: AskedState[] = [];
  const say = (a: AskedPage, state: AskedState['state'], note: string | null = null) => {
    if (a.answerId) answers.push({ answerId: a.answerId, state, note });
  };

  for (const a of input.asked) {
    const host = plainHost(a.host);
    const key = `${host} ${a.experimentId}`;
    if (done.has(key)) continue;
    done.add(key);
    const o = byHost.get(host);
    const e = o?.reading?.experiments.find((x) => x.id === a.experimentId && !x.preview);
    if (!o || o.status !== 'ok' || !e) {
      counts.nowhere++;
      notes.push(`${host}: a test answered "Can picture" is not in this pass as live: left for a pass that finds it`);
      say(a, 'nowhere', o?.status === 'ok' ? 'The store’s testing tool does not show this test as live now.' : 'The store’s tests could not be read today.');
      continue;
    }
    if (input.blocked?.(host)) {
      notes.push(`${host}: on the block list, left alone`);
      say(a, 'blocked', 'The store is on the block list, so Blimp leaves it alone.');
      continue;
    }
    const pinned = 'ok' in pinCheck(e);
    const plain = picturableTests(o).some((x) => x.id === e.id);
    // A test whose versions are other pages (a redirect, a template, a theme) is pictured whole, each version's page
    // with the tool kept off (src/ab-page-versions.ts), on the page it runs on, whatever page the answer gave: the
    // answer says it can be pictured, the test says where (Ben, 14 Dec 2026: craftmix's bundle redirect).
    // A template test whose rules name no page has none of its own: the answer's page, where the template can show on
    // it (Art, 30 Dec 2026: ten open tests of a product template on every product page).
    const paged = pinned || plain ? undefined : pageTests(o).find((p) => p.test.id === e.id) ?? askedPageTest(o, e, a.url);
    // The page as the pass planned it, on the site the store's home page landed on, as planCaptures asks for it.
    const url = paged ? paged.page : askedUrl(a.url, host);
    if (!url) {
      counts.nowhere++;
      notes.push(`${host}: the answer's page ${a.url} is not one the crawler may open`);
      say(a, 'nowhere', 'The crawler may not open the page given. Pick another page.');
      continue;
    }
    if (!pinned && !plain && !paged) {
      counts.nowhere++;
      notes.push(`${host}: "${e.name ?? e.id}" is not a test the capture pictures on a page (pinCheck says no)`);
      say(a, 'nowhere', 'Blimp cannot show the versions of this kind of test.');
      continue;
    }
    // Both take the store's pinned visits for the day: two widths of each version.
    const visited = pinned || !!paged;
    const tried = lines.filter((t) => !t.survey && plainHost(t.host) === host && t.experimentId === e.id);
    const pages = input.known.filter((k) => plainHost(k.host) === host);
    if (!a.fresh && (tried.some((t) => t.outcome === 'pictured') || pages.some((p) => picturesAll(p.shots, e)))) {
      counts.pictured++;
      say(a, 'pictured');
      continue;
    }
    // A try that a failed safety check cut short (PIN_STOPPED) says nothing of the person's page: it is not the
    // answer's, and the answer is tried again on the next run (Ben, 10 Dec 2026). The store's visits it made still count.
    const mine = tried.filter((t) => plainUrl(t.url) === plainUrl(url) && (!a.at || t.at >= a.at) && !(t.reason ?? '').includes(`${PIN_STOPPED}:`));
    if (mine.some((t) => t.day === input.day)) {
      counts.today++;
      say(a, 'today', 'It was tried today already.');
      continue;
    }
    if (mine.length >= limits.tries) {
      counts.givenUp++;
      notes.push(`${host}: "${e.name ?? e.id}" tried ${mine.length} times on ${url} since it was answered: change the answer's page or words to try again`);
      say(a, 'givenUp', 'It was tried as often as Blimp tries one answer. Change its page or its part.');
      continue;
    }
    if (pinned) {
      const rule = audienceRule(e) ?? (pinViewports(e).length ? null : `audience: ${e.audience.devices.join(', ')} only, a width the crawler does not take`);
      if (rule) {
        // With the answer, so ab-outcomes keeps why for its card.
        skips.push({ day: input.day, at: input.at ?? `${input.day}T00:00:00.000Z`, host, experimentId: e.id, url, outcome: 'skipped', pictures: 0, reason: rule, ...(a.answerId ? { answer: a.answerId } : {}) });
        say(a, 'skipped');
        continue;
      }
    }
    const today = pagesToday.get(host) ?? new Set<string>();
    const again = today.has(plainUrl(url));
    if (!again && today.size >= limits.pagesPerStore) {
      counts.later++;
      notes.push(`${host}: its ${limits.pagesPerStore} pages for today are used: "${e.name ?? e.id}" waits for the next run`);
      say(a, 'later', 'Blimp has opened as many of this store’s pages as it may in a day.');
      continue;
    }
    const left = budget.get(host) ?? Math.max(0, limits.pinnedVisitsPerStore - (used.get(host) ?? 0));
    if (visited && pinnedVisits(e) > left) {
      counts.later++;
      notes.push(`${host}: ${pinnedVisits(e)} pinned visits needed and ${left} left today: "${e.name ?? e.id}" waits for the next run`);
      say(a, 'later', 'Blimp has used its visits to this store for the day.');
      continue;
    }
    // One pinned test, or one test of other pages, a page: a second answer on the same page waits for the next run.
    const page = asks.find((x) => x.host === host && plainUrl(x.url) === plainUrl(url));
    if (page && visited && page.tests.some((t) => t.pinned || t.pages)) {
      counts.later++;
      say(a, 'again');
      continue;
    }
    // A redirect's pages need no hint: each version is its own page, pictured whole.
    const hints = paged ? [] : noteHints(a.note);
    // The answer, and with a page of its own (not a redirect's): the part clicked and the reviewer's pictures.
    const given = { ...(a.answerId ? { answer: a.answerId } : {}), ...(!paged && a.part ? { part: a.part } : {}), ...(!paged && a.pictures?.length ? { pictures: a.pictures } : {}) };
    const test = { experimentId: e.id, name: e.name, variations: e.variations.map((v) => v.id), ...(pinned ? { pinned: true } : paged ? { pages: true } : {}), ...(hints.length ? { hints } : {}), ...given };
    if (page) page.tests.push(test);
    else {
      asks.push({ host, url, tests: [test] });
      if (!again) pagesToday.set(host, new Set(today).add(plainUrl(url)));
    }
    if (visited) budget.set(host, left - pinnedVisits(e));
    say(a, 'asked');
  }

  if (asks.length > limits.pages) {
    const cut = asks.splice(limits.pages);
    counts.later += cut.reduce((n, x) => n + x.tests.length, 0);
    notes.push(`${cut.length} more page(s) left for the next run`);
    const left = new Set(cut.flatMap((x) => x.tests.map((t) => t.answer)));
    for (const s of answers) if (left.has(s.answerId)) s.state = 'again';
  }
  return { asks, counts, notes, skips, answers };
}
