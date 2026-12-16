import { database, limited, pgArray } from "@/server/db";
import { blockJoins, blockWhere, LIVE, replacementFor, UUID, withColours, type BlockFilters } from "@/server/blocks";
import { searchBlocks, type ExtraWhere } from "@/server/search";
import { latestPages, STORE_SHOWN, TIER_ORDER, toStore } from "@/server/sites";
import { designFields } from "@/lib/design-rating";
import { assetUrl } from "@/lib/data-source";
import { bucketFor } from "@/lib/colour";
import { clip, MAX_TEXT } from "@/server/mcp/shape";
import { peopleKind, shownDescription, shownHeadline, shownText } from "@/lib/people-data";
import { wordlessOutline } from "@/server/blocks";
import { DESIGN_NOTE } from "@/server/design";
import { ECOMMERCE_BLOCK_TYPES, GLOBAL_BLOCK_TYPES, INDUSTRIES, PAGE_ROLES, PROMPT_VERSION, STYLE_TAGS } from "@/server/mcp/taxonomy";
import type { Taxonomy } from "@/contracts/api";

// What the MCP tools read (SEC-31, brief section 9). The same tables, joins
// and filters as the wall and the API, so an agent and a person see the same
// library. Measurements and our own screenshots only: no query here selects a
// block element's tag, id or classes (brief section 3).

type Sql = ReturnType<typeof database>;

/** Shown wherever design metadata would be, until captures carry it (brief section 7.5). */
export const STYLE_NOTE = "captured before design metadata was collected";
/** Shown wherever tagger output would be, for blocks the tagger has not reached. */
export const UNTAGGED_NOTE = "not tagged yet: block_type is null and type_hint is the theme's own section name";

const MCP_COLUMNS = (sql: Sql) => sql`b.id, s.host, s.brand, s.industry, s.platform, s.theme_name, s.apps,
  p.type AS page_type, p.url AS page_url, c.captured_at, b.viewport, b.block_index, b.type_hint, b.block_type,
  b.headline, b.background, b.width, b.height, b.image_key, b.thumbnail_key, b.buttons, b.images, b.videos,
  b.ai_description, b.tags AS style_tags, b.ai_response->>'page_role' AS page_role, b.ai_response->'patterns' AS patterns,
  (b.ai_response->>'has_price')::boolean AS has_price, (b.ai_response->>'has_reviews')::boolean AS has_reviews,
  b.ai_response->>'prompt_version' AS tagger_version, left(b.text, ${MAX_TEXT}) AS text, b.style, b.outline,
  b.staff_pick, s.design_tier, s.design_strengths`;

export type McpBlock = {
  id: string;
  store: string;
  brand: string;
  industry: string | null;
  platform: string | null;
  page_type: string;
  page_url: string;
  viewport: string;
  position: number;
  block_type: string | null;
  type_hint: string;
  page_role: string | null;
  style_tags: string[];
  description: string | null;
  headline: string | null;
  size: { width: number; height: number };
  counts: { buttons: number; images: number; videos: number };
  has_price: boolean | null;
  has_reviews: boolean | null;
  background: string | null;
  thumbnail_url: string | null;
  captured_at: string;
  tagger_version: string | null;
  blimp_url: string;
  /** The team's design tier for the block's store, only 4 or 3 (null for lower tiers and unrated): a judgement, see DESIGN_TIER_NOTE. */
  design_tier: 3 | 4 | null;
  /** What the team said the store does best, only with a design_tier. */
  design_strengths: string[];
  /** The team marked this block a standout, whatever its store's tier. */
  staff_pick: boolean;
  tag_note?: string;
  // full / get_block only
  image_url?: string | null;
  text?: string | null;
  patterns?: string[];
  theme?: string | null;
  apps?: string[];
  outline?: unknown[] | null;
  style?: Record<string, unknown> | null;
  style_note?: string;
};

