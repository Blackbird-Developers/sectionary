// Competitor Watch's weekly look at one store's home page (BLIMP-67), handed back in the contract
// web/src/contracts/watch-capture.ts (watch-capture/2). One page only: no site discovery, nothing written to the
// library. When the caller asks for it (WatchAsk.shot), a complete look also takes one picture of the whole page and
// says where each section sits on it; a look that did not work never leaves a picture. It reuses the crawler's own rules and browser steps: the block list, robots.txt, the
// private-address guard, the bot-wall check, the settle steps (openAndSettle) and the block finder (collectBlocks).
//
// What it adds: every redirect is checked before it is followed. The redirects are walked one at a time without
// following any (maxRedirects 0); each next address must be the same store, off the block list, on a public address
// and allowed by its robots.txt, or the look stops there, before contacting it. The page the walk ended on is handed
// to the browser from that same answer, so the store is asked for it once. A script that sends the page elsewhere
// after it loads is stopped the same way.
//
// The worker's own country (market.worker) is the caller's to measure, once per look: the command below measures it
// from the AWS task's metadata (src/watch-worker.ts). Off AWS it is unknown, and a look without it is never compared
// (watchObservation: "unverified-market"). A country may be given by hand only for a simulated look on test pages.
//
//   npm run watch-look -- https://store.example/ --market IE --viewport desktop --settings 1
//   npm run watch-look -- http://127.0.0.1:8080/ --market IE --simulated --worker-market IE   (test pages only)
//   ... --shot page.jpg   also writes the page's picture to that file

import { chromium, type APIResponse, type Browser, type BrowserContext, type Page } from 'playwright';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { captureBrowser } from './capture-browser.js';
import { captureContext, DEFAULT_CAPTURE, openAndSettle, VIEWPORTS, type CaptureOptions, type ViewportName } from './capture-page.js';
import { SETTLE, waitUntilLoaded } from './block-settle.js';
import { takePagePicture } from './page-picture.js';
import { repairPictures, type RepairBlock } from './picture-repair.js';
import { collectBlocks, hidePinned } from './page-script.js';
import { blurPeople, blurPeopleIn } from './people-blur.js';
import { hostOf, Politeness } from './polite.js';
import { hostIsPrivate, privateAllowed } from './private-address.js';
import { measureWorker } from './watch-worker.js';
import {
  readWatchCapture,
  WATCH_CAPTURE_CONTRACT,
  WATCH_SHOT_MAX_HEIGHT,
  type WatchCapture,
  type WatchCaptureBox,
  type WatchCaptureFailure,
  type WatchCaptureMarket,
  type WatchCaptureSection,
  type WatchCaptureShot,
} from '../web/src/contracts/watch-capture.js';

/** What the weekly job asks for: one profile's page, market, screen and settings. */
export type WatchAsk = {
  url: string;
  /** The market the profile is watched from, two capital letters (watch_profiles.market). */
  market: string;
  viewport: ViewportName;
  settingsVersion: number;
  /** The country the worker's requests leave from, as the caller measured it for this look (measureWorker); null when unknown. */
  workerMarket: string | null;
  /** Mark the result as made-up data (local test pages). */
  simulated?: boolean;
  /** How long one answer may take before the look counts as timed out. Default 30 s. */
  timeoutMs?: number;
  /**
   * Take the page's picture too: written as a JPEG to `path` on this computer, and named `key` in the capture. Moving
   * the file to Watch's private storage under that key is the caller's to do. Only a complete look writes it; when the
   * picture cannot be taken the look is still complete, without one.
   */
  shot?: { key: string; path: string };
};

/** At most this many redirects are followed. */
export const MAX_REDIRECTS = 5;
/** A section's text is kept to this many characters. */
const TEXT_LIMIT = 1000;
/** An address without its #part, which the browser never sends. */
const bare = (u: string) => u.split('#')[0];
/** Failures where trying again later this week may help (the contract's rule). */
const RETRY: ReadonlySet<WatchCaptureFailure> = new Set(['timeout', 'partial', 'error']);

/**
 * Platforms that give every store its own subdomain (brand.myshopify.com, brand.webflow.io). On these the subdomain is
 * the store, so the whole host must match: other.myshopify.com is another store, not a regional page of this one.
 */
