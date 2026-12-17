// npm test (platform): the team's design rating (migration 0028) against a real Postgres, AS THE APP'S ROLE.
//
// What a rating writes (web/src/server/design-store.ts) runs under SET ROLE sectionary_app, which may write
// only what migrations grant it, so a missing grant fails here and not in production. Then what the rating
// changes for everyone else: the wall's order, and "check again" when a rated store is redesigned.
// PGlite serves every connection from one session, so the role is set and reset on the one connection used.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { refreshWall } from "./wall.js";
import { anchorIn, DesignError, dismissIn, pickIn, rateIn, suggestIn, undoIn } from "../../web/src/server/design-store.ts";

const run = promisify(execFile);
let local: LocalDb;
let sql: postgres.Sql;
const here = resolve(import.meta.dirname, "..");
const script = (...args: string[]) => run("npx", ["tsx", ...args], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
const quiet = () => {};
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};
/** Each step in its own transaction, as the routes run them. */
const tx = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => asApp(() => sql.begin(work) as Promise<T>);

const person = (label: string) => ({ kind: "person" as const, id: randomUUID(), label });
const ana = person("ana@blimp.test"), bob = person("bob@blimp.test"), cara = person("cara@blimp.test");
let hosts: string[] = [];

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  await script("src/import.ts", resolve(here, "../fixtures/manifests"));
  await script("src/approve.ts", "--all", "--by", "test", "--apply");
  for (const p of [ana, bob, cara]) {
    await sql`INSERT INTO auth.users (id) VALUES (${p.id})`;
    await sql`INSERT INTO users (id, email, is_staff) VALUES (${p.id}, ${p.label}, true)`;
  }
  hosts = (await sql`SELECT s.host FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL) ORDER BY s.host`).map((r) => r.host as string);
  assert.ok(hosts.length >= 6, `the fixtures have live stores to rate (${hosts.length})`);
});
after(async () => { await sql?.end(); await local?.stop(); });

const stateOf = async (host: string) => (await sql`SELECT design_tier, design_raters, design_settle, design_strengths, design_check_again_at, design_anchor FROM sites WHERE host = ${host}`)[0];

test("a rating needs a known tier and known strengths; a line saying why is optional (migration 0048)", async () => {
  await assert.rejects(() => tx((t) => rateIn(t, ana, { host: hosts[0], tier: 5 })), (e: unknown) => e instanceof DesignError && e.status === 400);
  await assert.rejects(() => tx((t) => rateIn(t, ana, { host: hosts[0], tier: 3, strengths: ["sparkle"] })), /strengths must come from/);
  await assert.rejects(() => tx((t) => rateIn(t, ana, { host: "nowhere.example", tier: 3 })), (e: unknown) => e instanceof DesignError && e.status === 404);
  assert.equal((await stateOf(hosts[0])).design_tier, null, "nothing was written");
});

test("one rating sets the tier and keeps the captures it was made from, attributed", async () => {
  const out = await tx((t) => rateIn(t, ana, { host: hosts[0], tier: 3, strengths: ["typography", "mobile"], note: " clean  and calm " }));
  assert.equal(out.state.tier, 3);
  assert.equal(out.state.raters, 1);
  assert.deepEqual(out.state.strengths, ["typography", "mobile"]);
  const [row] = await sql`SELECT reviewer_label, reviewer_id, note, capture_ids, kind FROM design_ratings WHERE id = ${out.rating.id}`;
  assert.equal(row.reviewer_label, ana.label);
  assert.equal(row.reviewer_id, ana.id);
  assert.equal(row.note, "clean and calm");
  const [{ live }] = await sql`SELECT array_agg(p.live_capture_id ORDER BY p.type, p.url) AS live FROM pages p JOIN sites s ON s.id = p.site_id WHERE s.host = ${hosts[0]} AND p.live_capture_id IS NOT NULL`;
  assert.deepEqual([...row.capture_ids].sort(), [...live].sort(), "the captures it judged are stored with it");
});