function toMcpBlock(r: Record<string, unknown>, origin: string, full: boolean): McpBlock {
  const w = Number(r.width), h = Number(r.height);
  const image = r.image_key ? assetUrl(String(r.image_key)) : null;
  // A thumbnail stops 1,200px down, so a very tall block gets its full image (lib/blocks.ts thumbOf).
  const thumb = r.thumbnail_key && h <= w * 2 ? assetUrl(String(r.thumbnail_key)) : image;
  const tagged = r.block_type != null;
  const block: McpBlock = {
    id: String(r.id), store: String(r.host), brand: String(r.brand ?? r.host), industry: (r.industry as string | null) ?? null,
    platform: (r.platform as string | null) ?? null, page_type: String(r.page_type), page_url: String(r.page_url),
    viewport: String(r.viewport), position: Number(r.block_index),
    block_type: (r.block_type as string | null) ?? null, type_hint: String(r.type_hint),
    page_role: (r.page_role as string | null) ?? null, style_tags: (r.style_tags as string[] | null) ?? [],
    // Reviews, testimonials and customer galleries: no person's words or name reaches an agent (lib/people-data.ts).
    description: shownDescription(r.block_type as string | null, String(r.type_hint), r.ai_description as string | null),
    headline: clip(shownHeadline(r.block_type as string | null, String(r.type_hint), r.headline as string | null, String(r.host)), 120),
    size: { width: w, height: h }, counts: { buttons: Number(r.buttons), images: Number(r.images), videos: Number(r.videos) },
    has_price: (r.has_price as boolean | null) ?? null, has_reviews: (r.has_reviews as boolean | null) ?? null,
    background: (r.background as string | null) ?? null, thumbnail_url: thumb,
    captured_at: (r.captured_at as Date).toISOString(), tagger_version: (r.tagger_version as string | null) ?? null,
    blimp_url: `${origin}/?open=${r.id}`,
    ...designFields(r), staff_pick: r.staff_pick === true,
    ...(tagged ? {} : { tag_note: UNTAGGED_NOTE }),
  };
  if (!full) return block;
  return {
    ...block, image_url: image, text: clip(shownText(r.block_type as string | null, String(r.type_hint), r.text as string | null) || null, MAX_TEXT),
    patterns: (r.patterns as string[] | null) ?? [],
    theme: (r.theme_name as string | null) ?? null, apps: (r.apps as string[] | null) ?? [],
    outline: peopleKind(r.block_type as string | null, String(r.type_hint)) ? wordlessOutline(r.outline as never) : ((r.outline as unknown[] | null) ?? null), style: (r.style as Record<string, unknown> | null) ?? null,
    ...(r.style ? {} : { style_note: STYLE_NOTE }),
  };
}

/** The id itself, or for a block a newer capture of its page replaced, the block now in its place (server/blocks.ts replacementFor). */
async function liveId(id: string): Promise<string> {
  const now = await replacementFor(id);
  return now && now !== "gone" ? now.id : id;
}

export async function byIds(sql: Sql, ids: string[], origin: string, full: boolean): Promise<McpBlock[]> {
  if (!ids.length) return [];
  const rows = await sql`SELECT ${MCP_COLUMNS(sql)} FROM ${blockJoins(sql)} WHERE b.id=ANY(${pgArray(ids)}::uuid[])`;
  const byId = new Map(rows.map((r) => [String(r.id), toMcpBlock(r, origin, full)]));
  return ids.map((id) => byId.get(id)).filter((b): b is McpBlock => Boolean(b));
}

/**
 * A store's design rating as anyone with a key may read it: the tier only when it is praise (3 or 4),
 * and its strengths only with it. Tiers 1 and 2 change the order and are never sent (brief section 6).
 */
export { designFields };

export type TagFilters = { styleTags?: string[]; hasPrice?: boolean; hasReviews?: boolean };

/** The design rating's filters: a lowest tier (3 or 4), a strength, staff picks only. */
export type DesignFilters = { minTier?: 3 | 4; strength?: string; staffPicksOnly?: boolean };

/** The design filters as one condition over blockJoins, or undefined when none is asked for. */
function designWhere(sql: Sql, d: DesignFilters): ExtraWhere | undefined {
  const parts = [
    d.minTier ? sql`coalesce(s.design_tier, 0) >= ${d.minTier}` : null,
    // A strength counts only with a tier anyone may read, so the filter never tells a low tier apart.
    d.strength ? sql`(coalesce(s.design_tier, 0) >= 3 AND ${d.strength} = ANY(s.design_strengths))` : null,
    d.staffPicksOnly ? sql`b.staff_pick` : null,
  ].filter((p): p is NonNullable<typeof p> => p !== null);
  return parts.length ? parts.reduce((all, next) => sql`${all} AND ${next}`) : undefined;
}

