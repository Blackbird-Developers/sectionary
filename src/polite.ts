// Polite-crawler rules (SEC-6). Every network request the crawler or the
// harvester makes to a third-party site goes through this module:
//
//   * identifies itself: the real browser UA plus "SectionaryBot/<v> (+info url)"
//   * honours robots.txt (per-host cache; unreachable robots = do not crawl)
//   * paces navigations: at most one per second per host, or the site's
//     Crawl-delay if it asks for more (capped at 10 s)
//   * skips hosts on the block list, including subdomains: config/blocklist.txt and the database's
//     blocked_hosts (removal requests and blocks by staff, src/blocked-hosts.ts), read at the start of every run
//   * relaxes the rules only for config/own-sites.txt: stores we manage
//     ourselves, where permission is ours to give
import robotsParserModule from 'robots-parser';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { hostListed, parseHostList } from './host-list.js';
import { loadDatabaseLists, type LoadedLists } from './blocked-hosts.js';
import { socketRefusal } from './private-address.js';

/**
 * Opens each connection, then refuses it if it reached a private address
 * (src/private-address.ts) before any HTTP is sent. Checked on the socket,
 * not the name, so bare IPs, redirects and DNS that changes its answer are
 * all caught.
 */
const baseConnect = buildConnector({ timeout: 10_000 });
const publicOnly: buildConnector.connector = (opts, callback) =>
  baseConnect(opts, (error, socket) => {
    if (error || !socket) return callback(error ?? new Error('no socket'), null);
    const refused = socketRefusal(socket.remoteAddress, opts.hostname);
    if (refused) {
      socket.destroy();
      return callback(refused, null);
    }
    callback(null, socket);
  });

/**
 * One HTTP agent for every crawler request. Node's default caps response
 * headers at 16 KB and some stores exceed it (Crumbl's home page did), which
 * surfaces as a "Headers Overflow" fetch failure. Timeouts are per phase so a
 * stalled body cannot hold a worker for longer than the fetch timeout.
 */
const agent = new Agent({ maxHeaderSize: 64 * 1024, headersTimeout: 15_000, bodyTimeout: 15_000, connect: publicOnly });

/** fetch() through the crawler agent; the return type is the standard Response. */
export function crawlerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return undiciFetch(url, { ...(init as object), dispatcher: agent } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
}

// robots-parser's bundled typings do not expose a call signature under
// NodeNext module resolution; the runtime export is the parser function.
export type Robots = {
  isAllowed(url: string, ua?: string): boolean | undefined;
  getCrawlDelay(ua?: string): number | undefined;
  getSitemaps(): string[];
};
export const robotsParser = robotsParserModule as unknown as (url: string, contents: string) => Robots;

export const BOT_NAME = 'SectionaryBot';
// 0.5 (18 Nov 2026): records short clips of moving sections and moves slideshows to their next slide.
// 0.6 (18 Nov 2026): on product pages, moves the photos, picks options and opens the size guide.
// 0.7 (20 Nov 2026): presses play on videos that wait for it, records them and pauses them again.
// 0.9 (4 Dec 2026): a daily A/B tests check (src/ab-pass.ts): the home page and the testing tool's configuration, two plain requests;
// and, during a capture, a screenshot of each version of a test the page already holds (src/ab-versions.ts), with no request.
// 1.0 (9 Dec 2026): ab-capture --pin may open a page once per version of a test with the testing tool's preview link,
// marked as a preview so the store's results leave it out, and never reports the visit (AB-09, src/ab-pin-visit.ts).
// 1.1 (14 Dec 2026): when a test runs on chosen products, the daily A/B tests check also reads the store's public
// product list (/products.json, up to two requests) to find those products' pages (src/ab-products.ts).
// 1.2 (15 Dec 2026): a site retake that looks for new pages also reads the store's sitemap (up to three files) and
// each candidate page once as plain HTML (up to twenty), to see what kind of page it is and its template (src/discover.ts).
export const BOT_VERSION = '1.2';
/** Set SECTIONARY_BOT_URL once the /bot page exists on the real domain. */
export const BOT_INFO_URL = process.env.SECTIONARY_BOT_URL || '';
export const BOT_TOKEN = `${BOT_NAME}/${BOT_VERSION}${BOT_INFO_URL ? ` (+${BOT_INFO_URL})` : ''}`;

