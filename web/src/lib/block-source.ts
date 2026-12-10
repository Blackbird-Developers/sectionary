// The wall's query layer. It answers a BlocksQuery with a BlocksResponse, the
// same shapes /api/blocks serves, so the wall never learns where its blocks
// came from and SEC-47 becomes a change of source rather than a rewrite.
//
// Two notes on the contract:
//  - Multi-value filters are comma-separated, per docs/CONTRACTS.md.
//  - Block carries no industry or country, so those two filters join to the
//    store set by host. If the API ever adds them to Block this join can go.
//
// Kept free of runtime imports from outside lib/, so scripts/mock-blocks.mjs
// can load it under Node's type stripping.

import type { Block } from "@/contracts/block";
import type { Store } from "@/contracts/store";
import type { BlocksQuery, BlocksResponse } from "@/contracts/api";
// Relative, not "@/lib/colour": this is a value import, so Node cannot strip
// it the way it strips the type imports above, and it does not know the alias.
import { bucketFor } from "./colour.ts";
import { isCartBlock, shownBlocks, typeOf } from "./blocks.ts";

/**
 * BlocksQuery as SEC-16 needs it. Three gaps against contract v1, all of them
 * additive fixes to announce in SEC-37 before anyone opens a `contract/` PR:
 *
 *  1. `vp` is typed Viewport, a single value, so it cannot carry the
 *     comma-separated pair every other multi-value filter uses. Widening it to
 *     string is a one-word change and the only one that is arguably a fix
 *     rather than an addition.
 *  2. No `video`. Derived here from Block.videos.
 *  3. No `color`. Derived here from Block.bg, see lib/colour.ts.
 *
 * /api/blocks accepts all three and answers with facets and nearMiss too
 * (server/blocks.ts, SEC-47), so the wall works the same on either source;
 * only the contract types still need to catch up.
 */
export type WallQuery = Omit<BlocksQuery, "vp"> & {
  /** Comma-separated viewports. Contract v1 allows only one, see above. */
  vp?: string;
  /** "yes", "no", or both. */
  video?: string;
  /** Comma-separated colour buckets. */
  color?: string;
  /** "live", "ended", or both: blocks an A/B test changes (the API's only: the sample records no tests). */
  ab?: string;
};

export const DEFAULT_LIMIT = 60;
export const MAX_LIMIT = 200;

/**
 * BlocksResponse plus what the empty state needs to teach (SEC-21). `nearMiss`
 * says, per dimension, how many blocks would appear if that one filter were
 * dropped, so "Nothing matches. Try removing Theme." names the filter actually
 * responsible rather than guessing.
 */
export type WallResponse = BlocksResponse & { nearMiss?: Record<string, number> };

/** Blocks plus the store lookup the industry and country filters need. */
/**
 * `blocks` is every block; site profiles and flows draw whole pages from
 * it. `wall` is what the wall queries: one block per section of each
 * store, so a product grid is not repeated once per product card (see
 * shownBlocks in lib/blocks.ts).
 */
export type BlockIndex = { blocks: Block[]; wall: Block[]; storeByHost: Map<string, Store> };

export function buildIndex(blocks: Block[], stores: Store[]): BlockIndex {
  return { blocks, wall: shownBlocks(blocks).filter((b) => !isCartBlock(b)), storeByHost: new Map(stores.map((s) => [s.host, s])) };
}

