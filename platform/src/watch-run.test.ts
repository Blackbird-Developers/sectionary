// npm test: Competitor Watch's weekly job and a person's decisions (migration 60), on a real Postgres (PGlite, every migration).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { claim, fail, finish, LookError, queueWeek, refusal, runWeek, settle, TRIES, type Look } from "./watch-run.js";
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
beforeEach(async () => { await sql`DELETE FROM sites`; await sql`DELETE FROM takedown_requests`; });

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
    "watch_selection_spans", "watch_weeks", "watch_week_selections", "watch_admissions", "watch_candidates", "watch_requests", "watch_blocked_hosts", "watch_examples", "watch_store_categories"]) {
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