export const DEFAULT_INTERVAL_MS = 1000;
export const OWN_SITE_INTERVAL_MS = 500;
export const MAX_CRAWL_DELAY_MS = 10_000;
export const FETCH_TIMEOUT_MS = 12_000;

export const DESKTOP_BASE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
// Android Chrome rather than iPhone Safari: we really are Chromium, and a site
// that sees Safari serves Apple's HEVC video, which Chromium cannot decode
// (nike.com's mobile hero came out as an error message).
export const MOBILE_BASE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export function botUserAgent(base: string): string {
  return `${base} ${BOT_TOKEN}`;
}

export type Verdict = { ok: true } | { ok: false; reason: 'blocklist' | 'robots' | 'robots-unreachable' | 'dead' };

type Rule = {
  source: 'robots' | 'none' | 'error' | 'dead';
  isAllowed: (url: string) => boolean;
  delayMs: number | null;
  /** The sitemaps robots.txt names (Sitemap: lines), for a site retake that looks for new pages. */
  sitemaps?: string[];
};

/** A DNS failure is a dead host, not a transient problem on our side. */
function isDnsFailure(e: unknown): boolean {
  const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code;
  return code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'CERT_HAS_EXPIRED' || code === 'ERR_TLS_CERT_ALTNAME_INVALID';
}

/**
 * Shopify serves every store from one platform, so "one request per second
 * per host" is not enough on its own: too many stores at once and the whole
 * IP gets 429s. Requests to known Shopify hosts share one lane (two in
 * flight, spaced out); everything else shares a wider lane.
 */
export type Lane = 'shopify' | 'other';

export class Lanes {
  private inflight: Record<Lane, number> = { shopify: 0, other: 0 };
  private nextAt: Record<Lane, number> = { shopify: 0, other: 0 };
  // Shopify answers 429 (robots.txt included) at two requests a second from
  // one IP across all its stores, measured 2026-09-17. One a second is clean.
  // The general lane is gentler than it looks: gallery entries carry no
  // platform hint, so many Shopify stores travel through it.
  private readonly limits: Record<Lane, { max: number; gapMs: number }> = { shopify: { max: 1, gapMs: 1000 }, other: { max: 4, gapMs: 300 } };

  async run<T>(lane: Lane, fn: () => Promise<T>): Promise<T> {
    const lim = this.limits[lane];
    for (;;) {
      const now = Date.now();
      if (this.inflight[lane] < lim.max && now >= this.nextAt[lane]) {
        this.inflight[lane]++;
        this.nextAt[lane] = now + lim.gapMs;
        break;
      }
      await sleep(Math.max(25, this.nextAt[lane] - now));
    }
    try {
      return await fn();
    } finally {
      this.inflight[lane]--;
    }
  }
}

/** One set of lanes per process. */
export const lanes = new Lanes();

export function laneFor(platformHint: string | null | undefined): Lane {
  return /shopify/i.test(platformHint || '') ? 'shopify' : 'other';
}

/** Seconds to wait after a 429, from Retry-After when present, capped. */
export function retryAfterMs(res: Response, fallbackSeconds = 45, capSeconds = 90): number {
  const ra = Number(res.headers.get('retry-after'));
  return Math.min(ra > 0 ? ra : fallbackSeconds, capSeconds) * 1000;
}

/**
 * Node's fetch (undici) can throw an internal assertion from a socket event
 * handler when a server sends a malformed response. It surfaces as an
 * uncaught exception no try/catch can reach and takes the whole crawl down.
 * For a batch crawler the right response is to log it and carry on: the
 * request itself times out through its AbortSignal. Anything else is rethrown.
 */
let guardInstalled = false;
export function installFetchCrashGuard(): void {
  if (guardInstalled) return;
  guardInstalled = true;
  process.on('uncaughtException', (err: NodeJS.ErrnoException) => {
    const stack = String(err && err.stack);
    if (err && err.code === 'ERR_ASSERTION' && stack.includes('undici')) {
      console.warn('  (ignored an undici assertion from a malformed response)');
      return;
    }
    console.error(err);
    process.exit(1);
  });
}

