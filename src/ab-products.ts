// The pages of the products a test runs on (Ben, 14 Dec 2026). Intelligems names a test's chosen products by
// Shopify's product ids only (src/ab-intelligems.ts chosenProductIds), so nothing could say which page to open:
// cocofloss's product template test had no version links on /review/ab, and the picture run left it alone. The tests
// pass (src/ab-observe.ts) now reads the store's public product list, /products.json, for such a test, and the test's
// "chosen products" rule becomes a rule on each chosen product's page, /products/<handle>, so the review page links
// to one (lib/ab-review.ts linksOf) and the picture run pictures it there (src/ab-page-versions.ts).
//
// Only for a store with a live test on chosen products that could be pictured (no prices, shipping or offers, none in
// preview), at most AB_PRODUCT_LIMITS.lists pages of the list, through src/polite.ts like the pass's other two
// requests (robots.txt, pacing, the block list). The bot page says the crawler does this (docs/bot-page.md; released
// together, BOT_VERSION 1.1). Never throws: a list that cannot be read leaves the test's rules as they were.
import type { AbChange, AbExperiment, AbPageRule, AbReading } from '../web/src/contracts/ab-tests.js';
import { chosenProductIds } from './ab-intelligems.js';
import type { Lane, Politeness } from './polite.js';

export const AB_PRODUCT_LIMITS = {
  /** Pages of the product list read at most, a request each. */
  lists: 2,
  /** Products in one page of the list: the most Shopify gives. */
  perList: 250,
  /** Product pages kept as a test's rules. */
  rules: 25,
};

const NEVER = new Set<AbExperiment['type']>(['price', 'shipping', 'offer']);
const NEVER_KINDS = new Set<AbChange['kind']>(['price', 'shipping', 'offer']);

/** A store's tests on chosen products that could be pictured, each with the ids of its products. */
export function testsOnChosenProducts(reading: AbReading): { test: AbExperiment; ids: string[] }[] {
  return reading.experiments.flatMap((test) => {
    if (test.preview || NEVER.has(test.type) || !test.pages.some((r) => r.on === 'product')) return [];
    if (test.variations.some((v) => v.changes.some((c) => NEVER_KINDS.has(c.kind)))) return [];
    const ids = chosenProductIds(reading.config, test.id);
    return ids ? [{ test, ids }] : [];
  });
}

/**
 * The reading with each chosen-products rule turned into a rule on each found product's page, in the order the
 * tool lists them. A test none of whose products was found keeps its rule.
 */
export function withProductPages(reading: AbReading, handles: Map<string, string>): AbReading {
  const wanted = new Map(testsOnChosenProducts(reading).map((t) => [t.test.id, t.ids]));
  if (!wanted.size) return reading;
  return {
    ...reading,
    experiments: reading.experiments.map((e) => {
      const found = [...new Set((wanted.get(e.id) ?? []).map((id) => handles.get(id)).filter((h): h is string => !!h))];
      if (!found.length) return e;
      const pages: AbPageRule[] = found.slice(0, AB_PRODUCT_LIMITS.rules).map((h) => ({ on: 'path', match: 'equals', value: `/products/${h}` }));
      return { ...e, pages: [...e.pages.filter((r) => r.on !== 'product'), ...pages] };
    }),
  };
}

/** Product ids and handles from one page of /products.json; nothing from anything else. */
export function handlesIn(body: unknown): { id: string; handle: string }[] {
  const products = (body as { products?: unknown } | null)?.products;
  if (!Array.isArray(products)) return [];
  return products.flatMap((p) => {
    const id = (p as { id?: unknown })?.id;
    const handle = (p as { handle?: unknown })?.handle;
    if ((typeof id !== 'number' && typeof id !== 'string') || typeof handle !== 'string') return [];
    return /^\d{1,20}$/.test(String(id)) && /^[^\s/?#]{1,255}$/.test(handle) ? [{ id: String(id), handle }] : [];
  });
}

/**
 * The reading, with the pages of the chosen products of its tests where the store's product list names them:
 * `origin` is the site the store's home page landed on. No request at all when no test is on chosen products.
 */
export async function chosenProductPages(polite: Politeness, origin: string, reading: AbReading, lane: Lane): Promise<AbReading> {
  const tests = testsOnChosenProducts(reading);
  if (!tests.length) return reading;
  const wanted = new Set(tests.flatMap((t) => t.ids));
  const handles = new Map<string, string>();
  for (let page = 1; page <= AB_PRODUCT_LIMITS.lists && handles.size < wanted.size; page++) {
    let body: unknown;
    try {
      const r = await polite.fetch(`${origin}/products.json?limit=${AB_PRODUCT_LIMITS.perList}&page=${page}`, { headers: { accept: 'application/json' } }, lane);
      if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) {
        await r.body?.cancel();
        break;
      }
      body = await r.json();
    } catch {
      break; // refused (robots.txt, the block list), failed or not JSON: the rules stay as they were
    }
    for (const p of handlesIn(body)) if (wanted.has(p.id)) handles.set(p.id, p.handle);
    const listed = (body as { products?: unknown } | null)?.products;
    if (!Array.isArray(listed) || listed.length < AB_PRODUCT_LIMITS.perList) break; // the last page
  }
  return withProductPages(reading, handles);
}
