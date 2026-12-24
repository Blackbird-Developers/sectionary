// Shopify stores publish their catalogue as public JSON. That lets us enumerate
// a store's pages (home, collections, products, cart) without crawling links.
// Every request goes through the politeness rules, and the final list is
// filtered by robots.txt (Shopify's default disallows /cart, /checkout and
// /account, so those drop out on third-party stores).
import { load } from './cheerio-lite.js'; // cheerio's fixed parts, until cheerio releases on them (BLIMP-99)
import { Politeness, PoliteError, type Lane } from './polite.js';
import { LOCALE_PREFIX, pageSlug, pageType } from './capture-page.js';

/**
 * Page discovery for stores with no catalogue feed (everything that is not
 * Shopify, and Shopify stores that turned the feed off): pick collection and
 * product pages from the links on the rendered home page. Links come in
 * document order, so the first matches are the ones the store itself puts
 * forward (navigation, featured products).
 */
export function chooseFromLinks(links: string[], limits = { collections: 2, products: 2 }): string[] {
  const collections: string[] = [];
  const products: string[] = [];
  let cart: string | null = null;
  for (const link of links) {
    let u: URL;
    try {
      u = new URL(link);
    } catch {
      continue;
    }
    // Filter, sort and tracking variants of a page are the same page.
    if (u.search && /(sort|filter|page|utm_|variant|q=)/i.test(u.search)) continue;
    const t = pageType(u);
    if (t === 'collection' && collections.length < limits.collections) collections.push(u.toString());
    else if (t === 'product' && products.length < limits.products) products.push(u.toString());
    else if (t === 'cart' && !cart) cart = u.toString();
  }
  return [...collections, ...products, ...(cart ? [cart] : [])];
}

export type Discovery = {
  shopify: boolean;
  urls: string[];
  skipped: { url: string; reason: string }[];
};

async function getJson(polite: Politeness, url: string): Promise<any | null> {
  try {
    const r = await polite.fetch(url, { headers: { accept: 'application/json' } }, 'shopify');
    if (!r.ok) return null;
    if (!(r.headers.get('content-type') || '').includes('json')) return null;
    return await r.json();
  } catch (e) {
    if (e instanceof PoliteError) throw e;
    return null;
  }
}

/**
 * `prefer`: collection and product pages the store itself features on its home
 * page (from chooseFromLinks). They come first; the feeds only fill the gaps.
 * The feed alone is a poor guide: its first collections are often internal or
 * empty ("ABC Jigsaw: no products found", a contest-rules page), its first
 * products whatever was published last.
 */
export async function discoverShopify(
  polite: Politeness,
  origin: string,
  limits = { collections: 2, products: 2 },
  prefer: string[] = [],
): Promise<Discovery> {
  const skipped: Discovery['skipped'] = [];
  const products = await getJson(polite, `${origin}/products.json?limit=12`);
  const candidates: string[] = [`${origin}/`];
  let shopify = false;

  if (products && Array.isArray(products.products)) {
    shopify = true;
    const handleOf = (u: string) => new URL(u).pathname.replace(/\/+$/, '').split('/').pop() || '';
    const wantedCollections = prefer.filter((u) => pageType(new URL(u)) === 'collection').slice(0, limits.collections);
    const wantedProducts = prefer.filter((u) => pageType(new URL(u)) === 'product').slice(0, limits.products);

    if (wantedCollections.length < limits.collections) {
      const collections = await getJson(polite, `${origin}/collections.json?limit=50`);
      const taken = new Set(wantedCollections.map(handleOf));
      const fromFeed = ((collections && collections.collections) || [])
        .filter((c: any) => c.handle && c.handle !== 'all' && c.handle !== 'frontpage' && !taken.has(c.handle) && (c.products_count ?? 1) > 0)
        // Fullest first: a grid with filters and paging is a better reference than three products.
        .sort((a: any, b: any) => (b.products_count ?? 0) - (a.products_count ?? 0));
      for (const c of fromFeed.slice(0, limits.collections - wantedCollections.length)) wantedCollections.push(`${origin}/collections/${c.handle}`);
    }
    if (wantedProducts.length < limits.products) {
      const taken = new Set(wantedProducts.map(handleOf));
      const fromFeed = products.products.filter(
        (p: any) => p.handle && !taken.has(p.handle) && Array.isArray(p.images) && p.images.length > 0 && !/gift.?card/i.test(`${p.product_type || ''} ${p.handle}`),
      );
      for (const p of fromFeed.slice(0, limits.products - wantedProducts.length)) wantedProducts.push(`${origin}/products/${p.handle}`);
    }
    candidates.push(...wantedCollections, ...wantedProducts, `${origin}/cart`);
  }

  const urls: string[] = [];
  for (const url of candidates) {
    const v = await polite.allowed(url, 'shopify');
    if (v.ok) urls.push(url);
    else skipped.push({ url, reason: v.reason });
  }
  return { shopify, urls, skipped };
}

