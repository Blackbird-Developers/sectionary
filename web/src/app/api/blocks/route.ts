import { apiError, database, forRequest, limited, PUBLIC_CACHE } from "@/server/db";
import { cachedJson, keyOf } from "@/server/response-cache";
import { blockColumns, facetCounts, readFilters, toBlock, wallJoins, wallWhere, withColours } from "@/server/blocks";
import { withAbTests } from "@/server/ab-tests";
import { refreshWallSoon } from "@/server/wall";
import { searchBlocks } from "@/server/search";
import { userForRequest } from "@/server/accounts";
import { accessOf, can, FREE_FILTERS, gatesOn } from "@/server/plans";
import { clientIp, hit, limitKey, RateLimitError } from "@/server/rate-limit";
import type { BlockFilters } from "@/server/blocks";

/**
 * Free and signed-out viewers filter by Store and Block type only (with
 * PLAN_GATES=on): any other filter is dropped. Only a request that carries one
 * looks up the session, so the wall's ordinary pages stay CDN-cached for all.
 * The A/B test filter says which blocks stores are testing, so like every A/B
 * test answer it needs a plan with A/B tests.
 */
async function allowedFilters(request: Request, f: BlockFilters): Promise<{ f: BlockFilters; personal: boolean }> {
  const extra = Object.keys(f).filter((k) => !FREE_FILTERS.has(k));
  if (!gatesOn() || extra.length === 0) return { f, personal: false };
  const access = accessOf(await userForRequest(request));
  const kept: BlockFilters = {};
  for (const k of Object.keys(f) as (keyof BlockFilters)[]) {
    if (FREE_FILTERS.has(k) || can(access, k === "ab" ? "ab-tests" : "filters")) (kept as Record<string, unknown>)[k] = f[k];
  }
  return { f: kept, personal: true };
}
const PRIVATE = { "Cache-Control": "private, no-store" };

/** Longest search the wall takes, in characters. */
const MAX_Q = 200;
/**
 * Deepest page offset. A search ranks a few hundred candidates at most
 * (server/search.ts), so nothing lies past 1000; the plain wall reads its
 * pages from an index, but an endless OFFSET still costs the database.
 */
const MAX_CURSOR = { search: 1000, wall: 10_000 };
/**
 * Search requests a visitor may send a minute (SEARCH_PER_MINUTE, default 240). Each new
 * search runs three ranked queries and an embedding call; the wall sends several requests
 * per search (blocks, counts, the other viewports ahead of time), so the default is roomy.
 */
const searchLimit = () => Math.max(1, Number(process.env.SEARCH_PER_MINUTE) || 240);

/**
 * A request the wall would never send: a search too long, a page too deep, or
 * searches too fast from one visitor. Null when the request is fine.
 */
async function outOfBounds(url: URL, headers: Headers): Promise<Response | null> {
  const q = url.searchParams.get("q")?.trim() ?? "";
  const cursor = Number(url.searchParams.get("cursor")) || 0;
  if (q.length > MAX_Q) return Response.json({ error: `Searches are up to ${MAX_Q} characters`, code: "INVALID" }, { status: 400 });
  if (cursor > (q ? MAX_CURSOR.search : MAX_CURSOR.wall)) return Response.json({ error: "That page is past the end", code: "INVALID" }, { status: 400 });
  if (!q) return null;
  try {
    await hit([{ key: limitKey("search-ip", clientIp(headers)), max: searchLimit(), windowSeconds: 60 }], "Too many searches. Wait a minute, then try again.");
    return null;
  } catch (error) {
    if (!(error instanceof RateLimitError)) throw error;
    return Response.json({ error: error.message, code: error.code }, { status: 429, headers: { ...PRIVATE, "retry-after": String(error.retryAfter) } });
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/blocks · BlocksQuery in, BlocksResponse out, plus the wall's
 * additions (WallQuery and WallResponse in lib/block-source.ts): the `video`
 * and `color` filters, facets for every filter and `nearMiss`.
 * Without `q`, stores are mixed (see below) unless the query names a store,
 * which keeps page order. With `q`, ranked by relevance: full text, typo
 * tolerance and semantic search fused (see server/search.ts).
 * Facets and near misses come with the first page only: they describe the
 * whole result set, so later pages would repeat them.
 *
 * The wall asks for the two halves separately, so the screenshots never wait
 * on the counts: `facets=0` is the first page of blocks alone, and
 * `facets=only` is the counts (facets, near misses, total) with no blocks.
 */
export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const bad = await outOfBounds(url, request.headers);
    if (bad) return bad;
    const sql = database();
    refreshWallSoon(sql);
    const gated = await allowedFilters(request, readFilters(url));
    // An answer every visitor gets alike is kept in memory (server/response-cache.ts):
    // on AWS no CDN keeps it, and building one takes the database seconds.
    // A personal answer is this browser's alone: its reads stop when it leaves (db.ts forRequest).
    if (gated.personal) {
      const { body, headers } = await forRequest(request, () => answer(url, sql, gated.f));
      return Response.json(body, { headers: { ...PRIVATE, ...headers } });
    }
    return await cachedJson(keyOf(url), PUBLIC_CACHE, () => answer(url, sql, gated.f), request);
  } catch (error) { return apiError(error); }
}

