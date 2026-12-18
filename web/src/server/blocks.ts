import type { BlockDetail } from "@/contracts/api";
import type { Block } from "@/contracts/block";
import type { BlockStyle, OutlineNode } from "@/contracts/manifest";
import { BLOCKS_SRC } from "@/lib/data-source";
import { bucketFor } from "@/lib/colour";
import { database, limited, pgArray } from "@/server/db";
import { NAMED, rowName } from "@/server/page-named";
import { versioned } from "@/lib/image-version";
import { LAYOUT_NOTE_PREFIX, PEOPLE_BLOCK_TYPES, PEOPLE_HINT_PATTERN, peopleKind, shownDescription, shownHeadline, shownText } from "@/lib/people-data";

type Sql = ReturnType<typeof database>;

/**
 * The columns every Block comes from. Use it as `SELECT ${blockColumns(sql)} FROM ${blockJoins(sql)}`
 * so /api/blocks, boards, share links and the time machine return the same shape.
 */
export const blockColumns = (sql: Sql) => sql`b.id, s.host, p.type AS page_type, p.url AS page_url, p.title AS page_title, ${NAMED(sql)} AS page_named,
  b.viewport, b.type_hint, b.block_type, b.headline, b.background, b.width, b.height, b.image_key, b.thumbnail_key, b.image_slices,
  s.platform, s.theme_name, s.apps, b.buttons, b.images, b.videos, left(b.text, 400) AS text, b.clip, b.staff_pick, s.design_tier, c.id AS image_version`;

/**
 * Block `b` is a reviews, testimonials or customer gallery section (lib/people-data.ts peopleKind, in SQL): for
 * queries that send text or headlines without going through toBlock (the A/B tests readers).
 */
const peopleSql = (sql: Sql) => sql`(b.block_type = ANY(${pgArray([...PEOPLE_BLOCK_TYPES])}::text[])
  OR (b.block_type IS NULL AND replace(lower(b.type_hint), 'preview', ' ') ~ ${PEOPLE_HINT_PATTERN}))`;
/** b.text cut to `chars`, or '' for a people section that does not hold a layout note. */
export const shownTextSql = (sql: Sql, chars: number) =>
  sql`(CASE WHEN ${peopleSql(sql)} AND NOT starts_with(coalesce(b.text, ''), ${LAYOUT_NOTE_PREFIX}) THEN '' ELSE left(b.text, ${chars}) END)`;
/** b.headline, or null for a people section: SQL cannot tell a store's heading from a reviewer's title, so none goes. */
export const shownHeadlineSql = (sql: Sql) => sql`(CASE WHEN ${peopleSql(sql)} THEN NULL ELSE b.headline END)`;

/** blocks.clip (migration 0015) as the importer stores it; Block.clip is its contract shape. */
type StoredClip = { kind: string; action?: string; url: string; width: number; height: number; durationMs: number; rect?: { x: number; y: number; width: number; height: number } };
/**
 * A capture a staff member approved (migration 0026). Captures wait as 'pending' after an import, and a
 * rejected one or one sent for a retake is never shown. Approved is not enough to be shown: only the live
 * capture of a page is (LIVE, blockJoins); an older approved one is history a newer approval replaced.
 */
export const APPROVED = (sql: Sql) => sql`c.review_status='approved'`;
/**
 * The joins every public reader starts from. They reach each page's live capture only (pages.live_capture_id,
 * migrations 0026 and 0045): its newest approved capture, the one a newer approval replaced is not. So a block of
 * a capture still waiting in /review/incoming, a rejected one, or one replaced by a newer approved capture of the
 * same page (under the same address or another one, pages.match_key) cannot come back from the wall, search, a
 * board, a share link, a direct link or the MCP, whatever the rest of the query says. An old block id is followed
 * to the block now in its place with replacementFor. Staff screens that work on waiting captures use anyBlockJoins.
 * Nor can a block of a store under a removal request or on the block list (sites.blocked_at, migration 0047). Its
 * pages have no live capture already; the filter here keeps the store hidden even if a later change to the rule
 * (live_wanted) lost that.
 */
export const blockJoins = (sql: Sql) => sql`blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.live_capture_id=c.id JOIN sites s ON s.id=p.site_id AND s.blocked_at IS NULL`;
/**
 * Every approved capture, the replaced ones too. Only for records that are history on purpose and show no block
 * picture of a replaced capture: the pictures Blimp made of A/B test versions (server/ab-tests.ts). A blocked store
 * (migration 0047) is left out here too.
 */
