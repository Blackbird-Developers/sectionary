// Shopify stores publish their catalogue as public JSON. That lets us enumerate
// a store's pages (home, collections, products, cart) without crawling links.
// Every request goes through the politeness rules, and the final list is
// filtered by robots.txt (Shopify's default disallows /cart, /checkout and
// /account, so those drop out on third-party stores).
import { Politeness, PoliteError } from './polite.js';
import { pageType } from './capture-page.js';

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

/** Page types that are never a new page worth capturing: the cart and checkout, search, accounts, the blog. */
const NEVER = new Set(['home', 'cart', 'checkout', 'search', 'account', 'blog', 'article']);
/** Legal and policy pages, wherever the word sits in the path (/pages/privacy-policy, /legal/terms-of-use). */
const LEGAL = /(^|[/_-])(privacy|terms|cookies?|polic(y|ies)|legal|imprint|impressum|accessibility|gdpr|disclaimer)([/_.-]|$)/i;
/** Service pages, when a whole segment of the path is one of these (/help, /contact-us/, /pages/faq); not /track-pants. */
const SERVICE = /(^|\/)(customer_authentication|customers?|auth|oauth|help|support|faqs?|contact|contact-us|customer-service|customer-care|careers|jobs|store-locator|stores|find-a-store|sitemap|login|logout|sign-?in|sign-?up|register|account|my-account|orders?|order-status|track|track-order|tracking|returns?|refunds?|shipping|delivery|gift-?cards?|wishlist|compare|affiliates?|press|investors?|newsroom|unsubscribe|password|membership)(\/|$)/i;
const FILE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|zip|xml|json|txt|mp4|webm|mov)$/i;
/** Filter, sort, paging and tracking variants of a page are the same page (as chooseFromLinks). */
const VARIANT = /(sort|filter|page|utm_|variant|q=)/i;

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
/** One page however it is written: its host without www, its path without a trailing slash, its query. */
export const pageKey = (u: URL) => `${bare(u.hostname)}${(u.pathname.replace(/\/+$/, '') || '/').toLowerCase()}${u.search}`;

/**
 * The pages to capture for a site retake that looks for new pages, from the links on its home page (document
 * order, so the store's own navigation first) and, on Shopify, its catalogue feeds after them. Only the store's own
 * hosts, never a page it has already (`known`), never a cart, an account, a legal or a service page.
 *   - shop pages: collections and products. Stores whose addresses say nothing (nike.com's /w/… and /t/…) fill up
 *     from the other links: one two deep whose last part holds an id (three digits or more: CN8490-002) is taken for
 *     a product, the rest for collections (nike.com's /w/mens-shoes-nik1zy7ok has digits, but no id).
 *   - landing pages: /pages/… first, then the other links the shop pages did not take (campaigns, about, lookbooks).
 * Collections, then products, then landing pages.
 */
export function chooseNew(links: readonly string[], o: { hosts: readonly string[]; known: readonly string[]; explore: Explore }): string[] {
  const hosts = new Set(o.hosts.map(bare));
  const seen = new Set<string>();
  for (const k of o.known) {
    try { seen.add(pageKey(new URL(k))); } catch { /* not an address */ }
  }
  const pick = { collection: [] as string[], product: [] as string[], page: [] as string[], numbered: [] as string[], other: [] as string[] };
  for (const link of links) {
    let u: URL;
    try { u = new URL(link); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || !hosts.has(bare(u.hostname))) continue;
    u.hash = '';
    if (u.search && VARIANT.test(u.search)) continue;
    const path = u.pathname;
    if (FILE.test(path) || LEGAL.test(path) || SERVICE.test(path)) continue;
    const key = pageKey(u);
    if (seen.has(key)) continue;
    seen.add(key);
    const t = pageType(u);
    if (NEVER.has(t)) continue;
    const url = u.toString();
    if (t === 'collection' || t === 'collection-list') pick.collection.push(url);
    else if (t === 'product') pick.product.push(url);
    else if (t === 'page') pick.page.push(url);
    else {
      const parts = path.split('/').filter(Boolean);
      if (parts.length >= 2 && /\d{3,}/.test(parts[parts.length - 1])) pick.numbered.push(url);
      else pick.other.push(url);
    }
  }
  const limits = EXPLORE_LIMITS[o.explore];
  const taken = new Set<string>();
  const take = (from: string[], n: number) => {
    const out: string[] = [];
    for (const url of from) {
      if (out.length >= n) break;
      if (!taken.has(url)) { taken.add(url); out.push(url); }
    }
    return out;
  };
  const collections = take(pick.collection, limits.collections);
  const products = take(pick.product, limits.products);
  products.push(...take(pick.numbered, limits.products - products.length));
  collections.push(...take(pick.other, limits.collections - collections.length));
  const landing = take(pick.page, limits.landing);
  landing.push(...take(pick.other, limits.landing - landing.length));
  return [...collections, ...products, ...landing];
}
