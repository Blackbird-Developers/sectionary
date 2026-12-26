// npm test: Competitor Watch's weekly job and a person's decisions (migration 60), on a real Postgres (PGlite, every migration).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claim, fail, finish, fixtureLook, LookError, queueWeek, refusal, runWeek, settle, TRIES, type Look } from "./watch-run.js";
import { folderStore, shotKey, sweepShots } from "./watch-shots.js";
import { readHistory } from "../../web/src/server/watch-history.ts";
import { openShot, reviewShots, shotFor, shotForReview, shotsDir } from "../../web/src/server/watch-shots.ts";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { amendFinding, decideCheck, WatchReviewError } from "../../web/src/server/watch-review.ts";

let local: LocalDb;
let sql: postgres.Sql;
const W1 = "2026-11-30", W2 = "2026-12-07", W3 = "2026-12-14";

const section = (headline: string, text: string): SeenSection => ({ type: "unknown", headline, text: `${headline} ${text}`, button: null });
const PAGE = [
  section("Good tea, every month", "Loose leaf, sealed the week it ships and posted on the first."),
  section("Where it comes from", "Small gardens in Assam, Uji and the Azores, named on every tin."),
  section("Give it as a gift", "Three, six or twelve months, with a card in your own words."),
  section("Questions people ask", "Can I pause? Can I swap? What happens when I am away for a week?"),
];
const look = (headline = PAGE[0].headline!): Look => async (c) => ({
  url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: `${c.week}T09:00:00.000Z`,
  sections: [section(headline, "Loose leaf, sealed the week it ships and posted on the first."), ...PAGE.slice(1)],
} satisfies Observation);
const run = (week: string, l: Look = look(), cap = 10) => runWeek(sql, { week, look: l, cap, waitMinutes: 0 });

async function profile(host: string, over: { market?: string; funded?: boolean; status?: string } = {}) {
  const [s] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://${host}`}) ON CONFLICT (host) DO UPDATE SET origin = excluded.origin RETURNING id`;
  const [p] = await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status)
    VALUES (${s.id}, ${`https://${host}/`}, ${over.market ?? "IE"}, ${over.funded ?? true}, ${over.status ?? "new"}) RETURNING id`;
  return p.id as string;
}
const checks = (week: string) => sql`SELECT id, profile_id, state, outcome, attempts, problem, previous_id FROM watch_checks WHERE week = ${week}::date ORDER BY created_at, id`;
const approve = async (week: string, decision: "approve" | "dismiss" = "approve") => {
  for (const c of await checks(week)) {
    const f = await sql`SELECT id FROM watch_findings WHERE check_id = ${c.id}`;
    await decideCheck(sql, c.id, null, { approve: true, reason: "Looks right", findings: f.map((x) => ({ id: x.id, decision, reason: "Seen on both pages" })) });
  }
};

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql.end(); await local.stop(); });
beforeEach(async () => { await sql`DELETE FROM sites`; await sql`DELETE FROM takedown_requests`; await sql`DELETE FROM watch_shot_removals`; });

test("running the job again adds no second check", async () => {
  await profile("tea.example");
  assert.deepEqual(await run(W1), { queued: 1, seen: 1, retried: 0, missed: 0 });
  assert.deepEqual(await run(W1), { queued: 0, seen: 0, retried: 0, missed: 0 });
  assert.equal((await checks(W1)).length, 1);
});

test("only funded stores that may be shown are checked, up to the week's cap", async () => {
  await profile("a.example"); await profile("b.example"); await profile("c.example");
  await profile("unfunded.example", { funded: false });
  await profile("paused.example", { status: "paused" });
  await profile("asked.example");
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@asked.example', 'https://www.asked.example/', 'please', 'approved')`;
  assert.equal(await queueWeek(sql, W1, 2), 2);
  assert.equal(await queueWeek(sql, W1, 2), 0, "the cap is for the week, not the run");
  assert.equal(await queueWeek(sql, W1, 10), 1);
});

test("a store whose removal is approved after it was queued is not visited", async () => {
  await profile("later.example");
  await queueWeek(sql, W1, 10);
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@later.example', 'later.example', 'please', 'approved')`;
  assert.equal(await claim(sql, W1), null);
  assert.equal((await checks(W1))[0].state, "missed");
});

test("a removal request that waits, is verified, was rejected or was merely resolved changes nothing: only an approved one takes the store out", async () => {
  const id = await profile("asked.example");
  const allowed = async () => (await sql`SELECT watch_allowed(site_id) AS ok FROM watch_profiles WHERE id = ${id}`)[0].ok as boolean;
  const [request] = await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@asked.example', 'https://www.asked.example/shop', 'please') RETURNING id, status`;
  assert.equal(request.status, "pending");
  // "resolved" says a request was closed, by a command or a time limit. Nobody approved anything: it is not an approval.
  for (const status of ["pending", "verified", "rejected", "resolved"]) {
    await sql`UPDATE takedown_requests SET status = ${status}, resolved_at = ${status === "resolved" ? new Date() : null} WHERE id = ${request.id}`;
    assert.equal(await allowed(), true, status);
    assert.equal((await sql`SELECT removal_approved('asked.example') AS yes`)[0].yes, false, status);
  }
  assert.equal(await queueWeek(sql, W1, 10), 1, "it is checked while the request waits");
  await sql`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id}`;
  assert.equal(await allowed(), false, "approved");
  assert.equal(await claim(sql, W1), null, "approved: the check that waited is not made");
  assert.equal((await checks(W1))[0].state, "missed");
  // A request for the domain covers the shop on a subdomain of it, and nobody else's.
  const sub = await profile("shop.asked.example"), other = await profile("notasked.example");
  const ok = async (p: string) => (await sql`SELECT watch_allowed(site_id) AS ok FROM watch_profiles WHERE id = ${p}`)[0].ok as boolean;
  assert.deepEqual([await ok(sub), await ok(other)], [false, true]);
  // Where requests have a scope, leaving A/B tracking is not a removal.
  await sql`ALTER TABLE takedown_requests ADD COLUMN scope text NOT NULL DEFAULT 'store'`;
  try {
    await sql`UPDATE takedown_requests SET scope = 'ab' WHERE id = ${request.id}`;
    assert.equal(await allowed(), true, "an approved A/B opt-out leaves the store in Watch");
  } finally { await sql`ALTER TABLE takedown_requests DROP COLUMN scope`; }
});