test("weak points are kept with the rating, from the same areas as strengths, never both for one area", async () => {
  await assert.rejects(() => tx((t) => rateIn(t, cara, { host: hosts[5], tier: 2, weaknesses: ["sparkle"] })), /weaknesses must come from/);
  await assert.rejects(() => tx((t) => rateIn(t, cara, { host: hosts[5], tier: 2, strengths: ["mobile"], weaknesses: ["mobile"] })), /both a strength and a weak point/);
  const out = await tx((t) => rateIn(t, cara, { host: hosts[5], tier: 2, strengths: ["imagery"], weaknesses: ["mobile", "cart", "mobile"] }));
  assert.deepEqual(out.rating.weaknesses, ["cart", "mobile"], "each once, in list order");
  const [row] = await sql`SELECT weaknesses FROM design_ratings WHERE id = ${out.rating.id}`;
  assert.deepEqual(row.weaknesses, ["cart", "mobile"]);
  assert.deepEqual(out.state.strengths, ["imagery"], "weak points change nothing the store shows");
  await tx((t) => undoIn(t, cara, out.rating.id));
});

test("two raters two tiers apart go to Settle; a settling rating decides; its undo sends it back", async () => {
  await tx((t) => rateIn(t, bob, { host: hosts[0], tier: 1, note: "cluttered product page" }));
  let s = await stateOf(hosts[0]);
  assert.deepEqual([s.design_raters, s.design_settle, s.design_tier], [2, true, 1], "the lower middle stands while it is settled");
  assert.deepEqual(s.design_strengths, ["typography", "mobile"], "a strength counts when half the raters ticked it");
  const settled = await tx((t) => rateIn(t, cara, { host: hosts[0], tier: 3, settle: true }));
  assert.equal(settled.rating.settles, true);
  assert.equal(settled.others.length, 2, "the settler sees the two ratings it decided between");
  s = await stateOf(hosts[0]);
  assert.deepEqual([s.design_raters, s.design_settle, s.design_tier], [3, false, 3]);
  await assert.rejects(() => tx((t) => undoIn(t, ana, settled.rating.id)), /Only the person who made a rating/);
  await tx((t) => undoIn(t, cara, settled.rating.id));
  s = await stateOf(hosts[0]);
  assert.deepEqual([s.design_raters, s.design_settle, s.design_tier], [2, true, 1]);
  await assert.rejects(() => tx((t) => undoIn(t, cara, settled.rating.id)), /already been taken back/);
});

test("a disagreement is settled by anyone but the two who disagree, and never gets stuck", async () => {
  const own = (e: unknown) => e instanceof DesignError && e.code === "OWN_DISAGREEMENT";
  await assert.rejects(() => tx((t) => rateIn(t, ana, { host: hosts[0], tier: 1 })), own);
  await assert.rejects(() => tx((t) => rateIn(t, bob, { host: hosts[0], tier: 3, settle: true })), own);
  const joined = await tx((t) => rateIn(t, cara, { host: hosts[0], tier: 2 }));
  assert.deepEqual([joined.rating.settles, joined.state.settle, joined.state.tier], [true, false, 2], "a third person's rating settles it without saying so");
  const reopened = await tx((t) => rateIn(t, ana, { host: hosts[0], tier: 4 }));
  assert.equal(reopened.state.settle, true, "one of the two rates again, far apart");
  const again = await tx((t) => rateIn(t, cara, { host: hosts[0], tier: 3 }));
  assert.deepEqual([again.rating.settles, again.state.settle, again.state.tier], [true, false, 3], "whoever settled it settles it again");
  await tx((t) => undoIn(t, cara, again.rating.id));
  const chosen = await tx((t) => rateIn(t, ana, { host: hosts[0], tier: 2 }, true));
  assert.deepEqual([chosen.rating.settles, chosen.state.settle, chosen.state.tier], [true, false, 2], "someone chosen to settle may, even if they rated it");
  // Back to how the tests after this one find it: ana 3, bob 1, unsettled.
  await tx((t) => undoIn(t, ana, chosen.rating.id));
  await tx((t) => undoIn(t, ana, reopened.rating.id));
  await tx((t) => undoIn(t, cara, joined.rating.id));
  const s = await stateOf(hosts[0]);
  assert.deepEqual([s.design_raters, s.design_settle, s.design_tier], [2, true, 1]);
});