export const SHARED_HOSTS: readonly string[] = [
  'myshopify.com', 'shopifypreview.com', 'webflow.io', 'wixsite.com', 'wixstudio.com', 'squarespace.com', 'bigcartel.com',
  'square.site', 'company.site', 'mystrikingly.com', 'weebly.com', 'godaddysites.com', 'wordpress.com', 'blogspot.com',
  'framer.website', 'framer.app', 'carrd.co', 'netlify.app', 'vercel.app', 'pages.dev', 'github.io', 'herokuapp.com',
];

/** The store a host belongs to: www. dropped, and a regional subdomain (us.brand.com) files under the brand. */
export function sameStore(a: string, b: string): boolean {
  const site = (h: string) => {
    if (isIP(h.replace(/^\[|\]$/g, ''))) return h;
    const host = h.toLowerCase().replace(/^www\./, '');
    if (SHARED_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return host;
    const parts = host.split('.');
    const two = /^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
    return parts.slice(two ? -3 : -2).join('.');
  };
  return site(hostOf(a)) === site(hostOf(b));
}

type Contact = { ok: true } | { ok: false; reason: string };

/**
 * Whether this address may be contacted at all, checked in this order so nothing is asked of a host that fails an
 * earlier rule: an http(s) address, off the block list, the same store as the one asked for (for a redirect), a public
 * address, and only then its robots.txt.
 */
async function mayContact(url: string, polite: Politeness, storeOf?: string): Promise<Contact> {
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, reason: 'not an address' }; }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: `not a web address (${u.protocol})` };
  if (polite.isBlocked(hostOf(url))) return { ok: false, reason: 'on the block list' };
  if (storeOf && !sameStore(storeOf, url)) return { ok: false, reason: 'another site' };
  if (!privateAllowed() && (await hostIsPrivate(u.hostname))) return { ok: false, reason: 'a private address' };
  const v = await polite.allowed(url);
  if (!v.ok) return { ok: false, reason: v.reason === 'robots' ? 'refused by its robots.txt' : v.reason };
  return { ok: true };
}

/** The words of a failed answer from the store. */
function statusFailure(status: number): { failure: WatchCaptureFailure; detail: string } | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403 || status === 429) return { failure: 'blocked', detail: `http-${status}: the store refused the look` };
  if (status === 404 || status === 410) return { failure: 'not-found', detail: `http-${status}: no page at this address` };
  if (status >= 500) return { failure: 'error', detail: `http-${status}: the store's server failed` };
  return { failure: 'error', detail: `http-${status}: an answer the look cannot use` };
}

/** A network failure, as one word: a slow answer is a timeout, anything else an error. Both may be tried again. */
function networkFailure(err: unknown): { failure: WatchCaptureFailure; detail: string } {
  const msg = err instanceof Error ? err.message : String(err);
  const line = msg.split('\n')[0].slice(0, 200);
  return /timeout|timed out|ETIMEDOUT/i.test(msg) ? { failure: 'timeout', detail: line } : { failure: 'error', detail: line };
}

/** Removes what a person could be identified by from a section's words: e-mail addresses and phone numbers. */
export function sanitise(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, (m) => (m.replace(/\D/g, '').length >= 9 ? '[phone]' : m))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TEXT_LIMIT);
}

/** In the page: the first button's words in each block that collectBlocks tagged, in the blocks' order. */
function buttonWords(refs: string[]): (string | null)[] {
  const SEL = 'a.button, a.btn, button, [role="button"], [class*="button"], [class*="btn"], input[type="submit"]';
  return refs.map((ref) => {
    const block = document.querySelector(`[data-secref="${ref}"]`);
    if (!block) return null;
    for (const el of Array.from(block.querySelectorAll(SEL))) {
      const r = (el as HTMLElement).getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
      const words = ((el as HTMLInputElement).value && el.tagName === 'INPUT' ? (el as HTMLInputElement).value : (el as HTMLElement).innerText || '')
        .replace(/\s+/g, ' ').trim();
      if (words && words.length <= 60) return words;
    }
    return null;
  });
}

/**
 * In the page: whether anything visible on it says it is still loading (a skeleton, a spinner, aria-busy). Blocks with
 * no heading on a page that is still loading may read better later; on a finished page they will not.
 */
function stillLoading(): boolean {
  const SEL = '[aria-busy="true"], [class*="skeleton"], [class*="shimmer"], [class*="spinner"], [class*="loading"], [class*="loader"]';
  return Array.from(document.querySelectorAll(SEL)).some((el) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  });
}

