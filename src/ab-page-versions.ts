// Pages of an A/B test whose versions are other pages (AB-09, Ben, 9 Dec 2026): a test that sends visitors to another
// address (a redirect), or shows another template or theme of the page. No block of the capture stands for such a
// version, so each version's page is pictured whole: its first screen, at each width the test runs at.
//
// Only for npm run ab-capture -- --pin, after one width of the page the test runs on has been captured as always
// (src/capture-page.ts). Each version's page is opened by its own address: the page itself for the version that
// changes nothing, the redirect's destination, the page with Shopify's ?view=<template>, or the page with Shopify's
// theme preview; when robots.txt or the block list leaves out any of those addresses, none is visited. Each in a fresh
// browser with the capture's settings, the testing tool's reports stopped as in every
// capture (src/ab-guard.ts), and the tool's own script kept off the page altogether: the tool deals no version, sends
// no visitor anywhere and is told of no visit. Nothing is pressed or typed. robots.txt and the block list hold for
// every address, as for any page: Shopify's own robots.txt leaves out its theme previews, so a theme test is pictured
// only where a store allows them. The people on the page are blurred before its picture, as in the capture's own
// (src/people-blur.ts). Each visit counts against the store's visits for the day, as a pinned visit does (PinRun).
//
// A template test is pictured only where the page it runs on can be told: the home page for the home page's template;
// a page or product template on the page its rules name, such as one of the chosen products whose pages the tests pass
// finds (src/ab-products.ts, cocofloss's product template, 14 Dec 2026). Where its rules name none, only on the page a
// person answered "Can picture" with on /review/ab, and only when that page is one the template can show on (a product
// page for a product template): the test says what changes, the person says where (Art, 30 Dec 2026).
import type { BrowserContext, Page } from 'playwright';
import { mkdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import type { AbChange, AbExperiment } from '../web/src/contracts/ab-tests.js';
import { AB_PIN_LIMITS, PIN_STOPPED, type PinRun } from './ab-pin.js';
import { testKey } from './ab-versions.js';
import type { Opened } from './ab-pin-visit.js';
import type { BlurCount } from './people-blur.js';
import type { Lane, Politeness } from './polite.js';

type ViewportName = 'desktop' | 'mobile';
export type PageKind = 'redirect' | 'template' | 'theme';

/** One version's page as the manifest's abPages holds it (web/src/contracts/manifest.ts ManifestAbPage). */
export type CrawlerAbPage = {
  tool: 'intelligems';
  experimentId: string;
  variationId: string;
  viewport: ViewportName;
  kind: PageKind;
  url: string;
  original: boolean;
  file: string | null;
  width: number;
  height: number;
  title: string;
  error?: string;
};

/** The page a test runs on and each version's address, in the order of the test's versions. */
export type PagePlan = { kind: PageKind; page: string; versions: { id: string; url: string; original: boolean }[] };

const PAGE_KINDS = new Set<AbChange['kind']>(['redirect', 'template', 'theme']);
const NEVER_SHOWN = new Set<AbChange['kind']>(['price', 'shipping', 'offer']);
/** Never pictured, whatever a test says: a store's checkout, cart, search and customers' own pages (docs/bot-page.md). */
const PRIVATE = /^\/(?:account|cart|checkout|checkouts|orders|search|admin)(?:\/|$)/i;

const plain = (h: string) => h.trim().toLowerCase().replace(/^www\./, '');

/**
 * An address a test names, on the web: a whole address, or a path of the store's own (on `origin`, the store's site
 * by default). Null for anything else ("rmktest").
 */
export function addressOf(value: string | null, host: string, origin = `https://${host}`): string | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  let url: URL;
  try {
    if (/^https?:\/\//i.test(v)) url = new URL(v);
    else if (v.startsWith('/') || /^(?:pages|products|collections|blogs)\//i.test(v)) url = new URL(v.startsWith('/') ? v : `/${v}`, origin);
    else return null;
  } catch {
    return null;
  }
  if (PRIVATE.test(url.pathname)) return null;
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url.href;
}

/** Two addresses of one page: the same host (www or not), path and query. */
export const samePageAddress = (a: string, b: string): boolean => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const p = (u: URL) => u.pathname.replace(/\/+$/, '') || '/';
    return plain(x.hostname) === plain(y.hostname) && p(x) === p(y) && x.search === y.search;
  } catch {
    return false;
  }
};

/**
 * The site a store has moved to, when the page asked for opened there: the same path and query on another host
 * (cocofloss.com's pages open on cocolab.com, 16 Dec 2026). Null where the page opened as asked, and where it opened
 * another page: that is not the store's move but a redirect of that page.
 */