test("a removal approved while the page is being looked at, or while its check waits for review: nothing seen is kept or approved, and the store is not visited again", async () => {
  const running = await profile("running.example"), waiting = await profile("waiting.example");
  await run(W1); await approve(W1);
  // Week two: one check is taken by a run, the other has been seen and waits for a person.
  await queueWeek(sql, W2, 10);
  const first = (await claim(sql, W2))!, second = (await claim(sql, W2))!;
  const [taken, seen] = first.profileId === running ? [first, second] : [second, first];
  assert.equal(await finish(sql, seen, await look("A new headline")(seen)), true);
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@running.example', 'running.example', 'please', 'approved'), ('owner@waiting.example', 'waiting.example', 'please', 'approved')`;
  // The run comes back with the page it was looking at.
  assert.equal(await finish(sql, taken, await look("A new headline")(taken)), false);
  const [late] = await sql`SELECT state, problem, observation, outcome, lease_id FROM watch_checks WHERE id = ${taken.id}`;
  assert.deepEqual([late.state, late.problem, late.observation, late.outcome, late.lease_id], ["missed", "paused", null, null, null]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_findings WHERE check_id = ${taken.id}`)[0].n, 0);
  assert.equal(await fail(sql, taken, "timeout", false, 0), null, "and a late failure does not put it back in the queue");
  // The one that waited cannot be approved, or rejected, after the fact.
  const drafts = await sql`SELECT id FROM watch_findings WHERE check_id = ${seen.id}`;
  await assert.rejects(decideCheck(sql, seen.id, null, { approve: true, reason: "Looks right", findings: drafts.map((f) => ({ id: f.id, decision: "approve" as const, reason: "Seen on both pages" })) }),
    (e: unknown) => e instanceof WatchReviewError && e.conflict && /no longer be shown/.test(e.message));
  await assert.rejects(decideCheck(sql, seen.id, null, { approve: false, reason: "Not needed" }), WatchReviewError);
  assert.equal((await sql`SELECT state FROM watch_checks WHERE id = ${seen.id}`)[0].state, "in-review");
  // What both stores are compared with is still week one's check, and no later run visits either.
  const last = await sql`SELECT c.week::text AS week FROM watch_profiles p JOIN watch_checks c ON c.id = p.last_check_id WHERE p.id IN ${sql([running, waiting])}`;
  assert.deepEqual(last.map((r) => r.week), [W1, W1]);
  assert.equal(await claim(sql, W2), null);
  assert.deepEqual(await run(W3), { queued: 0, seen: 0, retried: 0, missed: 0 });
});

test("another market is another series, with its own baseline", async () => {
  await profile("two.example"); await run(W1); await approve(W1);
  await profile("two.example", { market: "US" });
  await run(W2, look("Tea on your terms"));
  assert.deepEqual((await checks(W2)).map((c) => c.outcome).sort(), ["baseline", "changed"]);
});

test("a failed look is tried three times in one check, then missed, and leaves the last approved check alone", async () => {
  const id = await profile("slow.example");
  await run(W1); await approve(W1);
  const [{ last_check_id: baseline }] = await sql`SELECT last_check_id FROM watch_profiles WHERE id = ${id}`;
  let looks = 0;
  assert.deepEqual(await run(W2, async () => { looks++; throw new LookError("timeout"); }), { queued: 1, seen: 0, retried: TRIES - 1, missed: 1 });
  assert.equal(looks, TRIES);
  const [missed] = await checks(W2);
  assert.deepEqual([missed.state, missed.attempts, missed.problem], ["missed", TRIES, "timeout"]);
  const [p] = await sql`SELECT last_check_id, last_attempt_at FROM watch_profiles WHERE id = ${id}`;
  assert.equal(p.last_check_id, baseline);
  assert.ok(p.last_attempt_at);
  // The week after is compared with the last one that worked.
  await run(W3, look("Tea on your terms"));
  assert.equal((await checks(W3))[0].previous_id, baseline);
});

test("a run that died gives its check back, and cannot write over the one that took it", async () => {
  await profile("dead.example");
  await queueWeek(sql, W1, 10);
  const first = (await claim(sql, W1))!;
  assert.equal(await claim(sql, W1), null, "held by the first run");
  await sql`UPDATE watch_checks SET lease_until = now() - interval '1 minute'`;
  const second = (await claim(sql, W1))!;
  assert.deepEqual([second.id, second.attempt], [first.id, 2]);
  assert.equal(await finish(sql, first, await look()(first)), false);
  assert.equal(await fail(sql, first, "timeout", true, 0), null);
  assert.equal(await finish(sql, second, await look()(second)), true);
});

test("a run that died, then its store was paused or removed: the check is missed, and the store is not visited again", async () => {
  const paused = await profile("paused.example"), removed = await profile("removed.example");
  await queueWeek(sql, W1, 10);
  const first = (await claim(sql, W1))!, second = (await claim(sql, W1))!;
  // Both runs die while looking. Before the next wakeup one store is paused and the other's removal is approved.
  await sql`UPDATE watch_checks SET lease_until = now() - interval '1 minute'`;
  await sql`UPDATE watch_profiles SET status = 'paused' WHERE id = ${paused}`;
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@removed.example', 'removed.example', 'please', 'approved')`;
  assert.equal(await claim(sql, W1), null, "neither check is taken back");
  const rows = await sql`SELECT state, problem, lease_id, lease_until, attempts FROM watch_checks WHERE week = ${W1}::date ORDER BY id`;
  assert.deepEqual(rows.map((r) => [r.state, r.problem, r.lease_id, r.lease_until, r.attempts]),
    [["missed", "paused", null, null, 1], ["missed", "paused", null, null, 1]]);
  // The dead runs come back with what they saw: nothing is kept, and nothing goes back in the queue.
  for (const dead of [first, second]) {
    assert.equal(await finish(sql, dead, await look()(dead)), false);
    assert.equal(await fail(sql, dead, "timeout", true, 0), null);
  }
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_findings`)[0].n, 0);
  assert.deepEqual(await run(W1), { queued: 0, seen: 0, retried: 0, missed: 0 });
});

test("a check that died on its last try, or was never reached that week, is missed", async () => {
  await profile("gone.example"); await profile("late.example");
  await queueWeek(sql, W1, 10);
  await sql`UPDATE watch_checks SET state = 'running', attempts = ${TRIES}, lease_until = now() - interval '1 minute' WHERE id = (SELECT id FROM watch_checks LIMIT 1)`;
  assert.equal(await settle(sql, W1), 1);
  assert.equal(await settle(sql, W2), 1);
  assert.deepEqual((await checks(W1)).map((c) => c.state), ["missed", "missed"]);
});

test("a store can be watched once two comparable checks are approved; every decision keeps its reason", async () => {
  const id = await profile("tea.example");
  const status = async () => (await sql`SELECT status FROM watch_profiles WHERE id = ${id}`)[0].status;
  await run(W1); await approve(W1);
  assert.equal(await status(), "new");
  await run(W2, look("Tea on your terms"));
  const [check] = await checks(W2);
  const [f] = await sql`SELECT id, fact FROM watch_findings WHERE check_id = ${check.id}`;
  await assert.rejects(decideCheck(sql, check.id, null, { approve: true, reason: "Fine" }), WatchReviewError, "a change left undecided");
  await decideCheck(sql, check.id, null, { approve: true, reason: "Both pages read", findings: [{ id: f.id, decision: "correct", reason: "Clearer", fact: "The headline now says people can stop." }] });
  assert.equal(await status(), "active");
  const said = await sql`SELECT decision, reason, was, became FROM watch_reviews WHERE finding_id = ${f.id}`;
  assert.deepEqual([said[0].decision, said[0].reason, said[0].was.fact, said[0].became.fact], ["correct", "Clearer", f.fact, "The headline now says people can stop."]);
  await assert.rejects(decideCheck(sql, check.id, null, { approve: true, reason: "Again" }), WatchReviewError);
});

test("every change dismissed makes the week unchanged; a rejected check is not compared with", async () => {
  const id = await profile("tea.example");
  await run(W1); await approve(W1);
  await run(W2, look("Tea on your terms")); await approve(W2, "dismiss");
  assert.equal((await checks(W2))[0].outcome, "unchanged");
  const [{ last_check_id: kept }] = await sql`SELECT last_check_id FROM watch_profiles WHERE id = ${id}`;
  await run(W3, look("Half a page"));
  await decideCheck(sql, (await checks(W3))[0].id, null, { approve: false, reason: "A test page, not the store" });
  assert.equal((await sql`SELECT last_check_id FROM watch_profiles WHERE id = ${id}`)[0].last_check_id, kept);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_findings WHERE state = 'draft'`)[0].n, 0);
});

