// npm test: publishing Competitor Watch's weekly issues (migration 63), on a real Postgres (PGlite, every migration).
// A week's cutoff is the Monday after it, 00:00 UTC; the list comes from the history of what was watched, is frozen
// once, and the issues are built from the frozen list alone, for accounts still in the pilot. Two runs at the same
// instant are in watch-concurrency.test.ts.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb } from "./local-db.js";
import { lastEndedWeek, limitOf, refusal, report } from "./watch-publish.js";
import { buildIssues, freezeWeek, publishWeek } from "../../web/src/server/watch-issues.ts";

let local: Awaited<ReturnType<typeof startLocalDb>>;
let sql: postgres.Sql;
/** The week of 7 to 13 December, frozen at 14 December 00:00 UTC, and the week of 14 to 20 December, frozen at 21 December 00:00 UTC. */
const WEEK = "2026-12-07", NEXT = "2026-12-14";
/** A moment after both cutoffs: when the runs below happen. */
const LATER = new Date("2026-12-22T10:00:00Z");
const GOAL = "increase-paid-subscriptions";

async function person(name: string, over: { plan?: string; pilot?: boolean } = {}) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan, trial_ends_at, watch_pilot) VALUES (${id}, ${`${name}@studio.test`}, ${over.plan ?? "pro"}, now() - interval '1 day', ${over.pilot ?? true})`;
  return id;
}
async function store(host: string) {
  const [s] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://${host}`}) RETURNING id`;
  const [p] = await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${s.id}, ${`https://${host}/`}, 'IE', true, 'active') RETURNING id`;
  return p.id as string;
}
/** Watches the store, as the app does, and says the watching began at `since`. */
async function watch(user: string, profile: string, since: string, replace: string | null = null) {
  assert.equal((await sql`SELECT set_watch(${user}, ${profile}, ${GOAL}, 5, ${replace}) AS r`)[0].r, "watching");
  await sql`UPDATE watch_selections SET started_at = ${since} WHERE user_id = ${user} AND profile_id = ${profile}`;
}
/** Stops watching, as the app does, and says it ended at `at`. */
async function stop(user: string, profile: string, at: string) {
  assert.equal((await sql`SELECT stop_watch(${user}, ${profile}) AS r`)[0].r, true);
  await sql`UPDATE watch_selection_spans SET ended_at = ${at} WHERE user_id = ${user} AND profile_id = ${profile} AND ended_at = (SELECT max(ended_at) FROM watch_selection_spans WHERE user_id = ${user} AND profile_id = ${profile})`;
}
const issueOf = async (user: string, week: string) =>
  (await sql`SELECT x.profile_id FROM watch_issues i JOIN watch_issue_stores x ON x.issue_id = i.id WHERE i.user_id = ${user} AND i.week = ${week}::date ORDER BY x.position`).map((r) => r.profile_id as string);
const issues = async (week: string) => (await sql`SELECT count(*)::int AS n FROM watch_issues WHERE week = ${week}::date`)[0].n as number;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql.end(); await local.stop(); });
beforeEach(async () => {
  await sql`DELETE FROM watch_weeks`;
  await sql`DELETE FROM watch_issues`;
  await sql`DELETE FROM sites`;
  await sql`DELETE FROM users`;
  await sql`DELETE FROM auth.users`;
});