/** The order of blocks with no text query: staff picks, then the store's tier (4, 3, unrated, 2, 1), then a fixed mix. */
const DESIGN_FIRST = (sql: Sql) => sql`b.staff_pick DESC, ${TIER_ORDER(sql, "s")}, md5(b.id::text)`;

/** The tagger's fields as one condition, or undefined when none is asked for. They live in blocks.tags and blocks.ai_response. */
function tagWhere(sql: Sql, t: TagFilters): ExtraWhere | undefined {
  const parts = [
    t.styleTags?.length ? sql`coalesce(b.tags && ${pgArray(t.styleTags)}::text[], false)` : null,
    t.hasPrice !== undefined ? sql`coalesce((b.ai_response->>'has_price')::boolean, false) = ${t.hasPrice}` : null,
    t.hasReviews !== undefined ? sql`coalesce((b.ai_response->>'has_reviews')::boolean, false) = ${t.hasReviews}` : null,
  ].filter((p): p is NonNullable<typeof p> => p !== null);
  return parts.length ? parts.reduce((all, next) => sql`${all} AND ${next}`) : undefined;
}

export type BlockSearch = { query?: string; filters: BlockFilters; tags: TagFilters; design?: DesignFilters; limit: number; offset: number; full: boolean; origin: string };

/**
 * One page of blocks: ranked by relevance with a query (server/search.ts, which lifts higher tiers a
 * little), otherwise staff picks and the best-rated stores first, or page order for one store.
 */
export async function findBlocks(s: BlockSearch): Promise<{ items: McpBlock[]; total: number; hasMore: boolean }> {
  const sql = database();
  const f = await withColours(sql, s.filters);
  const conditions = [tagWhere(sql, s.tags), designWhere(sql, s.design ?? {})].filter((c): c is ExtraWhere => c !== undefined);
  const extra = conditions.length ? conditions.reduce((all, next) => sql`${all} AND ${next}`) : undefined;
  if (s.query?.trim()) {
    const found = await searchBlocks(s.query, f, s.limit, s.offset, false, extra);
    return { items: await byIds(sql, found.items.map((b) => b.id), s.origin, s.full), total: found.total, hasMore: found.nextCursor !== null };
  }
  const where = extra ? sql`${blockWhere(sql, f)} AND ${extra}` : blockWhere(sql, f);
  const order = f.host?.length ? sql`s.host, p.type, p.url, b.viewport, b.block_index, b.id` : DESIGN_FIRST(sql);
  const [rows, [{ total }]] = await Promise.all([
    limited(sql`SELECT ${MCP_COLUMNS(sql)} FROM ${blockJoins(sql)} WHERE ${where} ORDER BY ${order} LIMIT ${s.limit} OFFSET ${s.offset}`),
    limited(sql`SELECT count(*)::int AS total FROM ${blockJoins(sql)} WHERE ${where}`),
  ]);
  return { items: rows.map((r) => toMcpBlock(r, s.origin, s.full)), total, hasMore: s.offset + rows.length < total };
}

/**
 * One block by id, at its page's live capture. The id of a block a newer capture of its page replaced
 * (migration 0045) gives the block now in its place, under its own id; one with nothing in its place is not found.
 */
export async function getBlock(id: string, origin: string): Promise<McpBlock | null> {
  if (!UUID.test(id)) return null;
  const [block] = await byIds(database(), [await liveId(id)], origin, true);
  return block ?? null;
}

/** An app as the library spells it ("klaviyo" → "Klaviyo"): sites.apps holds display names and the filters compare exactly. Null when no store runs it. */
export async function appName(value: string): Promise<string | null> {
  const [row] = await database()`SELECT a FROM sites, unnest(apps) a WHERE lower(a)=lower(${value.trim()}) LIMIT 1`;
  return row ? String(row.a) : null;
}

