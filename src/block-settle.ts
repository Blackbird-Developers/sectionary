// Before a block's picture, wait until it has loaded (Ben, 7 Dec 2026: vollebak.com's product list came out empty,
// because it brings its products a moment after it comes on screen and the crawler only waited for the pictures
// already there). A block counts as loaded once, for SETTLE.quietMs on end, its size and its elements stay the same,
// the page asks for nothing new (watchRequests: its lists and pictures, not its analytics), every picture on screen
// in the block shows its real image and no loading sign can be seen (src/page-script.ts blockLoadState).
// A block taller than the screen is walked through first, so what loads only when it is scrolled to is asked for.
// Each block waits at most a few seconds and a viewport's blocks together at most VIEWPORT, so a block that never
// stops moving (a ticker, a countdown) costs a little time and is then taken as it is. Nothing here clicks or types.
import type { Page, Request } from 'playwright';
import { isAnalytics } from './cart-session.js';
import { blockLoadState } from './page-script.js';

export const SETTLE = {
  /** How long a block must stay the same. */
  quietMs: 500,
  /** How often it is looked at. */
  stepMs: 150,
  /** The most one block waits, unless a recipe's picture wait asks for more. */
  blockMs: 8000,
  /** What a block still gets once the viewport's time is used up (the old picture wait was 3 s). */
  minMs: 1500,
  /** All the waits of one viewport's blocks together (capture-page.ts adds it to the viewport's time limit). */
  viewportMs: 30_000,
  /** A request open longer than this is a live chat or a long poll, which stays open for good: not waited for. */
  longRequestMs: 5000,
} as const;

/** The kinds of request a block that loads late waits on: its list (fetch, xhr), its pictures and its scripts. */
const LOADS = new Set(['fetch', 'xhr', 'image', 'script']);

export type NetWatch = {
  /** How long since a request that counts started or ended. */
  quietFor(): number;
  /** Requests that count, still open (but not those open longer than SETTLE.longRequestMs). */
  busy(): number;
  stop(): void;
};

/** Follows the page's own requests that a late block waits on; analytics and ads (config/analytics-hosts.txt) do not count. */
export function watchRequests(page: Page, analyticsHosts: readonly string[]): NetWatch {
  const open = new Map<Request, number>();
  let last = Date.now();
  const counts = (r: Request) => {
    if (!LOADS.has(r.resourceType())) return false;
    try {
      return !isAnalytics(new URL(r.url()), [...analyticsHosts]);
    } catch {
      return false;
    }
  };
  const started = (r: Request) => {
    if (!counts(r)) return;
    open.set(r, Date.now());
    last = Date.now();
  };
  const ended = (r: Request) => {
    if (open.delete(r)) last = Date.now();
  };
  page.on('request', started);
  page.on('requestfinished', ended);
  page.on('requestfailed', ended);
  return {
    quietFor: () => Date.now() - last,
    busy: () => {
      const now = Date.now();
      let n = 0;
      for (const at of open.values()) if (now - at < SETTLE.longRequestMs) n++;
      return n;
    },
    stop: () => {
      page.off('request', started);
      page.off('requestfinished', ended);
      page.off('requestfailed', ended);
    },
  };
}

export type Settled = { ms: number; loaded: boolean; why: string | null };

/** Down a tall block a screen at a time, then back to its top, so its lazy parts start loading. */
async function walkThrough(page: Page, ref: string): Promise<void> {
  await page
    .evaluate(async (r) => {
      const el = document.querySelector(`[data-secref="${r}"]`);
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const bottom = top + el.getBoundingClientRect().height;
      const step = Math.max(200, Math.round(window.innerHeight * 0.8));
      for (let y = top + step; y < bottom && y - top < 20_000; y += step) {
        window.scrollTo(0, y);
        await new Promise((done) => setTimeout(done, 250));
      }
      window.scrollTo(0, top);
    }, ref)
    .catch(() => {});
}

/** Waits until the block with this data-secref has loaded, or `maxMs` has gone by. Says how it went. */
export async function waitUntilLoaded(page: Page, ref: string, maxMs: number, net?: NetWatch): Promise<Settled> {
  const t0 = Date.now();
  const first = await page.evaluate(blockLoadState, ref).catch(() => null);
  if (!first) return { ms: Date.now() - t0, loaded: true, why: null };
  if (first.tall) await walkThrough(page, ref);
  let last = '';
  let since = Date.now();
  for (;;) {
    const s = await page.evaluate(blockLoadState, ref).catch(() => null);
    const now = Date.now();
    if (!s) return { ms: now - t0, loaded: true, why: null };
    if (s.key !== last) {
      last = s.key;
      since = now;
    }
    const asking = net ? net.busy() > 0 || net.quietFor() < SETTLE.quietMs : false;
    if (!s.loader && s.loaded >= s.pictures && !asking && now - since >= SETTLE.quietMs) return { ms: now - t0, loaded: true, why: null };
    if (now - t0 >= maxMs) {
      const why = s.loader
        ? `still showing ${s.loader}`
        : s.loaded < s.pictures
          ? `${s.pictures - s.loaded} of ${s.pictures} pictures still loading`
          : asking
            ? 'the page was still loading'
            : 'still changing';
      return { ms: now - t0, loaded: false, why };
    }
    await page.waitForTimeout(SETTLE.stepMs);
  }
}
