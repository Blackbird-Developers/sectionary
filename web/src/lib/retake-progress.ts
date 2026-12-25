// Instant retakes (migration 0035): how far a page's retake has got, and how long it has left, in words.
// The retake run (platform/src/retake-run.ts) writes each job's state and estimate; the review queue reads them
// through /api/reviews/retakes and draws them on the page (components/retake-watcher.tsx).
//
// Shared with the platform's scripts: relative imports with their extension only, no "@/".

import { IN_PART } from "./capture-failure.ts";

export const RETAKE_STATES = ["queued", "starting", "capturing", "uploading", "importing", "done", "failed"] as const;
export type RetakeState = (typeof RETAKE_STATES)[number];
export const isActive = (state: RetakeState) => state !== "done" && state !== "failed";

/** One page's retake as the app sees it (GET /api/reviews/retakes). Times are ISO strings. */
export type RetakeJob = {
  id: string;
  host: string;
  url: string;
  state: RetakeState;
  attempt: number | null;
  recipe: string | null;
  note: string | null;
  captureId: string | null;
  requestedAt: string;
  startedAt: string | null;
  etaAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
  /** A failed one whose retake is still open: nothing tries it again by itself, a person can (Try again). False on any other ended one. */
  again?: boolean;
};

/** What GET /api/reviews/retakes answers: the jobs on their way, those that ended lately and the failed ones that can be tried again, and how long one takes. */
export type RetakeStatus = { jobs: RetakeJob[]; typicalSeconds: number | null; now: string };

/**
 * Measured (7 Dec 2026): a run in AWS takes about 90 seconds to start (the crawl --report run), a page about a minute
 * to capture at both sizes (median 53 s, 9 in 10 under 77 s, over 4,249 pages). A retake does more: it records the
 * clips, presses the sliders and play buttons, opens an FAQ and hovers the cards, and waits for each block to load,
 * so about three and a half minutes a page. The first instant retake (vollebak.com, 7 Dec 2026, stills only) took
 * 48 s to start, 2.5 min to capture, 48 s to upload and 77 s to import. A store's pages are captured one after
 * another, stores side by side.
 */
export const ESTIMATE = { startSeconds: 60, pageSeconds: 210, finishSeconds: 50, importSeconds: 80 } as const;

/** How long a retake of these pages should take from now, once its run has started: the store with the most pages decides. */
export function captureSeconds(pagesPerStore: readonly number[]): number {
  return ESTIMATE.pageSeconds * Math.max(1, ...pagesPerStore) + ESTIMATE.finishSeconds + ESTIMATE.importSeconds;
}

/** The whole retake of one page, from the press of the button: the typical one lately, else the estimate. */
export function wholeSeconds(typicalSeconds: number | null): number {
  const fallback = ESTIMATE.startSeconds + captureSeconds([1]);
  return typicalSeconds && typicalSeconds > 30 ? Math.min(Math.max(typicalSeconds, 60), 1800) : fallback;
}

/** When a job should be done: what its run said, else its request plus a typical retake. */
export function etaOf(job: Pick<RetakeJob, "etaAt" | "requestedAt">, typicalSeconds: number | null): number {
  if (job.etaAt) return Date.parse(job.etaAt);
  return Date.parse(job.requestedAt) + wholeSeconds(typicalSeconds) * 1000;
}

/** Seconds left, never below 0. */
export function secondsLeft(job: Pick<RetakeJob, "etaAt" | "requestedAt">, typicalSeconds: number | null, now: number): number {
  return Math.max(0, Math.round((etaOf(job, typicalSeconds) - now) / 1000));
}

/** How much of the wait is behind it, 0 to 1: kept under 0.95 until the job is really done. */
export function fractionDone(job: RetakeJob, typicalSeconds: number | null, now: number): number {
  if (!isActive(job.state)) return 1;
  const start = Date.parse(job.requestedAt);
  const total = etaOf(job, typicalSeconds) - start;
  if (!(total > 0)) return 0.9;
  return Math.min(0.95, Math.max(0.03, (now - start) / total));
}

const STEP: Record<RetakeState, string> = {
  queued: "Starting the retake",
  starting: "Starting the crawler",
  capturing: "Capturing the page",
  uploading: "Uploading the pictures",
  importing: "Sending it to Incoming",
  done: "Retake done",
  failed: "Retake failed",
};

/** The step a job is at, in words. */
export const stepOf = (state: RetakeState) => STEP[state];

/** "about 3 min left", "under a minute left", or "almost done" once the estimate has passed. */
export function timeLeft(seconds: number): string {
  if (seconds <= 0) return "almost done";
  if (seconds < 60) return "under a minute left";
  return `about ${Math.round(seconds / 60)} min left`;
}

/**
 * The new pages a done retake captured besides its own page, when it looked for them (a site retake's reach, on its home
 * page): read from the note the run leaves ("Also captured 7 of 7 new pages; …", exploreNote in
 * platform/src/retake-run.ts, whose tests hold the two together). 0 when it looked for none or captured none.
 */
export function newPagesOf(job: Pick<RetakeJob, "state" | "note">): number {
  return job.state === "done" ? Number(job.note?.match(/^Also captured (\d+) of \d+ new pages?\b/)?.[1] ?? 0) : 0;
}

/**
 * What a done retake that looked for new pages says of the search, after the number itself: why it found few or none,
 * what it looked at, and which it could not capture ("Found no new page. Looked at 81 pages: …"). Null when there is
 * nothing to add: it captured every page it found, or it looked for none.
 */
export function aboutNewPages(job: Pick<RetakeJob, "state" | "note">): string | null {
  if (job.state !== "done" || !job.note) return null;
  const rest = job.note.replace(/^Also captured \d+ of \d+ new pages?; (it waits|they wait) in Incoming\.\s*/, "");
  if (rest !== job.note) return rest || null;
  return /^Found (no|\d+) new page/.test(job.note) ? job.note : null;
}