test("an approved change can be withdrawn, with a reason", async () => {
  await profile("tea.example");
  await run(W1); await approve(W1); await run(W2, look("Tea on your terms")); await approve(W2);
  const [f] = await sql`SELECT id FROM watch_findings`;
  await assert.rejects(amendFinding(sql, f.id, null, { withdraw: true, reason: " " }), WatchReviewError);
  await amendFinding(sql, f.id, null, { withdraw: true, reason: "The store showed two versions" });
  assert.equal((await sql`SELECT state FROM watch_findings`)[0].state, "withdrawn");
});

test("nothing here makes or changes a library capture", async () => {
  await profile("tea.example");
  await run(W1); await approve(W1);
  assert.equal((await sql`SELECT (SELECT count(*) FROM captures) + (SELECT count(*) FROM pages) AS n`)[0].n, "0");
});

test("the job is off unless switched on, and refuses a database that is not on this computer", () => {
  assert.match(refusal({ DATABASE_URL: "postgres://localhost/x" })!, /off/);
  assert.match(refusal({ WATCH_SCHEDULE: "true", DATABASE_URL: "postgres://localhost/x" })!, /off/);
  assert.match(refusal({ WATCH_SCHEDULE: "on", DATABASE_URL: "postgres://u@db.example.com/x" })!, /only runs on a database on this computer/);
  assert.match(refusal({ WATCH_SCHEDULE: "on" })!, /only runs/);
  assert.equal(refusal({ WATCH_SCHEDULE: "on", DATABASE_URL: "postgres://127.0.0.1:5432/x" }), null);
});