export const approvedBlockJoins = (sql: Sql) => sql`blocks b JOIN captures c ON c.id=b.capture_id AND ${APPROVED(sql)} JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id AND s.blocked_at IS NULL`;
/** blockJoins without the approval gate: every capture, waiting and rejected ones too. For staff review code only, behind staffFor(). */
export const anyBlockJoins = (sql: Sql) => sql`blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id`;
/**
 * blockJoins behind the wall's shown set (`w`, migration 0018): filter and order on `w` with wallWhere, select blockColumns.
 * A blocked store is left out at once, before the set is rebuilt without it.
 */
export const wallJoins = (sql: Sql) => sql`wall_shown w JOIN blocks b ON b.id=w.id JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id AND s.blocked_at IS NULL`;

/** blocks.image_slices (migration 0005) as the importer stores it: the files of a screenshot taller than WebP allows, top to bottom. */
type StoredSlice = { index: number; src: string; top: number; width: number; height: number };

/**
 * A row as a Block, plus two fields contract v1 does not have yet: `thumb`
 * (the 600px thumbnail, see thumbOf in lib/blocks.ts) and, for a screenshot
 * stored in slices, `slices` (every file of it in order, see shotsOf there;
 * `src` is only the first).
 */
export function toBlock(r: Record<string, unknown>): Block & { thumb?: string; slices?: { src: string; w: number; h: number }[] } {
  // A block that moves by itself carries its recording; the block's image is the clip's poster.
  const clip = r.clip as StoredClip | null | undefined;
  const slices = Array.isArray(r.image_slices) ? (r.image_slices as StoredSlice[]).filter((s) => s?.src && s.width > 0 && s.height > 0) : [];
  const v = r.image_version;
  const named = rowName({ url: r.page_url, type: r.page_type, title: r.page_title, named: r.page_named });
  return {
    id: r.id as string, host: r.host as string, pageType: r.page_type as string, ...(named && { pageName: named.name }), pageUrl: r.page_url as string,
    pageTitle: (r.page_title as string | null) ?? null, viewport: r.viewport as Block["viewport"], typeHint: r.type_hint as string,
    // Reviews, testimonials and customer galleries: a layout note and the store's own heading only, never a person's words (lib/people-data.ts).
    headline: shownHeadline(r.block_type as string | null, r.type_hint as string, r.headline as string | null, r.host as string), bg: r.background as string, w: r.width as number, h: r.height as number,
    src: versioned((r.image_key as string | null) ?? "", v), platform: (r.platform as string | null) ?? null, theme: (r.theme_name as string | null) ?? null,
    apps: (r.apps as string[]) ?? [], buttons: r.buttons as number, images: r.images as number, videos: r.videos as number, text: shownText(r.block_type as string | null, r.type_hint as string, r.text as string | null),
    ...(r.block_type ? { blockType: r.block_type as string } : {}),
    ...(r.thumbnail_key ? { thumb: versioned(r.thumbnail_key as string, v) } : {}),
    // Praise only (migration 0028): a staff pick, and a store rated Exceptional. A lower tier is never sent.
    ...(r.staff_pick === true ? { staffPick: true as const } : {}),
    ...(r.design_tier === 4 ? { exceptionalStore: true as const } : {}),
    ...(slices.length > 1 ? { slices: [...slices].sort((x, y) => x.index - y.index).map((x) => ({ src: versioned(x.src, v), w: x.width, h: x.height })) } : {}),
    ...(clip?.url
      ? { clip: { kind: clip.kind, ...(clip.action ? { action: clip.action } : {}), src: versioned(clip.url, v), w: clip.width, h: clip.height, ms: clip.durationMs, ...(clip.rect ? { rect: { x: clip.rect.x, y: clip.rect.y, w: clip.rect.width, h: clip.rect.height } } : {}) } }
      : {}),
  };
}

export type TechFacet = "platform" | "theme" | "app";

/**
 * Every filter the wall offers, in the order facets are reported. `video`,
 * `color` and `ab` are not in contract v1 yet (see WallQuery in lib/block-source.ts):
 * they are accepted here so the wall works the same on the API as on the sample.
 */
