// The A/B tests of a block's store, for GET /api/blocks/[id]/tests; of one store, for its page's tab
// (GET /api/sites/[host]/tests); and of the whole library, for the "A/B tests" page (GET /api/tests).
// Reads the tests only through the view ab_tests_shown, and the pictures of their versions only through
// ab_version_shots_shown (platform migration 0033), which apply the display rules; lib/ab-tests.ts
// matches them to blocks and cuts down what each may show. What the store kept once a test ended comes
// from our first approved capture of its pages after the end (afterBlocks, lib/ab-tests.ts outcomeOf).
import { anyBlockJoins, APPROVED, approvedBlockJoins, blockJoins, hasDatabase, LIVE, shownHeadlineSql, shownTextSql, UUID, type BlockFilters } from "@/server/blocks";
import { database, limited, pgArray } from "@/server/db";
import { STORE_SHOWN } from "@/server/sites";
import {
  blockState, changesBlock, libraryList, libraryRow, libraryTestShown, shownTest, storeBlock, testsForBlock, testsForSite, versionShot,
  ENDED_LISTED_DAYS, LIBRARY_PAGE, MAX_LIBRARY_TESTS, MAX_SITE_TESTS, OUTCOME_WITHIN_DAYS,
  type AbBlockState, type BlockFacts, type LibraryQuery, type LibraryRow, type ShownTest, type StoreBlock, type VersionShot,
} from "@/lib/ab-tests";
import type { BlockTests, LibraryTests, LibraryTestShown, SiteTests } from "@/contracts/api";

/**
 * The tests seen from one block, or null when there is no such block. `any` takes a block of a capture
 * still waiting for approval too: staff only (the caller checks).
 */