test("the app's role cannot get round the limit, and watch tables are closed to signed-in Supabase roles", async () => {
  const as = (role: string, q: string) => sql.begin(async (tx) => { await tx.unsafe(`SET LOCAL ROLE ${role}`); await tx.unsafe(q); }).then(() => "allowed", (e: Error) => e.message);
  for (const q of ["INSERT INTO watch_selections DEFAULT VALUES", "UPDATE watch_selections SET active = true", "UPDATE watch_checks SET observation = '{}'", "UPDATE watch_profiles SET funded = true", "DELETE FROM watch_reviews", "DELETE FROM watch_issues"]) {
    assert.match(await as("sectionary_app", q), /permission denied/, q);
  }
  assert.equal(await as("sectionary_app", "SELECT * FROM watch_selections"), "allowed");
  for (const t of ["watch_profiles", "watch_checks", "watch_findings", "watch_reviews", "watch_selections", "watch_issues", "watch_issue_stores", "watch_feedback",
    "watch_selection_spans", "watch_weeks", "watch_week_selections", "watch_admissions", "watch_candidates", "watch_requests", "watch_blocked_hosts", "watch_examples", "watch_store_categories", "watch_shot_removals"]) {
    assert.match(await as("authenticated", `SELECT * FROM ${t}`), /permission denied/, t);
  }
  assert.match(await as("authenticated", "SELECT set_watch(gen_random_uuid(), gen_random_uuid(), 'x', 99)"), /permission denied/);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid WHERE c.relname LIKE 'watch\\_%' AND c.relrowsecurity`;
  // The eight of migration 60, the two the app reads of migration 66 (watch_candidates, watch_requests), the block
  // list's copy of migration 67 (watch_blocked_hosts), and the two of migration 71 (watch_examples, watch_store_categories).
  assert.equal(n, 13);
});

test("two weeks waiting at once report a change once, in the week it was first seen", async () => {
  await profile("tea.example");
  await run(W1); await approve(W1);
  await run(W2, look("Tea on your terms")); await run(W3, look("Tea on your terms"));
  const [second] = await checks(W2), [third] = await checks(W3);
  assert.deepEqual([second.outcome, third.outcome], ["changed", "changed"], "both are compared with the last approved check");
  await assert.rejects(decideCheck(sql, third.id, null, { approve: true, reason: "Out of order" }), (e: WatchReviewError) => e.conflict);
  await approve(W2);
  const [again] = await checks(W3);
  assert.deepEqual([again.outcome, again.previous_id], ["unchanged", second.id]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_findings`)[0].n, 1);
});

test("a later week stays compared with the last approved one when the week between is rejected", async () => {
  await profile("tea.example");
  await run(W1); await approve(W1);
  await run(W2, look("Half a page")); await run(W3, look("Tea on your terms"));
  await decideCheck(sql, (await checks(W2))[0].id, null, { approve: false, reason: "A test page, not the store" });
  const [third] = await checks(W3);
  assert.deepEqual([third.outcome, third.previous_id], ["changed", (await checks(W1))[0].id]);
});

test("an approved empty page keeps the last good check; an approved page too different to compare becomes the new starting point", async () => {
  const W4 = "2026-12-21";
  const id = await profile("tea.example");
  const lastWeek = async () => (await sql`SELECT c.week::text AS week FROM watch_profiles p JOIN watch_checks c ON c.id = p.last_check_id WHERE p.id = ${id}`)[0].week as string;
  // Blocks loaded, none with a heading: the look read nothing to tell a change by.
  const empty: Look = async (c) => ({ ...(await look()(c)), sections: PAGE.map((s) => ({ ...s, headline: null })) });
  const redesign: Look = async (c) => ({ ...(await look()(c)), sections: [
    section("Coffee, matched to you", "Tell us how you take it and we pick the beans."),
    section("How it works", "A short quiz, a first bag, then one a month."),
    section("Roasted this week", "Every bag is roasted in the week it is posted."),
    section("Plans", "One bag, two bags or a box for the office."),
  ] });
  await run(W1); await approve(W1);

  // Week two reads as an empty page and a person approves it as that: week one stays the starting point.
  await run(W2, empty); await run(W3);
  assert.deepEqual((await checks(W2)).map((c) => [c.outcome, c.problem]), [["not-comparable", "empty-page"]]);
  await approve(W2);
  assert.equal(await lastWeek(), W1, "an approved empty page is not what the next week is compared with");
  const [third] = await checks(W3);
  assert.deepEqual([third.outcome, third.previous_id], ["unchanged", (await checks(W1))[0].id], "the week waiting behind it is compared with week one");
  await approve(W3);
  assert.equal(await lastWeek(), W3);

  // Week four is a real redesign, approved as too different: it becomes the starting point, as before.
  await run(W4, redesign);
  assert.deepEqual((await checks(W4)).map((c) => [c.outcome, c.problem]), [["not-comparable", "too-different"]]);
  await approve(W4);
  assert.equal(await lastWeek(), W4);
});

test("the app's role can take every decision a reviewer makes", async () => {
  await profile("tea.example");
  await run(W1); await approve(W1);
  await run(W2, look("Tea on your terms")); await run(W3, look("Tea your way"));
  await sql`SET ROLE sectionary_app`;
  try {
    await approve(W2); await approve(W3);
    const [f] = await sql`SELECT id FROM watch_findings WHERE state = 'approved' LIMIT 1`;
    await amendFinding(sql, f.id, null, { fact: "Plainer words.", reason: "Clearer" });
    await amendFinding(sql, f.id, null, { withdraw: true, reason: "The store showed two versions" });
  } finally { await sql`RESET ROLE`; }
  assert.deepEqual((await checks(W3)).map((c) => [c.state, c.outcome]), [["approved", "changed"]]);
});

// ---- The weekly picture (migration 72) ----

