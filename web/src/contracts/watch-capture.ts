// What the crawler hands to Competitor Watch for one weekly look at one store's home page (contract "watch-capture/2").
//
// Written by Lane A (the Watch capture entry point, BLIMP-67), read by Lane B (the weekly job, platform/src/watch-run.ts)
// and shown by Lane C only through what Lane B makes of it. Samples: fixtures/watch/capture/.
//
// No imports at all, like manifest.ts: the crawler type-checks this file under its own, stricter module resolution, and
// must never pull in server code to read a capture. The two functions at the end use nothing but the language, so the
// crawler, the platform and the web app check a capture by the very same rule.
//
// The one rule this shape exists for: a look that did not work can never pass for a page on which nothing changed.
// Only a "complete" capture has `sections`, it needs at least one section with a heading, and it becomes an observation
// only when the market it was seen from is verified (watchObservation). Everything else is kept as evidence and never
// compared.
//
// Who is told what: before a store is published (an indexing request still pending), a capture's outcome, failure and
// problem word are for staff only. A failed look, even one that will not be tried again, is not a decline, and the
// problem sentences (web/src/lib/watch.ts, PROBLEM) are never given as the reason for one: only staff decline a
// request, with a reason written for the person who asked. Once a store is published, an account is told the problem
// word of a week that was missed.
//
// Version 2 adds the picture, and nothing else: a complete capture may name the one picture taken of the page (`shot`),
// and each of its sections may say where it sits on that picture (`box`). Both are optional, so a version 1 capture
// read as version 2 means the same; a version 1 capture never has either. The words are still what is compared. The
// picture is only shown beside them, and pictures are never compared with each other: a carousel or a timer differs
// every week. A failed capture never has a picture, so a week that was missed can never show one as its own.

export const WATCH_CAPTURE_CONTRACT = "watch-capture/2";
/** The versions a reader accepts. Version 1 is version 2 without the picture. */
export const WATCH_CAPTURE_CONTRACTS = ["watch-capture/1", "watch-capture/2"] as const;
export type WatchCaptureContract = (typeof WATCH_CAPTURE_CONTRACTS)[number];

/** Where a section sits on the capture's picture, in the picture's own pixels from its top. */
export type WatchCaptureBox = { top: number; height: number };

/**
 * The one picture of the page, as it settled and from its top: a JPEG, `width` by `height` pixels. `key` is where it is
 * kept in Watch's private storage ("watch/<profile>/<week>/desktop.jpg"), never an address: nothing may link to it
 * directly, and only the app hands it out, to an account that watches the store, for a check a person approved.
 */
export type WatchCaptureShot = { key: string; width: number; height: number };
/** The tallest picture a look keeps: a JPEG cannot be taller than 65,535 pixels. */
export const WATCH_SHOT_MAX_HEIGHT = 65_000;

/** A country as ISO 3166-1 alpha-2, upper case ("IE", "GB", "US"), as in watch_profiles.market. */
export type WatchMarket = string;

/** The screen the page was looked at on. Sizes are CSS pixels, as src/capture-page.ts VIEWPORTS sets them. */
export type WatchCaptureViewport = { name: "desktop" | "mobile"; width: number; height: number };

/**
 * Where the look came from, kept apart from where the store sent it.
 * requested   the profile's market.
 * worker      the country the request left from, measured on the worker for this look, never taken from a setting;
 *             null when it could not be measured.
 * served      the market the page says it was served for, read from the page itself; null when the page does not say.
 * servedFrom  what `served` was read from: the final address ("/en-us/"), the currency shown, the store's country
 *             picker, or "none" when the page says nothing.
 *
 * Verified means: `worker` is the market asked for, and `served` is the same or unknown (null). Only a verified look is
 * compared. A look with `served` unknown counts as verified on the worker's country alone, so a store that changes its
 * market with no sign in the address, the currency or a country picker is a known limit, not a surprise.
 * A page the store served for another market is written as failed / "other-market", never as complete with `served` set
 * to another market: readWatchCapture refuses that, so there is one way to say it.
 */