// ---- Pages a store does not have yet (a site retake's reach) ---------------------------------------------------

/** What a site retake that looks for new pages asks for (web/src/lib/review-rules.ts, RETAKE_REACH). */
export type Explore = 'more' | 'landing' | 'whole';

/** How many new pages each reach captures at most. A retake records clips on every page (about 3 minutes each). */
export const EXPLORE_LIMITS: Record<Explore, { collections: number; products: number; landing: number }> = {
  more: { collections: 3, products: 3, landing: 0 },
  landing: { collections: 0, products: 0, landing: 4 },
  whole: { collections: 3, products: 3, landing: 4 },
};

/**
 * How many candidate pages one retake reads as plain HTML before it chooses (checkPage, one request each, paced like
 * every other): enough to look past a few pages on a template the store has, few enough to stay light on the store.
 * After three in a row the store would not answer, it stops asking and goes by the addresses alone.
 * Of those, `ownMax` at most are pages the store has here already, `ownBeside` for one folder of its addresses: read to
 * tell whether a new page is built like them, on a store whose pages name no template.
 */
export const EXPLORE_CHECKS = { max: 20, refusedInARow: 3, ownMax: 6, ownBeside: 2 };
/**
 * The store's sitemap: at most this many files (the bot page says three), and from each this many entries, and this
 * many of them products. Entries cost no request, and the ones the store has already are only left out later
 * (rankNew): a short list would be all known pages, and the rest of the store never looked at.
 */
export const SITEMAP_LIMITS = { files: 3, entries: 400, products: 40, bytes: 5_000_000 };
/** A page's HTML read for its check is cut here: the template and the page's kind sit near the top. */
const PAGE_BYTES = 3_000_000;

/** Where a link to a new page was found: the home page's menu, body (banners, buttons, the announcement bar) or footer, the store's sitemap, or its catalogue feed. */
export type LinkPlace = 'menu' | 'body' | 'footer' | 'sitemap' | 'feed';
/** A link, where it was found, and what kind of page it is when its source says so (a sitemap of pages). */
export type PlacedLink = { url: string; place?: LinkPlace; kind?: 'collection' | 'product' | 'page' };
export type Slot = 'collection' | 'product' | 'landing';
const SLOTS: readonly Slot[] = ['collection', 'product', 'landing'];
/** A candidate for a slot. `sure`: its address or its source says what it is; otherwise it is a guess its check may correct. */
export type Candidate = { url: string; sure: boolean };
export type Ranked = Record<Slot, Candidate[]>;
/** What became of a store's own links before any was checked, for the line that says why a retake found little: different pages, those the store has here already, and legal, service, cart, blog and the like. */
export type Tally = { pages: number; known: number; skipped: number };

/** Page types that are never a new page worth capturing: the cart and checkout, search, accounts, the blog. */
const NEVER = new Set(['home', 'cart', 'checkout', 'search', 'account', 'blog', 'article']);
/**
 * Legal and policy pages, wherever the word sits in the path (/pages/privacy-policy, /legal/terms-of-use), and the
 * notices a store must publish (ouraring.com, 15 Dec 2026: /intellectual-property-notice, /declarations-of-conformity,
 * /trust-center). Only words a shop or campaign page would not use: "patents", not /collections/patent-leather; "trust
 * center", not /pages/why-people-trust-us; never "notice", "compliance" or "security" alone.
 */
const LEGAL = new RegExp(`(^|[/_-])(${[
  'privacy|terms|cookies?|polic(y|ies)|legal|imprint|impressum|accessibility|gdpr|disclaimer',
  'intellectual[_-]property|patents|trademarks?|copyright|dmca|eula',
  'declarations?[_-]of[_-]conformity|conformity[_-]declarations?|regulatory',
  'trust[_-]?cent(er|re)|(responsible|vulnerability)[_-]disclosure',
  'ccpa|hipaa|do[_-]not[_-]sell|notice[_-](at|of)[_-]collection|data[_-]protection',
  'modern[_-]slavery|supply[_-]chains?[_-]act|whistle-?blow(er|ers|ing)',
  // ouraring.com, 15 Dec 2026: /uk-tax-strategy, /fcc-compliance-statements/oa11, /psti-soc, /social-use-agreement,
  // /guidelines-for-commercial-use. Never "tax" alone (/pages/tax-free-weekend).
  'tax[_-](strateg(y|ies)|statements?|transparency|governance)|compliance[_-]statements?|psti',
  '(end[_-]user|user|use|licen[cs]e)[_-]agreement|commercial[_-]use',
].join('|')})([/_.-]|$)`, 'i');
/**
 * Service pages, when a whole segment of the path is one of these (/help, /contact-us/, /pages/faq); not /track-pants.
 * Not membership: it is a page stores sell with (ouraring.com/membership). One that asks for a login is left out by its
 * check. The error pages some sitemaps list (/404) are no pages of a store either.
 */