export async function findBlockTests(id: string, opts: { any?: boolean } = {}): Promise<Omit<BlockTests, "blockId"> & { tests: NonNullable<BlockTests["tests"]> } | null> {
  if (!hasDatabase()) return { badge: null, count: 0, tests: [] }; // sample mode: no tests are recorded
  if (!UUID.test(id)) return null;
  const sql = database();
  const [block] = await sql`SELECT b.capture_id, b.viewport, b.type_hint, b.block_index, b.top, c.page_id, c.captured_at, s.id AS site_id, s.host, p.url, p.type, ${shownHeadlineSql(sql)} AS headline, ${shownTextSql(sql, 100_000)} AS text
    FROM ${opts.any ? anyBlockJoins(sql) : blockJoins(sql)} WHERE b.id=${id}`;
  if (!block) return null;
  const host = String(block.host).trim().toLowerCase().replace(/^www\./, "");
  // Pictures of test versions made on this page at this width, each test's from one capture: the block's own when it
  // pictured the test, else the newest approved capture of the page that did. They stay for good: what Blimp pictured
  // while a test was live is still shown once the page is captured again, and once the test is over.
  const shots = (await sql`SELECT block_id, block_index, block_headline, capture_id, captured_at, test_id, variation_id, captured, image_key, thumbnail_key, image_width, image_height
    FROM (SELECT x.block_id, b2.block_index, b2.headline AS block_headline, b2.capture_id, c2.captured_at, x.test_id, x.variation_id, x.captured,
        x.image_key, x.thumbnail_key, x.image_width, x.image_height,
        rank() OVER (PARTITION BY x.test_id ORDER BY (c2.id = ${block.capture_id}) DESC, c2.captured_at DESC, c2.id) AS pick
      FROM ab_version_shots_shown x JOIN blocks b2 ON b2.id = x.block_id JOIN captures c2 ON c2.id = b2.capture_id
      WHERE c2.page_id = ${block.page_id} AND b2.viewport = ${block.viewport} AND (c2.id = ${block.capture_id} OR c2.review_status = 'approved')) v
    WHERE pick = 1 LIMIT 200`).map((r) => versionShot(r)).filter((s): s is VersionShot => s !== null);
  // In each other capture those pictures come from, the block that stands for this one, as the time machine finds it
  // (app/api/blocks/[id]/history): the same type first, then the nearest index, then the nearest position.
  const others = [...new Set(shots.flatMap((s) => (s.captureId && s.captureId !== String(block.capture_id) ? [s.captureId] : [])))];
  const counterparts = new Map<string, string>();
  if (others.length) {
    for (const r of await sql`SELECT DISTINCT ON (b.capture_id) b.capture_id, b.id FROM blocks b
        WHERE b.capture_id = ANY(${pgArray(others)}::uuid[]) AND b.viewport = ${block.viewport}
        ORDER BY b.capture_id, (b.type_hint <> ${block.type_hint}), abs(b.block_index - ${block.block_index}), abs(b.top - ${block.top})`) {
      counterparts.set(String(r.capture_id), String(r.id));
    }
  }
  // Live tests, ended ones for ENDED_LISTED_DAYS, and an ended one pictured on this page for good, those first.
  const pictured = [...new Set(shots.map((s) => s.testId))];
  // With nothing pictured there is no "pictured first": Postgres refuses a bare `false` in ORDER BY (a 500 on 8 Dec 2026).
  const isPictured = () => sql`id = ANY(${pgArray(pictured)}::uuid[])`;
  const rows = await sql`SELECT id, tool, type, status, pages, audience, first_live_at, last_seen_at, ended_at, variations FROM ab_tests_shown
    WHERE host=${host} AND (status='live' OR ended_at > now() - make_interval(days => ${ENDED_LISTED_DAYS})${pictured.length ? sql` OR ${isPictured()}` : sql``})
    ORDER BY ${pictured.length ? sql`(${isPictured()}) DESC,` : sql``} last_seen_at DESC LIMIT 50`;
  const tests = rows.map((r) => shownTest(r)).filter((t): t is ShownTest => t !== null);
  // What each ended test left on the store's pages, to say what the store kept and whether this block came out of it.
  const after = await afterBlocks(sql, tests.filter((t) => t.status === "ended").map((t) => ({ testId: t.id, siteId: String(block.site_id) })));
  const capturedAt = block.captured_at instanceof Date ? block.captured_at.toISOString() : String(block.captured_at);
  return testsForBlock(tests, {
    pageUrl: String(block.url), pageType: String(block.type), headline: block.headline ?? null, text: block.text ?? null, blockId: id, shots, capturedAt,
    captureId: String(block.capture_id), counterparts,
  }, new Date(), after);
}

/**
 * The store's tests over time, for the store page's "A/B tests" tab, or null when there is no such store (or none
 * users may see). Every shown test, live and ended; the pictures of each from approved captures only; and, for a
 * test with no picture, the store's live blocks, to find the block whose text it changes.
 */