export type WatchCaptureMarket = {
  requested: WatchMarket;
  worker: WatchMarket | null;
  served: WatchMarket | null;
  servedFrom: "address" | "currency" | "country-picker" | "none";
};

/** One section of the page, top to bottom: the same shape as SeenSection in web/src/server/watch-compare.ts. */
export type WatchCaptureSection = {
  /** The crawler's block type ("hero", "announcement", "footer"), or "unknown". */
  type: string;
  /** The section's main heading as shown, or null. */
  headline: string | null;
  /** All the section's visible words, in reading order, spaces collapsed. */
  text: string;
  /** The words on the section's main button or call to action, or null. */
  button: string | null;
  /** Where the section sits on the capture's `shot`. Only on a complete capture that has one, and left out for a
   * section the picture does not show (it folded away, or sits past where the picture was cut). */
  box?: WatchCaptureBox;
};

/**
 * Why a look did not give a page that may be compared. One word each; `detail` says more, for staff only.
 * refused-by-us    robots.txt, our block list or a store's removal request: the store was not contacted.
 * redirected-away  a redirect led to another site or to an address we may not open: stopped before following it.
 * blocked          the store refused us: HTTP 401, 403 or 429, or a bot wall answering 200.
 * password         the store is behind a password page.
 * not-found        HTTP 404 or 410.
 * timeout          the page did not finish loading in time.
 * partial          the page loaded only in part, or with no heading to tell its sections apart: `seen` has what
 *                  loaded, which is never compared.
 * other-market     the store served the page for another market than the one asked: `seen` has it, never compared.
 * error            something failed on our side.
 */
export type WatchCaptureFailure =
  | "refused-by-us"
  | "redirected-away"
  | "blocked"
  | "password"
  | "not-found"
  | "timeout"
  | "partial"
  | "other-market"
  | "error";

/** What every look records, whatever came of it. */
type WatchCaptureBase = {
  contract: WatchCaptureContract;
  /** The store as listed (lowercase, no www.). */
  host: string;
  /** The address the profile asks for. */
  requestedUrl: string;
  /** The address the page was read from, after every redirect that was followed; null when the store was not contacted. */
  effectiveUrl: string | null;
  market: WatchCaptureMarket;
  viewport: WatchCaptureViewport;
  /** The version of the capture settings used. Looks taken with other settings are never compared. */
  settingsVersion: number;
  /** When the look ended, ISO 8601 in UTC with milliseconds: "2026-12-21T09:12:00.000Z". */
  capturedAt: string;
  /** The final HTTP status, or null when no answer came. A complete capture always has one, and it is 2xx. */
  httpStatus: number | null;
  /** True only for samples and test pages. A simulated capture must never reach a real database. */
  simulated?: boolean;
};

/** A page that loaded in full. `sections` is never empty and at least one of them has a heading. */
export type WatchCaptureComplete = WatchCaptureBase & {
  outcome: "complete";
  sections: WatchCaptureSection[];
  /** Present, and only ever true, when the page had more sections than a look keeps (the first 40, top to bottom), so
   * `sections` stops before the page does: a section missing from a cut look may only have been pushed past the cut.
   * Absent when every section was kept. */
  sectionsCut?: true;
  /** The picture of the page (version 2). Left out when none was asked for or it could not be taken: the look is
   * still complete, and that week is shown in words only. */
  shot?: WatchCaptureShot;
};

/** A look that did not work, or a page that must not be compared. It has no `sections`, so it cannot be read as one.
 * Its outcome and words are for staff until the store is published, and never a decline (see the top of this file). */
export type WatchCaptureFailed = WatchCaptureBase & {
  outcome: "failed";
  failure: WatchCaptureFailure;
  /** Whether trying again this week may help: true for timeout and error. True for partial too, except a page whose
   * blocks loaded with no heading among them and nothing still loading: it reads the same an hour later, so false, and
   * `seen` keeps those blocks. False for every other failure. */
  retry: boolean;
  /** What happened, for staff. Never shown to an account. */
  detail: string;
  /** What did load, for staff to look at (partial and other-market only). Never compared. */
  seen?: WatchCaptureSection[];
};

export type WatchCapture = WatchCaptureComplete | WatchCaptureFailed;