const SERVICE = /(^|\/)(customer_authentication|customers?|auth|oauth|help|support|faqs?|contact|contact-us|customer-service|customer-care|careers|jobs|store-locator|stores|find-a-store|sitemap|login|logout|sign-?in|sign-?up|register|account|my-account|orders?|order-status|track|track-order|tracking|returns?|refunds?|shipping|delivery|gift-?cards?|wishlist|compare|affiliates?|press|investors?|newsroom|unsubscribe|password|404|500|not-found)(\/|$)/i;
/** A store's subdomains that are never a store page: checkout, accounts, help, careers, mail links, files. */
const SERVICE_SUB = /^(checkout|pay|account|accounts|login|auth|id|sso|help|support|status|careers|jobs|investors?|ir|press|blog|community|forum|developers?|api|docs|cdn|static|images?|img|media|assets|files|mail|email|click|links?|track|tracking|returns?|orders?|wholesale|b2b|admin)\./i;
const FILE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|zip|xml|json|txt|mp4|webm|mov)$/i;
/** Filter, sort, paging and tracking variants of a page are the same page (as chooseFromLinks). */
const VARIANT = /(sort|filter|page|utm_|variant|q=)/i;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
const LANGUAGES = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
const REGIONS = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
/** The language or region an address starts with (/fr, /en-gb), or none. Two letters alone say little: /lp/summer is a landing page. */
const localeOf = (u: URL): string => {
  const prefix = u.pathname.match(LOCALE_PREFIX)?.[0].toLowerCase();
  if (!prefix) return '';
  const two = prefix.slice(1, 3);
  return LANGUAGES.of(two) || REGIONS.of(two.toUpperCase()) ? prefix : '';
};
/** One page however it is written: its host without www, its path without a trailing slash, its query. */
export const pageKey = (u: URL) => `${bare(u.hostname)}${(u.pathname.replace(/\/+$/, '') || '/').toLowerCase()}${u.search}`;

/** The store's own host, or one of its subdomains (go.brand.com, where stores keep campaign pages), but not checkout, help and the like. */
export function onStore(hostname: string, hosts: ReadonlySet<string>): boolean {
  const h = bare(hostname);
  if (hosts.has(h)) return true;
  for (const s of hosts) if (h.endsWith(`.${s}`)) return !SERVICE_SUB.test(h.slice(0, h.length - s.length));
  return false;
}

/**
 * The candidates for a site retake that looks for new pages, best first in each slot: from the links on its home page
 * (document order, so the store's own navigation first), its catalogue feed on Shopify and its sitemap. Only the store's
 * own hosts and subdomains, never a page it has already (`known`), never a cart, an account, a legal or a service page.
 *   - collections and products: what the address says (/collections/…, /products/…), or the feed or sitemap. An
 *     address that says nothing is a guess: an id at its end (nike.com's /t/…/CN8490-002) is a product; a menu link
 *     is a collection first, a link in the page's banners and buttons a landing page first.
 *   - landing pages: the ones the home page puts forward in its body first (today's campaigns), then /pages/… and the
 *     sitemap's pages (newest first), then the footer's, then the menu's, then what a sitemap lists without saying what
 *     it is (it lists everything), and last the pages under another page there (/store/rings/ring-4/silver).
 * A sitemap lists a store in every language; only those the home page links to are looked at.
 * `tally`, when given, is filled with what was left out.
 * A link with no place (an older capture's links) ranks as before: /pages/ first, then the rest.
 */
