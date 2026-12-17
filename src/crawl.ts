// The crawl worker (SEC-7): point it at a list of stores and leave it.
//
//   npm run crawl -- --seed seeds/stores.validated.csv --limit 50    enqueue the top 50 and run
//   npm run crawl -- --hosts myzoobox.com,allbirds.com               enqueue these and run
//   npm run crawl                                                    carry on with whatever is queued
//   npm run crawl -- --retry-failed                                  put failed and partial stores back in line, then run
//   npm run crawl -- --hosts allbirds.com --recapture                start these stores over, every page afresh
//   npm run crawl -- --report                                        counts, failure reasons, disk, ETA; runs nothing
//   npm run crawl -- --stop                                          ask a running crawl (from any terminal) to finish its pages and stop
//   npm run crawl -- --retakes retakes.json                          page retakes: the plan's pages and only those, each with its
//                                                                    recipe (platform: npm run retakes -- --plan retakes.json)
//   npm run crawl -- --recipes recipes.json …                        an ordinary crawl that uses the stores' recipes
//                                                                    (platform: npm run recipes -- --out recipes.json)
//
//   --parallel 3        stores captured at the same time (pages of one store always go one by one)
//   --max-attempts 2    tries per store before it is marked failed
//   --retry-delay 300   seconds a store cools off before its next try
//   --per-type 2        collection pages and product pages per store
//   --stop-after N      stop after N stores (for testing)
//   --enqueue-only      add to the queue, do not run
//   --empty-queue-ok    with --seed in AWS: fill an empty queue from the list on purpose; without it, a --seed into an
//                       empty queue there stops, as the computer's queue is copied in first (npm run queue-copy-in)
//   --out data          where captures go          --db data/queue.sqlite
//   --styles            also measure design metadata (SEC-31); off by default while it is proven
//   --clips             also record short clips of blocks that move by themselves (hero videos, slideshows), in slow motion
//   --sliders           with --clips: also press sliders that only move when pressed, and record them
//   --product           with --clips: on product pages, record the photo gallery, the product options and the size guide
//   --play              with --clips: press play on videos that wait for it, record them playing, pause them again
//   --interact          with --clips: open an FAQ question, hover product cards, open a quick view and the filters, close them again
//   --no-ab-versions    leave out the pictures of each version of a store's A/B test (src/ab-versions.ts), on by default
//   --no-blur-people    leave reviewers' names, faces and social posts unblurred (src/people-blur.ts, docs/SHOPPER-DATA.md);
//                       on by default, and only for checking the blur: such captures must not be imported
//   --moments safe      also capture moments (popups, open menus, sticky buy bars; src/moments.ts), own sites only for now
//   --moments all --moments-cart-scope own|optin|all   also fill one cart per store and photograph it (src/cart-session.ts);
//                       all also needs MOMENTS_CART_ALL=I_HAVE_SIGN_OFF
//
// Retakes (--retakes) touch nothing in the queue: each page's last capture moves to <out>-archive/, the page is
// captured again with what its recipe says to do differently (src/recipe.ts), and the stores go side by side as in
// a crawl, a store's pages one by one. Then the images and the import, as after any crawl; Incoming decides
// whether each retake worked, and the next plan tries the next recipe for the pages where it did not.
//
// It survives: a crash or a kill (the next start resumes; pages already
// captured are not captured again), a hung page (hard time limit per
// viewport), a dead browser (relaunched), Ctrl+C (the pages in flight finish,
// then every running store is handed back to the queue). A lock file stops two
// crawls running at once, which is what gets an IP throttled.
import { chromium, type Browser } from 'playwright';
import { captureBrowser } from './capture-browser.js';
import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { emptyQueueSeed, Queue, type SeedRow, type StoreRow, type StoreStatus } from './queue.js';
import { parseCsv } from './csv.js';
import { capturePage, pageSlug, pageType, DEFAULT_CAPTURE, type CaptureOptions, type PageResult, type ViewportName } from './capture-page.js';
import { drainPending, emptyPending, waitingCarts, MAX_WAITING, type CartScope, type HeldCart } from './cart-session.js';
import { parseMomentKinds } from './moment-logic.js';
import type { MomentKind } from '../web/src/contracts/manifest.js';
import { checkPage, chooseFromLinks, discoverShopify, EXPLORE_LIMITS, pickChecked, rankNew, readSitemaps, type PlacedLink, type Tally } from './discover.js';
import { buildIndex } from './build-index.js';
import { Politeness, installFetchCrashGuard, laneFor } from './polite.js';
import { forgetBlocked } from './forget-blocked.js';
import { readBook, readPlan, recipeFor, recipeWords } from './recipe.js';
import { LOCK_TOUCH_MS, dropLock, takeLock, touchLock } from './crawl-lock.js';
import type { CaptureRecipe, RetakePlanPage } from '../web/src/contracts/manifest.js';

installFetchCrashGuard();

type Options = {
  seed: string | null;
  hosts: string[];
  limit: number;
  parallel: number;
  maxAttempts: number;
  retryDelayMs: number;
  perType: number;
  stopAfter: number;
  enqueueOnly: boolean;
  /** With --seed in AWS: fill an empty queue from the list on purpose (src/queue.ts, emptyQueueSeed). */
  emptyQueueOk: boolean;
  retryFailed: boolean;
  recapture: boolean;
  report: boolean;
  stop: boolean;
  force: boolean;
  headed: boolean;
  styles: boolean;
  /** Record clips of blocks that move by themselves (src/clips.ts). */
  clips: boolean;
  /** With clips: press sliders that only move when pressed, and record them. */
  sliders: boolean;
  /** With clips, on product pages: the photo gallery, the product options and the size guide (stage 2). */
  product: boolean;
  /** With clips: videos that wait for a press are pressed, recorded and paused again (stage 3). */
  play: boolean;
  /** With clips: an FAQ question, product cards, a quick view and the filters are opened or hovered, then put back (stage 4). */
  interact: boolean;
  /** Pictures of each version of an A/B test whose page holds every version (src/ab-versions.ts); --no-ab-versions turns them off. */
  abVersions: boolean;
  /** Blur the people on each page before it is pictured (src/people-blur.ts); --no-blur-people turns it off. */
  blurPeople: boolean;
  out: string;
  db: string;
  moments: MomentKind[];
  momentsCartScope: CartScope;
  /** A retake plan (npm run retakes -- --plan FILE): capture its pages, each with its recipe, and nothing else. */
  retakes: string | null;
  /** The stores' recipes (npm run recipes -- --out FILE), for every page an ordinary crawl captures. */
  recipes: string | null;
};