/** What a capture becomes for the comparison: structurally the same as Observation in web/src/server/watch-compare.ts,
 * with the capture's `sectionsCut` carried over when it is there (the comparison reads it from BLIMP-70 on). */
export type WatchCaptureObservation = {
  url: string;
  market: WatchMarket;
  viewport: "desktop" | "mobile";
  settingsVersion: number;
  observedAt: string;
  sections: WatchCaptureSection[];
  /** As on the capture: present, and true, only when the look stopped before the page did. */
  sectionsCut?: true;
  /** As on the capture. The weekly job keeps it beside the check (watch_checks.shot_*), not inside the observation. */
  shot?: WatchCaptureShot;
};

/**
 * Why a capture is not compared: a failure, or a complete page whose market could not be verified ("unverified-market":
 * the worker's country was not measured, or is not the one asked for).
 */
export type WatchSkip = WatchCaptureFailure | "unverified-market";

/**
 * The Watch problem word (web/src/lib/watch.ts, PROBLEM) a skipped look is told to an account as, once the store is
 * published. "error" has no sentence of its own there, so it reads as the general one ("Something went wrong on our
 * side."). That is the word for "refused-by-us": we chose not to contact the store, so "blocked" ("The store did not let
 * us open the page.") would not be true, and the general sentence reveals neither the block list nor a removal request.
 * And for "unverified-market": the doubt is about where we looked from, not about the store.
 */
export const WATCH_CAPTURE_PROBLEM: Record<WatchSkip, string> = {
  "refused-by-us": "error",
  "redirected-away": "other-address",
  blocked: "blocked",
  password: "blocked",
  "not-found": "not-found",
  timeout: "timeout",
  partial: "empty-page",
  "other-market": "other-view",
  error: "error",
  "unverified-market": "error",
};

const FAILURES: readonly WatchCaptureFailure[] = [
  "refused-by-us", "redirected-away", "blocked", "password", "not-found", "timeout", "partial", "other-market", "error",
];
const RETRY: readonly WatchCaptureFailure[] = ["timeout", "partial", "error"];
/** Whether a section has a heading, as a complete capture needs one. */
const headed = (s: unknown) => typeof s === "object" && s !== null && typeof (s as { headline?: unknown }).headline === "string"
  && ((s as { headline: string }).headline).trim() !== "";
const MARKET = /^[A-Z]{2}$/;
/** A storage key: lower case, folders by "/", no "..", ending in .jpg. Never an address. */
const SHOT_KEY = /^[a-z0-9](?:[a-z0-9_-]|[./](?![./]))*\.jpg$/;
const whole = (v: unknown, least: number) => Number.isInteger(v) && (v as number) >= least;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Checks that something read from a file or the wire is a capture this contract allows. Answers every problem found,
 * not only the first. No coercion: a field of the wrong kind is an error, never a default.
 */
