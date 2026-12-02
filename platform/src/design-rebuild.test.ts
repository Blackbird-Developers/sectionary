// npm test (platform): what an approval made in the app does to the database, AS THE APP'S ROLE.
//
// Every other test connects as the database's owner, which may write anything. The web app does not:
// it connects as sectionary_app (migration 0012), which may write only what migrations grant it. An
// approval in /review/incoming carries reviews to the new capture and then rebuilds design profiles
// and benchmarks in the background (migrations 0026 and 0027); a missing grant would pass every
// other test and fail in production. So this runs those two steps under SET ROLE sectionary_app.
//
// PGlite serves every connection from one session, so the role is set and reset around the steps on
// the one connection used here.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { rebuildDesign } from "../../web/src/server/design-rebuild.ts";
import { approveCapture } from "../../web/src/server/recapture.ts";

const run = promisify(execFile);
let local: LocalDb;
let sql: postgres.Sql;
const here = resolve(import.meta.dirname, "..");
const script = (...args: string[]) => run("npx", ["tsx", ...args], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
const stale = async () => (await sql`SELECT s.host FROM design_stale d JOIN sites s ON s.id = d.site_id ORDER BY s.host`).map((r) => r.host as string);
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  await script("src/import.ts", resolve(here, "../fixtures/manifests"));
});
after(async () => { await sql?.end(); await local?.stop(); });

test("an import lists no store as stale: nothing users see has changed", async () => {
  assert.deepEqual(await stale(), []);
});

test("npm run approve rebuilds the design data of everything it approved and leaves nothing listed", async () => {
  const [{ before: listed }] = await sql`SELECT count(*)::int AS before FROM design_stale`;
  assert.equal(listed, 0);
  const { stdout } = await script("src/approve.ts", "--all", "--by", "test", "--apply");
  assert.match(stdout, /Rebuilt design metadata: \d+ store profile\(s\), \d+ benchmark row\(s\)/);
  assert.deepEqual(await stale(), [], "each approval listed its store; the rebuild cleared the list");
  const [{ profiles }] = await sql`SELECT count(*)::int AS profiles FROM sites WHERE design_profile IS NOT NULL`;
  assert.ok(profiles > 0, "the fixture stores captured with page styles have a profile");
});

test("as the app's role: an approval carries a hide to the recapture, lists the store, and the rebuild brings its profile up to date", async () => {
  // A store with a design profile, and a recapture of the page the profile was built from, waiting for approval.
  const [src] = await sql`SELECT c.*, s.host, s.id AS site_id, s.design_profile_at FROM captures c JOIN pages p ON p.live_capture_id = c.id JOIN sites s ON s.id = p.site_id
    WHERE s.design_profile IS NOT NULL AND c.page_styles IS NOT NULL ORDER BY s.host LIMIT 1`;
  assert.ok(src, "a fixture store with page styles");
  const copy = (row: Record<string, unknown>, over: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...row, ...over };
    for (const key of ["id", "search_tsv", "host", "site_id", "design_profile_at"]) delete out[key];
    return out;
  };
  const capturedAt = new Date(src.captured_at.getTime() + 3_600_000);
  const [next] = await sql`INSERT INTO captures ${sql(copy(src, { captured_at: capturedAt, review_status: "pending", reviewed_by: null, reviewed_at: null, review_note: null }) as never)} RETURNING id`;
  const blocks = await sql`SELECT * FROM blocks WHERE capture_id = ${src.id} ORDER BY viewport, block_index`;
  for (const b of blocks) await sql`INSERT INTO blocks ${sql(copy(b, { capture_id: next.id }) as never)}`;
  // A reviewer hid one block of the live capture: the approval has to carry that, which writes blocks and block_reviews.
  const hidden = blocks.find((b) => b.viewport === "desktop")!;
  await sql`UPDATE blocks SET wall_hidden = true, wall_hidden_reason = 'review: low-value: nothing to learn', wall_hidden_at = now() WHERE id = ${hidden.id}`;
  await sql`INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, status, resolved_by, resolved_at, resolution_note, applied_blocks)
    VALUES (${hidden.id}, '{}'::jsonb, 'person', 'ana@blimp.test', 'hide', 'low-value', 'applied', 'ana@blimp.test', now(), 'Hidden from the wall.', ARRAY[${hidden.id}::uuid])`;
  assert.deepEqual(await stale(), [], "a capture that only waits lists nothing");

  const out = await asApp(async () => {
    const [{ who }] = await sql`SELECT current_user AS who`;
    assert.equal(who, "sectionary_app");
    // The role is really in force: it cannot write a store's own fields.
    await assert.rejects(() => sql`UPDATE sites SET platform = 'x' WHERE id = ${src.site_id}`, /permission denied/);
    const approved = await sql.begin((tx) => approveCapture(tx, next.id as string, { label: "reviewer@blimp.test" }));
    const listed = await stale();
    const rebuilt = await rebuildDesign(sql);
    return { approved, listed, rebuilt };
  });

  assert.equal(out.approved?.live, true);
  assert.equal(out.approved?.carried.hides, 1, "the hide followed its block to the new capture");
  const [carried] = await sql`SELECT wall_hidden FROM blocks WHERE capture_id = ${next.id} AND viewport = ${hidden.viewport} AND block_index = ${hidden.block_index}`;
  assert.equal(carried.wall_hidden, true);
  assert.deepEqual(out.listed, [src.host], "the approval listed the store, and only it");
  assert.deepEqual({ stores: out.rebuilt?.stores, left: out.rebuilt?.left, busy: out.rebuilt?.busy, profiles: out.rebuilt?.profiles }, { stores: 1, left: 0, busy: false, profiles: 1 });
  assert.deepEqual(await stale(), []);
  const [site] = await sql`SELECT design_profile, design_profile_at FROM sites WHERE id = ${src.site_id}`;
  assert.ok(site.design_profile_at > src.design_profile_at, "the profile was written again");
  const sources = (site.design_profile as { sources: { capturedAt: string }[] }).sources.map((s) => s.capturedAt);
  assert.ok(sources.includes(capturedAt.toISOString()), `the profile is built from the capture users see now (${sources.join(", ")})`);
  assert.equal(await rebuildDesign(sql), null, "with nothing listed there is nothing to do");
});