function parseArgs(argv: string[]): Options {
  const o: Options = { seed: null, hosts: [], limit: Infinity, parallel: 3, maxAttempts: 2, retryDelayMs: 300_000, perType: 2, stopAfter: Infinity, enqueueOnly: false, emptyQueueOk: false, retryFailed: false, recapture: false, report: false, stop: false, force: false, headed: false, styles: false, clips: false, sliders: false, product: false, play: false, interact: false, abVersions: true, blurPeople: true, out: 'data', db: '', moments: [], momentsCartScope: 'own', retakes: null, recipes: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed') o.seed = argv[++i];
    else if (a === '--hosts') o.hosts = argv[++i].split(',').map((h) => h.trim().toLowerCase().replace(/^www\./, '')).filter(Boolean);
    else if (a === '--limit') o.limit = Number(argv[++i]);
    else if (a === '--parallel') o.parallel = Math.max(1, Number(argv[++i]));
    else if (a === '--max-attempts') o.maxAttempts = Math.max(1, Number(argv[++i]));
    else if (a === '--retry-delay') o.retryDelayMs = Math.max(0, Number(argv[++i])) * 1000;
    else if (a === '--per-type') o.perType = Math.max(0, Number(argv[++i]));
    else if (a === '--stop-after') o.stopAfter = Number(argv[++i]);
    else if (a === '--enqueue-only') o.enqueueOnly = true;
    else if (a === '--empty-queue-ok') o.emptyQueueOk = true;
    else if (a === '--retry-failed') o.retryFailed = true;
    else if (a === '--recapture') o.recapture = true;
    else if (a === '--report') o.report = true;
    else if (a === '--stop') o.stop = true;
    else if (a === '--force') o.force = true;
    else if (a === '--headed') o.headed = true;
    else if (a === '--styles') o.styles = true;
    else if (a === '--clips') o.clips = true;
    else if (a === '--sliders') o.sliders = true;
    else if (a === '--product') o.product = true;
    else if (a === '--play') o.play = true;
    else if (a === '--interact') o.interact = true;
    else if (a === '--no-ab-versions') o.abVersions = false;
    else if (a === '--no-blur-people') o.blurPeople = false;
    else if (a === '--moments-cart-scope') {
      const v = argv[++i];
      if (v !== 'own' && v !== 'optin' && v !== 'all') {
        console.error('--moments-cart-scope must be own, optin or all');
        process.exit(1);
      }
      o.momentsCartScope = v;
    } else if (a === '--moments') {
      try {
        o.moments = parseMomentKinds(argv[++i] || '');
      } catch (e) {
        console.error((e as Error).message);
        process.exit(1);
      }
    }
    else if (a === '--retakes') o.retakes = argv[++i];
    else if (a === '--recipes') o.recipes = argv[++i];
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--db') o.db = argv[++i];
    else {
      console.error(`Unknown argument ${a}. See the header of src/crawl.ts for usage.`);
      process.exit(1);
    }
  }
  if (!o.db) o.db = path.join(o.out, 'queue.sqlite');
  return o;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- One crawl at a time ------------------------------------------------------
/** Old captures live beside the output folder, never inside it: the importer reads every manifest under it. */
function archiveRoot(out: string): string {
  const abs = path.resolve(out);
  return path.join(path.dirname(abs), `${path.basename(abs)}-archive`);
}

async function setAside(out: string, hosts: string[]): Promise<number> {
  const dest = path.join(archiveRoot(out), `replaced-${new Date().toISOString().slice(0, 10)}`);
  let moved = 0;
  for (const host of hosts) {
    const from = path.join(out, host);
    if (!existsSync(from)) continue;
    await mkdir(dest, { recursive: true });
    const to = path.join(dest, host);
    await rename(from, existsSync(to) ? `${to}-${Date.now()}` : to);
    moved++;
  }
  return moved;
}

/** A retake's page starts afresh too: its last capture moves to <out>-archive/ so the importer reads only the new one. */
async function setAsidePage(out: string, host: string, slug: string): Promise<boolean> {
  const from = path.join(out, host, slug);
  if (!existsSync(from)) return false;
  const dest = path.join(archiveRoot(out), `replaced-${new Date().toISOString().slice(0, 10)}`, host);
  await mkdir(dest, { recursive: true });
  const to = path.join(dest, slug);
  await rename(from, existsSync(to) ? `${to}-${Date.now()}` : to);
  return true;
}

// ---- Report -------------------------------------------------------------------
function fmtDuration(ms: number): string {
  const m = Math.round(ms / 60000);
  return m < 90 ? `${m} min` : `${(m / 60).toFixed(1)} h`;
}
const mb = (bytes: number) => bytes / (1024 * 1024);

async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const p = path.join(dir, name);
    const s = await stat(p).catch(() => null);
    if (!s) continue;
    total += s.isDirectory() ? await dirBytes(p) : s.size;
  }
  return total;
}