export function readWatchCapture(input: unknown): { ok: true; capture: WatchCapture } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const bad = (what: string) => errors.push(what);
  const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const str = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const url = (v: unknown) => {
    if (typeof v !== "string") return false;
    try { return /^https?:$/.test(new URL(v).protocol); } catch { return false; }
  };
  /** `shot`: the capture's picture when sections may say where they sit on it, null when none may (seen, or no picture). */
  const sectionsOk = (v: unknown, field: string, shot: { height: number } | null = null) => {
    if (!Array.isArray(v)) return bad(`${field} must be a list`);
    v.forEach((s, i) => {
      if (!obj(s)) return bad(`${field}[${i}] must be an object`);
      if (!str(s.type)) bad(`${field}[${i}].type must be a word`);
      if (s.headline !== null && typeof s.headline !== "string") bad(`${field}[${i}].headline must be text or null`);
      if (typeof s.text !== "string") bad(`${field}[${i}].text must be text`);
      if (s.button !== null && typeof s.button !== "string") bad(`${field}[${i}].button must be text or null`);
      if (s.box !== undefined) {
        if (!shot) bad(`${field}[${i}].box needs the capture's shot: a place on a picture that is not there`);
        else if (!obj(s.box) || !whole(s.box.top, 0) || !whole(s.box.height, 1)) bad(`${field}[${i}].box must be { top, height } in whole pixels`);
        else if ((s.box.top as number) + (s.box.height as number) > shot.height) bad(`${field}[${i}].box must lie on the picture`);
      }
    });
  };

  if (!obj(input)) return { ok: false, errors: ["a capture must be an object"] };
  const c = input;
  if (!WATCH_CAPTURE_CONTRACTS.includes(c.contract as WatchCaptureContract)) bad(`contract must be one of ${WATCH_CAPTURE_CONTRACTS.join(", ")}`);
  if (!str(c.host) || c.host !== String(c.host).toLowerCase() || String(c.host).startsWith("www.")) bad("host must be lowercase, without www.");
  if (!url(c.requestedUrl)) bad("requestedUrl must be an http(s) address");
  if (c.effectiveUrl !== null && !url(c.effectiveUrl)) bad("effectiveUrl must be an http(s) address or null");
  if (!obj(c.market)) bad("market must be an object");
  else {
    const m = c.market;
    if (typeof m.requested !== "string" || !MARKET.test(m.requested)) bad("market.requested must be two capital letters");
    if (m.worker !== null && (typeof m.worker !== "string" || !MARKET.test(m.worker))) bad("market.worker must be two capital letters or null");
    if (m.served !== null && (typeof m.served !== "string" || !MARKET.test(m.served))) bad("market.served must be two capital letters or null");
    if (!["address", "currency", "country-picker", "none"].includes(m.servedFrom as string)) bad("market.servedFrom must be address, currency, country-picker or none");
    if ((m.served === null) !== (m.servedFrom === "none")) bad('market.servedFrom is "none" exactly when market.served is null');
  }
  if (!obj(c.viewport)) bad("viewport must be an object");
  else {
    const v = c.viewport;
    if (v.name !== "desktop" && v.name !== "mobile") bad("viewport.name must be desktop or mobile");
    if (!Number.isInteger(v.width) || (v.width as number) <= 0) bad("viewport.width must be a whole number of pixels");
    if (!Number.isInteger(v.height) || (v.height as number) <= 0) bad("viewport.height must be a whole number of pixels");
  }
  if (!Number.isInteger(c.settingsVersion) || (c.settingsVersion as number) < 1) bad("settingsVersion must be a whole number from 1");
  if (typeof c.capturedAt !== "string" || !TIME.test(c.capturedAt) || Number.isNaN(Date.parse(c.capturedAt))) bad('capturedAt must be UTC like "2026-12-21T09:12:00.000Z"');
  if (c.httpStatus !== null && (!Number.isInteger(c.httpStatus) || (c.httpStatus as number) < 100 || (c.httpStatus as number) > 599)) bad("httpStatus must be an HTTP status or null");
  if (c.simulated !== undefined && typeof c.simulated !== "boolean") bad("simulated must be true or false");

  if (c.outcome === "complete") {
    for (const k of ["failure", "retry", "detail", "seen"]) if (k in c) bad(`a complete capture has no ${k}`);
    if (c.effectiveUrl === null) bad("a complete capture has an effectiveUrl");
    if (c.httpStatus === null || (c.httpStatus as number) < 200 || (c.httpStatus as number) > 299) bad("a complete capture ended on a 2xx answer");
    if (obj(c.market) && c.market.served !== null && c.market.served !== c.market.requested) bad('a page served for another market is a failed capture ("other-market"), never a complete one');
    let shot: { height: number } | null = null;
    if (c.shot !== undefined) {
      if (c.contract === "watch-capture/1") bad("a watch-capture/1 capture has no shot");
      else if (!obj(c.shot)) bad("shot must be { key, width, height }");
      else {
        if (typeof c.shot.key !== "string" || c.shot.key.length > 200 || !SHOT_KEY.test(c.shot.key)) bad("shot.key must be a storage key ending in .jpg, never an address");
        if (!whole(c.shot.width, 1)) bad("shot.width must be a whole number of pixels");
        if (!whole(c.shot.height, 1) || (c.shot.height as number) > WATCH_SHOT_MAX_HEIGHT) bad(`shot.height must be a whole number of pixels, at most ${WATCH_SHOT_MAX_HEIGHT}`);
        else shot = { height: c.shot.height as number };
      }
    }
    sectionsOk(c.sections, "sections", shot);
    if (Array.isArray(c.sections)) {
      if (c.sections.length === 0) bad("a complete capture has at least one section: an empty page is a failure, never a quiet week");
      else if (!c.sections.some((s) => obj(s) && typeof s.headline === "string" && s.headline.trim() !== "")) bad("a complete capture has at least one section with a heading");
    }
    if ("sectionsCut" in c && c.sectionsCut !== true) bad("sectionsCut is true when the look was cut, and left out when it was not");
  } else if (c.outcome === "failed") {
    if ("sections" in c) bad('a failed capture has no sections (what loaded goes in "seen")');
    if ("sectionsCut" in c) bad("only a complete capture says its sections were cut");
    if ("shot" in c) bad("a failed capture has no shot: a look that did not work never shows a picture");
    if (!FAILURES.includes(c.failure as WatchCaptureFailure)) bad(`failure must be one of ${FAILURES.join(", ")}`);
    else if (c.failure === "partial" && c.retry === false) {
      // Not tried again only when blocks loaded and none has a heading (BLIMP-67): they go in seen, for staff.
      if (!Array.isArray(c.seen) || c.seen.length === 0 || c.seen.some(headed)) bad("retry may be false for partial only when blocks loaded and none has a heading: seen holds them");
    } else if (c.retry !== RETRY.includes(c.failure as WatchCaptureFailure)) bad(`retry must be ${RETRY.includes(c.failure as WatchCaptureFailure)} for ${c.failure}`);
    if (typeof c.retry !== "boolean") bad("retry must be true or false");
    if (!str(c.detail)) bad("a failed capture says what happened in detail");
    if (c.seen !== undefined) {
      if (c.failure !== "partial" && c.failure !== "other-market") bad("only a partial or other-market capture keeps what was seen");
      sectionsOk(c.seen, "seen");
    }
    if (c.failure === "refused-by-us" && (c.httpStatus !== null || c.effectiveUrl !== null)) bad("refused-by-us means the store was not contacted: httpStatus and effectiveUrl are null");
  } else bad("outcome must be complete or failed");

  return errors.length ? { ok: false, errors } : { ok: true, capture: input as WatchCapture };
}