test("a store with capture problems is not rated until it is fixed", async () => {
  const [site] = await sql`SELECT id FROM sites WHERE host = ${hosts[1]}`;
  await sql`INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, verdict, issue, status, resolved_at) VALUES (${site.id}, ${hosts[1]}, 'person', 'x', 'problem', 'bot-wall', 'applied', now())`;
  await assert.rejects(() => tx((t) => rateIn(t, ana, { host: hosts[1], tier: 2 })), (e: unknown) => e instanceof DesignError && e.code === "NOT_RATEABLE");
  await sql`INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, verdict, status, resolved_at) VALUES (${site.id}, ${hosts[1]}, 'person', 'x', 'valuable', 'applied', now() + interval '1 second')`;
  const ok = await tx((t) => rateIn(t, ana, { host: hosts[1], tier: 2 }));
  assert.equal(ok.state.tier, 2, "judged of value again, it is rated");
});

test("an agent only suggests: the suggestion waits, and a person's rating confirms or dismisses it", async () => {
  await assert.rejects(() => asApp(() => suggestIn(sql, { kind: "agent", label: "claude" }, { host: hosts[2], tier: 4, reasons: "x" })), /Say why/);
  const s1 = await asApp(() => suggestIn(sql, { kind: "agent", label: "claude" }, { host: hosts[2], tier: 4, reasons: "Distinctive serif type and art-directed imagery on every page." }));
  assert.equal((await stateOf(hosts[2])).design_tier, null, "a suggestion is never a rating");
  await tx((t) => rateIn(t, ana, { host: hosts[2], tier: 4, note: "a reference for product pages", strengths: ["product-page"] }));
  assert.equal((await sql`SELECT status FROM design_ratings WHERE id = ${s1.id}`)[0].status, "confirmed");
  const s2 = await asApp(() => suggestIn(sql, { kind: "agent", label: "claude" }, { host: hosts[3], tier: 2, reasons: "A stock theme with nothing changed." }));
  await asApp(() => dismissIn(sql, s2.id));
  assert.equal((await sql`SELECT status FROM design_ratings WHERE id = ${s2.id}`)[0].status, "dismissed");
  // The database itself refuses an agent's rating; a 4 without a line saying why is allowed since 0048. (Each in its own
  // transaction: PGlite's socket mixes up the error of one bare statement with the next.)
  const refused = async (statement: string) => {
    try { await sql.begin((t) => t.unsafe(statement)); } catch (e) { return (e as { constraint_name?: string }).constraint_name; }
    return null;
  };
  assert.equal(await refused("INSERT INTO design_ratings (subject, host, kind, reviewer_kind, reviewer_label, tier) VALUES ('site', 'x', 'rating', 'agent', 'claude', 3)"), "design_ratings_person_rates");
  assert.equal(await refused("INSERT INTO design_ratings (subject, host, kind, reviewer_kind, reviewer_label, tier) VALUES ('site', 'x', 'rating', 'person', 'ana', 4)"), null);
  await sql`DELETE FROM design_ratings WHERE host = 'x' AND reviewer_label = 'ana'`;
});

test("a staff pick marks one block, attributed, and its undo takes the mark off", async () => {
  const [block] = await sql`SELECT b.id FROM blocks b JOIN pages p ON p.live_capture_id = b.capture_id JOIN sites s ON s.id = p.site_id WHERE s.host = ${hosts[4]} ORDER BY b.viewport, b.block_index DESC LIMIT 1`;
  const picked = await tx((t) => pickIn(t, ana, block.id, true));
  assert.equal(picked.pick, true);
  assert.equal((await sql`SELECT staff_pick FROM blocks WHERE id = ${block.id}`)[0].staff_pick, true);
  assert.equal((await tx((t) => pickIn(t, bob, block.id, true))).ratingId, picked.ratingId, "picked again, it stays one pick");
  await tx((t) => undoIn(t, ana, picked.ratingId!));
  assert.equal((await sql`SELECT staff_pick FROM blocks WHERE id = ${block.id}`)[0].staff_pick, false);
  await tx((t) => pickIn(t, ana, block.id, true));
});

test("anchors: only rated stores, at most five a tier", async () => {
  await assert.rejects(() => tx((t) => anchorIn(t, hosts[5], true)), /Rate the store first/);
  const s = await tx((t) => anchorIn(t, hosts[2], true));
  assert.equal(s.anchor, true);
});