/** In the page: signs of the market the store served, strongest first. */
function marketSigns(): { picker: string | null; currency: string | null; password: boolean } {
  const w = window as unknown as Record<string, any>;
  const picked = (document.querySelector('form[action*="localization"] [name="country_code"]') as HTMLInputElement | HTMLSelectElement | null)?.value || null;
  const picker = (w.Shopify && typeof w.Shopify.country === 'string' && w.Shopify.country) || picked;
  const currency = (w.Shopify && w.Shopify.currency && w.Shopify.currency.active)
    || (document.querySelector('meta[property="og:price:currency"], meta[itemprop="priceCurrency"]') as HTMLMetaElement | null)?.content
    || null;
  const password = document.body.classList.contains('template-password') || !!document.querySelector('form[action$="/password"]');
  return { picker: picker ? String(picker).toUpperCase() : null, currency: currency ? String(currency).toUpperCase() : null, password };
}

/** Euro countries: a page in euros fits a profile watched from any of them, but does not say which one. */
const EURO = new Set(['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK']);
/** Currencies spent in one country only. */
const ONE_COUNTRY: Record<string, string> = { USD: 'US', GBP: 'GB', CAD: 'CA', AUD: 'AU', NZD: 'NZ', JPY: 'JP', CHF: 'CH', SEK: 'SE', NOK: 'NO', DKK: 'DK', PLN: 'PL', CZK: 'CZ', HUF: 'HU', MXN: 'MX', BRL: 'BR', INR: 'IN', SGD: 'SG', HKD: 'HK', KRW: 'KR', ZAR: 'ZA', AED: 'AE' };

/**
 * The market the page says it was served for, and how we know: the store's country picker, the address, then the
 * currency. Euros name no one country, so they leave `served` unknown; `notRequested` says the page still cannot be
 * for the market asked (euros on a profile watched from Britain).
 */
export function servedMarket(requested: string, finalUrl: string, signs: { picker: string | null; currency: string | null }): Pick<WatchCaptureMarket, 'served' | 'servedFrom'> & { notRequested?: string } {
  if (signs.picker && /^[A-Z]{2}$/.test(signs.picker)) return { served: signs.picker, servedFrom: 'country-picker' };
  const u = new URL(finalUrl);
  const path = u.pathname.split('/')[1]?.toLowerCase() ?? '';
  const inPath = /^[a-z]{2}-([a-z]{2})$/.exec(path)?.[1];
  const sub = /^([a-z]{2})\./.exec(u.hostname.toLowerCase())?.[1];
  const fromAddress = inPath ?? (sub && sub !== 'www' && ONE_COUNTRY_CODES.has(sub.toUpperCase()) ? sub : undefined);
  if (fromAddress) return { served: (fromAddress === 'uk' ? 'GB' : fromAddress.toUpperCase()), servedFrom: 'address' };
  if (signs.currency === 'EUR') return EURO.has(requested) ? { served: null, servedFrom: 'none' } : { served: null, servedFrom: 'none', notRequested: 'the page is priced in euros' };
  const one = signs.currency ? ONE_COUNTRY[signs.currency] : undefined;
  if (one) return { served: one, servedFrom: 'currency' };
  return { served: null, servedFrom: 'none' };
}
const ONE_COUNTRY_CODES = new Set([...Object.values(ONE_COUNTRY), 'UK', ...EURO]);

/**
 * The picture of the page as it settled, from its top, and where each kept block sits on it in the picture's pixels.
 * Taken as the library takes its own (src/page-picture.ts): what floats over the page is hidden, people are blurred
 * when the library blurs them, moving parts stand still. A look that was cut stops the picture where its last kept
 * block ends. Null when it could not be taken, with nothing left at `path`.
 *
 * The page is pictured without scrolling, so what only draws while it is on screen (an embedded post, a video player)
 * would be an empty stretch on it. So each block is first scrolled to, waited for and pictured on its own, as the
 * library does, and the page's picture is then filled from those where it is the emptier one (src/picture-repair.ts).
 * The blocks' own pictures are only for that: they are thrown away with their folder, and a block that could not be
 * pictured, or all of them, leaves the page's picture as it was taken.
 */