/**
 * The observation a capture gives the comparison, or why it gives none. A capture is compared only when it is complete
 * and its market is verified: the worker's country is the one asked for, and the store served the same or did not say.
 * Whether two observations may then be compared (same address, market, viewport and settings) stays watch-compare.ts's
 * to decide.
 *
 * A skipped look says, in the contract's own words, what the account is told (`problem`, WATCH_CAPTURE_PROBLEM) and
 * whether trying again this week may help (`retry`; the weekly job's LookError `final` is the opposite). For a failure
 * that is the capture's own `retry`. For "unverified-market" it is true only when the worker's country could not be
 * measured, which may work next time; a worker in another country would look from there again, so that week is missed.
 */
export function watchObservation(capture: WatchCapture):
  | { compare: true; observation: WatchCaptureObservation }
  | { compare: false; skip: WatchSkip; problem: string; retry: boolean } {
  const skip = (why: WatchSkip, retry: boolean) => ({ compare: false as const, skip: why, problem: WATCH_CAPTURE_PROBLEM[why], retry });
  if (capture.outcome === "failed") return skip(capture.failure, capture.retry);
  const m = capture.market;
  if (m.worker !== m.requested) return skip("unverified-market", m.worker === null);
  if (m.served !== null && m.served !== m.requested) return skip("other-market", false);
  return {
    compare: true,
    observation: {
      url: capture.effectiveUrl ?? capture.requestedUrl,
      market: m.requested,
      viewport: capture.viewport.name,
      settingsVersion: capture.settingsVersion,
      observedAt: capture.capturedAt,
      sections: capture.sections,
      ...(capture.sectionsCut ? { sectionsCut: true as const } : {}),
      ...(capture.shot ? { shot: capture.shot } : {}),
    },
  };
}