/**
 * One page of blocks. `facets=0` leaves out facets and near misses even on the
 * first page, for callers that only want the blocks (the viewer's "similar").
 */
async function answer(url: URL, sql: ReturnType<typeof database>, filters: BlockFilters): Promise<{ body: unknown; headers?: Record<string, string> }> {
  const q = url.searchParams.get("q")?.trim() || null;
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 60));
  const offset = Math.max(0, Number(url.searchParams.get("cursor")) || 0);
  const mode = url.searchParams.get("facets");
  const first = offset === 0 && mode !== "0";
  const only = mode === "only";
  // The A/B test filter's blocks, and its facet, only when it is set (server/ab-tests.ts).
  const f = await withAbTests(sql, await withColours(sql, filters));

  if (q) {
    const { items, total, nextCursor, facets, nearMiss, search } = await searchBlocks(q, f, only ? 1 : limit, only ? 0 : offset, only || first);
    // How the query was read goes in headers, so the body stays exactly BlocksResponse.
    const headers = {
      "x-search-terms": search.terms.join(" "),
      "x-search-corrected": Object.entries(search.corrected).map(([from, to]) => `${from}>${to}`).join(" "),
      "x-search-semantic": String(search.semantic),
      "x-search-intent": search.intents.join(" "),
    };
    if (only) return { body: { items: [], blocks: [], generatedAt: new Date().toISOString(), nextCursor: null, total, facets, nearMiss }, headers };
    return { body: { items, blocks: items, generatedAt: new Date().toISOString(), nextCursor, total, ...(first && { facets, nearMiss }) }, headers };
  }

  if (only) {
    const counts = await facetCounts(sql, f);
    return { body: { items: [], blocks: [], generatedAt: new Date().toISOString(), nextCursor: null, total: counts.total, facets: counts.facets, nearMiss: counts.nearMiss } };
  }

  // The live capture of each page only: its newest approved one (migration 0026).
  //
  // A query that names a store keeps page order within each capture, so that
  // store's blocks arrive ready for its page viewer and flow view.
  //
  // Any other query mixes the stores, so the wall is not a run of one store's
  // sections followed by a run of the next. Each store's blocks are dealt in
  // turns: every store's first, then every store's second, and so on. Which
  // block is a store's first, and the order of stores within a turn, come from
  // a hash of the ids: scattered, but the same on every request, so pages
  // follow on from one another and the answer can be cached. The turns are
  // worked out ahead of time in wall_shown (migration 0018): per store and
  // viewport for the usual one-viewport wall, which deals exactly as before,
  // and per store otherwise, so other filters are still mixed but not strictly
  // one block per store per turn.
  //
  // The mixed orders are indexes on wall_shown, so a page reads only its own
  // rows; one store is a few hundred rows of it, sorted as they come.
  const turn = f.vp?.length === 1 ? sql`w.vp_turn` : sql`w.turn`;
  const rowsQuery = f.host?.length
    ? sql`SELECT ${blockColumns(sql)} FROM ${wallJoins(sql)} WHERE ${wallWhere(sql, f)}
      ORDER BY w.captured_at DESC, w.capture_id, w.viewport, w.block_index, w.id LIMIT ${limit} OFFSET ${offset}`
    : sql`SELECT ${blockColumns(sql)} FROM ${wallJoins(sql)} WHERE ${wallWhere(sql, f)}
      ORDER BY ${turn}, w.store_order, w.id LIMIT ${limit} OFFSET ${offset}`;
  // Without facets the total is its own count, run alongside the page rather than after it.
  const [rows, counts, counted] = await Promise.all([
    limited(rowsQuery),
    first ? facetCounts(sql, f) : null,
    first ? null : limited(sql`SELECT count(*)::int AS total FROM wall_shown w WHERE ${wallWhere(sql, f)}`),
  ]);
  const total = counts?.total ?? (counted![0].total as number);
  const items = rows.map(toBlock);
  return {
    body: {
      items, blocks: items, generatedAt: new Date().toISOString(),
      nextCursor: offset + items.length < total ? String(offset + items.length) : null, total,
      ...(counts && { facets: counts.facets, nearMiss: counts.nearMiss }),
    },
  };
}