/** A folder of pictures for one test, a look that leaves a (made-up) picture file in it, and whether a key's file is there. */
function pictures() {
  const dir = mkdtempSync(path.join(tmpdir(), "watch-shots-"));
  const store = folderStore(dir);
  const made = path.join(dir, "made.jpg");
  writeFileSync(made, "not a real picture: the job never opens it");
  const pictured = (headline?: string): Look => async (c) => {
    const key = shotKey(c);
    await store.put(key, made);
    const seen = await look(headline)(c);
    return { ...seen, shot: { key, width: 2880, height: 4000 }, sections: seen.sections.map((s, i) => ({ ...s, box: { top: i * 1000, height: 1000 } })) };
  };
  return { dir, store, pictured, has: (key: string) => existsSync(path.join(dir, key)), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const shots = () => sql`SELECT c.id, c.week::text AS week, c.state, c.shot_key, c.shot_width, c.shot_height, c.observation FROM watch_checks c ORDER BY c.week, c.id`;
const listed = async () => (await sql`SELECT key FROM watch_shot_removals ORDER BY key`).map((r) => r.key as string);

test("a check keeps its picture beside what it saw, and each change says which section of each page it is about", async () => {
  const p = pictures();
  try {
    await profile("tea.example");
    await runWeek(sql, { week: W1, look: p.pictured(), cap: 10, waitMinutes: 0, shots: p.store }); await approve(W1);
    await runWeek(sql, { week: W2, look: p.pictured("Tea on your terms"), cap: 10, waitMinutes: 0, shots: p.store });
    const [one, two] = await shots();
    assert.match(one.shot_key, /^watch\/[0-9a-f-]{36}\/2026-11-30\/[0-9a-f-]{36}-1\.jpg$/);
    assert.notEqual(one.shot_key, two.shot_key);
    assert.deepEqual([two.shot_width, two.shot_height], [2880, 4000]);
    assert.ok(p.has(one.shot_key) && p.has(two.shot_key));
    assert.equal("shot" in two.observation, false, "the key is not inside what was seen");
    assert.deepEqual(two.observation.sections[1].box, { top: 1000, height: 1000 }, "where each section sits is");
    const [f] = await sql`SELECT kind, before_section, after_section FROM watch_findings WHERE check_id = ${two.id}`;
    assert.deepEqual({ ...f }, { kind: "headline", before_section: 0, after_section: 0 });
    assert.deepEqual(await listed(), []);
  } finally { p.done(); }
});

test("a look without a picture is kept in words only", async () => {
  await profile("tea.example");
  await run(W1);
  const [c] = await shots();
  assert.deepEqual([c.state, c.shot_key, c.shot_width, c.shot_height], ["in-review", null, null, null]);
});

test("a rejected check lets go of its picture at once, and the next run deletes the file", async () => {
  const p = pictures();
  try {
    await profile("tea.example");
    await runWeek(sql, { week: W1, look: p.pictured(), cap: 10, waitMinutes: 0, shots: p.store });
    const [{ id, shot_key: key }] = await shots();
    await decideCheck(sql, id, null, { approve: false, reason: "A cookie wall, not the store" });
    assert.equal((await shots())[0].shot_key, null);
    assert.deepEqual(await listed(), [key]);
    assert.ok(p.has(key), "the file waits for the job");
    assert.deepEqual(await sweepShots(sql, p.store, { week: W1 }), { cleared: 0, removed: 1, failed: 0 });
    assert.equal(p.has(key), false);
    assert.deepEqual(await listed(), []);
  } finally { p.done(); }
});

test("deleting a store's profile deletes its pictures; a file that cannot be removed stays listed and is tried again", async () => {
  const p = pictures();
  try {
    const id = await profile("tea.example");
    await runWeek(sql, { week: W1, look: p.pictured(), cap: 10, waitMinutes: 0, shots: p.store }); await approve(W1);
    await runWeek(sql, { week: W2, look: p.pictured(), cap: 10, waitMinutes: 0, shots: p.store });
    const keys = (await shots()).map((c) => c.shot_key as string).sort();
    await sql`DELETE FROM watch_profiles WHERE id = ${id}`;
    assert.deepEqual(await listed(), keys);
    const broken = { put: p.store.put, remove: async () => { throw new Error("storage is down"); } };
    assert.deepEqual(await sweepShots(sql, broken, { week: W2 }), { cleared: 0, removed: 0, failed: 2 });
    assert.deepEqual(await listed(), keys, "still listed");
    assert.deepEqual(await sweepShots(sql, p.store, { week: W2 }), { cleared: 0, removed: 2, failed: 0 });
    assert.ok(keys.every((k) => !p.has(k)));
  } finally { p.done(); }
});

test("a store whose removal is approved keeps no picture", async () => {
  const p = pictures();
  try {
    await profile("tea.example"); await profile("other.example");
    await runWeek(sql, { week: W1, look: p.pictured(), cap: 10, waitMinutes: 0, shots: p.store }); await approve(W1);
    await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@tea.example', 'tea.example', 'please', 'approved')`;
    assert.deepEqual(await sweepShots(sql, p.store, { week: W1 }), { cleared: 1, removed: 1, failed: 0 });
    const left = await sql`SELECT s.host, c.shot_key FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id ORDER BY s.host`;
    assert.equal(left.find((r) => r.host === "tea.example")!.shot_key, null);
    assert.ok(p.has(left.find((r) => r.host === "other.example")!.shot_key), "another store's picture is not touched");
  } finally { p.done(); }
});

test("pictures older than the history shows are deleted, but not the last approved check's nor the one a kept week is compared with", async () => {
  const p = pictures();
  try {
    await profile("tea.example"); await profile("quiet.example");
    const go = async (week: string, headline?: string) => { await runWeek(sql, { week, look: p.pictured(headline), cap: 10, waitMinutes: 0, shots: p.store }); await approve(week); };
    await go(W1); await go(W2, "Tea on your terms"); await go(W3, "Tea, your way");
    // Keeping one week, seen from three weeks after W3: all three are old. W3 is each profile's last approved check.
    assert.deepEqual(await sweepShots(sql, p.store, { week: "2027-01-04", keepWeeks: 1 }), { cleared: 4, removed: 4, failed: 0 });
    assert.deepEqual((await shots()).map((c) => [c.week, c.shot_key !== null]), [[W1, false], [W1, false], [W2, false], [W2, false], [W3, true], [W3, true]]);
    // Seen from the week after W3, keeping one week: W3 is in the window and was compared with W2, so W2 stays too.
    await sql`DELETE FROM watch_profiles`; await sql`DELETE FROM sites`;
    await sweepShots(sql, p.store, { week: W3 });
    await profile("tea.example");
    await go(W1); await go(W2, "Tea on your terms"); await go(W3, "Tea, your way");
    assert.deepEqual(await sweepShots(sql, p.store, { week: "2026-12-21", keepWeeks: 1 }), { cleared: 1, removed: 1, failed: 0 });
    assert.deepEqual((await shots()).map((c) => [c.week, c.shot_key !== null]), [[W1, false], [W2, true], [W3, true]]);
    await assert.rejects(sweepShots(sql, p.store, { week: W3, keepWeeks: 0 }), /at least 1/);
  } finally { p.done(); }
});

test("a picture whose check was not written is taken away again", async () => {
  const p = pictures();
  try {
    await profile("tea.example");
    let key = "";
    const gone: Look = async (c) => {
      const seen = await p.pictured()(c);
      key = seen.shot!.key;
      // The store's removal is approved while the page is being looked at.
      await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@tea.example', 'tea.example', 'please', 'approved')`;
      return seen;
    };
    const r = await runWeek(sql, { week: W1, look: gone, cap: 10, waitMinutes: 0, shots: p.store });
    assert.equal(r.seen, 0);
    assert.ok(key && !p.has(key), "no file is left that no check names");
    assert.equal((await shots())[0].shot_key, null);
  } finally { p.done(); }
});

test("only a check that saw a page can have a picture, it is all three values or none, and a key is never an address", async () => {
  const id = await profile("tea.example");
  await queueWeek(sql, W1, 10);
  const set = (q: string) => sql.unsafe(q).then(() => "allowed", (e: Error) => e.message);
  // On a check that saw nothing the picture does not stick: it is dropped in the same statement.
  await set("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 10, shot_height = 10");
  assert.equal((await shots())[0].shot_key, null, "queued");
  await sql`UPDATE watch_checks SET state = 'missed', problem = 'timeout'`;
  await set("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 10, shot_height = 10");
  assert.equal((await shots())[0].shot_key, null, "missed");
  assert.match(await set(`INSERT INTO watch_checks (profile_id, week, state, problem, shot_key, shot_width, shot_height) VALUES ('${id}', '2026-12-07', 'missed', 'timeout', 'watch/a/b.jpg', 10, 10)`), /watch_checks_shot_seen/, "nor can one be made with it");
  await sql`DELETE FROM watch_checks`;
  await run(W1);
  assert.match(await set("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg'"), /watch_checks_shot_whole/);
  for (const key of ["https://cdn.example/a.jpg", "/watch/a.jpg", "watch/../a.jpg", "watch/a.png", "Watch/a.jpg"])
    assert.match(await set(`UPDATE watch_checks SET shot_key = '${key}', shot_width = 10, shot_height = 10`), /shot_key_check/, key);
  assert.match(await set("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 10, shot_height = 65001"), /shot_height_check/);
  assert.equal(await set("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 10, shot_height = 10"), "allowed");
  // A check that goes back to being missed lets go of it, whatever statement does that.
  await sql`UPDATE watch_checks SET state = 'missed', problem = 'timeout', outcome = NULL`;
  assert.equal((await shots())[0].shot_key, null);
  assert.deepEqual(await listed(), ["watch/a/b.jpg"]);
});

test("the app's role reads a check's picture key and can neither set it nor touch the list of pictures to delete", async () => {
  await profile("tea.example");
  await run(W1);
  const as = (q: string) => sql.begin(async (tx) => { await tx.unsafe("SET LOCAL ROLE sectionary_app"); await tx.unsafe(q); }).then(() => "allowed", (e: Error) => e.message);
  assert.equal(await as("SELECT shot_key, shot_width, shot_height FROM watch_checks"), "allowed");
  assert.match(await as("UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 1, shot_height = 1"), /permission denied/);
  for (const q of ["SELECT * FROM watch_shot_removals", "DELETE FROM watch_shot_removals", "INSERT INTO watch_shot_removals (key) VALUES ('watch/a/b.jpg')"]) assert.match(await as(q), /permission denied/, q);
  // And yet its rejecting a check lists the picture, through the trigger.
  await sql`UPDATE watch_checks SET shot_key = 'watch/a/b.jpg', shot_width = 1, shot_height = 1`;
  assert.equal(await as("UPDATE watch_checks SET state = 'rejected', updated_at = now()"), "allowed");
  assert.deepEqual(await listed(), ["watch/a/b.jpg"]);
  await sql`DELETE FROM watch_shot_removals`;
});

test("made-up pages may name a drawn picture beside them; without a place to keep it they are read in words only", async () => {
  const p = pictures();
  const pages = mkdtempSync(path.join(tmpdir(), "watch-pages-"));
  try {
    await profile("tea.example");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.join(pages, W1));
    writeFileSync(path.join(pages, W1, "tea.example.jpg"), "a drawn page");
    const page = (file: string) => JSON.stringify({ sections: PAGE.map((s, i) => ({ ...s, box: { top: i * 500, height: 500 } })), shot: { file, width: 2880, height: 2000 } });
    writeFileSync(path.join(pages, W1, "tea.example.json"), page("tea.example.jpg"));
    await runWeek(sql, { week: W1, look: fixtureLook(pages), cap: 10, waitMinutes: 0 });
    let [c] = await shots();
    assert.equal(c.shot_key, null);
    assert.ok(c.observation.sections.every((s: SeenSection) => s.box === undefined), "no place on a picture that was not kept");
    await sql`DELETE FROM watch_checks`;
    await runWeek(sql, { week: W1, look: fixtureLook(pages, p.store), cap: 10, waitMinutes: 0, shots: p.store });
    [c] = await shots();
    assert.ok(c.shot_key && p.has(c.shot_key));
    assert.deepEqual(c.observation.sections[2].box, { top: 1000, height: 500 });
    await sql`DELETE FROM watch_checks`;
    writeFileSync(path.join(pages, W1, "tea.example.json"), page("../elsewhere.jpg"));
    const r = await runWeek(sql, { week: W1, look: fixtureLook(pages, p.store), cap: 10, waitMinutes: 0, shots: p.store });
    assert.equal(r.seen, 0, "a picture outside the page's own folder is not read");
  } finally { p.done(); rmSync(pages, { recursive: true, force: true }); }
});

// ---- Handing a picture out (web/src/server/watch-shots.ts) ----

async function account(email: string, ...watched: string[]) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan) VALUES (${id}, ${`${id.slice(0, 8)}-${email}`}, 'pro')`;
  for (const p of watched) await sql`INSERT INTO watch_selections (user_id, profile_id, goal) VALUES (${id}, ${p}, 'increase-paid-subscriptions')`;
  return id;
}
const checkOf = async (profileId: string, week: string) => (await sql`SELECT id, shot_key FROM watch_checks WHERE profile_id = ${profileId} AND week = ${week}::date`)[0] as { id: string; shot_key: string | null };

test("a picture is handed only to an account that watches the store, and only for a check a person approved", async () => {
  const p = pictures();
  try {
    const tea = await profile("tea.example"), other = await profile("other.example"), plain = await profile("plain.example");
    const go = (week: string, headline?: string) => runWeek(sql, { week, look: async (c) => (c.profileId === plain ? look(headline)(c) : p.pictured(headline)(c)), cap: 10, waitMinutes: 0, shots: p.store });
    await go(W1); await approve(W1);
    await go(W2, "Tea on your terms");
    const watcher = await account("watcher@studio.test", tea, plain), stranger = await account("stranger@studio.test", other);
    const approved = await checkOf(tea, W1), waiting = await checkOf(tea, W2), theirs = await checkOf(other, W1), wordsOnly = await checkOf(plain, W1);
    assert.equal(await shotFor(sql, watcher, tea, approved.id), approved.shot_key);
    assert.equal(await shotFor(sql, watcher, tea, waiting.id), null, "a check waiting for review");
    assert.equal(await shotFor(sql, stranger, tea, approved.id), null, "an account that does not watch the store");
    assert.equal(await shotFor(sql, watcher, other, theirs.id), null, "a store the account does not watch");
    assert.equal(await shotFor(sql, watcher, tea, theirs.id), null, "another store's check under a store it does watch");
    assert.equal(await shotFor(sql, stranger, other, approved.id), null, "and the other way round");
    assert.equal(await shotFor(sql, watcher, plain, wordsOnly.id), null, "a check with no picture");
    assert.equal(await shotFor(sql, watcher, tea, crypto.randomUUID()), null, "no such check");

    const file = await openShot(p.dir, approved.shot_key!);
    assert.ok(file && file.size > 0);
    await file.body.cancel();
    for (const key of ["../made.jpg", "/etc/hosts", "made.jpg/../../x.jpg", "watch/nothing/here.jpg", "made.JPG", ""]) assert.equal(await openShot(p.dir, key), null, key);

    await sql`UPDATE watch_selections SET active = false, ended_at = now() WHERE user_id = ${watcher} AND profile_id = ${tea}`;
    assert.equal(await shotFor(sql, watcher, tea, approved.id), null, "it stopped watching");
    await sql`UPDATE watch_selections SET active = true, ended_at = NULL WHERE user_id = ${watcher} AND profile_id = ${tea}`;
    await sql`UPDATE watch_profiles SET status = 'unavailable' WHERE id = ${tea}`;
    assert.equal(await shotFor(sql, watcher, tea, approved.id), null, "the store is unavailable");
    await sql`UPDATE watch_profiles SET status = 'new' WHERE id = ${tea}`;
    assert.equal(await shotFor(sql, watcher, tea, approved.id), approved.shot_key);
    await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@tea.example', 'tea.example', 'please', 'approved')`;
    assert.equal(await shotFor(sql, watcher, tea, approved.id), null, "the store's removal was approved, before any sweep ran");
    await decideCheck(sql, theirs.id, null, { approve: false, reason: "Not the store" }).catch(() => {});
  } finally { p.done(); }
});