async function report(q: Queue, opts: Options, toFile: boolean): Promise<string> {
  const c = q.counts();
  const t = q.totals();
  const remaining = (c.pending || 0) + (c.running || 0);
  const lines: string[] = [];
  lines.push(`# Crawl report · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, '');
  lines.push(`Stores in the queue: ${t.stores}`);
  for (const s of ['done', 'partial', 'failed', 'skipped', 'running', 'pending']) if (c[s]) lines.push(`- ${s}: ${c[s]}`);
  lines.push('', `Pages recorded: ${t.pages} (${t.pagesCaptured} captured in full) · blocks: ${t.blocks}`);
  if (t.homeOnly) lines.push(`Stores where only the home page was found (no recognisable collection or product links): ${t.homeOnly}`);
  if (t.captured && t.bytes) lines.push(`Disk: ${mb(t.bytes).toFixed(0)} MB for ${t.captured} store(s), ${mb(t.bytes / t.captured).toFixed(0)} MB each · 1,000 stores would need about ${(mb(t.bytes / t.captured) * 1000 / 1024).toFixed(0)} GB`);
  if (t.avgStoreMs) lines.push(`Time: ${(t.avgStoreMs / 1000).toFixed(0)} s per store on average${remaining ? ` · ${remaining} left at ${opts.parallel} in parallel is about ${fmtDuration((remaining * t.avgStoreMs) / opts.parallel)}` : ''}`);
  const byPlatform = new Map<string, Record<string, number>>();
  for (const r of q.platformBreakdown()) byPlatform.set(r.platform, { ...(byPlatform.get(r.platform) || {}), [r.status]: r.n });
  if (byPlatform.size > 1) {
    lines.push('', 'By platform (done / partial / failed / skipped / still to do):');
    for (const [platform, n] of byPlatform) lines.push(`- ${platform}: ${n.done || 0} / ${n.partial || 0} / ${n.failed || 0} / ${n.skipped || 0} / ${(n.pending || 0) + (n.running || 0)}`);
  }
  const reasons = q.reasons();
  if (reasons.length) {
    lines.push('', 'Why things failed or were skipped:');
    for (const r of reasons) lines.push(`- ${r.scope}: ${r.reason} × ${r.n}`);
  }
  const failed = q.list('failed', 15);
  if (failed.length) {
    lines.push('', 'Failed stores (first 15 by rank):');
    for (const f of failed) lines.push(`- ${f.host} (${f.platform || 'unknown'}, ${f.attempts} attempt(s)): ${f.reason}`);
  }
  const text = lines.join('\n') + '\n';
  if (toFile) await writeFile(path.join(opts.out, 'crawl-report.md'), text, 'utf8');
  return text;
}

// ---- One store ----------------------------------------------------------------
type Ctx = {
  q: Queue; polite: Politeness; opts: Options; capture: CaptureOptions; browser: () => Promise<Browser>; log: (e: Record<string, unknown>) => Promise<void>; stopping: () => boolean;
  /** The stores' recipes (--recipes), by store; null without the flag. */
  recipes: Map<string, { pageType: string | null; recipe: CaptureRecipe }[]> | null;
};
type Outcome = { status: StoreStatus; pages: number; blocks: number; ms: number; reason: string | null };

// Marketplaces, social profiles and domain sellers: a store domain that forwards to one of these has no site of its own to capture.
const ELSEWHERE = /(^|\.)(amazon\.[a-z.]{2,6}|etsy\.com|ebay\.[a-z.]{2,6}|walmart\.com|aliexpress\.com|linktr\.ee|facebook\.com|instagram\.com|tiktok\.com|hugedomains\.com|dan\.com|sedo\.com|afternic\.com|godaddy\.com)$/i;
const BROWSER_GONE =/browser:|has been closed|Target closed|Browser closed|disconnected|crashed/i;
// Worth a second try after a cool-off. A bot wall (403) or a missing page (404) is not.
// "dead" (DNS failed) is here on purpose: on the full run four household names
// came back "dead" and answered a minute later. A domain that is really gone
// fails again after the cool-off and is then marked failed.
const TRANSIENT = /^dead$|robots-unreachable|page-timeout|ERR_TIMED_OUT|ERR_NETWORK|ERR_CONNECTION_RESET|ERR_CONNECTION_TIMED_OUT|ERR_NAME_NOT_RESOLVED|ERR_HTTP2_PROTOCOL_ERROR|ERR_ABORTED|ERR_INTERNET_DISCONNECTED|http-429|http-5\d\d|Timeout \d+ms exceeded|browser:|has been closed|crashed/i;

/** One page, tried again once when the browser (not the site) was the problem. `ctx.browser()` starts a new browser if the old one died. */
async function captureResilient(ctx: Ctx, url: string, extra: Partial<CaptureOptions>): Promise<PageResult> {
  const o = { ...ctx.capture, ...extra };
  // An ordinary crawl with --recipes: the store's recipe for this type of page. A retake brings its own.
  if (!('recipe' in extra) && ctx.recipes) o.recipe = recipeFor(ctx.recipes, extra.host ?? new URL(url).hostname, pageType(new URL(url)));
  let r = await capturePage(await ctx.browser(), url, o, ctx.polite);
  if (r.status === 'failed' && r.reason && BROWSER_GONE.test(r.reason) && !ctx.stopping()) r = await capturePage(await ctx.browser(), url, o, ctx.polite);
  // A page that loaded fine but has nothing to cut up: a geo-block ("you cannot
  // visit our store from your location"), a bot wall answering 200, an empty
  // shell. Useless to a block library, so it is a failure with the page's own
  // words as the reason, and its files do not stay around to be imported.
  if ((r.status === 'captured' || r.status === 'partial') && r.blocks === 0) {
    await rm(path.join(o.out, r.host, r.slug), { recursive: true, force: true }).catch(() => {});
    r.status = 'failed';
    r.reason = r.emptyText !== null ? `no-content: "${r.emptyText.slice(0, 120)}"` : 'no block could be captured';
  }
  return r;
}

async function processStore(ctx: Ctx, s: StoreRow): Promise<Outcome> {
  const { q, polite, opts } = ctx;
  const t0 = Date.now();
  const home = `https://${s.host}/`;
  // Every page files under the store's own name, even when the site redirects to a regional host.
  const extra: Partial<CaptureOptions> = { host: s.host, lane: laneFor(s.platform) };
  const record = async (r: PageResult) => {
    q.recordPage(s.host, { url: r.url, type: r.type, status: r.status, reason: r.reason, blocks: r.blocks, desktopMs: r.ms.desktop ?? null, mobileMs: r.ms.mobile ?? null });
    await ctx.log({ host: s.host, url: r.url, action: r.status, reason: r.reason, blocks: r.blocks, ms: r.ms });
  };

  if (polite.isBlocked(s.host)) {
    q.finish(s.host, { status: 'skipped', reason: 'blocklist', pagesTotal: 0, pagesOk: 0, blocks: 0, ms: 0 });
    return { status: 'skipped', pages: 0, blocks: 0, ms: 0, reason: 'blocklist' };
  }
  if (s.attempts > 1) await polite.forgetFailure(home);

  let pagesOk = 0;
  let blocks = 0;
  const problems: string[] = [];
  let urls: string[];
  let robotsRetried = false;

  // A resumed store whose home page is safely on disk keeps its page list: no second visit just to rediscover it.
  const homeDone = q.pageCaptured(s.host, home);
  const plan = s.plan ? (JSON.parse(s.plan) as string[]) : null;
  if (homeDone && plan) {
    urls = plan;
    pagesOk = 1;
    blocks = homeDone.blocks;
  } else {
    // Home first: it proves a real browser gets in, tells us the platform, and
    // carries the links we need when there is no catalogue feed.
    const homeRes = await captureResilient(ctx, home, { ...extra, wantLinks: true });
    // A Shopify store behind its password page (closed, or not launched yet) has nothing to show, and must not reach the library.
    if (homeRes.finalUrl && /^\/password\/?$/.test(new URL(homeRes.finalUrl).pathname)) {
      await rm(path.join(opts.out, s.host, 'home'), { recursive: true, force: true }).catch(() => {});
      homeRes.status = 'skipped';
      homeRes.reason = 'password-page';
      homeRes.blocks = 0;
    }
    // The brand gave up its own shop: the domain now forwards to a marketplace
    // storefront (britishknights.com -> amazon.com) or to a domain seller.
    const landedOn = homeRes.finalUrl ? new URL(homeRes.finalUrl).hostname : '';
    if (ELSEWHERE.test(landedOn) && !ELSEWHERE.test(s.host)) {
      await rm(path.join(opts.out, s.host, 'home'), { recursive: true, force: true }).catch(() => {});
      homeRes.status = 'skipped';
      homeRes.reason = `redirects-to: ${landedOn.replace(/^www\./, '')}`;
      homeRes.blocks = 0;
    }
    await record(homeRes);
    if (homeRes.status === 'skipped' || homeRes.status === 'failed') {
      const reason = homeRes.reason || 'home page failed';
      const ms = Date.now() - t0;
      if (TRANSIENT.test(reason)) return { status: q.retryOrFail(s.host, reason, opts.maxAttempts, opts.retryDelayMs), pages: 0, blocks: 0, ms, reason };
      const status: StoreStatus = homeRes.status === 'skipped' && reason !== 'dead' ? 'skipped' : 'failed';
      q.finish(s.host, { status, reason, pagesTotal: 1, pagesOk: 0, blocks: 0, ms });
      return { status, pages: 0, blocks: 0, ms, reason };
    }
    pagesOk = 1;
    blocks = homeRes.blocks;
    if (homeRes.status === 'partial' && homeRes.reason) problems.push(`home: ${homeRes.reason}`);
    if (homeRes.site && homeRes.site.platform !== 'unknown') q.setPlatform(s.host, homeRes.site.platform);

    // Which other pages: the collections and products the store features on its
    // own home page first. On Shopify the catalogue feeds fill the gaps (and add
    // the cart); elsewhere the links are all there is.
    const origin = new URL(homeRes.finalUrl || home).origin;
    const limits = { collections: opts.perType, products: opts.perType };
    const fromLinks = opts.perType > 0 ? chooseFromLinks(homeRes.links, limits) : [];
    urls = [];
    if (opts.perType > 0 && (homeRes.site?.platform === 'shopify' || /shopify/i.test(s.platform || ''))) {
      try {
        const d = await discoverShopify(polite, origin, limits, fromLinks);
        if (d.shopify) urls = d.urls.filter((u) => new URL(u).pathname !== '/');
      } catch {
        /* feed refused: fall back to the links */
      }
    }
    if (!urls.length) urls = fromLinks;
    urls = [...new Set(urls)];
    q.setPlan(s.host, urls);
  }

  // A cart a product page filled goes with us to the store's cart page (src/cart-session.ts); whatever is
  // still held when the store ends, for any reason, is emptied in the finally.
  const held: Partial<Record<ViewportName, HeldCart>> = {};
  try {
    for (const url of urls) {
      if (ctx.stopping()) {
        q.release(s.host, Date.now() - t0);
        return { status: 'pending', pages: pagesOk, blocks, ms: Date.now() - t0, reason: 'stopped, will resume' };
      }
      const already = q.pageCaptured(s.host, url);
      if (already) {
        pagesOk++;
        blocks += already.blocks;
        continue;
      }
      const toCart = pageType(new URL(url)) === 'cart' && Object.keys(held).length > 0;
      const pageExtra: Partial<CaptureOptions> = toCart ? { ...extra, cartStates: { ...held } } : extra;
      let r = await captureResilient(ctx, url, pageExtra);
      // robots.txt did not answer (often the www or regional host the store
      // redirected to). That is a hiccup, not a "no": one more try after a pause,
      // and if it still fails the store ends "partial" so --retry-failed returns to it.
      if (r.status === 'skipped' && r.reason === 'robots-unreachable' && !robotsRetried) {
        robotsRetried = true;
        await sleep(15_000);
        await polite.forgetFailure(url);
        r = await captureResilient(ctx, url, pageExtra);
      }
      if (r.cart) Object.assign(held, r.cart);
      for (const vp of r.emptied ?? []) delete held[vp];
      await record(r);
      if (r.status === 'captured' || r.status === 'partial') {
        pagesOk++;
        blocks += r.blocks;
      }
      if (r.status === 'partial' || r.status === 'failed' || (r.status === 'skipped' && r.reason === 'robots-unreachable')) problems.push(`${r.type}: ${r.reason}`);
    }

    const status: StoreStatus = problems.length === 0 ? 'done' : 'partial';
    const reason = problems.length ? problems.slice(0, 3).join(' | ').slice(0, 300) : null;
    const ms = Date.now() - t0;
    q.finish(s.host, { status, reason, pagesTotal: 1 + urls.length, pagesOk, blocks, ms, bytes: await dirBytes(path.join(opts.out, s.host)) });
    return { status, pages: pagesOk, blocks, ms, reason };
  } finally {
    // The cart page was not reached, failed, or never existed: empty the cart anyway, and check.
    // A cart already tried and rate limited is left alone until it has been quiet (cart-session.ts QUIET_MS).
    if (opts.moments.includes('add-to-cart')) await emptyPending(await ctx.browser(), opts.out, { host: s.host }).catch(() => null);
  }
}

// ---- A page retake ------------------------------------------------------------
/**
 * One page of a retake plan. Its last capture goes to the archive, then it is captured with its recipe. A page
 * this plan already captured (its manifest is newer than the plan) is left as it is, so a stopped run carries on.
 * The queue is not touched.
 */
async function retakePage(ctx: Ctx, p: RetakePlanPage, madeAt: string): Promise<PageResult> {
  const u = new URL(p.url);
  const blank: PageResult = { url: p.url, host: p.host, slug: pageSlug(u), type: pageType(u), status: 'skipped', reason: null, blocks: 0, ms: {}, site: null, links: [], finalUrl: null, emptyText: null, lines: [] };
  if (ctx.polite.isBlocked(p.host)) return { ...blank, reason: 'blocklist' };
  const manifest = path.join(ctx.opts.out, p.host, blank.slug, 'manifest.json');
  const done = existsSync(manifest) ? (JSON.parse(await readFile(manifest, 'utf8').catch(() => '{}')) as { page?: { capturedAt?: string }; blocks?: unknown[] }) : null;
  if (done?.page?.capturedAt && done.page.capturedAt > madeAt) return { ...blank, status: 'captured', reason: 'already captured by this plan', blocks: done.blocks?.length ?? 0 };
  await setAsidePage(ctx.opts.out, p.host, blank.slug);
  const r = await captureResilient(ctx, p.url, { host: p.host, lane: laneFor(p.platform), recipe: p.recipe, wantLinks: Boolean(p.explore), openMenus: Boolean(p.explore) });
  await ctx.log({ host: p.host, url: p.url, action: r.status, retake: { attempt: p.attempt, retakes: p.retakes, recipe: p.recipe }, reason: r.reason, blocks: r.blocks, ms: r.ms });
  if (p.explore && (r.status === 'captured' || r.status === 'partial') && !ctx.stopping()) await explorePages(ctx, p, r, madeAt);
  return r;
}

/**
 * A site retake that looks for pages the store does not have yet (RetakePlanPage.explore): the home page just captured
 * gives its links with where each sits, Shopify its catalogue feed and the store its sitemap (src/discover.ts,
 * rankNew); each candidate is read once as plain HTML before it is chosen (pickChecked), so a page that is gone, the
 * wrong kind, a collection or product on a template the store has (RetakePlanPage.knownTemplates), or a page built like
 * one just found or one of its own where pages name no template, is left out.
 * The chosen pages are captured beside it, with no recipe. Each page's line in the log says which page it was found
 * from (explore.from), as does one line with how many were found, so the retake run can say so on the job.
 */
async function explorePages(ctx: Ctx, p: RetakePlanPage, home: PageResult, madeAt: string): Promise<void> {
  const explore = p.explore!;
  const origin = new URL(home.finalUrl || p.url).origin;
  const lane = laneFor(home.site?.platform ?? p.platform);
  const shopify = home.site?.platform === 'shopify' || /shopify/i.test(p.platform || '');
  const links: (string | PlacedLink)[] = home.placedLinks?.length ? [...home.placedLinks] : [...home.links];
  const limits = EXPLORE_LIMITS[explore];
  if (limits.collections + limits.products > 0 && shopify) {
    // Shopify often answers the feed 429 right after the home page (seen on myzoobox.com, 10 Dec 2026): one more try after a pause.
    for (let tryNo = 0; tryNo < 2 && !ctx.stopping(); tryNo++) {
      if (tryNo) await sleep(20_000);
      try {
        // More than the limits: some will be on a template the store has.
        const d = await discoverShopify(ctx.polite, origin, { collections: limits.collections * 3, products: limits.products * 4 });
        if (d.shopify) { links.push(...d.urls.map((url): PlacedLink => ({ url, place: 'feed' }))); break; }
      } catch {
        /* feed refused: try again, then the links are all there is */
      }
    }
  }
  const hosts = [p.host, new URL(p.url).hostname, new URL(origin).hostname];
  // The sitemap holds the pages a store does not link from its home page (campaigns, ads' landing pages); off Shopify, its collections and products too.
  const fromSitemap = ctx.stopping() ? [] : await readSitemaps(ctx.polite, origin, { pages: limits.landing > 0, collections: limits.collections > 0 && !shopify, products: limits.products > 0 && !shopify }, lane, hosts);
  links.push(...fromSitemap);
  const tally: Tally = { pages: 0, known: 0, skipped: 0 };
  const ranked = rankNew(links, { hosts, known: [...(p.known ?? []), p.url], tally });
  const pick = await pickChecked(ranked, { explore, knownTemplates: p.knownTemplates, known: p.known, check: (url) => checkPage(ctx.polite, url, lane), stopping: ctx.stopping });
  const found = pick.urls;
  const what = explore === 'more' ? 'more shop pages' : explore === 'landing' ? 'landing pages' : 'more shop and landing pages';
  const checked = `${pick.checks} checked${pick.blind ? ' (then by address: the store refuses plain requests)' : ''}, ${pick.sameTemplate} on a template it has, ${pick.gone} gone`;
  console.log(`  ${p.host}: looking for ${what}: ${found.length} new of ${links.length} link(s), ${fromSitemap.length} from the sitemap, so ${tally.pages} page(s), ${tally.known} here already, ${tally.skipped} legal, service and the like; ${checked}${found.length ? `: ${found.map((u) => new URL(u).pathname).join(', ')}` : ''}`);
  await ctx.log({ host: p.host, url: p.url, action: 'explored', explore: { from: p.url, found: found.length, urls: found, sitemap: fromSitemap.length, ...tally, checked: pick.checks, sameTemplate: pick.sameTemplate, gone: pick.gone } });
  for (const url of found) {
    if (ctx.stopping()) break;
    const u = new URL(url);
    const slug = pageSlug(u);
    // A stopped run that carries on leaves the pages this plan already captured as they are.
    const manifest = path.join(ctx.opts.out, p.host, slug, 'manifest.json');
    const done = existsSync(manifest) ? (JSON.parse(await readFile(manifest, 'utf8').catch(() => '{}')) as { page?: { capturedAt?: string } }) : null;
    if (done?.page?.capturedAt && done.page.capturedAt > madeAt) continue;
    let r: PageResult;
    try {
      r = await captureResilient(ctx, url, { host: p.host, lane });
    } catch (e) {
      r = { url, host: p.host, slug, type: pageType(u), status: 'failed', reason: `worker error: ${(e as Error).message.split('\n')[0]}`, blocks: 0, ms: {}, site: null, links: [], finalUrl: null, emptyText: null, lines: [] };
    }
    console.log(`    new ${r.type} ${u.pathname} · ${r.status} · ${r.blocks} blocks${r.reason ? ' · ' + r.reason.slice(0, 120) : ''}`);
    await ctx.log({ host: p.host, url, action: r.status, explore: { from: p.url }, reason: r.reason, blocks: r.blocks, ms: r.ms });
  }
}

// ---- Main ---------------------------------------------------------------------
async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.out, { recursive: true });
  const lock = path.join(opts.out, 'crawl.lock');
  // Ctrl+C only reaches a crawl in the same terminal (and on Windows not at
  // all when it runs in the background), hence a flag file as the second way.
  const stopFile = path.join(opts.out, 'crawl.stop');
  if (opts.stop) {
    if (!existsSync(lock)) console.log('No crawl is running here.');
    else {
      writeFileSync(stopFile, new Date().toISOString());
      console.log('Asked the running crawl to stop. It finishes the pages in flight first (up to a few minutes).');
    }
    return;
  }
  const q = new Queue(opts.db);

  if (opts.report) {
    console.log(await report(q, opts, false));
    q.close();
    return;
  }

  // A retake plan: its pages and only those. Nothing is queued, and the queue's stores stay as they are.
  const plan = opts.retakes ? await readPlan(opts.retakes) : null;
  if (plan) {
    if (opts.seed || opts.hosts.length || opts.recapture || opts.retryFailed || opts.recipes) {
      console.error("--retakes captures the plan's pages, each with its own recipe: leave out --seed, --hosts, --recapture, --retry-failed and --recipes.");
      q.close();
      process.exit(1);
    }
    for (const d of plan.dropped) console.log(`Left out of the plan: ${d}`);
    if (!plan.pages.length) {
      console.log('The plan has no page to capture.');
      q.close();
      return;
    }
  }
  const recipes = opts.recipes ? await readBook(opts.recipes) : null;
  if (recipes) console.log(`Recipes for ${recipes.size} store(s) from ${opts.recipes}.`);

  // In AWS, a first --seed waits for the computer's queue (src/queue.ts, emptyQueueSeed).
  const emptySeed = emptyQueueSeed(opts, Object.values(q.counts()).reduce((a, b) => a + b, 0));
  if (emptySeed) {
    console.error(emptySeed);
    q.close();
    process.exit(1);
  }

  // Enqueue
  const seeds: SeedRow[] = [];
  if (opts.seed) {
    for (const r of parseCsv(await readFile(opts.seed, 'utf8'))) {
      if (!r.host) continue;
      if (opts.hosts.length && !opts.hosts.includes(r.host)) continue;
      seeds.push({ host: r.host, finalHost: r.final_host || null, brand: r.brand || null, platform: r.platform || null, rank: r.tranco_rank ? Number(r.tranco_rank) : null });
      if (seeds.length >= opts.limit) break;
    }
  }
  for (const h of opts.hosts) if (!seeds.some((s) => s.host === h)) seeds.push({ host: h });
  if (seeds.length) {
    const e = q.enqueue(seeds);
    console.log(`Enqueued ${e.added} new store(s); ${e.existing} already in the queue.`);
  }
  if (opts.recapture) {
    if (!seeds.length) {
      console.error('--recapture needs to know which stores: add --hosts a.com,b.com or --seed <file>.');
      q.close();
      process.exit(1);
    }
    console.log(`Starting ${q.reset(seeds.map((s) => s.host))} store(s) over.`);
  }
  if (opts.retryFailed) console.log(`Put ${q.requeue(['failed', 'partial'])} failed or partial store(s) back in line.`);
  if (opts.enqueueOnly) {
    console.log(await report(q, opts, false));
    q.close();
    return;
  }

  takeLock(lock, opts.force);
  // Crawls on other machines that share this folder see by its touches that this one runs (src/crawl-lock.ts).
  const touching = setInterval(() => touchLock(lock), LOCK_TOUCH_MS);
  touching.unref();
  dropLock(stopFile); // a stop request left over from an earlier run
  // A store started over keeps nothing of its last capture in the output: its
  // page plan can differ this time, and leftover page folders would be imported
  // beside the new ones. They move to <out>-archive/, nothing is deleted.
  if (opts.recapture) {
    const moved = await setAside(opts.out, seeds.map((s) => s.host));
    if (moved) console.log(`Moved the old captures of ${moved} store(s) to ${archiveRoot(opts.out)}.`);
  }
  // Chromium's scratch profile goes next to the captures, not on the system
  // drive, or where CRAWL_TMP says (in AWS the task's own disk, as the captures
  // are on a network file system). A killed run leaves one behind, so the
  // folder is cleared first.
  const tmp = path.resolve(process.env.CRAWL_TMP || path.join(opts.out, '.tmp'));
  await rm(tmp, { recursive: true, force: true }).catch(() => {});
  await mkdir(tmp, { recursive: true });
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = tmp;
  const resumed = q.resetRunning();
  if (resumed) console.log(`Resuming: ${resumed} store(s) were mid-capture when the last run ended.`);

  // The block list: the file and the database (src/blocked-hosts.ts), read now, at the start of the run. With the
  // database out of reach and no saved copy, the run stops here rather than risk a blocked store.
  let polite: Politeness;
  try {
    polite = await Politeness.fromConfig('config', { database: { cacheFile: path.join(opts.out, 'blocked-hosts.json') } });
  } catch (error) {
    clearInterval(touching);
    dropLock(lock);
    throw error;
  }
  // A blocked store leaves this machine too: its queue rows, capture folders and A/B lines (src/forget-blocked.ts).
  const forgotten = await forgetBlocked({ out: opts.out, archive: archiveRoot(opts.out), blocked: (h) => polite.isBlocked(h), queue: q });
  if (forgotten.queue.length || forgotten.folders.length || forgotten.abLines) {
    console.log(`Forgot blocked stores: ${forgotten.queue.length} from the queue (${forgotten.queue.join(', ')}), ${forgotten.folders.length} capture folder(s), ${forgotten.abLines} A/B line(s).`);
  }
  const logFile = path.join(opts.out, 'crawl-log.jsonl');
  const log = (e: Record<string, unknown>) => appendFile(logFile, JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n');

  // One browser for the run, replaced when it dies. Playwright's own Ctrl+C
  // handling is off: it would kill the browser under the pages in flight.
  let browser: Browser | null = null;
  let launching: Promise<Browser> | null = null;
  const getBrowser = async (): Promise<Browser> => {
    if (browser && browser.isConnected()) return browser;
    if (!launching) {
      if (browser) console.log('  the browser went away, starting a new one…');
      const dead = browser;
      browser = null;
      launching = (async () => {
        await dead?.close().catch(() => {});
        const b = await chromium.launch({ ...captureBrowser(), headless: !opts.headed, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
        browser = b;
        launching = null;
        return b;
      })().catch((e) => {
        launching = null;
        throw e;
      });
    }
    return launching;
  };

  let stopping = false;
  let stops = 0;
  const announceStop = () => console.log('\nStopping: the pages in flight finish first, then the stores go back to the queue. Ctrl+C again to quit now.');
  const isStopping = () => {
    if (!stopping && existsSync(stopFile)) {
      stopping = true;
      announceStop();
    }
    return stopping;
  };
  const onStop = () => {
    stops++;
    if (stops === 1) {
      stopping = true;
      announceStop();
    } else {
      dropLock(lock);
      process.exit(130);
    }
  };
  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);

  const ctx: Ctx = { q, polite, opts, capture: { ...DEFAULT_CAPTURE, out: opts.out, styles: opts.styles, clips: opts.clips, sliders: opts.sliders, product: opts.product, play: opts.play, interact: opts.interact, abVersions: opts.abVersions, blurPeople: opts.blurPeople, moments: opts.moments, momentsCartScope: opts.momentsCartScope }, browser: getBrowser, log, stopping: isStopping, recipes };
  // Retakes: the plan's stores side by side, a store's pages one by one, as in a crawl.
  const planStores: { host: string; pages: RetakePlanPage[] }[] = [];
  for (const p of plan?.pages ?? []) {
    const store = planStores.find((x) => x.host === p.host);
    if (store) store.pages.push(p);
    else planStores.push({ host: p.host, pages: [p] });
  }
  const todo = plan ? plan.pages.length : q.counts().pending || 0;
  console.log(plan ? `${todo} page(s) of ${planStores.length} store(s) to capture again, ${opts.parallel} store(s) at a time -> ${opts.out}/` : `${todo} store(s) to capture, ${opts.parallel} at a time -> ${opts.out}/`);

  let claimed = 0;
  let finished = 0;
  let announcedWait = false;
  const t0 = Date.now();
  const worker = async () => {
    while (!isStopping() && claimed < opts.stopAfter) {
      const s = q.claim();
      if (!s) {
        // Nothing to pick up right now. Done, unless a store is cooling off before its retry.
        const due = q.nextDueInMs();
        if (due === null) return;
        if (!announcedWait) {
          announcedWait = true;
          console.log(`  waiting ${Math.ceil(due / 1000)} s: a store is cooling off before its retry`);
        }
        await sleep(Math.min(due + 250, 5_000));
        continue;
      }
      announcedWait = false;
      claimed++;
      // Carts that waited out Shopify's rate limit elsewhere in the run: emptied as they fall due.
      // Never a cart nobody has tried yet: it may belong to a store another worker is still crawling.
      if (waitingCarts(opts.out).length) await emptyPending(await getBrowser(), opts.out, { skipUntried: true }).catch(() => null);
      // Too many carts waiting for Shopify's rate limit: this worker waits for a free place before its next store.
      if (opts.moments.includes('add-to-cart') && waitingCarts(opts.out).length >= MAX_WAITING) await drainPending(await getBrowser(), opts.out, { untilBelow: MAX_WAITING, skipUntried: true, maxWaitMs: 60 * 60_000 }).catch(() => null);
      let r: Outcome;
      try {
        r = await processStore(ctx, s);
      } catch (e) {
        const reason = `worker error: ${(e as Error).message.split('\n')[0]}`;
        r = { status: q.retryOrFail(s.host, reason, opts.maxAttempts, opts.retryDelayMs), pages: 0, blocks: 0, ms: 0, reason };
      }
      finished++;
      const left = Math.max(0, todo - finished);
      const eta = finished >= 3 && left ? ` · about ${fmtDuration(((Date.now() - t0) / finished) * left)} left` : '';
      const retry = r.status === 'pending' && r.reason !== 'stopped, will resume' ? ` (retry in ${Math.round(opts.retryDelayMs / 1000)} s)` : '';
      console.log(`[${finished}/${todo}] ${s.host} · ${r.status}${retry} · ${r.pages} page(s) · ${r.blocks} blocks · ${(r.ms / 1000).toFixed(0)}s${r.reason ? ' · ' + r.reason.slice(0, 120) : ''}${eta}`);
    }
  };

  const tally: Record<PageResult['status'], number> = { captured: 0, partial: 0, failed: 0, skipped: 0 };
  const retakeWorker = async () => {
    while (!isStopping()) {
      const store = planStores.shift();
      if (!store) return;
      for (const p of store.pages) {
        if (isStopping()) break;
        let r: PageResult;
        try {
          r = await retakePage(ctx, p, plan!.madeAt);
        } catch (e) {
          r = { url: p.url, host: p.host, slug: '', type: p.pageType, status: 'failed', reason: `worker error: ${(e as Error).message.split('\n')[0]}`, blocks: 0, ms: {}, site: null, links: [], finalUrl: null, emptyText: null, lines: [] };
        }
        tally[r.status]++;
        finished++;
        console.log(`[${finished}/${todo}] ${p.url} · try ${p.attempt} (${recipeWords(p.recipe)}) · ${r.status} · ${r.blocks} blocks${r.reason ? ' · ' + r.reason.slice(0, 120) : ''}`);
        for (const line of r.lines.filter((l) => / recipe: /.test(l))) console.log(line);
      }
      // As at the end of a store in a crawl: a cart a product page filled is emptied before the next store.
      if (opts.moments.includes('add-to-cart')) await emptyPending(await getBrowser(), opts.out, { host: store.host }).catch(() => null);
    }
  };

  try {
    await getBrowser();
    // A crash or a kill can leave a filled cart behind: empty those first.
    const leftover = await emptyPending(await getBrowser(), opts.out);
    if (leftover.emptied.length) console.log(`cart: emptied ${leftover.emptied.length} cart(s) an earlier run left`);
    if (leftover.failed.length) console.error(`CART NOT EMPTIED from an earlier run: ${leftover.failed.join(', ')}`);
    await Promise.all(Array.from({ length: opts.parallel }, plan ? retakeWorker : worker));
    // Carts still waiting for Shopify's rate limit: tried as each falls due, before the browser closes. On a stop
    // request only the ones due now; the rest are the next run's first job.
    if (waitingCarts(opts.out).length) {
      const end = stopping ? await emptyPending(await getBrowser(), opts.out) : await drainPending(await getBrowser(), opts.out);
      if (end.emptied.length) console.log(`cart: emptied ${end.emptied.length} cart(s) that waited for Shopify's rate limit`);
    }
  } finally {
    await (browser as Browser | null)?.close().catch(() => {});
    clearInterval(touching);
    dropLock(lock);
    dropLock(stopFile);
  }

  await buildIndex(opts.out).catch(() => 0);
  if (plan) {
    console.log(`\nRetakes: ${tally.captured} captured, ${tally.partial} in part, ${tally.failed} failed, ${tally.skipped} skipped, of ${todo} page(s) -> ${opts.out}/`);
    if (stopping) console.log('Stopped on request. Run the same command to carry on: the pages it captured stay as they are.');
    console.log("Then the images and the import, as after any crawl. Each retake closes when its page's new capture is imported, and the decision in Incoming says whether it worked.");
    q.close();
    return;
  }
  console.log('\n' + (await report(q, opts, true)));
  if (stopping) console.log('Stopped on request. Run `npm run crawl` to carry on from here.');
  const cartDir = path.join(opts.out, '_carts');
  const unemptied = existsSync(cartDir) ? (await readdir(cartDir)).filter((n) => n.endsWith('.json')) : [];
  if (unemptied.length) console.error(`CART NOT EMPTIED: ${unemptied.join(', ')} (kept in ${cartDir}; the next run tries again)`);
  console.log(`Report: ${path.join(opts.out, 'crawl-report.md')} · browse the captures with: npm run viewer`);
  q.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