async function takeShot(
  page: Page, want: { key: string; path: string }, viewport: ViewportName, blocks: { ref: string; top: number; height: number }[], cut: boolean,
): Promise<{ shot: WatchCaptureShot; boxes: (WatchCaptureBox | undefined)[] } | null> {
  const { width, height, deviceScaleFactor: scale } = VIEWPORTS[viewport];
  let own: string | null = null;
  try {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400);
    await page.evaluate(hidePinned, { ref: null, rescan: true }).catch(() => 0);
    if (DEFAULT_CAPTURE.blurPeople) await blurPeople(page).catch(() => null);
    own = await mkdtemp(path.join(tmpdir(), 'watch-blocks-')).catch(() => null);
    const files = new Map<string, string>();
    let budget: number = SETTLE.viewportMs;
    for (const [i, b] of (own ? blocks : []).entries()) {
      const file = path.join(own!, `${i}.jpg`);
      try {
        const loc = page.locator(`[data-secref="${b.ref}"]`).first();
        await page.evaluate(hidePinned, { ref: b.ref, rescan: i === 0 }).catch(() => 0);
        await loc.scrollIntoViewIfNeeded({ timeout: 5000 });
        const settled = await waitUntilLoaded(page, b.ref, Math.max(SETTLE.minMs, Math.min(SETTLE.blockMs, budget)));
        budget = Math.max(0, budget - settled.ms);
        // What only loaded now that the block is on screen: its people are blurred before either picture.
        if (DEFAULT_CAPTURE.blurPeople) await blurPeopleIn(page, b.ref).catch(() => null);
        await loc.screenshot({ path: file, type: 'jpeg', quality: DEFAULT_CAPTURE.quality, animations: 'disabled', timeout: 15_000 });
        files.set(b.ref, file);
      } catch { /* this block's place stays as the page's picture has it */ }
    }
    if (files.size) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);
      await page.evaluate(hidePinned, { ref: null, rescan: true }).catch(() => 0);
      if (DEFAULT_CAPTURE.blurPeople) await blurPeople(page).catch(() => null);
    }
    const limit = Math.floor(WATCH_SHOT_MAX_HEIGHT / scale);
    const end = Math.max(height, ...blocks.map((b) => b.top + b.height));
    const picture = await takePagePicture(page, {
      path: want.path, width, scale, least: height, most: cut ? Math.min(limit, end) : limit, quality: DEFAULT_CAPTURE.quality, refs: blocks.map((b) => b.ref),
    });
    if (!(await stat(want.path)).size) throw new Error('empty picture');
    const pictured: RepairBlock[] = blocks.flatMap((b) => {
      const file = files.get(b.ref), at = picture.places[b.ref], side = picture.sides[b.ref];
      return file && at && side ? [{ ref: b.ref, path: file, ...at, ...side }] : [];
    });
    await repairPictures({ pagePath: want.path, scale, quality: DEFAULT_CAPTURE.quality, blocks: pictured });
    const tall = Math.round(picture.height * scale);
    const boxes = blocks.map((b) => {
      const at = picture.places[b.ref];
      if (!at) return undefined;
      const top = Math.max(0, Math.round(at.top * scale));
      const bottom = Math.min(tall, Math.round((at.top + at.height) * scale));
      return bottom > top ? { top, height: bottom - top } : undefined;
    });
    return { shot: { key: want.key, width: Math.round(width * scale), height: tall }, boxes };
  } catch {
    await rm(want.path, { force: true }).catch(() => {});
    return null;
  } finally {
    if (own) await rm(own, { recursive: true, force: true }).catch(() => {});
  }
}