export class PoliteError extends Error {
  constructor(public readonly reason: string, public readonly url: string) {
    super(`${reason}: ${url}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function hostOf(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
}

// Reading and matching host lists lives in src/host-list.ts, which has no dependencies, so the
// platform can apply the block list with the same rules.
export { parseHostList } from './host-list.js';

export class Politeness {
  private readonly rules = new Map<string, Promise<Rule>>();
  private readonly nextAt = new Map<string, number>();
  private readonly blocked: Set<string>;
  private readonly abOnly: Set<string>;
  private readonly own: Set<string>;

  /** abOnly: stores that asked only to stop A/B tracking (isAbBlocked); their pages are still captured. */
  constructor(opts: { blocklist?: string[]; abOnly?: string[]; ownSites?: string[] } = {}) {
    this.blocked = new Set(parseHostList((opts.blocklist ?? []).join('\n')));
    this.abOnly = new Set(parseHostList((opts.abOnly ?? []).join('\n')));
    this.own = new Set(opts.ownSites ?? []);
  }

  /**
   * Load config/blocklist.txt and config/own-sites.txt (either may be missing), and the database's block list
   * (src/blocked-hosts.ts). Throws BlocklistUnavailable when the database is set but neither it nor the saved
   * copy can be read: the run must not start. `database: false` skips the database (tests).
   */
  static async fromConfig(dir = 'config', o: { database?: false | Parameters<typeof loadDatabaseLists>[0] } = {}): Promise<Politeness> {
    const load = async (name: string) => {
      try {
        return parseHostList(await readFile(path.join(dir, name), 'utf8'));
      } catch {
        return [];
      }
    };
    const db: LoadedLists = o.database === false
      ? { blocked: [], abOnly: [], source: 'none', note: null }
      : await loadDatabaseLists(o.database ?? {});
    if (db.note) console.warn(`[block list] ${db.note}`);
    return new Politeness({ blocklist: [...await load('blocklist.txt'), ...db.blocked], abOnly: db.abOnly, ownSites: await load('own-sites.txt') });
  }

  isBlocked(host: string): boolean {
    return hostListed(this.blocked, host);
  }

  /** For the A/B passes: blocked, or the store asked us to stop recording its A/B tests. */
  isAbBlocked(host: string): boolean {
    return this.isBlocked(host) || hostListed(this.abOnly, host);
  }

  /** The blocked hosts, for clearing their local files (src/forget-blocked.ts). */
  blockedHosts(): string[] {
    return [...this.blocked];
  }

  isOwn(host: string): boolean {
    return hostListed(this.own, host);
  }

  /** robots.txt for the origin, fetched once per run. */
  private rule(origin: string, lane: Lane = 'other'): Promise<Rule> {
    let p = this.rules.get(origin);
    if (!p) {
      p = this.loadRule(origin, lane);
      this.rules.set(origin, p);
    }
    return p;
  }

  private async loadRule(origin: string, lane: Lane): Promise<Rule> {
    const robotsUrl = `${origin}/robots.txt`;
    const get = () =>
      crawlerFetch(robotsUrl, {
        headers: { 'user-agent': botUserAgent(DESKTOP_BASE_UA), accept: 'text/plain,*/*' },
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    try {
      await this.wait(hostOf(origin));
      // The robots request itself goes through the platform lane: Shopify
      // throttles robots.txt like any other page when too many stores are
      // asked at once.
      let res = await lanes.run(lane, get);
      // A 429 on robots.txt is the platform telling us to slow down, not a
      // rule. Back off with growing waits before giving the host up for this run.
      for (let attempt = 1; res.status === 429 && attempt <= 2; attempt++) {
        await sleep(Math.max(retryAfterMs(res, 10, 60), attempt * 15_000));
        res = await lanes.run(lane, get);
      }
      if (res.status === 429) {
        // Still throttled on robots.txt itself. Nearly every store on a hosted
        // platform ships that platform's standard robots.txt, which allows the
        // home page and catalogue feeds, all the validator asks for. Assume the
        // conservative reading rather than lose the store; the page request
        // will say 429 itself if the throttle is real, and that is retried
        // slowly later. The capture crawler (a real browser) re-reads robots.
        return { source: 'none', isAllowed: (u) => !/\/(checkout|account|admin|cart|orders|search|login|customer)\b/.test(new URL(u).pathname), delayMs: null };
      }
      if (res.status === 200) {
        const txt = await res.text();
        const robots = robotsParser(robotsUrl, txt);
        const delay = robots.getCrawlDelay(BOT_NAME);
        return {
          source: 'robots',
          // A url outside this origin yields undefined; treat as allowed here,
          // the caller resolves the right origin first.
          isAllowed: (url) => robots.isAllowed(url, BOT_NAME) !== false,
          delayMs: typeof delay === 'number' ? Math.min(delay * 1000, MAX_CRAWL_DELAY_MS) : null,
          sitemaps: robots.getSitemaps(),
        };
      }
      // No robots file, or one we may not read (any 4xx but 429): the
      // convention is that everything is allowed; a site that blocks the bot
      // outright will say so again on the page request, which is then cached.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return { source: 'none', isAllowed: () => true, delayMs: null };
      // 429 (non-Shopify), 5xx and anything odd: assume "not now" for this run.
      return { source: 'error', isAllowed: () => false, delayMs: null };
    } catch (e) {
      if (isDnsFailure(e)) return { source: 'dead', isAllowed: () => false, delayMs: null };
      return { source: 'error', isAllowed: () => false, delayMs: null };
    }
  }

  /** A retry later in the same run should ask for robots.txt again, not reuse a remembered failure. */
  async forgetFailure(url: string): Promise<void> {
    const origin = new URL(url).origin;
    const p = this.rules.get(origin);
    if (p && (await p).source === 'error') this.rules.delete(origin);
  }

  /** May we request this URL? Own sites bypass robots, never the block list. */
  async allowed(url: string, lane: Lane = 'other'): Promise<Verdict> {
    const host = hostOf(url);
    if (this.isBlocked(host)) return { ok: false, reason: 'blocklist' };
    if (this.isOwn(host)) return { ok: true };
    const rule = await this.rule(new URL(url).origin, lane);
    if (rule.source === 'dead') return { ok: false, reason: 'dead' };
    if (rule.source === 'error') return { ok: false, reason: 'robots-unreachable' };
    return rule.isAllowed(url) ? { ok: true } : { ok: false, reason: 'robots' };
  }

  /** The sitemaps the origin's robots.txt names, read with its rules (no request of its own). */
  async sitemaps(origin: string, lane: Lane = 'other'): Promise<string[]> {
    return (await this.rule(new URL(origin).origin, lane)).sitemaps ?? [];
  }

  /** Block until this host may be hit again, then reserve the next slot. */
  async wait(host: string, extraDelayMs: number | null = null): Promise<void> {
    const h = host.toLowerCase().replace(/^www\./, '');
    const base = this.isOwn(h) ? OWN_SITE_INTERVAL_MS : DEFAULT_INTERVAL_MS;
    const interval = Math.max(base, extraDelayMs ?? 0);
    const now = Date.now();
    const due = this.nextAt.get(h) ?? 0;
    if (due > now) await sleep(due - now);
    this.nextAt.set(h, Math.max(now, due) + interval);
  }

  /** Pacing plus the site's own Crawl-delay, for page navigations. */
  async waitFor(url: string, lane: Lane = 'other'): Promise<void> {
    const host = hostOf(url);
    const rule = this.isOwn(host) ? null : await this.rule(new URL(url).origin, lane);
    await this.wait(host, rule?.delayMs ?? null);
  }

  /**
   * A plain fetch that obeys every rule above. Throws PoliteError when refused.
   * The robots.txt request (inside `allowed`) and the request itself each take
   * the platform lane in turn; callers must NOT wrap this in `lanes.run`, or
   * the nested acquisition deadlocks once the lane is full.
   */
  async fetch(url: string, init: RequestInit = {}, lane: Lane = 'other'): Promise<Response> {
    const verdict = await this.allowed(url, lane);
    if (!verdict.ok) throw new PoliteError(verdict.reason, url);
    await this.waitFor(url, lane);
    const headers = new Headers(init.headers);
    if (!headers.has('user-agent')) headers.set('user-agent', botUserAgent(DESKTOP_BASE_UA));
    return lanes.run(lane, () => crawlerFetch(url, { redirect: 'follow', ...init, headers, signal: init.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS) }));
  }
}