export async function findSiteTests(host: string): Promise<SiteTests & { tests: NonNullable<SiteTests["tests"]> } | null> {
  const wanted = host.trim().toLowerCase().replace(/^www\./, "");
  if (!hasDatabase()) return { host: wanted, count: 0, live: 0, tests: [], summary: null }; // sample mode: no tests are recorded
  const sql = database();
  const [site] = await sql`SELECT id, host FROM sites WHERE host=${host.trim().toLowerCase()} AND ${STORE_SHOWN(sql)} LIMIT 1`;
  if (!site) return null;
  const key = String(site.host).toLowerCase().replace(/^www\./, "");
  const rows = await sql`SELECT id, tool, type, status, pages, audience, first_live_at, last_seen_at, ended_at, variations FROM ab_tests_shown
    WHERE host=${key} ORDER BY (status='live') DESC, last_seen_at DESC LIMIT ${MAX_SITE_TESTS}`;
  const tests = rows.map((r) => shownTest(r)).filter((t): t is ShownTest => t !== null);
  if (!tests.length) return testsForSite(key, [], [], [], new Date());
  // The pictures, newest capture first, from every approved capture of this store: a picture Blimp made of a test version is kept
  // for good, after a newer capture replaced its block's (approvedBlockJoins, server/blocks.ts).
  const shots = (await sql`SELECT x.block_id, b.block_index, ${shownHeadlineSql(sql)} AS block_headline, b.viewport, c.id AS capture_id, c.captured_at, p.url AS page_url, p.type AS page_type,
      x.test_id, x.variation_id, x.captured, x.image_key, x.thumbnail_key, x.image_width, x.image_height
    FROM ${approvedBlockJoins(sql)} JOIN ab_version_shots_shown x ON x.block_id=b.id
    WHERE s.id=${site.id} ORDER BY c.captured_at DESC LIMIT 400`).map((r) => versionShot(r)).filter((s): s is VersionShot => s !== null);
  // A test whose versions were not pictured: the live blocks whose text may be the one it changes, desktop first, in page order.
  const pictured = new Set(shots.map((s) => s.testId));
  const blocks = tests.some((t) => !pictured.has(t.id))
    ? (await sql`SELECT b.id, b.block_index, b.viewport, ${shownHeadlineSql(sql)} AS headline, ${shownTextSql(sql, 600)} AS text, c.captured_at, p.url AS page_url, p.type AS page_type
        FROM ${blockJoins(sql)} WHERE s.id=${site.id} AND ${LIVE(sql)}
        ORDER BY (b.viewport='desktop') DESC, (p.type='home') DESC, p.url, b.block_index LIMIT 800`).map((r) => storeBlock(r)).filter((b): b is StoreBlock => b !== null)
    : [];
  const after = await afterBlocks(sql, tests.filter((t) => t.status === "ended").map((t) => ({ testId: t.id, siteId: String(site.id) })));
  return testsForSite(key, tests, shots, blocks, new Date(), after);
}

/** The live blocks the library page reads of each store whose test has no picture, as the store page reads 800. */
const BLOCKS_PER_STORE = 400;

const push = <T>(by: Map<string, T[]>, key: string, value: T) => {
  const list = by.get(key);
  if (list) list.push(value);
  else by.set(key, [value]);
};

/** The most blocks read for what ended tests kept, in one request. */
const MAX_AFTER_BLOCKS = 6000;

/**
 * For each ended test, the blocks of our first approved capture of each page of its store made after it ended, within
 * OUTCOME_WITHIN_DAYS; desktop first, the home page first, in page order: what the store kept (lib/ab-tests.ts, outcomeOf).
 * `siteId` is the store's row whose pages are read.
 */
async function afterBlocks(sql: ReturnType<typeof database>, ended: { testId: string; siteId: string }[]): Promise<Map<string, StoreBlock[]>> {
  const by = new Map<string, StoreBlock[]>();
  if (!ended.length) return by;
  const rows = await sql`SELECT f.test_id, b.id, b.block_index, b.viewport, ${shownHeadlineSql(sql)} AS headline, ${shownTextSql(sql, 2000)} AS text, c.captured_at, p.url AS page_url, p.type AS page_type
    FROM (
      SELECT DISTINCT ON (w.test_id, c.page_id) w.test_id, c.id AS capture_id
      FROM unnest(${pgArray(ended.map((e) => e.testId))}::uuid[], ${pgArray(ended.map((e) => e.siteId))}::uuid[]) AS w(test_id, site_id)
      JOIN ab_tests_shown t ON t.id = w.test_id AND t.status = 'ended'
      JOIN pages p ON p.site_id = w.site_id
      JOIN captures c ON c.page_id = p.id AND ${APPROVED(sql)}
        AND c.captured_at > t.ended_at AND c.captured_at <= t.ended_at + make_interval(days => ${OUTCOME_WITHIN_DAYS})
      ORDER BY w.test_id, c.page_id, c.captured_at
    ) f
    JOIN blocks b ON b.capture_id = f.capture_id JOIN captures c ON c.id = f.capture_id JOIN pages p ON p.id = c.page_id
    ORDER BY f.test_id, (b.viewport='desktop') DESC, (p.type='home') DESC, p.url, b.block_index LIMIT ${MAX_AFTER_BLOCKS}`;
  for (const r of rows) {
    const block = storeBlock(r);
    if (block) push(by, String(r.test_id), block);
  }
  return by;
}