export function rankNew(links: readonly (string | PlacedLink)[], o: { hosts: readonly string[]; known: readonly string[]; tally?: Tally }): Ranked {
  const hosts = new Set(o.hosts.map(bare));
  const seen = new Set<string>();
  const slugs = new Set<string>();
  const known = new Set<string>();
  const tally: Tally = o.tally ?? { pages: 0, known: 0, skipped: 0 };
  // Every address there is, to tell a page under another page; and the languages the store's home page speaks.
  const paths = new Set<string>();
  const locales = new Set<string>();
  const trimmed = (u: URL) => u.pathname.replace(/\/+$/, '').toLowerCase();
  for (const k of o.known) {
    try {
      const u = new URL(k);
      known.add(pageKey(u));
      slugs.add(pageSlug(u));
      paths.add(trimmed(u));
      locales.add(localeOf(u));
    } catch { /* not an address */ }
  }
  for (const raw of links) {
    try {
      const u = new URL(typeof raw === 'string' ? raw : raw.url);
      if (!onStore(u.hostname, hosts)) continue;
      paths.add(trimmed(u));
      if (typeof raw === 'string' || raw.place !== 'sitemap') locales.add(localeOf(u));
    } catch { /* not an address */ }
  }
  /** A colour or a size of a page that is there itself: /store/rings/ring-4/silver under /store/rings/ring-4. */
  const under = (u: URL) => { const p = trimmed(u); return p.split('/').length > 3 && paths.has(p.slice(0, p.lastIndexOf('/'))); };
  const scored: Record<Slot, { url: string; sure: boolean; rank: number; at: number }[]> = { collection: [], product: [], landing: [] };
  let at = 0;
  for (const raw of links) {
    const link: PlacedLink = typeof raw === 'string' ? { url: raw } : raw;
    let u: URL;
    try { u = new URL(link.url); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || !onStore(u.hostname, hosts)) continue;
    u.hash = '';
    if (u.search && VARIANT.test(u.search)) continue;
    const path = u.pathname;
    const key = pageKey(u);
    if (FILE.test(path) || seen.has(key)) continue;
    if (link.place === 'sitemap' && !locales.has(localeOf(u))) continue;
    seen.add(key);
    tally.pages += 1;
    if (known.has(key)) { tally.known += 1; continue; }
    const t = pageType(u);
    if (LEGAL.test(path) || SERVICE.test(path) || NEVER.has(t)) { tally.skipped += 1; continue; }
    // Pages are kept in a folder named after their path: brand.com/summer and go.brand.com/summer would share one.
    const slug = pageSlug(u);
    if (slugs.has(slug)) { tally.known += 1; continue; }
    slugs.add(slug);
    const url = u.toString();
    const place = link.place;
    const n = at++;
    const add = (slot: Slot, sure: boolean, rank: number) => scored[slot].push({ url, sure, rank, at: n });
    const kind = t === 'collection' || t === 'collection-list' ? 'collection' : t === 'product' ? 'product' : t === 'page' ? 'page' : (link.kind ?? null);
    if (kind === 'collection') add('collection', true, place === 'sitemap' ? 1 : 0);
    else if (kind === 'product') add('product', true, place === 'sitemap' ? 1 : 0);
    else if (kind === 'page') add('landing', true, place === 'body' ? 0 : place === 'footer' ? 2 : 1);
    else {
      const parts = path.split('/').filter(Boolean);
      const listed = place === 'sitemap' ? (under(u) ? 5 : 4) : null;
      if (parts.length >= 2 && /\d{3,}/.test(parts[parts.length - 1])) add('product', false, listed ?? 1);
      else {
        add('collection', false, listed ?? (place === 'menu' || place === undefined ? 1 : place === 'body' ? 2 : 3));
        add('landing', false, listed ?? (place === 'body' ? 0 : place === undefined || place === 'footer' ? 2 : 3));
      }
    }
  }
  const best = (list: (typeof scored)[Slot]) => list.sort((a, b) => a.rank - b.rank || a.at - b.at).map(({ url, sure }) => ({ url, sure }));
  return { collection: best(scored.collection), product: best(scored.product), landing: best(scored.landing) };
}

/**
 * The new pages by their addresses alone (no checks): collections, then products, then landing pages, within the
 * reach's limits. An address that says nothing fills the collections first, as it always has.
 */
export function chooseNew(links: readonly (string | PlacedLink)[], o: { hosts: readonly string[]; known: readonly string[]; explore: Explore }): string[] {
  const r = rankNew(links, o);
  const limits = EXPLORE_LIMITS[o.explore];
  const taken = new Set<string>();
  const take = (from: Candidate[], n: number) => {
    const out: string[] = [];
    for (const c of from) {
      if (out.length >= n) break;
      if (!taken.has(c.url)) { taken.add(c.url); out.push(c.url); }
    }
    return out;
  };
  return [...take(r.collection, limits.collections), ...take(r.product, limits.products), ...take(r.landing, limits.landing)];
}

// ---- Checking a candidate before it is captured ----------------------------------------------------------------

/** What a page is, by its HTML: other = a blog post, search results, a cart, a login… never taken. */
export type PageKind = 'product' | 'collection' | 'page' | 'home' | 'other';
/**
 * A candidate's check. gone: it is not there (404, refused by robots.txt, not a web page, or it sends visitors to the
 * home page, a login or the cart); unchecked: the store did not answer a plain request (often a bot wall that lets
 * a browser in), so its address decides. `strong`: the HTML says what the page is (Shopify's own page type, og:type,
 * structured data); otherwise the kind is a guess from its links.
 * `build`: how a page that names no template is built (buildOf).
 */
export type PageCheck = { state: 'ok' | 'gone' | 'unchecked'; kind: PageKind | null; strong: boolean; template: string | null; build?: readonly string[] | null; reason?: string };