export function movedTo(asked: string, landed: string): string | null {
  try {
    const from = new URL(asked);
    const to = new URL(landed);
    if (!/^https?:$/.test(to.protocol) || plain(from.hostname) === plain(to.hostname)) return null;
    const there = new URL(from.href);
    there.protocol = to.protocol;
    there.host = to.host;
    return samePageAddress(there.href, to.href) ? to.origin : null;
  } catch {
    return null;
  }
}

/**
 * A plan at the site its store has moved to (movedTo): every address on the old host is asked for on the new one, so
 * the new site's robots.txt is the one read. An address on another host of the store's (get.<store>) stays.
 */
export function planAt(plan: PagePlan, from: string, site: string): PagePlan {
  const to = new URL(site);
  const here = (address: string) => {
    const u = new URL(address);
    if (plain(u.hostname) !== plain(from)) return address;
    u.protocol = to.protocol;
    u.host = to.host;
    return u.href;
  };
  return { ...plan, page: here(plan.page), versions: plan.versions.map((v) => ({ ...v, url: here(v.url) })) };
}

/** Where each kind of template lives in a Shopify store's addresses: a product template on /products/<handle>. */
const TEMPLATE_HOME: Record<string, string> = { product: 'products', collection: 'collections', page: 'pages', blog: 'blogs', article: 'blogs' };

/** The first page a test's rules name exactly that a template of this kind can show on, or null. */
export function templatePage(rules: AbExperiment['pages'], type: string, host: string, origin = `https://${host}`): string | null {
  const under = TEMPLATE_HOME[type];
  for (const r of rules) {
    if ((r.on !== 'path' && r.on !== 'url') || r.match !== 'equals') continue;
    const url = addressOf(r.value, host, origin);
    if (!url) continue;
    const path = new URL(url).pathname.toLowerCase();
    if (under ? path.startsWith(`/${under}/`) : path !== '/') return url;
  }
  return null;
}

/**
 * Whether a template of this kind can show on the page, by Shopify's addresses: a product template on
 * /products/<handle>, a collection's on /collections/<handle> (not a product reached through it), a blog's on
 * /blogs/<blog> (not one of its posts), a post's on /blogs/<blog>/<post>, a page's on /pages/<handle>. Any other kind
 * (a gift card's, the 404 page's) on no page: a wrong page would cost the store visits that picture versions looking
 * just like the original. Kept as web/src/lib/ab-review.ts fitsTemplate.
 */
export function templateFits(type: string, page: string): boolean {
  try {
    const path = new URL(page).pathname.toLowerCase();
    if (PRIVATE.test(path)) return false;
    const [first, ...rest] = path.split('/').filter(Boolean);
    switch (type) {
      case 'product': return first === 'products' && rest.length === 1;
      case 'collection': return first === 'collections' && rest.length > 0 && !rest.includes('products');
      case 'page': return first === 'pages' && rest.length > 0;
      case 'blog': return first === 'blogs' && (rest.length === 1 || rest[1] === 'tagged');
      case 'article': return first === 'blogs' && rest.length === 2 && rest[1] !== 'tagged';
      default: return false;
    }
  } catch {
    return false;
  }
}

/** The page with Shopify's ?view=<template>. */
const withView = (page: string, view: string) => {
  const u = new URL(page);
  u.searchParams.set('view', view);
  return u.href;
};

/**
 * Whether a test's versions are other pages, and which: the page it runs on and each version's address; or a few
 * words on why not. Two to four versions, one kind of page change, none of prices, shipping or an offer (never shown).
 *
 * `at` is the page a person answered "Can picture" with: a template test whose rules name no page is planned there,
 * when the template can show on it. It changes nothing for any other test.
 */
export function pagePlan(e: AbExperiment, host: string, also: string[] = [], origin = `https://${host}`, at: string | null = null): PagePlan | { note: string } {
  const plan = planOf(e, host, origin.replace(/\/+$/, ''), at);
  if ('note' in plan) return plan;
  // The store's own addresses only: its host, its subdomains (a landing-page site, get.<store>), or where its home page
  // landed when the tests pass read it.
  const own = (u: string) => {
    const h = plain(new URL(u).hostname);
    return h === plain(host) || h.endsWith(`.${plain(host)}`) || also.some((a) => plain(a) === h);
  };
  const away = [plan.page, ...plan.versions.map((v) => v.url)].find((u) => !own(u));
  return away ? { note: `an address on another site (${new URL(away).hostname}) is left alone` } : plan;
}