/** One look. Never throws for anything the store does: every way it can go wrong comes back as a failed capture. */
export async function watchLook(browser: Browser, polite: Politeness, ask: WatchAsk): Promise<WatchCapture> {
  const vp = VIEWPORTS[ask.viewport];
  const timeout = ask.timeoutMs ?? 30_000;
  const base = {
    contract: WATCH_CAPTURE_CONTRACT,
    host: hostOf(ask.url),
    ...(ask.simulated ? { simulated: true } : {}),
    requestedUrl: ask.url,
    effectiveUrl: null as string | null,
    market: { requested: ask.market, worker: ask.workerMarket, served: null, servedFrom: 'none' } as WatchCaptureMarket,
    viewport: { name: ask.viewport, width: vp.width, height: vp.height },
    settingsVersion: ask.settingsVersion,
    httpStatus: null as number | null,
  };
  const done = (c: Record<string, unknown>): WatchCapture => {
    const capture = { ...base, capturedAt: new Date().toISOString(), ...c };
    const read = readWatchCapture(capture);
    if (!read.ok) throw new Error(`watch-look made a capture the contract refuses: ${read.errors.join('; ')}`);
    return read.capture;
  };
  const fail = (failure: WatchCaptureFailure, detail: string, more: Record<string, unknown> = {}, retry = RETRY.has(failure)) =>
    done({ outcome: 'failed', failure, retry, detail: sanitise(detail), ...more });
  /** A redirect that may not be followed: final, unless only its robots.txt or its name failed to answer this time. */
  const stopAt = (reason: string, words: string, more: Record<string, unknown> = {}) =>
    reason === 'robots-unreachable' || reason === 'dead'
      ? fail('error', `${words}, whose ${reason === 'dead' ? 'address does not resolve' : 'robots.txt did not answer'}: stopped before contacting it`, more)
      : fail('redirected-away', `${words}, which is ${reason}: stopped before contacting it`, more);

  // The address asked for: refused before any contact when it may not be visited at all.
  const first = await mayContact(ask.url, polite);
  if (!first.ok) {
    if (first.reason === 'robots-unreachable') return fail('error', 'its robots.txt did not answer: not contacted');
    if (first.reason === 'dead') return fail('error', "the store's address does not resolve: not contacted");
    return fail('refused-by-us', `${ask.url} is ${first.reason}: not contacted`);
  }

  const opts: CaptureOptions = { ...DEFAULT_CAPTURE, abVersions: false, blurPeople: false, viewportTimeoutMs: timeout * 3 };
  let context: BrowserContext | null = null;
  try {
    context = (await captureContext(browser, ask.viewport, opts)).context;
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    let url = new URL(ask.url).href;
    /** Times the page has sent the browser back to itself (a script reloading it). */
    let reloads = 0;
    for (let hop = 0; ; hop++) {
      // Walk the redirects one at a time, checking each next address before it is asked for.
      let res!: APIResponse;
      for (let step = 0; ; step++) {
        await polite.waitFor(url);
        try {
          res = await context.request.get(url, { maxRedirects: 0, timeout, failOnStatusCode: false, headers: { 'user-agent': vp.userAgent } });
        } catch (err) {
          const n = networkFailure(err);
          return fail(n.failure, n.detail, step + hop ? { effectiveUrl: url } : {});
        }
        const status = res.status();
        const location = res.headers()['location'];
        if (status >= 300 && status < 400 && location) {
          const next = new URL(location, url).href;
          if (step + hop >= MAX_REDIRECTS) return fail('redirected-away', `more than ${MAX_REDIRECTS} redirects: stopped at ${next}`, { effectiveUrl: url, httpStatus: status });
          const ok = await mayContact(next, polite, ask.url);
          if (!ok.ok) return stopAt(ok.reason, `http-${status} to ${next}`, { effectiveUrl: url, httpStatus: status });
          url = next;
          continue;
        }
        break;
      }
      base.effectiveUrl = url;
      base.httpStatus = res.status();
      if (/^\/password\/?$/.test(new URL(url).pathname)) return fail('password', 'the store sends visitors to its password page');
      const bad = statusFailure(res.status());
      if (bad) return fail(bad.failure, bad.detail);

      // The browser gets the page from the answer above, so the store is asked for it once. Any other top-level
      // navigation (a script sending the page elsewhere) is stopped and noted.
      let movedTo: string | null = null;
      let served = false;
      const finalUrl = url;
      const answer = res;
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return route.fallback();
        if (!served && bare(req.url()) === bare(finalUrl)) { served = true; return route.fulfill({ response: answer }); }
        movedTo ??= req.url();
        return route.abort('blockedbyclient');
      });
      const opened = await openAndSettle(page, finalUrl, ask.viewport, opts, polite);
      if (!opened.ok) {
        if (opened.error === 'private-address') return fail('redirected-away', 'the page was served from a private address');
        if (opened.error.startsWith('wall:')) return fail('blocked', `a bot wall instead of the store (${opened.error.slice(5)})`);
        if (!movedTo) { const n = networkFailure(new Error(opened.error)); return fail(n.failure, n.detail); }
      }
      if (movedTo) {
        const next = movedTo as string;
        // The page reloads itself. One more try, as the crawler does (#215): a page that only reloads once (to set a
        // cookie, say) reads fine the second time. A second reload stops the look as an error, tried again later in
        // the week, never as redirected-away: the store did not send us anywhere else.
        if (bare(next) === bare(finalUrl)) {
          if (++reloads > 1) return fail('error', 'the page reloads itself every time it loads: stopped after one more try');
          continue;
        }
        const ok = await mayContact(next, polite, ask.url);
        if (!ok.ok) return stopAt(ok.reason, `the page sent the browser to ${next}`);
        if (hop >= MAX_REDIRECTS) return fail('redirected-away', `more than ${MAX_REDIRECTS} redirects: stopped at ${next}`);
        url = next;
        continue;
      }

      // The page as it settled: its blocks, top to bottom, with each block's first button's words.
      const signs = await page.evaluate(marketSigns);
      if (signs.password) return fail('password', 'the store shows its password page');
      const { notRequested, ...shownFor } = servedMarket(ask.market, finalUrl, signs);
      const market = { ...base.market, ...shownFor };
      base.market = market;
      // Sections no taller than one screen: Watch tells sections apart by their headings (collectBlocks, maxHeight).
      const collected = await page.evaluate(collectBlocks, { minHeight: opts.minHeight, maxBlocks: opts.maxBlocks, prefer: null, maxHeight: vp.height });
      const buttons = await page.evaluate(buttonWords, collected.blocks.map((b) => b.ref));
      const sections: WatchCaptureSection[] = collected.blocks.map((b, i) => ({
        type: b.typeHint || 'section',
        headline: b.headline ? sanitise(b.headline) : null,
        text: sanitise(b.text),
        button: buttons[i] ? sanitise(buttons[i] as string) : null,
      }));

      if (!sections.length) return fail('partial', 'no block of the page loaded');
      if (!sections.some((s) => s.headline)) {
        // Blocks loaded and none has a heading. While the page shows it is still loading, try again later this week;
        // a finished page with no heading tags reads the same an hour later, so it is not tried again this week
        // (BLIMP-67, Buna's note 4). What follows several such weeks is the weekly worker's to decide.
        const n = `${sections.length} block(s) loaded and none has a heading`;
        return (await page.evaluate(stillLoading))
          ? fail('partial', `${n}, and the page is still loading`, { seen: sections })
          : fail('partial', `${n}: the page has no heading tags, so trying again this week will not help`, { seen: sections }, false);
      }
      if (market.served !== null && market.served !== ask.market) {
        return fail('other-market', `asked for ${ask.market}, the store served ${market.served} (from the ${market.servedFrom})`, { seen: sections });
      }
      if (notRequested) return fail('other-market', `asked for ${ask.market}, but ${notRequested}`, { seen: sections });
      // A page with more blocks than a look keeps says so, so the comparison does not read a section pushed past the
      // cut as removed (BLIMP-67, Buna's note 3).
      const cut = collected.dropped > 0;
      // The picture last, once the look is known to be complete: no other outcome ever has one.
      const pictured = ask.shot ? await takeShot(page, ask.shot, ask.viewport, collected.blocks, cut) : null;
      if (pictured) pictured.boxes.forEach((box, i) => { if (box) sections[i].box = box; });
      return done({ outcome: 'complete', sections, ...(cut ? { sectionsCut: true } : {}), ...(pictured ? { shot: pictured.shot } : {}) });
    }
  } catch (err) {
    const n = networkFailure(err);
    return fail(n.failure, n.detail);
  } finally {
    await context?.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = args.find((a) => /^https?:\/\//.test(a));
  const market = (flag('market') ?? '').toUpperCase();
  const viewport = (flag('viewport') ?? 'desktop') as ViewportName;
  const settingsVersion = Number(flag('settings') ?? '1');
  const given = flag('worker-market');
  const simulated = args.includes('--simulated');
  const shotPath = flag('shot');
  if (!url || !/^[A-Z]{2}$/.test(market) || !(viewport in VIEWPORTS) || !Number.isInteger(settingsVersion)) {
    console.error('usage: npm run watch-look -- <url> --market IE [--viewport desktop|mobile] [--settings 1] [--shot page.jpg] [--simulated [--worker-market IE]]');
    process.exitCode = 2;
    return;
  }
  // A real look never claims a country it did not measure: by hand only for made-up pages.
  if (given && !simulated) {
    console.error('--worker-market is for simulated looks on test pages only: a real look measures where it leaves from');
    process.exitCode = 2;
    return;
  }
  let worker: string | null = given ? given.toUpperCase() : null;
  if (!given) {
    const place = await measureWorker();
    worker = place.market;
    console.error('why' in place ? `worker: not measured (${place.why}); this look will not be compared` : `worker: ${place.market} (${place.region}, from the task's metadata)`);
  }
  const polite = await Politeness.fromConfig();
  const browser = await chromium.launch({ ...captureBrowser(), headless: true });
  try {
    const capture = await watchLook(browser, polite, {
      url, market, viewport, settingsVersion, workerMarket: worker, simulated,
      ...(shotPath ? { shot: { key: `watch/by-hand/${viewport}.jpg`, path: shotPath } } : {}),
    });
    console.log(JSON.stringify(capture, null, 2));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