/**
 * The library's tests for the "A/B tests" page: every shown test of a store users may see, live or ended in the last
 * ENDED_LISTED_DAYS, filtered and counted (lib/ab-tests.ts, libraryList), and one page of them with their pictures
 * and blocks, as the store page's tab has them. `withTests` false (a plan without A/B tests) stops at the numbers.
 * The tests and the blocks they change come from the index (abIndex), a few minutes old at most.
 */
export async function findLibraryTests(q: LibraryQuery, opts: { withTests: boolean; limit?: number }): Promise<LibraryTests & { tests: NonNullable<LibraryTests["tests"]> }> {
  if (!hasDatabase()) {
    return { status: q.status, totals: { live: 0, ended: 0 }, count: 0, facets: { industry: [], platform: [], page: [], block: [], type: [] }, offset: q.offset, next: null, tests: [] };
  }
  const sql = database();
  // The tests as they are now, so a take-down is gone at once; only the types of their blocks come from the index,
  // and without it the block filter matches nothing, as for a test whose block we never captured.
  const [rows, index] = await Promise.all([libraryRows(sql), abIndex(sql).catch(() => null)]);
  const list = libraryList(rows, q, index?.blockTypes);
  const page = list.matched.slice(q.offset, q.offset + (opts.limit ?? LIBRARY_PAGE));
  const base = { status: q.status, totals: list.totals, count: list.count, facets: list.facets, offset: q.offset, next: q.offset + page.length < list.count ? q.offset + page.length : null };
  if (!opts.withTests || !page.length) return { ...base, tests: [] };
  return { ...base, tests: await showRows(sql, page, new Date()) };
}

type Sql = ReturnType<typeof database>;

/**
 * Every shown test of a store users may see, live or ended in the last ENDED_LISTED_DAYS, with its store: the store's
 * row whose host, less www., is the test's (that host itself first when there are two). Live tests first, should there
 * ever be more than MAX_LIBRARY_TESTS. `hosts` (less www.) keeps those stores' tests only: the stores an account follows.
 */
export async function libraryRows(sql: Sql, hosts?: string[]): Promise<LibraryRow[]> {
  if (hosts && !hosts.length) return [];
  return (await limited(sql`SELECT * FROM (
      SELECT DISTINCT ON (t.id) t.id, t.tool, t.type, t.status, t.pages, t.audience, t.first_live_at, t.last_seen_at, t.ended_at, t.variations,
        s.id AS site_id, s.host AS site_host, s.brand, s.industry, s.platform
      FROM ab_tests_shown t
      JOIN sites s ON (CASE WHEN lower(s.host) LIKE 'www.%' THEN substr(lower(s.host), 5) ELSE lower(s.host) END) = t.host AND ${STORE_SHOWN(sql, "s")}
      WHERE (t.status='live' OR t.ended_at > now() - make_interval(days => ${ENDED_LISTED_DAYS}))
        ${hosts ? sql`AND t.host = ANY(${pgArray(hosts)}::text[])` : sql``}
      ORDER BY t.id, (lower(s.host) = t.host) DESC
    ) x ORDER BY (x.status='live') DESC, x.last_seen_at DESC LIMIT ${MAX_LIBRARY_TESTS}`)).map((r) => libraryRow(r)).filter((r): r is LibraryRow => r !== null);
}