test("the list is what was watched when the Monday after the week came, 00:00 UTC: at that instant or after waits a week, stopped at it or after still counts", async () => {
  const a = await person("a");
  const [before_, justBefore, onTheDot, after_, stoppedAfter, stoppedOnTheDot, stoppedBefore] =
    await Promise.all(["before", "just-before", "dot", "after", "stopped-after", "stopped-dot", "stopped-before"].map((h) => store(`${h}.example`)));
  // Three that were stopped, one at a time, so the account never holds more than five at once.
  await watch(a, stoppedAfter, "2026-12-02T09:00:00Z");
  await stop(a, stoppedAfter, "2026-12-15T12:00:00Z");
  await watch(a, stoppedOnTheDot, "2026-12-03T09:00:00Z");
  await stop(a, stoppedOnTheDot, "2026-12-14T00:00:00Z");
  await watch(a, stoppedBefore, "2026-12-04T09:00:00Z");
  await stop(a, stoppedBefore, "2026-12-13T23:59:59Z");
  await watch(a, before_, "2026-12-01T09:00:00Z");
  await watch(a, justBefore, "2026-12-13T23:59:59Z");
  await watch(a, onTheDot, "2026-12-14T00:00:00Z");
  await watch(a, after_, "2026-12-14T00:00:01Z");

  const r = await publishWeek(sql, WEEK, LATER);
  assert.deepEqual([r.frozen, r.accounts, r.stores, r.made, r.issues, r.left, r.skipped], [true, 1, 4, 1, 1, 0, 0]);
  assert.deepEqual(await issueOf(a, WEEK), [before_, stoppedAfter, stoppedOnTheDot, justBefore],
    "the longest watched first; taken a second before the cutoff is in, taken at the cutoff is not; stopped at the cutoff still counts, stopped a second before does not");
  assert.equal((await sql`SELECT cutoff_at FROM watch_weeks WHERE week = ${WEEK}::date`)[0].cutoff_at.toISOString(), "2026-12-14T00:00:00.000Z", "the cutoff kept with the week is the Monday after it");
  // The week after: the two taken at the cutoff and a second after it are in, the two stopped during it are out.
  await publishWeek(sql, NEXT, LATER);
  assert.deepEqual(await issueOf(a, NEXT), [before_, justBefore, onTheDot, after_]);
});

test("two accounts on one store, a run that dies after the first, a swap, and the run again: two issues, and the swap is in neither", async () => {
  const a = await person("a"), b = await person("b");
  const shared = await store("shared.example"), other = await store("other.example");
  await watch(a, shared, "2026-12-01T09:00:00Z");
  await watch(b, shared, "2026-12-02T09:00:00Z");

  let seen = 0;
  await assert.rejects(publishWeek(sql, WEEK, LATER, { each: () => { if (++seen === 2) throw new Error("the run died"); } }), /the run died/);
  assert.equal(await issues(WEEK), 1, "one account has its issue, the other not yet");

  // After the cutoff, and after the run that died: the second account swaps its store.
  const second = (await issueOf(a, WEEK)).length ? b : a;
  assert.equal((await sql`SELECT set_watch(${second}, ${other}, ${GOAL}, 5, ${shared}) AS r`)[0].r, "watching");

  const again = await publishWeek(sql, WEEK, LATER);
  assert.deepEqual([again.frozen, again.accounts, again.made, again.issues, again.left, again.skipped], [false, 2, 1, 2, 0, 0]);
  assert.deepEqual([await issueOf(a, WEEK), await issueOf(b, WEEK)], [[shared], [shared]], "each has the store it watched at the cutoff");
  const third = await publishWeek(sql, WEEK, LATER);
  assert.deepEqual([third.made, third.issues], [0, 2], "and a third run adds nothing");
  // The swap counts from the week it was made in onwards: a later week has the new store.
  assert.deepEqual((await sql`SELECT profile_id FROM watch_selection_spans WHERE user_id = ${second} AND ended_at IS NULL`).map((r) => r.profile_id), [other]);
});