test("the history names a picture only for an approved week, and says where each change is on both pages", async () => {
  const p = pictures();
  try {
    const tea = await profile("tea.example");
    const go = (week: string, headline?: string) => runWeek(sql, { week, look: p.pictured(headline), cap: 10, waitMinutes: 0, shots: p.store });
    await go(W1); await approve(W1);
    await go(W2, "Tea on your terms"); await approve(W2);
    await go(W3, "Tea, your way");
    const watcher = await account("watcher@studio.test", tea), stranger = await account("stranger@studio.test");
    const one = await checkOf(tea, W1), two = await checkOf(tea, W2);
    const now = new Date(`${W3}T12:00:00Z`);

    const h = (await readHistory(sql, watcher, tea, now, p.dir))!;
    const [w3, w2, w1] = h.weeks;
    assert.deepEqual([w3.week, w3.state, w3.shot, w3.beforeShot], [W3, "pending", null, null], "a week waiting for review shows no picture");
    assert.equal(w3.findings.length, 0);
    assert.deepEqual(w2.shot, { url: `/api/watch/${tea}/shots/${two.id}`, width: 2880, height: 4000 });
    assert.deepEqual(w2.beforeShot, { url: `/api/watch/${tea}/shots/${one.id}`, width: 2880, height: 4000 });
    assert.deepEqual(w2.findings.map((f) => [f.kind, f.beforeBox, f.afterBox]), [["headline", { top: 0, height: 1000 }, { top: 0, height: 1000 }]]);
    assert.deepEqual([w1.state, w1.shot?.url, w1.beforeShot], ["baseline", `/api/watch/${tea}/shots/${one.id}`, null]);
    for (const key of [one.shot_key!, two.shot_key!, ".jpg"]) assert.ok(!JSON.stringify(h).includes(key), "no storage key anywhere in the answer");

    // With nowhere to serve pictures from, none is named, and no place on one.
    const bare = (await readHistory(sql, watcher, tea, now, null))!;
    assert.ok(bare.weeks.every((w) => w.shot === null && w.beforeShot === null));
    assert.deepEqual(bare.weeks[1].findings.map((f) => [f.beforeBox, f.afterBox]), [[null, null]]);
    assert.equal(await readHistory(sql, stranger, tea, now, p.dir), null);

    // The earlier check lost its picture (too old, say): the change still shows on this week's alone.
    await sql`UPDATE watch_checks SET shot_key = NULL, shot_width = NULL, shot_height = NULL WHERE id = ${one.id}`;
    const later = (await readHistory(sql, watcher, tea, now, p.dir))!.weeks[1];
    assert.deepEqual([later.beforeShot, later.findings[0].beforeBox, later.findings[0].afterBox], [null, null, { top: 0, height: 1000 }]);
  } finally { p.done(); }
});