/** Library rows as the page shows them, with their stores' pictures and blocks and what the ended ones kept. */
export async function showRows(sql: Sql, page: LibraryRow[], now: Date): Promise<LibraryTestShown[]> {
  if (!page.length) return [];
  // The pictures of these tests' versions, newest capture first, from approved captures, replaced ones too (kept for good, as above).
  const shots = new Map<string, VersionShot[]>();
  for (const r of await limited(sql`SELECT s.id AS site_id, x.block_id, b.block_index, ${shownHeadlineSql(sql)} AS block_headline, b.viewport, c.id AS capture_id, c.captured_at,
      p.url AS page_url, p.type AS page_type, x.test_id, x.variation_id, x.captured, x.image_key, x.thumbnail_key, x.image_width, x.image_height
    FROM ${approvedBlockJoins(sql)} JOIN ab_version_shots_shown x ON x.block_id=b.id
    WHERE x.test_id = ANY(${pgArray(page.map((r) => r.test.id))}::uuid[]) ORDER BY c.captured_at DESC LIMIT 2000`)) {
    const shot = versionShot(r);
    if (shot) push(shots, String(r.site_id), shot);
  }
  // A test whose versions were not pictured: its store's live blocks, to find the one whose text it changes.
  const pictured = new Set([...shots.values()].flat().map((s) => s.testId));
  const unpictured = [...new Set(page.filter((r) => !pictured.has(r.test.id)).map((r) => r.store.siteId))];
  const blocks = new Map<string, StoreBlock[]>();
  if (unpictured.length) {
    for (const r of await limited(sql`SELECT * FROM (
        SELECT s.id AS site_id, b.id, b.block_index, b.viewport, ${shownHeadlineSql(sql)} AS headline, ${shownTextSql(sql, 600)} AS text, c.captured_at, p.url AS page_url, p.type AS page_type,
          row_number() OVER (PARTITION BY s.id ORDER BY (b.viewport='desktop') DESC, (p.type='home') DESC, p.url, b.block_index) AS n
        FROM ${blockJoins(sql)} WHERE s.id = ANY(${pgArray(unpictured)}::uuid[]) AND ${LIVE(sql)}
      ) x WHERE x.n <= ${BLOCKS_PER_STORE} ORDER BY x.site_id, x.n`)) {
      const block = storeBlock(r);
      if (block) push(blocks, String(r.site_id), block);
    }
  }
  const after = await afterBlocks(sql, page.filter((r) => r.test.status === "ended").map((r) => ({ testId: r.test.id, siteId: r.store.siteId })));
  return page.map((r) => libraryTestShown(r, shots.get(r.store.siteId) ?? [], blocks.get(r.store.siteId) ?? [], now, after.get(r.test.id)));
}

// ---- The library's tests and the wall's blocks they change, worked out every few minutes ----

/** How long one index answers: a pass is imported once a day, so minutes old is new enough. Seconds in development, to try things out. */
const INDEX_MS = process.env.NODE_ENV === "production" ? 5 * 60_000 : 10_000;

/**
 * What the tests the library's page lists (libraryRows: live, or ended in the last ENDED_LISTED_DAYS) change on the wall
 * (wall_shown: one block per section of a store, from each page's live capture). `blockTypes`, by test: the type of the
 * first wall block it changes, desktop first, the home page first, in page order: the page's block filter and what it
 * says is tested most. `wall`, by wall block: what its store's tests are to it (lib/ab-tests.ts, blockState), for the
 * wall's A/B test filter.
 */
export type AbIndex = { blockTypes: Map<string, string>; wall: Map<string, AbBlockState> };

declare global {
  // On globalThis, like the migration check: one index per server, however often Next.js loads this module.
  var sectionaryAbIndex: { at: number; done: AbIndex | null; running: Promise<AbIndex> | null } | undefined;
}

/** The index, worked out again once INDEX_MS old. The old one answers meanwhile: only a server's first ask waits for it. */
export function abIndex(sql: Sql): Promise<AbIndex> {
  const cache = (globalThis.sectionaryAbIndex ??= { at: 0, done: null, running: null });
  if (cache.done && Date.now() - cache.at < INDEX_MS) return Promise.resolve(cache.done);
  if (!cache.running) {
    const started = Date.now();
    const running = buildAbIndex(sql).then(
      (index) => {
        cache.done = index;
        cache.at = started;
        cache.running = null;
        return index;
      },
      (error: unknown) => {
        cache.running = null;
        throw error;
      },
    );
    // Answered by an old index, a failure is only logged; with none, whoever waits for it sees it.
    running.catch((error) => console.error("[ab-tests] the A/B test index could not be worked out", error));
    cache.running = running;
  }
  return cache.done ? Promise.resolve(cache.done) : cache.running!;
}