test("a cutoff that was missed is made up from the history: a store stopped and taken again still counts for the week it was watched in", async () => {
  const a = await person("a");
  const p = await store("again.example");
  await watch(a, p, "2026-12-01T09:00:00Z");
  await stop(a, p, "2026-12-16T09:00:00Z");
  await watch(a, p, "2026-12-22T09:00:00Z");   // taken again, after both cutoffs: the selection's own dates now say 22 December
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_selection_spans WHERE user_id = ${a}`)[0].n, 2);

  // Nobody ran the command for either week. Run now, weeks late:
  await publishWeek(sql, WEEK, new Date("2027-01-20T10:00:00Z"));
  await publishWeek(sql, NEXT, new Date("2027-01-20T10:00:00Z"));
  assert.deepEqual(await issueOf(a, WEEK), [p], "watched at the cutoff of 14 December");
  assert.deepEqual(await issueOf(a, NEXT), [], "not watched at the cutoff of 21 December: stopped on the 16th, taken again on the 22nd");
  assert.equal(await issues(NEXT), 0, "and an account that watched nothing at the cutoff has no issue");
});

test("only accounts in the pilot, and as many stores as the plan allows, the longest watched", async () => {
  const pro = await person("pro"), free = await person("free", { plan: "free" }), outside = await person("outside", { pilot: false });
  const [one, two] = [await store("one.example"), await store("two.example")];
  for (const who of [pro, free, outside]) {
    await watch(who, two, "2026-12-01T09:00:00Z");
    await watch(who, one, "2026-12-02T09:00:00Z");
  }
  const r = await publishWeek(sql, WEEK, LATER);
  assert.deepEqual([r.accounts, r.stores, r.made], [2, 3, 2]);
  assert.deepEqual([await issueOf(pro, WEEK), await issueOf(free, WEEK), await issueOf(outside, WEEK)], [[two, one], [two], []]);
});

test("an account taken out of the pilot after the list was frozen gets no issue, on the run that follows or any later one; the other account gets its one", async () => {
  const a = await person("a"), b = await person("b");
  const shared = await store("shared.example");
  await watch(a, shared, "2026-12-01T09:00:00Z");
  await watch(b, shared, "2026-12-02T09:00:00Z");

  // The run stops after one issue. The list is frozen with both accounts in it.
  const first = await publishWeek(sql, WEEK, LATER, { limit: 1 });
  assert.deepEqual([first.frozen, first.accounts, first.made, first.issues, first.left, first.skipped], [true, 2, 1, 1, 1, 0]);
  const has = (await issueOf(a, WEEK)).length ? a : b, waits = has === a ? b : a;

  // Before the run is finished, the account still waiting is taken out of the pilot.
  await sql`UPDATE users SET watch_pilot = false WHERE id = ${waits}`;
  for (const run of [1, 2]) {
    const r = await publishWeek(sql, WEEK, LATER);
    assert.deepEqual([r.frozen, r.made, r.issues, r.left, r.skipped], [false, 0, 1, 0, 1], `run ${run} after the account was taken out`);
  }
  assert.deepEqual([await issueOf(has, WEEK), await issueOf(waits, WEEK)], [[shared], []], "one private issue, and none for the account taken out");
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_issues WHERE user_id = ${waits}`)[0].n, 0);
  assert.equal(report({ week: WEEK, frozen: false, accounts: 2, stores: 2, made: 0, issues: 1, left: 0, skipped: 1 }),
    "Week of 2026-12-07: list was frozen before (2 accounts, 2 stores). 0 issues made, 1 in all. 1 account skipped: no longer in the pilot.");

  // Taken out before the list is frozen, an account is not in the list at all.
  const c = await person("c"), d = await person("d", { pilot: false });
  await watch(c, shared, "2026-12-08T09:00:00Z");
  await watch(d, shared, "2026-12-08T09:00:00Z");
  const next = await publishWeek(sql, NEXT, LATER);
  assert.deepEqual([next.accounts, next.made, next.skipped], [2, 2, 0], "the two in the pilot now; the two outside it are not listed");
  assert.deepEqual([await issueOf(waits, NEXT), await issueOf(d, NEXT)], [[], []]);
});

test("--limit stops a run after that many issues, and the same command finishes it: two accounts, three runs, two issues", async () => {
  const a = await person("a"), b = await person("b");
  const shared = await store("shared.example");
  await watch(a, shared, "2026-12-01T09:00:00Z");
  await watch(b, shared, "2026-12-02T09:00:00Z");

  const one = await publishWeek(sql, WEEK, LATER, { limit: 1 });
  assert.deepEqual([one.frozen, one.made, one.issues, one.left], [true, 1, 1, 1]);
  assert.equal(report(one), "Week of 2026-12-07: list frozen now (2 accounts, 2 stores). 1 issue made, 1 in all. 1 account still to do: run it again.");
  const two = await publishWeek(sql, WEEK, LATER, { limit: 1 });
  assert.deepEqual([two.frozen, two.made, two.issues, two.left], [false, 1, 2, 0]);
  const three = await publishWeek(sql, WEEK, LATER, { limit: 1 });
  assert.deepEqual([three.frozen, three.made, three.issues, three.left], [false, 0, 2, 0]);
  assert.deepEqual([await issueOf(a, WEEK), await issueOf(b, WEEK)], [[shared], [shared]]);
  assert.equal(await issues(WEEK), 2, "exactly two private issues");

  assert.deepEqual([limitOf(undefined), limitOf("1"), limitOf("25"), limitOf("0"), limitOf("-1"), limitOf("1.5"), limitOf("two")], [undefined, 1, 25, null, null, null, null]);
});