export const FILTER_KEYS = ["page", "block", "vp", "platform", "theme", "app", "industry", "country", "host", "video", "color", "ab"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/**
 * The wall's blocks that A/B tests change, and what each is to them ("live" or "ended", lib/ab-tests.ts blockState),
 * as two lists of the same length: worked out from the A/B tests every few minutes (server/ab-tests.ts, withAbTests).
 */
export type AbWall = { ids: string[]; states: string[] };

/**
 * A BlocksQuery's filters. `bg` is `color` resolved to the background colours
 * in those buckets (see withColours); blockWhere needs it whenever `color` is set.
 * `abWall` is what the `ab` filter and its facet read (withAbTests); blockWhere
 * needs it whenever `ab` is set, and without it the facet is empty.
 */
export type BlockFilters = Partial<Record<FilterKey, string[]>> & { bg?: string[]; abWall?: AbWall };

/** BlocksQuery filters from a URL. Multi-value filters are comma-separated (see the contract); a block matches any of them. */
export function readFilters(url: URL): BlockFilters {
  const f: BlockFilters = {};
  for (const key of FILTER_KEYS) {
    const values = (url.searchParams.get(key) ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    if (values.length) f[key] = values;
  }
  return f;
}

/**
 * Where a filter reads its column: over blockJoins (aliases b, c, p, s), or
 * over `wall_shown w` (migration 0018), which carries the same values precomputed.
 */
type From = "joins" | "wall";

/**
 * What a block offers each filter, as a column. `app` is an array; every other one a single value. `ab` is the
 * state facetCounts joins in as `ab.state`; there is no column for it anywhere else (condition reads its id lists).
 */
function valueOf(sql: Sql, key: FilterKey, from: From = "joins") {
  if (from === "wall") {
    switch (key) {
      case "page": return sql`w.page_type`;
      case "block": return sql`w.block`;
      case "vp": return sql`w.viewport`;
      case "platform": return sql`w.platform`;
      case "theme": return sql`w.theme_name`;
      case "app": return sql`w.apps`;
      case "industry": return sql`w.industry`;
      case "country": return sql`w.country`;
      case "host": return sql`w.host`;
      case "video": return sql`(CASE WHEN w.videos>0 THEN 'yes' ELSE 'no' END)`;
      case "color": return sql`w.background`;
      case "ab": return sql`ab.state`;
    }
  }
  switch (key) {
    case "page": return sql`p.type`;
    case "block": return sql`coalesce(b.block_type,b.type_hint)`;
    case "vp": return sql`b.viewport`;
    case "platform": return sql`s.platform`;
    case "theme": return sql`s.theme_name`;
    case "app": return sql`s.apps`;
    case "industry": return sql`s.industry`;
    case "country": return sql`s.country`;
    case "host": return sql`s.host`;
    case "video": return sql`(CASE WHEN b.videos>0 THEN 'yes' ELSE 'no' END)`;
    case "color": return sql`b.background`;
    case "ab": return sql`NULL::text`;
  }
}

/**
 * One filter as a condition, or null when it is not set. Never NULL in SQL: a
 * store with no country fails a country filter rather than vanishing from the
 * near-miss counts.
 */
function condition(sql: Sql, f: BlockFilters, key: FilterKey, from: From = "joins") {
  if (!f[key]) return null;
  if (key === "ab") {
    if (!f.abWall) throw new Error("ab filter used before withAbTests");
    // The ids in the states asked for: a set the database hashes once, not a list read again for every row.
    const wanted = new Set(f.ab);
    const ids = f.abWall.ids.filter((_, i) => wanted.has(f.abWall!.states[i]));
    return sql`${from === "wall" ? sql`w.id` : sql`b.id`} IN (SELECT unnest(${pgArray(ids)}::uuid[]))`;
  }
  if (key === "app") return sql`coalesce(${valueOf(sql, "app", from)} && ${pgArray(f.app!)}::text[], false)`;
  if (key === "color") {
    if (!f.bg) throw new Error("color filter used before withColours");
    return sql`coalesce(${valueOf(sql, "color", from)}=ANY(${pgArray(f.bg)}::text[]), false)`;
  }
  return sql`coalesce(${valueOf(sql, key, from)}=ANY(${pgArray(f[key]!)}::text[]), false)`;
}

/**
 * The capture of a page users see: its newest approved one (migration 0026). The rule itself lives
 * in the database (refresh_live_capture keeps pages.live_capture_id); a reader only ever compares
 * with that column, over aliases `c` and `p`. A page with nothing approved has no live capture.
 */
export const LIVE = (sql: Sql) => sql`c.id=p.live_capture_id`;

/**
 * One block per section of a store: a store's product grid is captured as a
 * block per product card, its header once per page, so without this one
 * store fills the wall with the same section. Blocks are the same section
 * when they come from the same store and viewport with the same type, a
 * "-part" slice counting as its section ("product-grid-part" is a
 * "product-grid"). The copy kept is from the page a visitor meets first
 * (home, then collection, then product), a whole section before a slice,
 * then the first on its page. Desktop and phone each keep their own, so the
 * pair still opens together. Same rule as sectionKey in lib/blocks.ts.
 *
 * The database works this set out once, not on every request: it is the
 * materialized view wall_shown (migration 0018; from live captures since 0026), rebuilt after imports,
 * approvals and tagging (platform/src/wall.ts, server/wall.ts). Worked out per request it
 * took the production database 7 to 26 s on 23 Nov 2026.
 */
const SHOWN = (sql: Sql) => sql`b.id IN (SELECT id FROM wall_shown w WHERE ${NO_CARTS(sql)})`;

/**
 * Block types that are a cart, whatever page they were captured on. Kept off
 * the wall with every cart page's blocks (NO_CARTS); lib/blocks.ts isCartBlock
 * is the same rule for the sample.
 */
export const CART_BLOCK_TYPES = ["cart-page", "cart-drawer", "empty-cart"];

/**
 * Carts are off the wall for now (9 Dec 2026): the crawler never adds products
 * to other stores' carts, so every cart is empty, and we do not show filled
 * ones. Over `wall_shown w`. Site pages and flows read their pages elsewhere
 * (/api/sites), so a store's cart step is not affected.
 */
export const NO_CARTS = (sql: Sql) =>
  sql`w.page_type IS DISTINCT FROM 'cart' AND coalesce(w.block, '') <> ALL(${pgArray(CART_BLOCK_TYPES)}::text[])`;

/**
 * The WHERE clause for a BlocksQuery over blockJoins: one block per section of
 * a store, from the live capture of each page (SHOWN), then every filter given.
 */
export function blockWhere(sql: Sql, f: BlockFilters) {
  return FILTER_KEYS.map((key) => condition(sql, f, key))
    .reduce((where, next) => (next ? sql`${where} AND ${next}` : where), SHOWN(sql));
}

/**
 * The same filters over `wall_shown w`, which is already the shown set: for
 * counts and orders that need no other table. For rows, wallJoins adds blocks
 * and the rest, which the database then reads only for the rows a page returns.
 */
export function wallWhere(sql: Sql, f: BlockFilters) {
  return FILTER_KEYS.map((key) => condition(sql, f, key, "wall"))
    .reduce((where, next) => (next ? sql`${where} AND ${next}` : where), NO_CARTS(sql));
}

// The colour filter buckets Block.bg in lib/colour.ts. Postgres cannot run
// that, but the library has few distinct backgrounds, so the server buckets
// each one once and filters on the list. Refreshed every few minutes so new
// captures' colours join without a restart.
//
// Read from wall_shown, not blocks: every colour filter and facet is over the
// shown set (SHOWN, wallWhere, facetCounts), so a background only blocks off
// the wall have can match nothing. On production (23 Nov 2026) the blocks
// version took 3 s warm and 19 s cold, paid every five minutes by whichever
// request came first; wall_shown takes 0.1 s warm and 0.9 s cold.
let palette: { at: number; bucket: Map<string, string> } | null = null;

async function colourBuckets(sql: Sql): Promise<Map<string, string>> {
  if (palette && Date.now() - palette.at < 5 * 60_000) return palette.bucket;
  const rows = await sql`SELECT DISTINCT background FROM wall_shown WHERE background IS NOT NULL`;
  const bucket = new Map<string, string>();
  for (const { background } of rows) {
    const key = bucketFor(background as string);
    if (key) bucket.set(background as string, key);
  }
  palette = { at: Date.now(), bucket };
  return bucket;
}

/** `f` with its colour buckets resolved to backgrounds, ready for blockWhere. */
export async function withColours(sql: Sql, f: BlockFilters): Promise<BlockFilters> {
  if (!f.color) return f;
  const wanted = new Set(f.color);
  const bg = [...(await colourBuckets(sql))].filter(([, key]) => wanted.has(key)).map(([background]) => background);
  return { ...f, bg };
}

export type Facet = { value: string; count: number };
export type FacetCounts = { facets: Record<string, Facet[]>; nearMiss: Record<string, number>; total: number };

/**
 * Facet counts for every filter, plus near misses, in one pass over the
 * matching set, the same rule lib/block-source.ts applies in the browser: a
 * block counts toward filter D's facets when it clears every filter but D, and
 * it is a near miss for D when D is set and is the only filter it fails.
 * `ids` narrows the set (search passes its candidates). `f` must have been
 * through withColours, and through withAbTests for the A/B test facet, which
 * is counted only when that filter is set.
 */
export async function facetCounts(sql: Sql, f: BlockFilters, ids?: string[]): Promise<FacetCounts> {
  const ab = f.abWall ?? { ids: [], states: [] };
  const ok = (key: FilterKey) => sql(`ok_${key}`);
  const others = (key: FilterKey | null) =>
    FILTER_KEYS.filter((k) => k !== key).reduce((all, k) => sql`${all} AND ${ok(k)}`, sql`true`);
  // Over wall_shown alone (migration 0018): it carries every filter's column, so no joins.
  const columns = FILTER_KEYS.map((key) => sql`${valueOf(sql, key, "wall")} AS ${sql(key)}, ${condition(sql, f, key, "wall") ?? sql`true`} AS ${ok(key)}`)
    .reduce((all, next) => sql`${all}, ${next}`);
  const facet = (key: FilterKey) =>
    key === "app"
      ? sql`SELECT 'app' AS key, a AS value, count(*)::int AS count FROM r CROSS JOIN unnest(r.app) a WHERE ${others(key)} GROUP BY a`
      : sql`SELECT ${key}::text AS key, ${sql(key)}::text AS value, count(*)::int AS count FROM r WHERE ${others(key)} AND ${sql(key)} IS NOT NULL GROUP BY 2`;
  const near = FILTER_KEYS.filter((key) => f[key]).map(
    (key) => sql`SELECT '#near' AS key, ${key}::text AS value, count(*)::int AS count FROM r WHERE ${others(key)} AND NOT ${ok(key)}`,
  );
  const parts = [sql`SELECT '#total' AS key, NULL::text AS value, count(*)::int AS count FROM r WHERE ${others(null)}`, ...FILTER_KEYS.map(facet), ...near];
  // The A/B test state of each block joined in (valueOf "ab"): a hash join, however many blocks tests change.
  const rows = await limited(sql`WITH r AS MATERIALIZED (
      SELECT ${columns} FROM wall_shown w
      LEFT JOIN unnest(${pgArray(ab.ids)}::uuid[], ${pgArray(ab.states)}::text[]) AS ab(id, state) ON ab.id = w.id
      WHERE ${NO_CARTS(sql)} ${ids ? sql`AND w.id=ANY(${pgArray(ids)}::uuid[])` : sql``}
    ) ${parts.reduce((all, next) => sql`${all} UNION ALL ${next}`)}`);

  const tallies = new Map<string, Map<string, number>>();
  const nearMiss: Record<string, number> = {};
  let total = 0;
  const buckets = rows.some((r) => r.key === "color") ? await colourBuckets(sql) : null;
  for (const { key, value, count } of rows) {
    if (key === "#total") total = count;
    else if (key === "#near") { if (count > 0) nearMiss[value] = count; }
    else {
      // Colour comes back per background; the filter is per bucket.
      const shown = key === "color" ? buckets!.get(value) : value;
      if (!shown) continue;
      const tally = tallies.get(key) ?? new Map<string, number>();
      tally.set(shown, (tally.get(shown) ?? 0) + count);
      tallies.set(key, tally);
    }
  }
  const facets: Record<string, Facet[]> = {};
  for (const key of FILTER_KEYS) {
    facets[key] = [...(tallies.get(key) ?? [])]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }
  return { facets, nearMiss, total };
}

export const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const hasDatabase = () => Boolean(process.env.DATABASE_URL);

/**
 * Find one block by id from a trusted source: the database when it is
 * configured, otherwise the sample JSON the app itself serves. Never trust a
 * block object sent by the browser: its `src` would decide what the server fetches.
 */
/**
 * One block for GET /api/blocks/[id]: the Block plus tagger output, style and
 * outline (BlockDetail). Without a database the sample has none of those, so
 * they are null. Measurements only: the element's tag, id and classes are
 * never selected. A block of a capture that is not live (waiting in
 * /review/incoming, rejected, or replaced by a newer approved capture) is not
 * found, unless `any` is set: only for staff. replacementFor says where a
 * replaced one went.
 */
export async function findBlockDetail(id: string, origin: string, o: { any?: boolean } = {}): Promise<BlockDetail | null> {
  const empty = { capturedAt: null, blockType: null, pageRole: null, styleTags: [], patterns: [], description: null, taggerVersion: null, style: null, outline: null };
  if (!hasDatabase()) {
    const block = await findBlock(id, origin);
    return block ? { ...block, ...empty } : null;
  }
  if (!UUID.test(id)) return null;
  const sql = database();
  const [row] = await sql`SELECT ${blockColumns(sql)}, c.captured_at, b.ai_response->>'page_role' AS page_role,
    b.tags AS style_tags, b.ai_response->'patterns' AS patterns, b.ai_description, b.ai_response->>'prompt_version' AS tagger_version,
    b.style, b.outline
    FROM ${o.any ? anyBlockJoins(sql) : blockJoins(sql)} WHERE b.id=${id}`;
  if (!row) return null;
  const tagged = row.block_type != null;
  return {
    ...toBlock(row),
    capturedAt: row.captured_at ? (row.captured_at as Date).toISOString() : null,
    blockType: (row.block_type as string | null) ?? null,
    pageRole: tagged ? ((row.page_role as string | null) ?? null) : null,
    styleTags: (row.style_tags as string[] | null) ?? [],
    patterns: Array.isArray(row.patterns) ? (row.patterns as string[]) : [],
    description: shownDescription(row.block_type as string | null, row.type_hint as string, row.ai_description as string | null),
    taggerVersion: tagged ? ((row.tagger_version as string | null) ?? null) : null,
    style: (row.style as BlockStyle | null) ?? null,
    outline: peopleKind(row.block_type as string | null, row.type_hint as string) ? wordlessOutline(row.outline as OutlineNode[] | null) : ((row.outline as OutlineNode[] | null) ?? null),
  };
}

/**
 * What an id that blockJoins does not reach stands for now (migration 0045, live_block_for):
 *   { id }     a newer approved capture of its page replaced its capture: the block in the same place of the live
 *              capture (same viewport and section, nearest position), under its own id;
 *   "gone"     it was shown once (its capture was approved) and the live capture has no such section;
 *   null       no such block, or one of a capture that is not approved (waiting, rejected, taken down): not found, as before.
 * null too for a block whose own capture is live. Never returns the id it was given.
 */
export async function replacementFor(id: string): Promise<{ id: string } | "gone" | null> {
  if (!hasDatabase() || !UUID.test(id)) return null;
  const sql = database();
  const [row] = await sql`SELECT live_block_for(b.id) AS live, c.review_status FROM blocks b JOIN captures c ON c.id=b.capture_id WHERE b.id=${id}`;
  if (!row) return null;
  // A capture nobody approved was never shown: its blocks stay unknown, as they were (a takedown's too: its page shows an older capture).
  if (row.review_status !== "approved") return null;
  const live = (row.live as string | null) ?? null;
  // Its own capture is live: nothing replaced it.
  if (live === id) return null;
  return live ? { id: live } : "gone";
}

/** An outline without its words, for a people section: its headings and buttons are reviewers' titles and names. */
export function wordlessOutline(nodes: OutlineNode[] | null | undefined): OutlineNode[] | null {
  if (!nodes) return null;
  return nodes.map((n) => {
    const rest = { ...n } as OutlineNode & { text?: string };
    delete rest.text;
    return { ...rest, ...(n.children ? { children: wordlessOutline(n.children) ?? undefined } : {}) } as OutlineNode;
  });
}

export async function findBlock(id: string, origin: string): Promise<Block | null> {
  if (hasDatabase()) {
    if (!UUID.test(id)) return null;
    const sql = database();
    const [row] = await sql`SELECT ${blockColumns(sql)} FROM ${blockJoins(sql)} WHERE b.id=${id}`;
    if (row) return toBlock(row);
    // A block a newer capture of its page replaced: the one now in its place (migration 0045).
    const now = await replacementFor(id);
    if (!now || now === "gone") return null;
    const [moved] = await sql`SELECT ${blockColumns(sql)} FROM ${blockJoins(sql)} WHERE b.id=${now.id}`;
    return moved ? toBlock(moved) : null;
  }
  const res = await fetch(new URL(BLOCKS_SRC, origin), { cache: "force-cache" });
  if (!res.ok) return null;
  const set = (await res.json()) as { blocks?: Block[]; items?: Block[] };
  return (set.blocks ?? set.items ?? []).find((b) => b.id === id) ?? null;
}