/** Whether any block carries this theme section name, so a block_type filter on an untagged library still finds it. */
export async function isTypeHint(value: string): Promise<boolean> {
  const [row] = await database()`SELECT 1 FROM blocks WHERE type_hint=${value} LIMIT 1`;
  return Boolean(row);
}

export type McpStore = {
  host: string; brand: string; industry: string | null; country: string | null; platform: string | null;
  theme: string | null; builder: string | null; apps: string[]; currency: string | null; rank: number | null;
  /** The team's design tier, only 4 or 3; null for lower tiers and unrated stores. */
  design_tier: 3 | 4 | null; design_strengths: string[];
};

export const toMcpStore = (r: Record<string, unknown>): McpStore => {
  const s = toStore(r);
  return { host: s.host, brand: s.brand, industry: s.industry ?? null, country: s.country, platform: s.platform, theme: s.theme,
    builder: s.builder, apps: s.apps ?? [], currency: s.currency, rank: s.rank, ...designFields(r) };
};

export type StoreSearch = { query?: string; industry?: string; platform?: string; country?: string; app?: string; minTier?: 3 | 4; strength?: string; limit: number; offset: number };

export async function findStores(s: StoreSearch): Promise<{ items: McpStore[]; total: number; hasMore: boolean }> {
  const sql = database();
  const q = s.query?.trim() || null, industry = s.industry ?? null, platform = s.platform ?? null, country = s.country?.toUpperCase() ?? null, app = s.app ?? null;
  const minTier = s.minTier ?? null, strength = s.strength ?? null;
  const rows = await sql`SELECT *, count(*) OVER()::int AS total FROM sites
    WHERE (${platform}::text IS NULL OR platform=${platform}) AND (${industry}::text IS NULL OR industry=${industry})
      AND (${country}::text IS NULL OR country=${country}) AND (${app}::text IS NULL OR ${app}=ANY(apps))
      AND (${q}::text IS NULL OR to_tsvector('simple',coalesce(host,'')||' '||coalesce(brand,'')||' '||coalesce(title,'')) @@ websearch_to_tsquery('simple',${q}))
      AND (${minTier}::int IS NULL OR coalesce(design_tier, 0) >= ${minTier}::int)
      AND (${strength}::text IS NULL OR (coalesce(design_tier, 0) >= 3 AND ${strength} = ANY(design_strengths)))
      AND EXISTS (SELECT 1 FROM pages p WHERE p.site_id=sites.id AND p.live_capture_id IS NOT NULL)
    ORDER BY ${TIER_ORDER(sql)}, rank ASC NULLS LAST, host LIMIT ${s.limit} OFFSET ${s.offset}`;
  const total = Number(rows[0]?.total ?? 0);
  return { items: rows.map(toMcpStore), total, hasMore: s.offset + rows.length < total };
}

export type McpStoreDetail = McpStore & {
  title: string | null;
  pages: { url: string; type: string; captured_at: string; blocks: number; desktop_thumbnail_url: string | null; mobile_thumbnail_url: string | null }[];
  captures: { captured_at: string; pages: number }[];
  /** The store design profile's summary (blimp_get_store_design has the rest), or null with a note. */
  design: string | null;
  design_note?: string;
  blimp_url: string;
};

export async function getStore(host: string, origin: string): Promise<McpStoreDetail | null> {
  const sql = database();
  const [site] = await sql`SELECT * FROM sites WHERE host=${host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")} AND ${STORE_SHOWN(sql)} LIMIT 1`;
  if (!site) return null;
  const [pages, captures] = await Promise.all([
    latestPages(sql, [site.id]),
    sql`SELECT c.captured_at, count(DISTINCT c.page_id)::int AS pages FROM captures c JOIN pages p ON p.id=c.page_id
      WHERE p.site_id=${site.id} AND c.review_status='approved' GROUP BY c.captured_at ORDER BY c.captured_at DESC LIMIT 20`,
  ]);
  const shot = (u: string | null) => (u ? assetUrl(u) : null);
  return {
    ...toMcpStore(site), title: (site.title as string | null) ?? null,
    pages: (pages.get(site.id) ?? []).map((p) => ({ url: p.url, type: p.type, captured_at: p.capturedAt, blocks: p.blocks,
      desktop_thumbnail_url: shot(p.desktop), mobile_thumbnail_url: shot(p.mobile) })),
    captures: captures.map((c) => ({ captured_at: (c.captured_at as Date).toISOString(), pages: Number(c.pages) })),
    design: (site.design_profile as { summary?: string } | null)?.summary ?? null,
    ...(site.design_profile ? {} : { design_note: DESIGN_NOTE }), blimp_url: `${origin}/sites/${site.host}`,
  };
}