/** Shopify names every page's kind in its analytics meta: {"page":{"pageType":"collection",…}}. */
const SHOPIFY_KIND: Record<string, PageKind> = { home: 'home', index: 'home', product: 'product', collection: 'collection', 'list-collections': 'collection', page: 'page' };

/**
 * The template a page was built with, when its HTML says: Shopify's newer themes name it in every section's id
 * (shopify-section-template--27844559667294__main: one number per template file, so two products on one template
 * share it, and a product on another, product.floss-refresh, does not); older themes and WordPress put it in the
 * body's classes (template-product, page-template-landing). Null when the page names none.
 */
export function templateOf(html: string): string | null {
  const id = html.match(/shopify-section-template--(\d+)__/)?.[1];
  if (id) return `shopify:${id}`;
  const body = html.match(/<body\b[^>]*?\bclass\s*=\s*["']([^"']*)["']/i)?.[1];
  if (body) {
    const named = body.split(/\s+/).filter((c) => /^(template[-_]|page-template|[a-z]+-template-)/i.test(c)).map((c) => c.toLowerCase()).sort();
    if (named.length) return `body:${named.join(' ')}`;
  }
  return null;
}

/**
 * When two pages that name no template count as built the same way: the share of the style names on either that are on
 * both. Measured on saved pages of seven stores (16 Dec 2026). One template: two products of berkshirenerds.store share
 * 1.00, ouraring.com's two charging cases 0.94, two of aplos.world 0.82. Different ones: a coat and a gift card of
 * whistles.com 0.48, two rings of ouraring.com 0.20, a ring and a charging case 0.11. A page taken as a landing page
 * needs more: two campaigns put together from one set of sections may still be two designs.
 */
export const SAME_BUILD = { share: 0.8, landing: 0.9, leastNames: 40, leastText: 200 };

/**
 * How a page is built, for stores whose pages name no template (Next.js, Nuxt, Squarespace, a store's own code): the
 * names of the styles used between its header and its footer, each once. Two products shown by the same code use the
 * same ones whatever their words and pictures. Null when the HTML holds too little of the page to say (an empty shell
 * that a script fills in later looks the same for every page).
 */
export function buildOf(html: string): string[] | null {
  const $ = load(html);
  $('script, style, noscript, template, svg, iframe, header, footer, nav').remove();
  const main = $('main').first();
  const page = main.find('*').length > 15 ? main : $('body');
  const names = new Set<string>();
  page.find('[class]').each((_, el) => {
    // A number in a name is often the product's own (post-4711), not the template's.
    for (const name of ($(el).attr('class') ?? '').split(/\s+/)) if (name) names.add(name.replace(/\d{3,}/g, '#'));
  });
  if (names.size < SAME_BUILD.leastNames || page.text().replace(/\s+/g, ' ').trim().length < SAME_BUILD.leastText) return null;
  return [...names].sort();
}

/** Whether two pages are built the same way (SAME_BUILD). */
export function sameBuild(a: readonly string[], b: readonly string[], share: number = SAME_BUILD.share): boolean {
  const other = new Set(b);
  const both = a.filter((name) => other.has(name)).length;
  return both > 0 && both / (a.length + b.length - both) >= share;
}

const metaContent = (html: string, property: string): string | null => {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    if (!new RegExp(`(property|name)\\s*=\\s*["']${property.replace('.', '\\.')}["']`, 'i').test(tag)) continue;
    return tag.match(/\bcontent\s*=\s*["']([^"']*)["']/i)?.[1]?.trim().toLowerCase() ?? null;
  }
  return null;
};

/** What a page is and its template, from its HTML (see PageCheck). */
export function readPage(html: string, url: URL): { kind: PageKind | null; strong: boolean; template: string | null } {
  const template = templateOf(html);
  const shop = html.match(/"page"\s*:\s*\{[^{}]*?"pageType"\s*:\s*"([^"]+)"/)?.[1]?.toLowerCase();
  if (shop) return { kind: SHOPIFY_KIND[shop] ?? 'other', strong: true, template };
  const og = metaContent(html, 'og:type');
  if (og === 'product' || og === 'product.item') return { kind: 'product', strong: true, template };
  if (og === 'product.group') return { kind: 'collection', strong: true, template };
  const types: string[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const t of m[1].matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]*")/g)) for (const x of t[1].matchAll(/"([^"]+)"/g)) types.push(x[1]);
  }
  const count = (name: string) => types.filter((t) => t === name).length;
  if (types.includes('SearchResultsPage') || types.includes('BlogPosting') || types.includes('NewsArticle')) return { kind: 'other', strong: true, template };
  if (types.some((t) => t === 'ItemList' || t === 'CollectionPage' || t === 'OfferCatalog') || count('Product') >= 3) return { kind: 'collection', strong: true, template };
  if (count('Product') + count('ProductGroup') >= 1) return { kind: 'product', strong: true, template };
  if (html.length < 2000) return { kind: null, strong: false, template };
  // No word from the page itself: a grid links to many products.
  const products = new Set<string>();
  for (const m of html.matchAll(/\bhref\s*=\s*["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(m[1].replace(/&amp;/g, '&'), url);
      if (bare(u.hostname) === bare(url.hostname) && pageType(u) === 'product') products.add(u.pathname.replace(/\/+$/, ''));
    } catch { /* not an address */ }
  }
  if (products.size >= 12) return { kind: 'collection', strong: false, template };
  return { kind: pageType(url) === 'product' ? 'product' : 'page', strong: false, template };
}