/** "shopify,woocommerce" -> ["shopify", "woocommerce"]; empty means no filter. */
function values(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

/** One filterable dimension: how to select it and what a block offers it. */
type Dimension = {
  key: string;
  wanted: string[];
  /** Every value this block contributes, for both matching and facet counts. */
  of: (block: Block, store: Store | undefined) => string[];
  /** Dimensions with no sensible facet list (free text) opt out. */
  faceted: boolean;
};

function dimensions(query: WallQuery): Dimension[] {
  const q = query.q?.trim().toLowerCase() ?? "";
  return [
    { key: "page", wanted: values(query.page), faceted: true, of: (b) => [b.pageType] },
    { key: "block", wanted: values(query.block), faceted: true, of: (b) => [typeOf(b)] },
    { key: "vp", wanted: values(query.vp), faceted: true, of: (b) => [b.viewport] },
    { key: "platform", wanted: values(query.platform), faceted: true, of: (b) => (b.platform ? [b.platform] : []) },
    { key: "theme", wanted: values(query.theme), faceted: true, of: (b) => (b.theme ? [b.theme] : []) },
    { key: "app", wanted: values(query.app), faceted: true, of: (b) => b.apps },
    { key: "host", wanted: values(query.host), faceted: true, of: (b) => [b.host] },
    { key: "industry", wanted: values(query.industry), faceted: true, of: (_b, s) => (s ? [s.industry] : []) },
    { key: "country", wanted: values(query.country), faceted: true, of: (_b, s) => (s?.country ? [s.country] : []) },
    { key: "video", wanted: values(query.video), faceted: true, of: (b) => [b.videos > 0 ? "yes" : "no"] },
    {
      key: "color",
      wanted: values(query.color),
      faceted: true,
      of: (b) => {
        const bucket = bucketFor(b.bg);
        return bucket ? [bucket] : [];
      },
    },
    // No A/B tests are recorded in the sample: asked for, no block matches.
    { key: "ab", wanted: values(query.ab), faceted: true, of: () => [] },
    {
      key: "q",
      wanted: q ? [q] : [],
      faceted: false,
      // Matching happens in passes() below; the values here are what we search.
      of: (b) => [b.headline ?? "", b.text, b.typeHint, b.blockType ?? ""],
    },
  ];
}

function passes(dimension: Dimension, block: Block, store: Store | undefined): boolean {
  if (dimension.wanted.length === 0) return true;
  const offered = dimension.of(block, store);
  if (dimension.key === "q") {
    const needle = dimension.wanted[0];
    return offered.some((text) => text.toLowerCase().includes(needle));
  }
  return offered.some((value) => dimension.wanted.includes(value));
}

/** A small stable hash (FNV-1a): scatters ids without anything random, so the order is the same on every call. */
function scatter(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The wall's order when no store is named: stores are dealt in turns (every
 * store's first block, then every store's second, and so on), so the wall is
 * not a run of one store's sections followed by a run of the next. Which block
 * is a store's first, and the order of stores within a turn, come from a hash
 * of the ids: scattered but stable, so pages follow on from one another. The
 * same rule as the mixed ORDER BY in app/api/blocks/route.ts, though the two
 * hashes differ, so the sample and the API do not agree on the exact order.
 */
export function mixStores(blocks: Block[]): Block[] {
  const byHost = new Map<string, Block[]>();
  for (const b of blocks) {
    const list = byHost.get(b.host);
    if (list) list.push(b);
    else byHost.set(b.host, [b]);
  }
  const hosts = [...byHost.keys()].sort((a, b) => scatter(a) - scatter(b) || a.localeCompare(b));
  for (const list of byHost.values()) list.sort((a, b) => scatter(a.id) - scatter(b.id) || a.id.localeCompare(b.id));
  const out: Block[] = [];
  for (let turn = 0; out.length < blocks.length; turn += 1) {
    for (const host of hosts) {
      const block = byHost.get(host)![turn];
      if (block) out.push(block);
    }
  }
  return out;
}

/**
 * Run a query. Facet counts for a dimension ignore that dimension's own
 * selection, so ticking one platform still shows how many blocks the other
 * platforms would add. One pass over the set does both jobs: a block is in the
 * result when it clears every dimension, and it counts toward dimension D's
 * facets when the only dimension it fails is D.
 */
export function queryBlocks(index: BlockIndex, query: WallQuery = {}, options: { facets?: boolean } = {}): WallResponse {
  // Facets are the expensive half and they do not change as you page through a
  // fixed result set, so the second page onwards can skip them.
  const withFacets = options.facets !== false;
  const dims = dimensions(query);
  const all = (1 << dims.length) - 1;
  const facetTallies = dims.map(() => new Map<string, number>());
  const nearMissTallies = new Array<number>(dims.length).fill(0);

  const matched: Block[] = [];
  for (const block of index.wall) {
    const store = index.storeByHost.get(block.host);

    let mask = 0;
    for (let d = 0; d < dims.length; d += 1) {
      if (passes(dims[d], block, store)) mask |= 1 << d;
    }

    if (mask === all) matched.push(block);

    for (let d = 0; d < dims.length; d += 1) {
      const bit = 1 << d;
      // Clears everything else, so this block is either a match or one filter away.
      if ((mask | bit) !== all) continue;

      // Failed only this dimension, so dropping it alone would reveal the block.
      if (!(mask & bit) && dims[d].wanted.length > 0) nearMissTallies[d] += 1;

      if (!withFacets || !dims[d].faceted) continue;
      const tally = facetTallies[d];
      for (const value of dims[d].of(block, store)) {
        tally.set(value, (tally.get(value) ?? 0) + 1);
      }
    }
  }

  const facets: Record<string, { value: string; count: number }[]> = {};
  for (let d = 0; withFacets && d < dims.length; d += 1) {
    if (!dims[d].faceted) continue;
    facets[dims[d].key] = [...facetTallies[d]]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }

  const limit = Math.min(MAX_LIMIT, Math.max(1, query.limit ?? DEFAULT_LIMIT));
  const offset = Math.max(0, Number(query.cursor) || 0);
  // One store's query keeps page order; anything else mixes the stores, as /api/blocks does.
  const ordered = query.host ? matched : mixStores(matched);
  const items = ordered.slice(offset, offset + limit);
  const next = offset + items.length;

  const nearMiss: Record<string, number> = {};
  for (let d = 0; d < dims.length; d += 1) {
    if (nearMissTallies[d] > 0) nearMiss[dims[d].key] = nearMissTallies[d];
  }

  const response: WallResponse = { items, nextCursor: next < matched.length ? String(next) : null, total: matched.length, nearMiss };
  return withFacets ? { ...response, facets } : response;
}