function planOf(e: AbExperiment, host: string, origin: string, at: string | null): PagePlan | { note: string } {
  if (e.preview) return { note: 'a test in preview is never pictured' };
  if (e.variations.length < 2 || e.variations.length > AB_PIN_LIMITS.variations) return { note: `a test with ${e.variations.length} version(s) left alone` };
  const all = e.variations.flatMap((v) => v.changes);
  if (all.some((c) => NEVER_SHOWN.has(c.kind))) return { note: 'a test of prices, shipping or an offer is never shown' };
  const kinds = [...new Set(all.filter((c) => PAGE_KINDS.has(c.kind)).map((c) => c.kind))] as PageKind[];
  if (kinds.length !== 1) return { note: kinds.length ? 'a test that changes the address and the template or theme at once is left alone' : 'not a test of other pages' };
  const kind = kinds[0];
  const home = `${origin}/`;
  if (kind === 'redirect') {
    const moves = (v: AbExperiment['variations'][number]) => v.changes.filter((c): c is Extract<AbChange, { kind: 'redirect' }> => c.kind === 'redirect');
    const from = e.variations.flatMap(moves).map((c) => addressOf(c.from, host, origin)).find((u): u is string => !!u);
    if (!from) return { note: `a redirect from ${JSON.stringify(e.variations.flatMap(moves)[0]?.from ?? null)}, which is not an address` };
    const versions: PagePlan['versions'] = [];
    for (const v of e.variations) {
      const mine = moves(v);
      if (!mine.length) {
        versions.push({ id: v.id, url: from, original: true });
        continue;
      }
      // A version may send several pages elsewhere (Gruns, 9 Dec 2026): the one from this page.
      const to = addressOf(mine.find((c) => { const f = addressOf(c.from, host, origin); return !!f && samePageAddress(f, from); })?.to ?? null, host, origin);
      if (!to) return { note: `version "${v.name ?? v.id}" sends this page to no address that can be told` };
      versions.push({ id: v.id, url: to, original: false });
    }
    return { kind, page: from, versions };
  }
  if (kind === 'template') {
    const shows = (v: AbExperiment['variations'][number]) => v.changes.find((c): c is Extract<AbChange, { kind: 'template' }> => c.kind === 'template');
    const types = new Set(e.variations.map((v) => shows(v)?.template ?? null).filter(Boolean));
    if (e.variations.some((v) => shows(v) && shows(v)!.view === undefined)) return { note: 'a template test read before the template\'s name was kept: left for the next pass' };
    if (types.size !== 1) return { note: `a test of ${[...types].join(' and ') || 'no'} templates at once is left alone` };
    const type = [...types][0] as string;
    // The home page's template shows on the home page; any other on the pages that use it, where the test's rules name one.
    const asked = at ? addressOf(at, host, origin) : null;
    const page = type === 'index' ? home : templatePage(e.pages, type, host, origin) ?? (asked && templateFits(type, asked) ? asked : null);
    if (!page) return { note: `a ${type} template runs on the pages that use it, and the test names none of them` };
    return {
      kind,
      page,
      versions: e.variations.map((v) => {
        const view = shows(v)?.view ?? null;
        return { id: v.id, url: view ? withView(page, view) : page, original: !view };
      }),
    };
  }
  // A theme: the whole store, so its home page. The version the store shows its visitors is its live theme.
  return {
    kind,
    page: home,
    versions: e.variations.map((v) => {
      const theme = v.changes.find((c): c is Extract<AbChange, { kind: 'theme' }> => c.kind === 'theme')?.theme ?? null;
      const original = v.control || !theme;
      return { id: v.id, url: original ? home : `${home}?preview_theme_id=${encodeURIComponent(theme)}`, original };
    }),
  };
}

/** The steps of the capture this needs, handed in by src/capture-page.ts so each page is made as the capture's is. */
export type PageHooks = {
  newContext: () => Promise<{ context: BrowserContext }>;
  open: (page: Page, url: string, css: string) => Promise<Opened>;
  stills: (page: Page) => Promise<void>;
  people: (page: Page) => Promise<BlurCount | null>;
};

export type PageInput = {
  vp: ViewportName;
  host: string;
  pageDir: string;
  quality: number;
  lane?: Lane;
  polite: Politeness;
  test: AbExperiment;
  plan: PagePlan;
  run: PinRun;
  hooks: PageHooks;
  visitMs?: number;
};

/** Shopify's own bar on a theme preview, hidden from the picture. */
const SHOPIFY_PREVIEW_CSS = '#preview-bar-iframe, #PBarNextFrameWrapper, #PBarNextFrame { display: none !important; }';
/** The testing tool's own hosts: nothing of the tool is fetched on these pages. */
const TOOL_HOST = /(?:^|\.)intelligems\.io$/i;

const fileOf = (vp: ViewportName, key: string, k: number) => `versions/${vp[0]}-page-${key}-${k + 1}.jpg`;