/** Read a candidate once as plain HTML, through the politeness rules (robots.txt, pacing, block list), and say what it is. */
export async function checkPage(polite: Politeness, url: string, lane: Lane): Promise<PageCheck> {
  const none = { kind: null, strong: false, template: null };
  let r: Response;
  try {
    r = await polite.fetch(url, { headers: { accept: 'text/html,application/xhtml+xml' } }, lane);
  } catch (e) {
    if (e instanceof PoliteError) return { state: 'gone', ...none, reason: e.reason };
    return { state: 'unchecked', ...none, reason: (e as Error).message.split('\n')[0].slice(0, 80) };
  }
  const drop = () => r.body?.cancel().catch(() => {});
  if (r.status === 404 || r.status === 410) { await drop(); return { state: 'gone', ...none, reason: `http-${r.status}` }; }
  if (!r.ok) { await drop(); return { state: 'unchecked', ...none, reason: `http-${r.status}` }; }
  if (!/html/i.test(r.headers.get('content-type') || '')) { await drop(); return { state: 'gone', ...none, reason: 'not a web page' }; }
  let final: URL;
  try { final = new URL(r.url || url); } catch { final = new URL(url); }
  const t = pageType(final);
  if (NEVER.has(t) || /^\/password(\/|$)/.test(final.pathname)) { await drop(); return { state: 'gone', ...none, reason: `sends visitors to ${final.pathname}` }; }
  let html: string;
  try { html = (await r.text()).slice(0, PAGE_BYTES); } catch (e) { return { state: 'unchecked', ...none, reason: (e as Error).message.split('\n')[0].slice(0, 80) }; }
  const read = readPage(html, final);
  return { state: 'ok', ...read, build: read.template ? null : buildOf(html) };
}

export type Picked = { urls: string[]; checks: number; gone: number; sameTemplate: number; moved: number; blind: boolean };

/**
 * The new pages to capture, each checked first (checkPage): one that is gone is left out; one that turns out to be
 * another kind than its address suggested moves to that kind's slot, or is left out when that slot is full or not
 * asked for (a "Landing pages" retake never takes a product grid); and a collection or product on a template the store
 * has already (`knownTemplates`, from its earlier captures) or one just taken is left out, so no two are built the same
 * way. Landing pages are never compared by template: page builders put very different pages on one template.
 * A page that names no template is compared by how it is built (buildOf) with those taken and with the store's own
 * pages in the same folder (`known`), landing pages too: an address like /store/accessories/... does not say "product",
 * so ouraring.com's two charging cases were both taken as landing pages (15 Dec 2026).
 * Order of the checks: sure collections, products, landing pages, then the links that may be collections.
 */