/** How the sentence starts that a done retake's note ends with when its page was asked for again while it ran (askedAgainNote). */
export const ASKED_AGAIN = "Asked again while it ran";

/**
 * What a done retake's note ends with when its page was asked for again while it ran: its capture is older than those
 * asks, so one more retake takes them (finishJob in server/retake-jobs.ts). `times`: the retakes asked since its capture.
 */
export const askedAgainNote = (times: number) => `${ASKED_AGAIN} (${times === 1 ? "once" : `${times} times`}), so one more retake is on its way.`;

/**
 * What a done retake's note adds after "Retake done: …": what the search for new pages found (aboutNewPages), or, for a
 * page captured at one width only, which width and why ("Captured in part: the web version did not capture (…)",
 * inPartNote in lib/capture-failure.ts), or that one more retake is on its way (askedAgainNote). Either of the first two
 * carries the last at its end. Null when there is nothing to add.
 */
export function doneNote(job: Pick<RetakeJob, "state" | "note">): string | null {
  const found = aboutNewPages(job);
  if (found) return found;
  return job.state === "done" && (job.note?.startsWith(IN_PART) || job.note?.startsWith(ASKED_AGAIN)) ? job.note : null;
}

const newPagesWord = (n: number) => `${n} new ${n === 1 ? "page" : "pages"}`;

/** What waits in Incoming after a retake of `captures` pages that found `newPages` more: "the new capture and 7 new pages wait in Incoming." */
export function waitingLine(captures: number, newPages: number): string {
  const what = captures === 1 ? "the new capture" : `${captures} new captures`;
  return `${what}${newPages ? ` and ${newPagesWord(newPages)}` : ""} ${captures + newPages === 1 ? "waits" : "wait"} in Incoming.`;
}

/** The line a page shows while its retake is on its way, or once it has ended. */
export function progressLine(job: RetakeJob, typicalSeconds: number | null, now: number): string {
  if (job.state === "done") return [`Retake done: ${waitingLine(1, newPagesOf(job))}`, doneNote(job)].filter(Boolean).join(" ");
  if (job.state === "failed") return `Retake failed${job.note ? `: ${job.note}` : "."}`;
  return `${stepOf(job.state)}… ${timeLeft(secondsLeft(job, typicalSeconds, now))}`;
}

/** A page's key, the way jobs and review items are matched: host and URL. */
export const pageKey = (host: string, url: string) => `${host.toLowerCase()}\n${url}`;

/** The host and path of a page, for a toast: "store.com/products/x". */
export function shortPage(host: string, url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
    return `${host}${path}`;
  } catch {
    return host;
  }
}

/** A site's retakes taken together, for its card in the Sites pile: how many of its pages are on their way and how long the last has left. */
export type SiteRetakes = {
  total: number;
  active: number;
  done: number;
  failed: RetakeJob[];
  /** Until the last page on its way should be done. */
  secondsLeft: number;
  /** 0 to 1, as for one page: under 0.95 until every page has ended. */
  fraction: number;
  line: string;
};

const siteOf = (host: string) => host.toLowerCase().replace(/^www\./, "");
/** Whether two hosts are the same site ("www." and capitals aside). */
export const sameSite = (a: string, b: string) => siteOf(a) === siteOf(b);
const pagesWord = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** The newest retake of each page of `host` (`jobs`: one per page, as the watcher keeps them), together. Null when the site has none lately. */
export function siteRetakes(jobs: Iterable<RetakeJob>, host: string, typicalSeconds: number | null, now: number): SiteRetakes | null {
  const mine = [...jobs].filter((j) => sameSite(j.host, host));
  if (!mine.length) return null;
  const going = mine.filter((j) => isActive(j.state));
  const done = mine.filter((j) => j.state === "done").length;
  const failed = mine.filter((j) => j.state === "failed");
  const newPages = mine.reduce((sum, j) => sum + newPagesOf(j), 0);
  const left = going.length ? Math.max(...going.map((j) => secondsLeft(j, typicalSeconds, now))) : 0;
  const fraction = going.length ? Math.min(0.95, (done + failed.length + going.reduce((sum, j) => sum + fractionDone(j, typicalSeconds, now), 0)) / mine.length) : 1;
  let line: string;
  if (going.length) {
    const ended = [done > 0 && `${done} done`, failed.length > 0 && `${failed.length} failed`].filter(Boolean);
    line = `Retaking ${pagesWord(mine.length)}… ${[...ended, timeLeft(left)].join(" · ")}`;
  } else if (!failed.length) {
    line = [`Retake done: ${waitingLine(done, newPages)}`, ...mine.map(doneNote)].filter(Boolean).join(" ");
  } else if (!done) {
    line = `Retake failed for ${failed.length === 1 ? "the page" : `all ${failed.length} pages`}.`;
  } else {
    line = `${done} of ${pagesWord(mine.length)} retaken, ${failed.length} failed.${newPages ? ` ${newPagesWord(newPages)} ${newPages === 1 ? "waits" : "wait"} in Incoming.` : ""}`;
  }
  return { total: mine.length, active: going.length, done, failed, secondsLeft: left, fraction, line };
}

/** The hour (UTC) at which the retakes left for later start by themselves (migration 0047, platform/src/retake-dispatch.ts). */
export const LATER_HOUR_UTC = 2;

/** 02:00 UTC in the reader's own time, as "03:00". */
export function nightlyLocal(now = new Date()): string {
  const at = new Date(now);
  at.setUTCHours(LATER_HOUR_UTC, 0, 0, 0);
  return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}