/** Live values for the taxonomy tool: what the library actually holds, with counts. */
export async function libraryFacts(): Promise<{
  pageTypes: { value: string; pages: number }[]; platforms: { value: string; stores: number }[];
  blocks: number; tagged: number;
}> {
  const sql = database();
  const [pageTypes, platforms, [counts]] = await Promise.all([
    sql`SELECT type AS value, count(*)::int AS n FROM pages WHERE live_capture_id IS NOT NULL GROUP BY type ORDER BY n DESC`,
    sql`SELECT platform AS value, count(*)::int AS n FROM sites WHERE platform IS NOT NULL AND ${STORE_SHOWN(sql)} GROUP BY platform ORDER BY n DESC`,
    limited(sql`SELECT count(*)::int AS blocks, count(b.block_type)::int AS tagged FROM pages p JOIN blocks b ON b.capture_id=p.live_capture_id`),
  ]);
  return {
    pageTypes: pageTypes.map((r) => ({ value: String(r.value), pages: Number(r.n) })),
    platforms: platforms.map((r) => ({ value: String(r.value), stores: Number(r.n) })),
    blocks: Number(counts.blocks), tagged: Number(counts.tagged),
  };
}

/** The closed filter lists with meanings, plus what the library holds: GET /api/taxonomy and blimp_list_taxonomy (brief sections 8 and 9.2). */
export async function libraryTaxonomy(): Promise<Taxonomy> {
  const facts = await libraryFacts();
  return {
    blockTypes: [
      ...Object.entries(GLOBAL_BLOCK_TYPES).map(([value, meaning]) => ({ value, group: "global" as const, meaning })),
      ...Object.entries(ECOMMERCE_BLOCK_TYPES).map(([value, meaning]) => ({ value, group: "ecommerce" as const, meaning })),
    ],
    pageRoles: Object.entries(PAGE_ROLES).map(([value, meaning]) => ({ value, meaning })),
    styleTags: [...STYLE_TAGS],
    industries: [...INDUSTRIES],
    pageTypes: facts.pageTypes,
    platforms: facts.platforms,
    viewports: ["desktop", "mobile"],
    tagging: { blocks: facts.blocks, tagged: facts.tagged, taggerVersion: PROMPT_VERSION },
  };
}

/**
 * How much closer a block counts for its store's tier and for being a staff pick, as a share of its
 * distance in meaning: the examples handed to an agent prefer the team's best, without a far block
 * beating a near one.
 */
const SIMILAR_LIFT = (sql: Sql) => sql`least(0.1, (CASE s.design_tier WHEN 4 THEN 0.06 WHEN 3 THEN 0.03 ELSE 0 END) + (CASE WHEN b.staff_pick THEN 0.06 ELSE 0 END))`;

export type BenchmarkExample = { host: string; brand: string; page_url: string; design_tier: 3 | 4 | null; design_strengths: string[]; blimp_url: string };

/**
 * A few stores to look at beside a benchmark: stores with that page live (in that industry, unless
 * 'all'), the team's best-rated first, then the most visited. With a strength, those the team said do
 * it well first.
 */
export async function benchmarkExamples(industry: string, pageType: string, origin: string, limit = 3): Promise<BenchmarkExample[]> {
  const sql = database();
  const strength = pageType === "product" ? "product-page" : pageType === "collection" ? "collection-page" : pageType === "cart" ? "cart" : null;
  const rows = await sql`SELECT s.host, s.brand, s.design_tier, s.design_strengths, p.url FROM sites s
    JOIN LATERAL (SELECT p.url FROM pages p WHERE p.site_id=s.id AND p.live_capture_id IS NOT NULL AND (${pageType}='all' OR p.type=${pageType}) ORDER BY p.url LIMIT 1) p ON true
    WHERE (${industry}='all' OR s.industry=${industry})
    ORDER BY ${TIER_ORDER(sql, "s")}, (${strength}::text IS NOT NULL AND coalesce(s.design_tier, 0) >= 3 AND ${strength} = ANY(s.design_strengths)) DESC, s.rank ASC NULLS LAST, s.host
    LIMIT ${limit}`;
  return rows.map((r) => ({ host: r.host as string, brand: (r.brand as string | null) ?? (r.host as string), page_url: r.url as string, ...designFields(r), blimp_url: `${origin}/sites/${r.host}` }));
}