test("a week is refused before its cutoff, a date that is no Monday is refused, and the command is off unless switched on", async () => {
  await assert.rejects(freezeWeek(sql, WEEK, new Date("2026-12-13T23:59:59Z")), /before its cutoff/);
  await assert.rejects(freezeWeek(sql, "2026-12-08", LATER), /not a Monday/);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_weeks`)[0].n, 0);
  assert.deepEqual(await buildIssues(sql, WEEK), { made: 0, skipped: 0, left: 0 }, "a week that is not frozen has no issues to build");

  const on = { WATCH_PUBLISH: "on", DATABASE_URL: "postgres://x@127.0.0.1/x" };
  assert.match(refusal({ DATABASE_URL: on.DATABASE_URL }, WEEK, LATER)!, /off/);
  assert.match(refusal({ WATCH_PUBLISH: "true", DATABASE_URL: on.DATABASE_URL }, WEEK, LATER)!, /off/);
  assert.match(refusal({ WATCH_PUBLISH: "on" }, WEEK, LATER)!, /DATABASE_URL/);
  assert.match(refusal(on, "2026-12-08", LATER)!, /Monday/);
  assert.match(refusal(on, NEXT, new Date("2026-12-20T23:59:59Z"))!, /ends at 2026-12-21T00:00:00\.000Z: its list cannot be frozen before/);
  assert.equal(refusal(on, NEXT, new Date("2026-12-21T00:00:00Z")), null, "at the cutoff itself it may run");
  assert.match(refusal(on, WEEK, LATER, "0")!, /--limit takes a whole number from 1/);
  assert.equal(refusal(on, WEEK, LATER, "1"), null);
  // With no --week the command takes the newest week whose cutoff has come.
  assert.deepEqual([lastEndedWeek(new Date("2026-12-21T00:00:00Z")), lastEndedWeek(new Date("2026-12-27T23:59:59Z")), lastEndedWeek(new Date("2026-12-20T23:59:59Z"))], [NEXT, NEXT, WEEK]);
  assert.equal(refusal(on, lastEndedWeek(new Date("2026-12-21T00:00:00Z")), new Date("2026-12-21T00:00:00Z")), null, "and that week may always run");
  assert.equal(report({ week: WEEK, frozen: true, accounts: 2, stores: 6, made: 2, issues: 2, left: 0, skipped: 0 }), "Week of 2026-12-07: list frozen now (2 accounts, 6 stores). 2 issues made, 2 in all.");
  assert.equal(report({ week: WEEK, frozen: false, accounts: 1, stores: 1, made: 0, issues: 1, left: 0, skipped: 0 }), "Week of 2026-12-07: list was frozen before (1 account, 1 store). 0 issues made, 1 in all.");
});

test("the history and the frozen lists are the account's own: in its export, gone with it, and closed to the web app's role", async () => {
  const a = await person("a"), b = await person("b");
  const p = await store("mine.example");
  await watch(a, p, "2026-12-01T09:00:00Z");
  await stop(a, p, "2026-12-03T09:00:00Z");
  await watch(a, p, "2026-12-04T09:00:00Z");
  await watch(b, p, "2026-12-01T09:00:00Z");
  await publishWeek(sql, WEEK, LATER);

  const [{ data }] = await sql`SELECT watch_data(${a}) AS data`;
  assert.deepEqual((data.watch_periods as { store: string; to: string | null }[]).map((s) => [s.store, s.to === null]), [["mine.example", false], ["mine.example", true]]);
  assert.ok(!JSON.stringify(data).includes(b), "and nothing of another account");

  await sql`DELETE FROM users WHERE id = ${a}`;
  const left = async (table: string) => (await sql.unsafe(`SELECT user_id FROM ${table}`)).map((r) => r.user_id);
  assert.deepEqual([await left("watch_selection_spans"), await left("watch_week_selections"), await left("watch_issues")], [[b], [b], [b]]);

  const as = (role: string, q: string) => sql.begin(async (tx) => { await tx.unsafe(`SET LOCAL ROLE ${role}`); await tx.unsafe(q); }).then(() => "allowed", (e: Error) => e.message);
  for (const t of ["watch_selection_spans", "watch_weeks", "watch_week_selections"]) {
    for (const role of ["sectionary_app", "authenticated", "anon"]) assert.match(await as(role, `SELECT * FROM ${t}`), /permission denied/, `${role} ${t}`);
  }
  // The app still chooses and stops stores through the two functions, and the history follows.
  assert.equal(await as("sectionary_app", `SELECT stop_watch('${b}', '${p}')`), "allowed");
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_selection_spans WHERE user_id = ${b} AND ended_at IS NOT NULL`)[0].n, 1);
});