test("a reviewer gets the pictures of a check that waits and of the one it is compared with, and no others", async () => {
  const p = pictures();
  try {
    const tea = await profile("tea.example"), other = await profile("other.example");
    const go = (week: string, headline?: string) => runWeek(sql, { week, look: p.pictured(headline), cap: 10, waitMinutes: 0, shots: p.store });
    await go(W1); await approve(W1);
    await go(W2, "Tea on your terms"); await approve(W2);
    await go(W3, "Tea, your way");
    const one = await checkOf(tea, W1), two = await checkOf(tea, W2), three = await checkOf(tea, W3), theirs = await checkOf(other, W3);

    assert.equal(await shotForReview(sql, three.id), three.shot_key, "the check that waits");
    assert.equal(await shotForReview(sql, two.id), two.shot_key, "the check it is compared with");
    assert.equal(await shotForReview(sql, one.id), null, "an older approved check, which nothing waiting is compared with");
    assert.equal(await shotForReview(sql, crypto.randomUUID()), null, "no such check");

    const all = await reviewShots(sql, [one.id, two.id, three.id, theirs.id], p.dir);
    assert.deepEqual([...all.keys()].sort(), [three.id, theirs.id].sort(), "only checks that wait");
    const mine = all.get(three.id)!;
    assert.deepEqual(mine.shot, { url: `/api/reviews/watch/${three.id}/shot`, width: 2880, height: 4000 });
    assert.deepEqual(mine.beforeShot, { url: `/api/reviews/watch/${two.id}/shot`, width: 2880, height: 4000 });
    assert.deepEqual([...mine.boxes.values()], [{ beforeBox: { top: 0, height: 1000 }, afterBox: { top: 0, height: 1000 } }]);
    assert.deepEqual([all.get(theirs.id)!.shot?.url, all.get(theirs.id)!.beforeShot], [`/api/reviews/watch/${theirs.id}/shot`, `/api/reviews/watch/${(await checkOf(other, W2)).id}/shot`].map((u, i) => (i ? { url: u, width: 2880, height: 4000 } : u)));
    for (const key of [two.shot_key!, three.shot_key!, ".jpg"]) assert.ok(!JSON.stringify([...all.values()].map((v) => [v.shot, v.beforeShot])).includes(key), "no storage key in what is named");
    assert.equal((await reviewShots(sql, [three.id], null)).size, 0, "nowhere to serve pictures from");

    // The earlier check lost its picture: the change is still placed on this week's alone.
    await sql`UPDATE watch_checks SET shot_key = NULL, shot_width = NULL, shot_height = NULL WHERE id = ${two.id}`;
    const alone = (await reviewShots(sql, [three.id], p.dir)).get(three.id)!;
    assert.deepEqual([alone.beforeShot, ...alone.boxes.values()], [null, { beforeBox: null, afterBox: { top: 0, height: 1000 } }]);
    assert.equal(await shotForReview(sql, two.id), null);

    // Once decided, the review path gives nothing more: the approved week is the watcher's route's to serve.
    await approve(W3);
    assert.equal(await shotForReview(sql, three.id), null, "approved, and nothing waits after it");
    assert.equal((await reviewShots(sql, [three.id], p.dir)).size, 0);

    // A store taken down is not pictured for anyone.
    await go("2026-12-21", "Tea for one");
    const four = await checkOf(tea, "2026-12-21");
    assert.equal(await shotForReview(sql, four.id), four.shot_key);
    await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@tea.example', 'tea.example', 'please', 'approved')`;
    assert.equal(await shotForReview(sql, four.id), null);
    assert.equal(await shotForReview(sql, three.id), null);
    assert.equal((await reviewShots(sql, [four.id], p.dir)).size, 0);
  } finally { p.done(); }
});

test("pictures are served from WATCH_SHOTS_DIR, and from nowhere when it is not set", () => {
  assert.equal(shotsDir({}), null);
  assert.equal(shotsDir({ WATCH_SHOTS_DIR: "  " }), null);
  assert.equal(shotsDir({ WATCH_SHOTS_DIR: " /var/blimp/watch-shots " }), "/var/blimp/watch-shots");
});