test("a takedown lists the store too, and the profile goes back to the capture that shows again", async () => {
  const [live] = await sql`SELECT c.id, c.captured_at, s.host, s.id AS site_id FROM captures c JOIN pages p ON p.live_capture_id = c.id JOIN sites s ON s.id = p.site_id
    WHERE EXISTS (SELECT 1 FROM captures o WHERE o.page_id = c.page_id AND o.id <> c.id AND o.review_status = 'approved') AND c.page_styles IS NOT NULL LIMIT 1`;
  assert.ok(live, "the page approved above has an older approved capture");
  await asApp(async () => {
    await sql`SELECT set_capture_status(${live.id}::uuid, 'rejected', 'reviewer@blimp.test', NULL, 'taken down')`;
  });
  assert.deepEqual(await stale(), [live.host]);
  const done = await asApp(() => rebuildDesign(sql));
  assert.equal(done?.left, 0);
  const [site] = await sql`SELECT design_profile FROM sites WHERE id = ${live.site_id}`;
  const sources = (site.design_profile as { sources: { capturedAt: string }[] }).sources.map((s) => s.capturedAt);
  assert.ok(!sources.includes((live.captured_at as Date).toISOString()), "the capture taken down is no longer what the profile reads");
});

test("the app's role may write what the rebuild writes, and the Data API roles nothing", async () => {
  const [can] = await sql`SELECT
    has_column_privilege('sectionary_app', 'sites', 'design_profile', 'UPDATE') AS profile,
    has_column_privilege('sectionary_app', 'sites', 'platform', 'UPDATE') AS store_fields,
    has_table_privilege('sectionary_app', 'benchmarks', 'INSERT') AND has_table_privilege('sectionary_app', 'benchmarks', 'DELETE') AS benchmarks,
    has_table_privilege('sectionary_app', 'design_stale', 'DELETE') AS clears_list,
    has_table_privilege('sectionary_app', 'design_stale', 'INSERT') AS writes_list,
    has_table_privilege('anon', 'design_stale', 'SELECT') OR has_table_privilege('authenticated', 'design_stale', 'SELECT') AS data_api`;
  assert.deepEqual({ ...can }, { profile: true, store_fields: false, benchmarks: true, clears_list: true, writes_list: false, data_api: false });
});