test("the staff export runs as the web app's role, for an account that used Watch and one that never did (migration 70)", async () => {
  const used = await person("used"), never = await person("never", { pilot: false });
  const p = await store("export.example");
  await watch(used, p, "2026-12-01T09:00:00Z");
  await publishWeek(sql, WEEK, LATER);
  // The query of web/src/server/account-deletion.ts, as the role the app connects with.
  const exported = (user: string) => sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL ROLE sectionary_app");
    return (await tx`SELECT user_data(${user}) || watch_data(${user}) AS data`)[0].data;
  });
  const [a, b] = [await exported(used), await exported(never)];
  assert.deepEqual([a.watch_periods.length, a.watch_issues.length, a.watch_pilot], [1, 1, true]);
  assert.deepEqual([b.watch_periods, b.watch_issues, b.watch_pilot], [[], [], false]);
});

test("a store stopped and taken again is a new watch: a new watched_since, so it goes behind a store watched since before; and its stretch never starts before the last one ended (migration 70)", async () => {
  const free = await person("again", { plan: "free" });
  const [first, second, third] = [await store("first.example"), await store("second.example"), await store("third.example")];
  await watch(free, first, "2026-12-01T09:00:00Z");
  await stop(free, first, "2026-12-03T09:00:00Z");
  await watch(free, second, "2026-12-02T09:00:00Z");
  // Taken again as the app does it, now, and not moved by hand.
  assert.equal((await sql`SELECT set_watch(${free}, ${first}, ${GOAL}, 5, NULL) AS r`)[0].r, "watching");
  const spans = await sql`SELECT started_at, ended_at, watched_since FROM watch_selection_spans WHERE user_id = ${free} AND profile_id = ${first} ORDER BY started_at`;
  assert.equal(spans.length, 2);
  assert.equal(spans[1].watched_since.getTime(), spans[1].started_at.getTime(), "the new watch is watched since it began");
  assert.ok(spans[1].watched_since > spans[0].ended_at, "and not since the watch that was stopped");
  // A week whose cutoff comes after both: the one place goes to the store watched without a break since 2 December.
  const late = "2030-01-07";
  await freezeWeek(sql, late, new Date("2030-01-15T00:00:00Z"));
  assert.deepEqual((await sql`SELECT profile_id FROM watch_week_selections WHERE week = ${late}::date AND user_id = ${free}`).map((r) => r.profile_id), [second]);

  // A stop stamped later than the watch that follows it (a watch and a stop sent at one moment): the trigger starts the
  // new stretch where the stop ended, so no cutoff falls in both. The race itself is in watch-concurrency.test.ts.
  await watch(free, third, "2026-12-05T09:00:00Z");
  assert.equal((await sql`SELECT stop_watch(${free}, ${third}) AS r`)[0].r, true);
  await sql`UPDATE watch_selection_spans SET ended_at = '2031-01-01T00:00:00Z' WHERE user_id = ${free} AND profile_id = ${third} AND ended_at IS NOT NULL`;
  assert.equal((await sql`SELECT set_watch(${free}, ${third}, ${GOAL}, 5, NULL) AS r`)[0].r, "watching");
  const [open] = await sql`SELECT started_at, watched_since FROM watch_selection_spans WHERE user_id = ${free} AND profile_id = ${third} AND ended_at IS NULL`;
  assert.deepEqual([open.started_at.toISOString(), open.watched_since.toISOString()], ["2031-01-01T00:00:00.000Z", "2031-01-01T00:00:00.000Z"]);
});