test("the wall deals higher tiers first in each round, unrated before tier 2, and a store's pick first among its blocks", async () => {
  // hosts[2] is a 4, hosts[0] a 1 (unsettled), hosts[1] a 2, hosts[4] unrated with a pick.
  await refreshWall(sql, quiet);
  const round = (await sql`SELECT host FROM wall_shown WHERE turn = 1 ORDER BY store_order, id`).map((r) => r.host as string);
  assert.equal(round[0], hosts[2], "the tier 4 store opens the first round");
  assert.ok(round.indexOf(hosts[1]) > round.indexOf(hosts[4]), "a tier 2 store comes after an unrated one");
  assert.equal(round[round.length - 1], hosts[0], "the tier 1 store closes the round");
  assert.equal(new Set(round).size, round.length, "one block per store per round: no store stacks");
  const [first] = await sql`SELECT w.staff_pick FROM wall_shown w WHERE w.host = ${hosts[4]} AND w.turn = 1`;
  assert.equal(first.staff_pick, true, "the store's staff pick is its first block on the wall");
});

test("a rated store whose design changed between captures is checked again within one capture, keeping its tier", async () => {
  const host = hosts[2];
  const [src] = await sql`SELECT c.* FROM captures c JOIN pages p ON p.live_capture_id = c.id JOIN sites s ON s.id = p.site_id WHERE s.host = ${host} ORDER BY p.type LIMIT 1`;
  const copy = (row: Record<string, unknown>, over: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...row, ...over };
    for (const key of ["id", "search_tsv"]) delete out[key];
    return out;
  };
  // A small change first: not enough to rate again.
  const recapture = async (hours: number, changed: number) => {
    const [next] = await sql`INSERT INTO captures ${sql(copy(src, { captured_at: new Date(src.captured_at.getTime() + hours * 3_600_000), review_status: "pending", reviewed_by: null, reviewed_at: null }) as never)} RETURNING id`;
    for (const b of await sql`SELECT * FROM blocks WHERE capture_id = ${src.id}`) await sql`INSERT INTO blocks ${sql(copy(b, { capture_id: next.id, staff_pick: false }) as never)}`;
    await sql`INSERT INTO capture_diffs (page_id, from_capture_id, to_capture_id, changed_block_count) VALUES (${src.page_id}, ${src.id}, ${next.id}, ${changed})`;
    await asApp(() => sql`SELECT set_capture_status(${next.id}::uuid, 'approved', 'reviewer@blimp.test', NULL, NULL)`);
  };
  await recapture(1, 1);
  assert.equal((await stateOf(host)).design_check_again_at, null, "one block changed: the rating stands");
  await recapture(2, 40);
  const s = await stateOf(host);
  assert.ok(s.design_check_again_at, "redesigned: back in the pile");
  assert.equal(s.design_tier, 4, "the old tier stands until someone rates it again");
  await tx((t) => rateIn(t, bob, { host, tier: 3 }));
  assert.equal((await stateOf(host)).design_check_again_at, null, "rating it again answers the check");
});

test("the app's role writes ratings and the rating's columns, and nothing else about a store; the Data API roles nothing", async () => {
  const [can] = await sql`SELECT
    has_table_privilege('sectionary_app', 'design_ratings', 'INSERT') AND has_table_privilege('sectionary_app', 'design_ratings', 'UPDATE') AS ratings,
    has_table_privilege('sectionary_app', 'design_ratings', 'DELETE') AS deletes,
    has_column_privilege('sectionary_app', 'sites', 'design_tier', 'UPDATE') AS tier,
    has_column_privilege('sectionary_app', 'sites', 'rank', 'UPDATE') AS rank,
    has_column_privilege('sectionary_app', 'blocks', 'staff_pick', 'UPDATE') AS pick,
    has_table_privilege('anon', 'design_ratings', 'SELECT') OR has_table_privilege('authenticated', 'design_ratings', 'SELECT') AS data_api`;
  assert.deepEqual({ ...can }, { ratings: true, deletes: false, tier: true, rank: false, pick: true, data_api: false });
});