export async function pickChecked(
  r: Ranked,
  o: { explore: Explore; knownTemplates?: readonly string[]; known?: readonly string[]; check: (url: string) => Promise<PageCheck>; stopping?: () => boolean; max?: number },
): Promise<Picked> {
  const limits = EXPLORE_LIMITS[o.explore];
  const room: Record<Slot, number> = { collection: limits.collections, product: limits.products, landing: limits.landing };
  const picked: Record<Slot, string[]> = { collection: [], product: [], landing: [] };
  const templates = new Set(o.knownTemplates ?? []);
  const builds: (readonly string[])[] = [];
  const tried = new Set<string>();
  const max = o.max ?? EXPLORE_CHECKS.max;
  const out: Picked = { urls: [], checks: 0, gone: 0, sameTemplate: 0, moved: 0, blind: false };
  let refused = 0;
  const full = (s: Slot) => picked[s].length >= room[s];
  // The store's own pages beside a new one (/store/accessories/a for /store/accessories/b), read the first time they matter.
  const folder = (url: string) => { try { const u = new URL(url); return bare(u.hostname) + u.pathname.replace(/\/+$/, '').replace(/[^/]*$/, '').toLowerCase(); } catch { return ''; } };
  const own = new Map<string, string[]>();
  for (const url of o.known ?? []) if (/\/[^/]+\/$/.test(folder(url))) own.set(folder(url), [...(own.get(folder(url)) ?? []), url]);
  let ownRead = 0;
  const readBeside = async (url: string) => {
    const beside = own.get(folder(url)) ?? [];
    own.delete(folder(url));
    for (const mine of beside.slice(0, EXPLORE_CHECKS.ownBeside)) {
      if (ownRead >= EXPLORE_CHECKS.ownMax || out.checks >= max || o.stopping?.()) return;
      ownRead += 1;
      out.checks += 1;
      const { build } = await o.check(mine);
      if (build) builds.push(build);
    }
  };
  const queue: [Slot, Candidate][] = [
    ...r.collection.filter((c) => c.sure).map((c): [Slot, Candidate] => ['collection', c]),
    ...r.product.map((c): [Slot, Candidate] => ['product', c]),
    ...r.landing.map((c): [Slot, Candidate] => ['landing', c]),
    ...r.collection.filter((c) => !c.sure).map((c): [Slot, Candidate] => ['collection', c]),
  ];
  for (const [want, c] of queue) {
    if (SLOTS.every(full) || o.stopping?.()) break;
    if (tried.has(c.url)) continue;
    // A page whose address says what it is waits for room in its own slot; a guess may still fill another.
    if (full(want) && (c.sure || SLOTS.every((s) => s === want || full(s)))) continue;
    if (!out.blind && out.checks >= max) break;
    tried.add(c.url);
    let res: PageCheck;
    if (out.blind) res = { state: 'unchecked', kind: null, strong: false, template: null };
    else {
      res = await o.check(c.url);
      out.checks += 1;
      refused = res.state === 'unchecked' ? refused + 1 : 0;
      if (refused >= EXPLORE_CHECKS.refusedInARow) out.blind = true;
    }
    if (res.state === 'gone') { out.gone += 1; continue; }
    // The address of a sure candidate outweighs a guess from the HTML; Shopify's own page type, og:type and structured data outweigh the address.
    const kind = res.kind === null || (c.sure && !res.strong) ? null : res.kind;
    const slot: Slot | null = kind === null ? want : kind === 'collection' ? 'collection' : kind === 'product' ? 'product' : kind === 'page' ? 'landing' : null;
    if (!slot || full(slot)) continue;
    if (slot !== 'landing' && res.template) {
      if (templates.has(res.template)) { out.sameTemplate += 1; continue; }
      templates.add(res.template);
    }
    const build = res.template ? null : res.build;
    if (build) {
      await readBeside(c.url);
      if (builds.some((b) => sameBuild(b, build, slot === 'landing' ? SAME_BUILD.landing : SAME_BUILD.share))) { out.sameTemplate += 1; continue; }
      builds.push(build);
    }
    if (slot !== want) out.moved += 1;
    picked[slot].push(c.url);
  }
  out.urls = [...picked.collection, ...picked.product, ...picked.landing];
  return out;
}

// ---- The store's sitemap ----------------------------------------------------------------------------------------

/** A sitemap file of pages: Shopify's sitemap_pages_1.xml, Yoast's page-sitemap.xml, WordPress's wp-sitemap-posts-page-1.xml, BigCommerce's ?type=pages; or of landing pages. */
const PAGES_FILE = /(sitemap[_-]pages?(?![a-z])|(^|\/)pages?[_-]sitemap|posts-page|type=pages|landing[_-]?pages?)/i;
/** A sitemap file of collections or categories. */
const COLLECTIONS_FILE = /(sitemap[_-]collections|(^|\/)collections?[_-]sitemap|categor(y|ies)|product_cat|type=categories)/i;
/** A sitemap file that says it holds something else: products, a blog, pictures, shops. Never opened. */
const OTHER_FILE = /(product|pdp|sku|blog|post|article|news|stor(y|ies)|image|video|author|tag|brand|stores?[_-]?(locator|locations?)|locations?|review|recipe|help|faq|support|archive)/i;

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** One pass, so an escaped entity (&amp;lt;) stays the text it was (&lt;). */
const unXml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => XML_ENTITIES[e]);
const locOf = (block: string) => block.match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i)?.[1];

/** A sitemap's own addresses (an index's files), in order. */
export function sitemapFiles(xml: string): string[] {
  return [...xml.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/gi)].map((m) => locOf(m[1])).filter((u): u is string => Boolean(u)).map(unXml);
}

/** A sitemap's pages, the most recently changed first (lastmod; those without one keep their order, after). */
export function sitemapEntries(xml: string): string[] {
  const out: { url: string; at: number; n: number }[] = [];
  let n = 0;
  for (const m of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const loc = locOf(m[1]);
    if (!loc) continue;
    const mod = Date.parse(m[1].match(/<lastmod>\s*([^<\s]+)/i)?.[1] ?? '');
    out.push({ url: unXml(loc), at: Number.isFinite(mod) ? mod : -Infinity, n: n++ });
  }
  return out.sort((a, b) => b.at - a.at || a.n - b.n).map((e) => e.url);
}