test("a goal changed on a store still watched counts from the next cutoff: a late run keeps the week's goal, the order and the one place stay, and the export dates each goal (BLIMP-71)", async () => {
  const NEW_GOAL = "grow-email-list";
  /** Changes the goal, as the app does, and says the change came at `at`. */
  const regoal = async (user: string, profile: string, at: string) => {
    assert.equal((await sql`SELECT set_watch(${user}, ${profile}, ${NEW_GOAL}, 5, NULL) AS r`)[0].r, "watching");
    const spans = await sql`SELECT id, ended_at FROM watch_selection_spans WHERE user_id = ${user} AND profile_id = ${profile} ORDER BY started_at, ended_at NULLS LAST`;
    assert.equal(spans.length, 2, "the change ends one stretch and starts the next");
    await sql`UPDATE watch_selection_spans SET ended_at = ${at} WHERE id = ${spans[0].id}`;
    await sql`UPDATE watch_selection_spans SET started_at = ${at} WHERE id = ${spans[1].id}`;
  };
  const goals = async (user: string, week: string) =>
    (await sql`SELECT x.profile_id, x.goal FROM watch_issues i JOIN watch_issue_stores x ON x.issue_id = i.id WHERE i.user_id = ${user} AND i.week = ${week}::date ORDER BY x.position`)
      .map((r) => [r.profile_id as string, r.goal as string]);
  const pro = await person("pro"), free = await person("free", { plan: "free" });
  const [oldest, middle, newest] = [await store("oldest.example"), await store("middle.example"), await store("newest.example")];
  for (const who of [pro, free]) {
    await watch(who, oldest, "2026-12-01T09:00:00Z");
    await watch(who, middle, "2026-12-02T09:00:00Z");
    await watch(who, newest, "2026-12-05T09:00:00Z");
  }
  // Nobody ran the cutoff of 14 December. On the dot of it the account changed the oldest store's goal, and a day
  // later the middle one's: both belong to the week after.
  await regoal(pro, oldest, "2026-12-14T00:00:00Z");
  await regoal(pro, middle, "2026-12-15T09:00:00Z");
  await regoal(free, oldest, "2026-12-15T09:00:00Z");

  const late = await publishWeek(sql, WEEK, LATER);
  assert.deepEqual([late.frozen, late.accounts, late.stores, late.made], [true, 2, 4, 2], "the late run freezes one row a store, with no duplicate");
  assert.deepEqual(await goals(pro, WEEK), [[oldest, GOAL], [middle, GOAL], [newest, GOAL]], "the week that ended keeps the goal it had, in the order the stores were taken");
  assert.deepEqual(await goals(free, WEEK), [[oldest, GOAL]], "and the one place goes to the store watched longest");
  await publishWeek(sql, NEXT, LATER);
  assert.deepEqual(await goals(pro, NEXT), [[oldest, NEW_GOAL], [middle, NEW_GOAL], [newest, GOAL]], "the week after has the new goals, the order unchanged");
  assert.deepEqual(await goals(free, NEXT), [[oldest, NEW_GOAL]], "and the one place is still the store watched longest");

  const [{ data }] = await sql`SELECT watch_data(${pro}) AS data`;
  const periods = (data.watch_periods as { store: string; goal: string; from: string; to: string | null; watching_since: string }[]).filter((p) => p.store === "middle.example");
  assert.deepEqual(periods.map((p) => [p.goal, new Date(p.from).toISOString(), p.to && new Date(p.to).toISOString(), new Date(p.watching_since).toISOString()]), [
    [GOAL, "2026-12-02T09:00:00.000Z", "2026-12-15T09:00:00.000Z", "2026-12-02T09:00:00.000Z"],
    [NEW_GOAL, "2026-12-15T09:00:00.000Z", null, "2026-12-02T09:00:00.000Z"],
  ], "the export gives each goal its own dates, and when the store was first taken");

  // The same goal again changes nothing.
  assert.equal((await sql`SELECT set_watch(${pro}, ${newest}, ${GOAL}, 5, NULL) AS r`)[0].r, "watching");
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_selection_spans WHERE user_id = ${pro} AND profile_id = ${newest}`)[0].n, 1);
});
