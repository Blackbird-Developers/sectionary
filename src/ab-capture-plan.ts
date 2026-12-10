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
};

/** A page to capture, for these tests. */
export type CaptureAsk = {
  host: string;
  url: string;
  tests: { experimentId: string; name: string | null; variations: string[]; pinned?: boolean; pages?: boolean }[];
};

export type CapturePlan = {
  asks: CaptureAsk[];
  /**
   * Tests not asked for, by why: pictured already; tried as often as allowed; tried today; on no page where the
   * capture would picture them; past this run's limits (left for the next run).
   */
  counts: { pictured: number; givenUp: number; today: number; nowhere: number; later: number };
  notes: string[];
  /** Ledger lines for tests skipped without a visit: with --pin, a test whose audience the crawler never gets round. */
  skips: CaptureTry[];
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
  const counts = { pictured: 0, givenUp: 0, today: 0, nowhere: 0, later: 0 };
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
  // The pages of each store tried today already count against its pages for the day, whichever run tried them.
  const todayBy = new Map<string, Set<string>>();
  for (const t of lines) {
    const key = `${plainHost(t.host)} ${t.experimentId}`;
    if (!t.survey) triesBy.set(key, [...(triesBy.get(key) ?? []), t]);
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
    const wanted = tests.filter((e) => {
      const tried = triesBy.get(`${host} ${e.id}`) ?? [];
      if (tried.some((t) => t.outcome === 'pictured') || pages.some((p) => picturesAll(p.shots, e))) counts.pictured++;
      else if (input.survey) return true;
      else if (tried.some((t) => t.day === input.day)) counts.today++;
      // A try that found nothing on its page is not one of the test's tries (nothingHere), up to pagesPerTest pages.
      else if (tried.filter((t) => !nothingHere(t)).length >= limits.tries || new Set(tried.map((t) => plainUrl(t.url))).size >= limits.pagesPerTest) counts.givenUp++;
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
};

/** One ledger line for each test the page was asked for. */
export function judgeCapture(ask: CaptureAsk, done: CaptureDone, when: Date): CaptureTry[] {
  const day = when.toISOString().slice(0, 10);
  const at = when.toISOString();
  return ask.tests.map((t): CaptureTry => {
    const base = { day, at, host: ask.host, experimentId: t.experimentId, url: ask.url, ...((t.pinned || t.pages) && done.visits ? { visits: done.visits } : {}) };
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