/** A response's text, cut at `max` bytes: what is left of a long file is never downloaded. */
async function textUpTo(r: Response, max: number): Promise<string> {
  if (!r.body) return (await r.text()).slice(0, max);
  const reader = r.body.getReader();
  const words = new TextDecoder();
  let out = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out + words.decode();
    out += words.decode(value, { stream: true });
    size += value.byteLength;
    if (size >= max) { await reader.cancel().catch(() => {}); return out; }
  }
}

/**
 * The store's sitemap entries worth a look for a site retake: its pages (where landing pages live, linked from its
 * home page or not) and, when asked, its collections and products. At most SITEMAP_LIMITS.files requests, best first:
 *   - the sitemaps robots.txt names (else /sitemap.xml), and of the files they list
 *   - the one of pages and the one of collections, by their names;
 *   - where none is named for pages, the ones whose name says nothing (ouraring.com, 15 Dec 2026: /sitemap-0.xml and
 *     /growth/sitemap.xml, with all 85 pages of the store in the second). What an entry is, its address says, or its
 *     check does (pickChecked).
 * Anything that goes wrong leaves what was read so far; it never throws.
 */
export async function readSitemaps(polite: Politeness, origin: string, want: { pages: boolean; collections: boolean; products?: boolean }, lane: Lane, hosts: readonly string[]): Promise<PlacedLink[]> {
  if (!want.pages && !want.collections && !want.products) return [];
  const own = new Set(hosts.map(bare));
  const mine = (u: string) => { try { return onStore(new URL(u).hostname, own); } catch { return false; } };
  const read = async (url: string): Promise<string | null> => {
    try {
      const r = await polite.fetch(url, { headers: { accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' } }, lane);
      if (!r.ok) { await r.body?.cancel().catch(() => {}); return null; }
      return await textUpTo(r, SITEMAP_LIMITS.bytes);
    } catch {
      return null;
    }
  };
  type File = { url: string; kind: 'page' | 'collection' | null };
  /** What a file holds, by its name: null when it does not say, undefined when it is nothing we look for. */
  const kindOf = (url: string): File['kind'] | undefined => {
    let name: string;
    try { const u = new URL(url); name = decodeURIComponent(u.pathname + u.search); } catch { return undefined; }
    if (/\.gz$/i.test(name.split('?')[0])) return undefined;
    if (PAGES_FILE.test(name)) return want.pages ? 'page' : undefined;
    if (COLLECTIONS_FILE.test(name)) return want.collections ? 'collection' : undefined;
    return OTHER_FILE.test(name) ? undefined : null;
  };
  const listed = (await polite.sitemaps(origin, lane).catch(() => [] as string[])).filter(mine);
  const queue: File[] = [];
  const queued = new Set<string>();
  const add = (url: string, kind = kindOf(url)) => {
    if (kind === undefined || queued.has(url)) return;
    queued.add(url);
    queue.push({ url, kind });
  };
  for (const url of listed) add(url);
  if (!queue.length) add(`${origin}/sitemap.xml`, null);
  const out: PlacedLink[] = [];
  const found = new Set<File['kind']>();
  for (let files = 0; queue.length && files < SITEMAP_LIMITS.files; files++) {
    // A file named for what we want before one that says nothing; one of each is enough.
    const at = Math.max(0, queue.findIndex((f) => f.kind !== null && !found.has(f.kind)));
    const [file] = queue.splice(at, 1);
    const xml = await read(file.url);
    if (!xml) continue;
    if (/<sitemapindex\b/i.test(xml)) {
      const children = sitemapFiles(xml).filter(mine).map((url) => ({ url, kind: kindOf(url) }));
      const named = (k: 'page' | 'collection') => children.find((c) => c.kind === k);
      for (const k of ['page', 'collection'] as const) if (named(k)) add(named(k)!.url, k);
      // The files whose names say nothing, only when none is named for what is wanted first.
      if (!named(want.pages ? 'page' : 'collection')) for (const c of children) if (c.kind === null) add(c.url, null);
      continue;
    }
    found.add(file.kind);
    const entries = sitemapEntries(xml).filter(mine);
    if (file.kind) { out.push(...entries.slice(0, SITEMAP_LIMITS.entries).map((url) => ({ url, place: 'sitemap' as const, kind: file.kind! }))); continue; }
    let products = 0;
    const kept = entries.filter((u) => {
      const t = pageType(new URL(u));
      if (t === 'product') return Boolean(want.products) && products++ < SITEMAP_LIMITS.products;
      if (t === 'collection' || t === 'collection-list') return want.collections;
      return t === 'page' ? want.pages : t === 'other';
    });
    out.push(...kept.slice(0, SITEMAP_LIMITS.entries).map((url) => ({ url, place: 'sitemap' as const })));
  }
  return out;
}