/** A store's key: its host less www., as ab_tests_shown has it. */
const storeKey = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");

async function buildAbIndex(sql: Sql): Promise<AbIndex> {
  const rows = await libraryRows(sql);
  const tests = new Map<string, ShownTest[]>();
  for (const r of rows) push(tests, storeKey(r.store.host), r.test);
  const blockTypes = new Map<string, string>();
  const wall = new Map<string, AbBlockState>();
  if (!tests.size) return { blockTypes, wall };
  const host = sql`(CASE WHEN lower(w.host) LIKE 'www.%' THEN substr(lower(w.host), 5) ELSE lower(w.host) END)`;
  const blocks = await sql`SELECT w.id, w.capture_id, w.viewport, w.block, ${shownHeadlineSql(sql)} AS headline, ${shownTextSql(sql, 2000)} AS text, p.url AS page_url, p.type AS page_type, ${host} AS store
    FROM wall_shown w JOIN blocks b ON b.id = w.id JOIN captures c ON c.id = w.capture_id JOIN pages p ON p.id = c.page_id
    WHERE ${host} = ANY(${pgArray([...tests.keys()])}::text[])
    ORDER BY (w.viewport = 'desktop') DESC, (p.type = 'home') DESC, p.url, w.block_index, w.id`;
  // The pictures of test versions made in those captures: a block Blimp pictured a test's versions on is one it changes.
  const captures = [...new Set(blocks.map((b) => String(b.capture_id)))];
  const shots = new Map<string, VersionShot[]>();
  if (captures.length) {
    for (const r of await sql`SELECT x.block_id, b.block_index, ${shownHeadlineSql(sql)} AS block_headline, b.capture_id, b.viewport, x.test_id, x.variation_id, x.captured,
        x.image_key, x.thumbnail_key, x.image_width, x.image_height
      FROM ab_version_shots_shown x JOIN blocks b ON b.id = x.block_id WHERE b.capture_id = ANY(${pgArray(captures)}::uuid[])`) {
      const shot = versionShot(r);
      if (shot) push(shots, `${r.capture_id}/${r.viewport}`, shot);
    }
  }
  for (const b of blocks) {
    const mine = tests.get(String(b.store));
    if (!mine) continue;
    const facts: BlockFacts = {
      pageUrl: String(b.page_url), pageType: String(b.page_type), headline: b.headline ?? null, text: b.text ?? null,
      blockId: String(b.id), shots: shots.get(`${b.capture_id}/${b.viewport}`) ?? [],
    };
    const state = blockState(mine, facts);
    if (!state) continue;
    wall.set(String(b.id), state);
    // A slice counts as its section ("product-grid-part" is a "product-grid"); a block with no name says nothing.
    const type = String(b.block ?? "").replace(/-part$/, "");
    if (!type || type === "unknown") continue;
    for (const t of mine) if (!blockTypes.has(t.id) && changesBlock(t, facts)) blockTypes.set(t.id, type);
  }
  return { blockTypes, wall };
}

/**
 * `f` with what the wall's A/B test filter reads (server/blocks.ts, AbWall), from the index: only when the filter is
 * set, which only a viewer who may see A/B tests keeps (app/api/blocks/route.ts), so its facet's counts come with no
 * other answer: none for a viewer who may not see them, and no work on the wall's ordinary pages. Never fails: without
 * an index no block is in a test, and the wall answers as before.
 */
export async function withAbTests(sql: Sql, f: BlockFilters): Promise<BlockFilters> {
  if (!f.ab) return f;
  try {
    const { wall } = await abIndex(sql);
    return { ...f, abWall: { ids: [...wall.keys()], states: [...wall.values()] } };
  } catch (error) {
    console.error("[ab-tests] the wall's A/B test filter has no blocks this time", error);
    return { ...f, abWall: { ids: [], states: [] } };
  }
}
