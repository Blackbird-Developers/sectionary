// npm test: the wall's precomputed set (migration 0018) over every fixture store
// imported into a throwaway Postgres.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { refreshWall } from "./wall.js";

const run = promisify(execFile);

// The rule the web app ran on every request before migration 0018 (SHOWN in web/src/server/blocks.ts, 20 Nov 2026),
// plus migration 0019: a block hidden from the wall is skipped; plus migration 0026: the newest APPROVED capture of
// each page, not the newest. Spelled out here on its own, so it also checks pages.live_capture_id, which the view reads.
const SHOWN_BEFORE = `SELECT DISTINCT ON (s.host, b.viewport, regexp_replace(coalesce(b.block_type,b.type_hint), '-part$', '')) b.id
  FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
  WHERE c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id AND c2.review_status='approved' ORDER BY c2.captured_at DESC LIMIT 1) AND NOT b.wall_hidden
  ORDER BY s.host, b.viewport, regexp_replace(coalesce(b.block_type,b.type_hint), '-part$', ''),
    array_position(ARRAY['home','collection','product']::text[], p.type) NULLS LAST,
    coalesce(b.block_type,b.type_hint) LIKE '%-part', p.url, b.block_index, b.id`;

let local: LocalDb;
let sql: postgres.Sql;
let waitingAfterImport: Record<string, number>;
const quiet = () => {};
const shownIds = async () => (await sql`SELECT id FROM wall_shown ORDER BY id`).map((r) => r.id as string);
const ruleIds = async () => (await sql.unsafe(`SELECT id FROM (${SHOWN_BEFORE}) x ORDER BY id`)).map((r) => r.id as string);
/** A shown block whose store has another copy of the same section in the same viewport, on a latest capture. */
const shownWithSecondCopy = () => sql`SELECT w.id, w.host, w.viewport, regexp_replace(w.block, '-part$', '') AS section FROM wall_shown w
  WHERE EXISTS (SELECT 1 FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
    WHERE s.host=w.host AND b.viewport=w.viewport AND b.id<>w.id AND NOT b.wall_hidden
      AND regexp_replace(coalesce(b.block_type,b.type_hint), '-part$', '')=regexp_replace(w.block, '-part$', '')
      AND c.id=p.live_capture_id)
  ORDER BY w.id LIMIT 1`;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: quiet });
  await run("npx", ["tsx", "src/import.ts", resolve(import.meta.dirname, "../../fixtures/manifests")],
    { cwd: resolve(import.meta.dirname, ".."), env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
  [waitingAfterImport] = await sql`SELECT (SELECT count(*)::int FROM wall_shown) AS shown, (SELECT count(*)::int FROM pages WHERE live_capture_id IS NOT NULL) AS live,
    (SELECT count(*)::int FROM captures WHERE review_status = 'pending') AS pending, (SELECT count(*)::int FROM captures) AS captures,
    (SELECT count(*)::int FROM captures WHERE review_status = 'rejected' AND reviewed_by = 'import') AS superseded, (SELECT count(DISTINCT page_id)::int FROM captures) AS pages,
    (SELECT count(*)::int FROM sites WHERE design_profile IS NOT NULL) AS profiles, (SELECT count(*)::int FROM benchmarks) AS benchmarks`;
  // Nothing imported is shown until it is approved (migration 0026): approve the lot, as a first import is.
  await run("npx", ["tsx", "src/approve.ts", "--all", "--by", "test", "--apply"],
    { cwd: resolve(import.meta.dirname, ".."), env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
});
after(async () => { await sql?.end(); await local?.stop(); });

test("an import alone shows nothing: every capture waits for approval, and no design data is built from it", () => {
  const w = waitingAfterImport;
  assert.ok(w.captures > 0);
  assert.deepEqual({ shown: w.shown, live: w.live, profiles: w.profiles, benchmarks: w.benchmarks }, { shown: 0, live: 0, profiles: 0, benchmarks: 0 });
  // One capture of a page waits at a time: an older one imported in the same run gave way to the newer, and none was approved.
  assert.equal(w.pending, w.pages, "the newest capture of every page waits");
  assert.equal(w.pending + w.superseded, w.captures);
});

test("a recapture waits: the wall keeps the live capture until the new one is approved, and a rejected one never shows", async () => {
  const [src] = await sql`SELECT c.* FROM captures c JOIN wall_shown w ON w.capture_id = c.id LIMIT 1`;
  const copy = (row: Record<string, unknown>, over: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...row, ...over };
    delete out.id;
    delete out.search_tsv; // generated
    return out;
  };
  const [next] = await sql`INSERT INTO captures ${sql(copy(src, { captured_at: new Date(src.captured_at.getTime() + 3_600_000), review_status: "pending", reviewed_by: null, reviewed_at: null, review_note: null }) as never)} RETURNING id`;
  for (const b of await sql`SELECT * FROM blocks WHERE capture_id = ${src.id}`) await sql`INSERT INTO blocks ${sql(copy(b, { capture_id: next.id, type_hint: `newer-${b.type_hint}`, block_type: null }) as never)}`;
  const ofNext = async () => (await sql`SELECT count(*)::int AS n FROM wall_shown WHERE capture_id = ${next.id}`)[0].n as number;
  const state = async () => (await sql`SELECT (SELECT live_capture_id FROM pages WHERE id = ${src.page_id}) AS live, live_capture_drift() AS drift`)[0];

  await refreshWall(sql, quiet);
  assert.deepEqual({ ...(await state()) }, { live: src.id, drift: 0 }, "the page still shows the capture that was live");
  assert.equal(await ofNext(), 0, "nothing of the waiting capture is on the wall");
  assert.deepEqual(await shownIds(), await ruleIds());

  await sql`SELECT set_capture_status(${next.id}::uuid, 'approved', 'test', NULL, NULL)`;
  assert.equal(await refreshWall(sql, quiet), true, "an approval marks the wall's set stale");
  assert.deepEqual({ ...(await state()) }, { live: next.id, drift: 0 });
  assert.ok((await ofNext()) > 0, "approved, it is what the wall shows of that page");
  assert.deepEqual(await shownIds(), await ruleIds());

  await sql`SELECT set_capture_status(${next.id}::uuid, 'rejected', 'test', NULL, 'taken down')`;
  await refreshWall(sql, quiet);
  assert.deepEqual({ ...(await state()) }, { live: src.id, drift: 0 }, "taken down, the page shows its older approved capture again");
  assert.equal(await ofNext(), 0);
  assert.deepEqual(await shownIds(), await ruleIds());
  await sql`DELETE FROM captures WHERE id = ${next.id}`;
  await refreshWall(sql, quiet);
});

test("the app's role may change a capture's status through set_capture_status and no other way", async () => {
  const [can] = await sql`SELECT
    has_function_privilege('sectionary_app', 'set_capture_status(uuid, text, text, uuid, text, jsonb)', 'EXECUTE') AS app_decides,
    has_table_privilege('sectionary_app', 'captures', 'UPDATE') AS app_writes_captures,
    has_table_privilege('sectionary_app', 'pages', 'UPDATE') AS app_writes_pages,
    has_function_privilege('anon', 'set_capture_status(uuid, text, text, uuid, text, jsonb)', 'EXECUTE') AS anon_decides,
    has_function_privilege('authenticated', 'set_capture_status(uuid, text, text, uuid, text, jsonb)', 'EXECUTE') AS authed_decides`;
  assert.deepEqual({ ...can }, { app_decides: true, app_writes_captures: false, app_writes_pages: false, anon_decides: false, authed_decides: false });
});

test("after an approval the wall's set is exactly what the per-request rule chose", async () => {
  const ids = await shownIds();
  assert.ok(ids.length > 50, `the fixture stores fill the wall (${ids.length} blocks)`);
  assert.deepEqual(ids, await ruleIds());
  const [cols] = await sql`SELECT w.* FROM wall_shown w JOIN blocks b ON b.id=w.id LIMIT 1`;
  for (const key of ["store_id", "host", "viewport", "block", "page_type", "platform", "theme_name", "apps", "industry", "country", "videos", "background", "capture_id", "captured_at", "block_index", "turn", "vp_turn", "store_order"])
    assert.ok(key in cols, `wall_shown has ${key}`);
});

test("turns deal each store's blocks one at a time: a store's turns are 1..n", async () => {
  const rows = await sql`SELECT store_id, count(*)::int AS n, min(turn) AS lo, max(turn) AS hi, count(DISTINCT turn)::int AS distinct_turns FROM wall_shown GROUP BY store_id`;
  for (const r of rows) assert.deepEqual([r.lo, r.hi, r.distinct_turns], [1, r.n, r.n]);
});

test("nothing changed: no rebuild; a change the rule reads: one rebuild that picks it up", async () => {
  assert.equal(await refreshWall(sql, quiet), false, "the import already rebuilt it");

  // Retype one shown block to a type no other block has: it stays shown, as its own section now, and the store's
  // other copy of the section it left takes that section's place. The copy is what makes the stale set differ
  // from the rule: block ids are random, so "the lowest id" alone sometimes picked a block with no copy (26 Nov 2026).
  const [victim] = await shownWithSecondCopy();
  assert.ok(victim, "the fixtures have a store with two copies of a section");
  await sql`UPDATE blocks SET block_type = 'wall-test-only' WHERE id = ${victim.id}`;
  assert.notDeepEqual(await shownIds(), await ruleIds(), "the change is not on the wall before a rebuild");
  assert.equal(await refreshWall(sql, quiet), true);
  assert.deepEqual(await shownIds(), await ruleIds());
  const [row] = await sql`SELECT block FROM wall_shown WHERE id = ${victim.id}`;
  assert.equal(row.block, "wall-test-only");
  assert.equal(await refreshWall(sql, quiet), false, "and only once");
});

test("columns the rule does not read change nothing", async () => {
  await sql`UPDATE blocks SET ai_description = 'wall test' WHERE id = (SELECT id FROM blocks LIMIT 1)`;
  await sql`UPDATE sites SET title = title WHERE id = (SELECT id FROM sites LIMIT 1)`;
  assert.equal(await refreshWall(sql, quiet), false);
});

test("min_age holds a rebuild back until the last one is that old", async () => {
  await sql`UPDATE sites SET country = coalesce(country, 'US') WHERE id = (SELECT id FROM sites LIMIT 1)`;
  const [held] = await sql`SELECT refresh_wall_shown(interval '10 minutes') AS r`;
  assert.equal(held.r, false, "the last rebuild was moments ago");
  await sql`UPDATE wall_refresh SET refreshed_at = now() - interval '11 minutes'`;
  const [done] = await sql`SELECT refresh_wall_shown(interval '10 minutes') AS r`;
  assert.equal(done.r, true);
});

// Migration 0041: every web server drops its cached answers when this count moves (web/src/server/content-version.ts).
test("a rebuild counts a change to what visitors see; nothing changed, no count", async () => {
  const count = async () => Number((await sql`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM content_changes`)[0].n);
  const before = await count();
  assert.equal(await refreshWall(sql, quiet), false);
  assert.equal(await count(), before, "no rebuild, no change");
  await sql`UPDATE sites SET country = coalesce(country, 'US') WHERE id = (SELECT id FROM sites LIMIT 1)`;
  assert.equal(await refreshWall(sql, quiet), true);
  assert.equal(await count(), before + 1);
});

test("the web app's role reads and counts content changes; the Data API roles may do neither", async () => {
  const [can] = await sql`SELECT
    has_sequence_privilege('sectionary_app', 'content_changes', 'SELECT') AS app_reads,
    has_sequence_privilege('sectionary_app', 'content_changes', 'USAGE') AS app_counts,
    has_sequence_privilege('anon', 'content_changes', 'SELECT') AS anon_reads,
    has_sequence_privilege('authenticated', 'content_changes', 'USAGE') AS authed_counts`;
  assert.deepEqual({ ...can }, { app_reads: true, app_counts: true, anon_reads: false, authed_counts: false });
});

test("a deleted capture brings back the page's previous one", async () => {
  // A page with two captures: drop the latest, and the older one's blocks are the page's again.
  // With no recapture in the fixtures, make one: a copy of a page's capture, an hour older, with its blocks.
  // Two approved captures: an older one that only waited and gave way (superseded at import) is not one the page falls back to.
  const [page] = await sql`SELECT page_id FROM captures WHERE review_status = 'approved' GROUP BY page_id HAVING count(*) > 1 LIMIT 1`;
  const pageId = page?.page_id ?? (await sql`SELECT page_id FROM captures c JOIN wall_shown w ON w.capture_id = c.id LIMIT 1`)[0].page_id;
  if (!page) {
    const [src] = await sql`SELECT c.* FROM captures c JOIN pages p ON p.live_capture_id = c.id WHERE c.page_id = ${pageId}`;
    const copy = (row: Record<string, unknown>, over: Record<string, unknown>) => {
      const out: Record<string, unknown> = { ...row, ...over };
      delete out.id;
      delete out.search_tsv; // generated
      return out;
    };
    const [old] = await sql`INSERT INTO captures ${sql(copy(src, { captured_at: new Date(src.captured_at.getTime() - 3_600_000) }) as never)} RETURNING id`;
    const blocks = await sql`SELECT * FROM blocks WHERE capture_id = ${src.id}`;
    for (const b of blocks) await sql`INSERT INTO blocks ${sql(copy(b, { capture_id: old.id, type_hint: `older-${b.type_hint}` }) as never)}`;
    await refreshWall(sql, quiet);
  }
  const [latest] = await sql`SELECT live_capture_id AS id FROM pages WHERE id = ${pageId}`;
  await sql`DELETE FROM captures WHERE id = ${latest.id}`; // its blocks go with it (ON DELETE CASCADE)
  assert.equal(await refreshWall(sql, quiet), true);
  assert.deepEqual(await shownIds(), await ruleIds());
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM wall_shown w JOIN captures c ON c.id = w.capture_id WHERE c.page_id = ${pageId}`;
  assert.ok(n > 0, "the page's older capture is on the wall now");
});

test("the web app's role reads the set and may rebuild it; the Data API roles may do neither", async () => {
  const [can] = await sql`SELECT
    has_table_privilege('sectionary_app', 'wall_shown', 'SELECT') AS app_reads,
    has_function_privilege('sectionary_app', 'refresh_wall_shown(interval)', 'EXECUTE') AS app_runs,
    has_table_privilege('anon', 'wall_shown', 'SELECT') AS anon_reads,
    has_function_privilege('anon', 'refresh_wall_shown(interval)', 'EXECUTE') AS anon_runs,
    has_function_privilege('authenticated', 'refresh_wall_shown(interval)', 'EXECUTE') AS authed_runs`;
  assert.deepEqual({ ...can }, { app_reads: true, app_runs: true, anon_reads: false, anon_runs: false, authed_runs: false });
});

test("vp_turn deals each store's blocks per viewport: 1..n within a store and viewport", async () => {
  const rows = await sql`SELECT count(*)::int AS n, min(vp_turn) AS lo, max(vp_turn) AS hi, count(DISTINCT vp_turn)::int AS distinct_turns FROM wall_shown GROUP BY store_id, viewport`;
  for (const r of rows) assert.deepEqual([r.lo, r.hi, r.distinct_turns], [1, r.n, r.n]);
});

// Migration 0019: a block hidden from the wall (npm run hide-blocks) stays on its page, off the wall.
test("a hidden block leaves the wall, the next copy of its section takes its place, and unhiding brings it back", async () => {
  const [w] = await shownWithSecondCopy();
  assert.ok(w, "the fixtures have a store with two copies of a section");
  await sql`UPDATE blocks SET wall_hidden = true, wall_hidden_reason = 'wall test' WHERE id = ${w.id}`;
  assert.equal(await refreshWall(sql, quiet), true, "hiding is a change the rule reads");
  const shown = await shownIds();
  assert.ok(!shown.includes(w.id), "the hidden block is off the wall");
  assert.deepEqual(shown, await ruleIds());
  const [stand] = await sql`SELECT id FROM wall_shown WHERE host=${w.host} AND viewport=${w.viewport} AND regexp_replace(block, '-part$', '')=${w.section}`;
  assert.ok(stand && stand.id !== w.id, "another copy of the section stands in");
  const [page] = await sql`SELECT count(*)::int AS n FROM blocks WHERE id = ${w.id}`;
  assert.equal(page.n, 1, "the block itself is still there for Sites");

  await sql`UPDATE blocks SET wall_hidden = false, wall_hidden_reason = NULL WHERE id = ${w.id}`;
  assert.equal(await refreshWall(sql, quiet), true);
  assert.ok((await shownIds()).includes(w.id), "unhidden, it is back");
  assert.deepEqual(await shownIds(), await ruleIds());
});

test("npm run hide-blocks: a dry run changes nothing, --apply hides with a reason and rebuilds, --unhide brings them back", async () => {
  const [{ mkdtemp, writeFile, rm }, { tmpdir }, { join }] = await Promise.all([import("node:fs/promises"), import("node:os"), import("node:path")]);
  const ids = (await sql`SELECT id FROM wall_shown ORDER BY id DESC LIMIT 3`).map((r) => r.id as string);
  const dir = await mkdtemp(join(tmpdir(), "hide-blocks-"));
  const answers = join(dir, "answers.jsonl");
  await writeFile(answers, [
    JSON.stringify({ id: ids[0], action: "hide", issue: "just-image", score: 2, reason: "a lone photo" }),
    JSON.stringify({ id: ids[1], action: "hide", issue: "logo-strip", score: 1, reason: 'only a "logo"' }),
    JSON.stringify({ id: ids[2], action: "keep", issue: "none", score: 4, reason: "fine" }),
  ].join("\n"));
  const cli = (...args: string[]) => run("npx", ["tsx", "src/hide-blocks.ts", ...args.map((a) => `"${a}"`)],
    { cwd: resolve(import.meta.dirname, ".."), env: { ...process.env, DATABASE_URL: local.url }, shell: true });
  const hidden = async () => (await sql`SELECT id, wall_hidden_reason FROM blocks WHERE wall_hidden ORDER BY id`).map((r) => [r.id, r.wall_hidden_reason]);
  try {
    await cli("--from", answers);
    assert.deepEqual(await hidden(), [], "a dry run writes nothing");

    await cli("--from", answers, "--apply");
    const now = new Map(await hidden() as [string, string][]);
    assert.deepEqual([...now.keys()].sort(), [ids[0], ids[1]].sort(), "only the hide answers");
    assert.equal(now.get(ids[1]), 'review: logo-strip (1/5): only a "logo"');
    const shown = await shownIds();
    assert.ok(!shown.includes(ids[0]) && !shown.includes(ids[1]) && shown.includes(ids[2]), "the wall was rebuilt");

    await cli("--unhide", answers, "--apply");
    assert.deepEqual(await hidden(), []);
    assert.deepEqual(await shownIds(), await ruleIds());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