/** One version's page: opened, checked, blurred and pictured; never throws, the browser is always closed. */
async function visitPage(input: PageInput, k: number, file: string): Promise<{ visited: boolean; width: number; height: number; title: string; error?: string }> {
  const url = input.plan.versions[k].url;
  let context: BrowserContext | null = null;
  let timer: NodeJS.Timeout | undefined;
  const inner = async () => {
    const made = await input.hooks.newContext();
    context = made.context;
    await made.context.route((u) => TOOL_HOST.test(u.hostname), (route) => route.abort('blockedbyclient').catch(() => {}));
    const page = await made.context.newPage();
    page.setDefaultTimeout(45_000);
    const opened = await input.hooks.open(page, url, SHOPIFY_PREVIEW_CSS);
    if (!opened.ok) return { visited: true, width: 0, height: 0, title: '', error: opened.error };
    if (opened.status && opened.status >= 400) return { visited: true, width: 0, height: 0, title: '', error: `the page answered ${opened.status}` };
    // The page itself, never where it sent the browser on (another redirect, a country's store).
    if (!samePageAddress(page.url(), url)) {
      let where = page.url();
      // With its site when that is what differs: the path alone reads as the page asked for.
      try { const u = new URL(page.url()); where = `${plain(u.hostname) === plain(new URL(url).hostname) ? '' : u.hostname}${u.pathname}`; } catch { /* as it is */ }
      return { visited: true, width: 0, height: 0, title: '', error: `the page opened another address (${where.slice(0, 120)})` };
    }
    await input.hooks.people(page);
    await input.hooks.stills(page);
    await mkdir(path.join(input.pageDir, 'versions'), { recursive: true });
    await page.screenshot({ path: path.join(input.pageDir, file), type: 'jpeg', quality: input.quality, animations: 'disabled', timeout: 15_000 });
    const size = page.viewportSize() ?? { width: 0, height: 0 };
    const title = (await page.title().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
    return { visited: true, width: size.width, height: size.height, title };
  };
  const ceiling = new Promise<{ visited: boolean; width: number; height: number; title: string; error: string }>((resolve) => {
    timer = setTimeout(() => resolve({ visited: true, width: 0, height: 0, title: '', error: 'visit-timeout' }), input.visitMs ?? AB_PIN_LIMITS.visitMs);
  });
  try {
    return await Promise.race([inner().catch((e: Error) => ({ visited: true, width: 0, height: 0, title: '', error: e.message.split('\n')[0] })), ceiling]);
  } finally {
    if (timer) clearTimeout(timer);
    await (context as BrowserContext | null)?.close().catch(() => {});
  }
}

/** The first screen of each version's page at this width (see the top of this file), with a few words on it. Never throws. */
export async function pageVersions(input: PageInput): Promise<{ pages: CrawlerAbPage[]; notes: string[]; visits: number }> {
  const { vp, host, test, plan, run } = input;
  const key = testKey(test.id);
  const pages: CrawlerAbPage[] = [];
  let visits = 0;
  if (run.stopped) return { pages, notes: [`${PIN_STOPPED}: ${run.stopped}`], visits };
  // robots.txt and the block list, on every version's address first: one left out (a theme preview, which Shopify's own
  // robots.txt leaves out) and none is visited, as half a test is no picture of it.
  for (const [k, v] of plan.versions.entries()) {
    const verdict = await input.polite.allowed(v.url, input.lane);
    if (!verdict.ok) return { pages, notes: [`version ${k + 1}'s page is not asked for (${verdict.reason}): no page visited`], visits };
  }
  for (const [k, v] of plan.versions.entries()) {
    const base = { tool: 'intelligems' as const, experimentId: test.id, variationId: v.id, viewport: vp, kind: plan.kind, url: v.url, original: v.original };
    const none = (error: string) => pages.push({ ...base, file: null, width: 0, height: 0, title: '', error });
    if (!run.take(host)) {
      none(run.stopped ? `${PIN_STOPPED}: ${run.stopped}` : 'no visit left for this store today');
      continue;
    }
    const file = fileOf(vp, key, k);
    const r = await visitPage(input, k, file);
    if (r.visited) visits++;
    if (r.error) {
      await rm(path.join(input.pageDir, file), { force: true }).catch(() => {});
      none(r.error);
    } else pages.push({ ...base, file, width: r.width, height: r.height, title: r.title });
  }
  if (!pages.some((p) => p.file)) await rmdir(path.join(input.pageDir, 'versions')).catch(() => {}); // only when empty
  const pictured = pages.filter((p) => p.file).length;
  const failed = pages.filter((p) => !p.file).map((p) => `version ${plan.versions.findIndex((v) => v.id === p.variationId) + 1}: ${p.error}`);
  return { pages, notes: [`${pictured} page(s) of ${plan.versions.length} versions (${plan.kind}), ${visits} visits${failed.length ? `; ${failed.join('; ')}` : ''}`], visits };
}