export type Similar = { source: McpBlock; basis: "embedding" | "section"; items: McpBlock[] };

/**
 * Blocks like this one from other stores, one per store, at the live capture
 * and the same viewport. With an embedding, the nearest by meaning; without
 * one, the same kind of section (block type, else the theme's section name)
 * scored like the block viewer's "See similar" (lib/block-detail.ts): same
 * colour family, same page type, same platform, similar shape.
 *
 * Never a block reviewers hid from the wall (blocks.wall_hidden, migration
 * 0019): a blank capture, a sliver or a block judged of no value is not
 * recommended, the same as the wall and search leave it out. The source block
 * itself may be hidden: it was asked for by id.
 */
export async function similarBlocks(asked: string, limit: number, origin: string): Promise<Similar | null> {
  if (!UUID.test(asked)) return null;
  const sql = database();
  // A replaced block's id stands for the block now in its place (migration 0045).
  const id = await liveId(asked);
  const [me] = await sql`SELECT b.id, b.viewport, b.block_type, b.type_hint, b.background, b.width, b.height, p.type AS page_type,
      s.host, s.platform, b.embedding IS NOT NULL AS has_vector
    FROM ${blockJoins(sql)} WHERE b.id=${id}`;
  if (!me) return null;
  const [source] = await byIds(sql, [id], origin, false);

  if (me.has_vector) {
    const rows = await sql`SELECT id FROM (
        SELECT DISTINCT ON (s.host) b.id, (b.embedding <=> (SELECT embedding FROM blocks WHERE id=${id})) * (1 - ${SIMILAR_LIFT(sql)}) AS d
        FROM ${blockJoins(sql)}
        WHERE ${LIVE(sql)} AND NOT b.wall_hidden AND b.viewport=${me.viewport} AND s.host<>${me.host} AND b.embedding IS NOT NULL
        ORDER BY s.host, d) t
      ORDER BY d LIMIT ${limit}`;
    return { source, basis: "embedding", items: await byIds(sql, rows.map((r) => String(r.id)), origin, false) };
  }

  const section = String(me.block_type ?? me.type_hint).replace(/-part$/, "");
  const rows = await sql`SELECT b.id, s.host, s.platform, p.type AS page_type, b.background, b.width, b.height, s.design_tier, b.staff_pick
    FROM ${blockJoins(sql)}
    WHERE ${LIVE(sql)} AND NOT b.wall_hidden AND b.viewport=${me.viewport} AND s.host<>${me.host}
      AND regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', '')=${section}
    ORDER BY b.id LIMIT 500`;
  const bucket = bucketFor(String(me.background));
  const ratio = Number(me.height) / Number(me.width);
  const scored = rows.map((r) => ({
    id: String(r.id), host: String(r.host),
    score: (bucket && bucketFor(String(r.background)) === bucket ? 4 : 0) + (r.page_type === me.page_type ? 2 : 0)
      + (r.platform && r.platform === me.platform ? 1 : 0) + Math.max(0, 1 - Math.abs(Math.log2(Number(r.height) / Number(r.width) / ratio)))
      // The team's picks and best-rated stores come first among equals: worth about a matching page type.
      + (r.staff_pick ? 1.5 : 0) + (r.design_tier === 4 ? 1.5 : r.design_tier === 3 ? 0.75 : 0),
  })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const hosts = new Set<string>(), ids: string[] = [];
  for (const c of scored) {
    if (hosts.has(c.host)) continue;
    hosts.add(c.host);
    ids.push(c.id);
    if (ids.length >= limit) break;
  }
  return { source, basis: "section", items: await byIds(sql, ids, origin, false) };
}
