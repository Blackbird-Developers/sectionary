// The schedule of Competitor Watch on a test clock, as one command:
//
//   npm run watch-schedule-replay            from platform/
//
// It starts a throwaway database on this machine (PGlite, every migration), adds made-up stores, and runs the
// schedule's weekly run and wakeups (watch-schedule.ts) with a made-up look, which visits nothing, and a local alert log
// in a temporary folder. A test clock stands in for this computer's clock, and so for the database's: the weekly job's
// own waits and leases run on it, and an hour passes in an instant. It prints every run with its id and the week's
// totals, each alert, and what it checked. Nothing is kept: the database and the alert logs are gone when it ends.
//
// The cases, in the week of Monday 4 January 2027:
//   1. Off unless switched on.
//   2. A look that fails for a moment: nothing at 29 minutes, tried again at 30, then in review as one check with two
//      attempts. The weekly run and a wakeup run again add nothing.
//   3. The weekly run never comes: one alert at 08:00 UTC, with the week and the run's id, and none on the wakeups after.
//      A late weekly run queues each check once.
//   4. A run that dies holding a check: nothing until its 10-minute lease is over, then a wakeup takes the check back,
//      and the dead run can no longer write.
//   5. A look that keeps failing: three tries, missed, and one alert. A store that refuses us: one try, missed at once,
//      and one alert. A check that ended because its store was paused raises none.
//   6. The stop switch: with WATCH_STOP=on nothing starts, not even a retry that is due. Once it is off, work goes on
//      where it was, with nothing done twice.
//   7. A cap of 0: nothing queued, the run says why, and no alert follows.
//   8. A week that ended with no run: its report shows each store as due and missed.
//   9. Publishing at the cutoff, Monday 00:00 UTC (WATCH_PUBLISH=on as well): nothing without it; two accounts get
//      their issues once; run again, nothing is added; stopped, nothing starts.
//  10. The publishing run never comes: no alert while publishing is off; one alert at 02:00 UTC with the week and the
//      accounts still without an issue, and none on the wakeups after; a late run makes each issue once.
//  11. A publishing run cut short after one issue: the alert counts the one account left, and the next run finishes.
//  12. A store two accounts ask for (WATCH_REQUESTS=on, WATCH_CAPACITY=5): a wakeup admits it once and looks at it; one
//      approved check publishes nothing; after the second the next wakeup publishes it, once, and tells both accounts.
//      Nobody runs a command or approves a third time. Without the switch, or without a capacity, it only waits.
//  13. The weekly run never comes in a week that has a check already, of a store an account asked for: the missed-run
//      alert comes all the same and counts the two stores that waited for the run. A store staff admitted after the
//      weekly run's time, and one resumed after it, are no missed run.
//  14. Checks nobody decides on: after 48 hours one overdue-review alert, for the person who reviews, naming the stores;
//      one more the next day, from 06:00 UTC, while one still waits; none once all are decided.
//  15. More stores due than the cap (WATCH_CAP=1): one week-full alert naming the store left out, and no missed-run
//      one. With the cap raised, the weekly run again queues that store alone.
//  16. More stores asked for than places (WATCH_CAPACITY=1): one places-full alert. With a place more, the next wakeup
//      admits the store that waited.
//  17. The wakeups stop coming while a check waits for its next try: no alert for one that comes within two hours; after
//      a longer gap the first wakeup raises one missed-wakeup alert and makes the try. When they stay away until the
//      week is over, the next weekly run raises it, the old check is missed, and the store has its check of the new week.

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { startLocalDb } from "./local-db.ts";
import { claim, finish, LookError, queueWeek, type Claimed, type Look } from "./watch-run.ts";
import { fileAlertLog, publishRun, wakeup, weeklyRun, weekTotals, type AlertLog, type Run } from "./watch-schedule.ts";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { admitStores, pauseProfile, resumeProfile } from "../../web/src/server/watch-admit.ts";
import { publishWeek } from "../../web/src/server/watch-issues.ts";
import { requestOf, saveRequest } from "../../web/src/server/watch-requests.ts";
import { decideCheck } from "../../web/src/server/watch-review.ts";

export const WEEK = "2027-01-04", NEXT_WEEK = "2027-01-11";
const ON = { WATCH_SCHEDULE: "on" }, STOPPED = { WATCH_SCHEDULE: "on", WATCH_STOP: "on" };
const PUBLISH = { WATCH_SCHEDULE: "on", WATCH_PUBLISH: "on" };

export type ReplayCheck = { name: string; ok: boolean; saw: string };
export type Replay = { lines: string[]; checks: ReplayCheck[] };

const section = (headline: string, text: string): SeenSection => ({ type: "unknown", headline, text: `${headline} ${text}`, button: null });
const PAGE = [section("Good tea, every month", "Loose leaf, sealed the week it ships."), section("Give it as a gift", "Three, six or twelve months.")];

/** The test clock. Date.now reads it, and so does the database, which runs in this process (PGlite). */
function testClock(start: string) {
  const real = Date.now;
  let t = Date.parse(start);
  Date.now = () => t;
  return {
    now: () => new Date(t),
    set: (iso: string) => { t = Date.parse(iso); },
    restore: () => { Date.now = real; },
  };
}

/** The made-up look: each store's answers in turn, "ok" or a problem ("!" in front: trying again will not help), the last one repeated; every call counted. */
function fakeLook(script: Record<string, string[]> = {}) {
  const calls: Record<string, number> = {};
  const look: Look = async (c: Claimed) => {
    const n = (calls[c.host] = (calls[c.host] ?? 0) + 1);
    const answers = script[c.host] ?? ["ok"];
    const answer = answers[Math.min(n, answers.length) - 1];
    if (answer !== "ok") throw new LookError(answer.replace("!", ""), answer.startsWith("!"));
    return { url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: new Date(Date.now()).toISOString(), sections: PAGE } satisfies Observation;
  };
  return { look, calls };
}

export async function replay(): Promise<Replay> {
  const lines: string[] = [], checks: ReplayCheck[] = [];
  const say = (line = "") => lines.push(line);
  const check = (name: string, ok: boolean, saw: unknown) => checks.push({ name, ok, saw: typeof saw === "string" ? saw : JSON.stringify(saw) });
  const clock = testClock(`${WEEK}T00:00:00.000Z`);
  let local: Awaited<ReturnType<typeof startLocalDb>> | null = null, sql: postgres.Sql | null = null, dir: string | null = null;
  try {
    local = await startLocalDb();
    const db = (sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} }));
    const folder = (dir = await mkdtemp(join(tmpdir(), "watch-schedule-")));
    const at = (time: string, week = WEEK) => clock.set(`${week}T${time.length === 5 ? `${time}:00` : time}.000Z`);
    const hhmm = () => clock.now().toISOString().slice(11, 16);
    let look = fakeLook(), alerts: AlertLog = fileAlertLog(join(folder, "alerts-0.jsonl")), n = 0;
    /** Every case starts empty, at the start of the week: the stores it puts in are there before the weekly run. */
    const fresh = async (script?: Record<string, string[]>) => {
      at("00:00");
      for (const table of ["watch_weeks", "watch_issues", "watch_candidates", "watch_admissions", "sites", "users", "auth.users"]) await db.unsafe(`DELETE FROM ${table}`);
      look = fakeLook(script);
      alerts = fileAlertLog(join(folder, `alerts-${++n}.jsonl`));
    };
    const show = async () => { const log = await alerts.read(); for (const a of log) say(`  alert log: ${JSON.stringify(a)}`); return log; };
    const runAt = async (kind: "weekly" | "wakeup" | "publish", time: string, env: Record<string, string> = ON, week = WEEK): Promise<Run> => {
      at(time, week);
      const runs = { weekly: weeklyRun, wakeup, publish: publishRun };
      return runs[kind]({ sql: db, look: look.look, alerts, env, now: clock.now, log: (l) => say(`  ${week === WEEK ? "" : `${week} `}${hhmm()} UTC  ${l}`) });
    };
    /** An account in the pilot, on Pro. */
    const person = async (name: string) => {
      const id = randomUUID();
      await db`INSERT INTO auth.users (id) VALUES (${id})`;
      await db`INSERT INTO users (id, email, plan, trial_ends_at, watch_pilot) VALUES (${id}, ${`${name}@studio.test`}, 'pro', now() - interval '1 day', true)`;
      return id;
    };
    /** One watching `host` since the Tuesday of the week. */
    const watcher = async (name: string, host: string) => {
      const id = await person(name);
      at("10:00", "2027-01-05");
      const [{ r }] = await db`SELECT set_watch(${id}, p.id, 'increase-paid-subscriptions', 5) AS r FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = ${host}`;
      if (r !== "watching") throw new Error(`set_watch answered ${r}`);
      return id;
    };
    const issues = async (week = WEEK) => (await db`SELECT count(*)::int AS n FROM watch_issues WHERE week = ${week}::date`)[0].n as number;
    const frozenWeeks = async (week = WEEK) => (await db`SELECT count(*)::int AS n FROM watch_weeks WHERE week = ${week}::date`)[0].n as number;
    const store = async (host: string) => {
      const [s] = await db`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://${host}`}) RETURNING id`;
      await db`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${s.id}, ${`https://${host}/`}, 'IE', true, 'active')`;
    };
    const weekChecks = async (week = WEEK) => (await db`SELECT s.host, c.state, c.attempts FROM watch_checks c
      JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id WHERE c.week = ${week}::date ORDER BY s.host`)
      .map((r) => `${r.host} ${r.state} ${r.attempts}`);

    say(`The schedule on a test clock: the week of Monday ${WEEK}, a throwaway database, made-up stores, a made-up look and a local alert log. Nothing is visited or sent.`);
    const [{ now: dbNow }] = await db`SELECT now() AS now`;
    check("the database's clock is the test clock", Math.abs(new Date(dbNow).getTime() - clock.now().getTime()) < 1000, new Date(dbNow).toISOString());

    // ---------------------------------------------------------------- 1
    say(); say("1. Off unless switched on");
    await fresh(); await store("tea.example");
    const off = await runAt("weekly", "06:00", {});
    const offAgain = await runAt("wakeup", "06:05", { WATCH_SCHEDULE: "true" });
    check("without WATCH_SCHEDULE=on neither run does anything", off.did === "off" && offAgain.did === "off" && (await weekChecks()).length === 0 && !look.calls["tea.example"],
      { weekly: off.did, wakeup: offAgain.did, checks: await weekChecks() });

    // ---------------------------------------------------------------- 2
    say(); say("2. A look that fails for a moment: tea.example times out once");
    await fresh({ "tea.example": ["timeout", "ok"] }); await store("tea.example");
    const first = await runAt("weekly", "06:00");
    check("06:00 the weekly run queues the check; its look fails and waits 30 minutes", first.queued === 1 && first.retried === 1 && look.calls["tea.example"] === 1, first);
    await runAt("wakeup", "06:29");
    check("06:29 nothing is tried yet", look.calls["tea.example"] === 1 && (await weekChecks()).join() === "tea.example queued 1", await weekChecks());
    const thirty = await runAt("wakeup", "06:30");
    check("06:30 the wakeup tries it again, once, and it waits for review: one check, two attempts",
      thirty.looked === 1 && look.calls["tea.example"] === 2 && (await weekChecks()).join() === "tea.example in-review 2", await weekChecks());
    const again = await runAt("weekly", "06:31");
    await runAt("wakeup", "06:31");
    check("the weekly run and a wakeup run again: nothing added, nothing looked at again",
      again.queued === 0 && look.calls["tea.example"] === 2 && (await weekChecks()).join() === "tea.example in-review 2", await weekChecks());

    // ---------------------------------------------------------------- 3
    say(); say("3. The weekly run never comes (two stores due)");
    await fresh(); await store("a.example"); await store("b.example");
    await runAt("wakeup", "07:55");
    const before = (await alerts.read()).length;
    const late = await runAt("wakeup", "08:00");
    await runAt("wakeup", "08:05"); await runAt("wakeup", "08:30");
    const log3 = await alerts.read();
    for (const a of log3) say(`  alert log: ${JSON.stringify(a)}`);
    check("no alert before 08:00", before === 0, before);
    check("08:00 one missed-run alert, with the week and the run's id, and none on the wakeups after",
      log3.length === 1 && log3[0].kind === "missed-run" && log3[0].week === WEEK && log3[0].runId === late.id, log3);
    const byHand = await runAt("weekly", "09:00");
    const byHandAgain = await runAt("weekly", "09:05");
    check("a late weekly run queues each check once; run again, it adds nothing",
      byHand.queued === 2 && byHand.looked === 2 && byHandAgain.queued === 0 && (await weekChecks()).join() === "a.example in-review 1,b.example in-review 1", await weekChecks());

    // ---------------------------------------------------------------- 4
    say(); say("4. A run that dies holding a check (dead.example)");
    await fresh(); await store("dead.example");
    at("06:00"); await queueWeek(db, WEEK, 10);
    const dead = (await claim(db, WEEK))!;
    say("  06:00 UTC  a run takes the check on a 10-minute lease, and dies");
    await runAt("wakeup", "06:09");
    check("06:09 the check is still held: nothing is looked at", !look.calls["dead.example"] && (await weekChecks()).join() === "dead.example running 1", await weekChecks());
    await runAt("wakeup", "06:11");
    check("06:11 the lease ended at 06:10: the wakeup takes the check back, and it waits for review after two attempts",
      look.calls["dead.example"] === 1 && (await weekChecks()).join() === "dead.example in-review 2", await weekChecks());
    const wrote = await finish(db, dead, { url: dead.url, market: dead.market, viewport: dead.viewport, settingsVersion: dead.settingsVersion, observedAt: clock.now().toISOString(), sections: PAGE });
    check("the dead run's late answer is not written", wrote === false, wrote);

    // ---------------------------------------------------------------- 5
    say(); say("5. A look that keeps failing (slow.example)");
    await fresh({ "slow.example": ["timeout"] }); await store("slow.example");
    await runAt("weekly", "06:00"); await runAt("wakeup", "06:30");
    const third = await runAt("wakeup", "07:00");
    await runAt("wakeup", "07:05"); await runAt("wakeup", "07:30");
    const log5 = await alerts.read();
    for (const a of log5) say(`  alert log: ${JSON.stringify(a)}`);
    check("three tries, at 06:00, 06:30 and 07:00, then missed", look.calls["slow.example"] === 3 && third.missed === 1 && (await weekChecks()).join() === "slow.example missed 3", await weekChecks());
    check("one retries-exhausted alert, and none after", log5.length === 1 && log5[0].kind === "retries-exhausted" && log5[0].runId === third.id, log5);

    say(); say("   And a store that refuses us (shut.example), beside one that is paused once its first look has failed (tea.example)");
    await fresh({ "shut.example": ["!blocked"], "tea.example": ["timeout"] }); await store("shut.example"); await store("tea.example");
    const shut = await runAt("weekly", "06:00");
    const [{ id: teaId }] = await db`SELECT p.id FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'tea.example'`;
    await pauseProfile(db, teaId as string, { by: null, reason: "Its shop was closed" });
    say(`  ${hhmm()} UTC  staff pause tea.example`);
    await runAt("wakeup", "06:30"); await runAt("wakeup", "08:00");
    const log5b = await show();
    check("one try and missed at once, with one alert that says trying again would not help; the paused store's check ends without one",
      shut.missed === 1 && look.calls["shut.example"] === 1 && (await weekChecks()).join() === "shut.example missed 1,tea.example missed 1"
        && log5b.length === 1 && log5b[0].kind === "retries-exhausted" && log5b[0].runId === shut.id && /^shut\.example .*\(blocked\), and trying again would not help/.test(log5b[0].message), { checks: await weekChecks(), alerts: log5b });

    // ---------------------------------------------------------------- 6
    say(); say("6. The stop switch (WATCH_STOP=on): tea.example times out once");
    await fresh({ "tea.example": ["timeout", "ok"] }); await store("tea.example");
    const s1 = await runAt("weekly", "06:00", STOPPED);
    const s2 = await runAt("wakeup", "06:05", STOPPED);
    check("while stopped, the weekly run and the wakeup start nothing", s1.did === "stopped" && s2.did === "stopped" && (await weekChecks()).length === 0 && !look.calls["tea.example"],
      { weekly: s1.did, wakeup: s2.did, checks: await weekChecks() });
    const resumed = await runAt("weekly", "06:10");
    check("switched off, the weekly run at 06:10 queues the check; its look fails and waits until 06:40", resumed.queued === 1 && resumed.retried === 1 && look.calls["tea.example"] === 1, resumed);
    const s3 = await runAt("wakeup", "06:40", STOPPED);
    check("stopped again: at 06:40 the retry is due but not started", s3.did === "stopped" && look.calls["tea.example"] === 1 && (await weekChecks()).join() === "tea.example queued 1", await weekChecks());
    await runAt("wakeup", "06:45");
    await runAt("weekly", "06:50");
    check("switched off: the retry runs at 06:45, and the weekly run again adds nothing: one check, two attempts",
      look.calls["tea.example"] === 2 && (await weekChecks()).join() === "tea.example in-review 2", await weekChecks());

    // ---------------------------------------------------------------- 7
    say(); say("7. A cap of 0 (WATCH_CAP=0)");
    await fresh(); await store("a.example");
    const zero = await runAt("weekly", "06:00", { ...ON, WATCH_CAP: "0" });
    await runAt("wakeup", "08:00", { ...ON, WATCH_CAP: "0" });
    const log7 = await alerts.read();
    check("nothing is queued, the run says why, and no alert follows", zero.queued === 0 && /cap is 0/.test(zero.why ?? "") && (await weekChecks()).length === 0 && log7.length === 0,
      { why: zero.why, checks: await weekChecks(), alerts: log7.map((a) => a.kind) });

    // ---------------------------------------------------------------- 8
    say(); say("8. A week that ended with no run (two stores due)");
    await fresh(); await store("a.example"); await store("b.example");
    at("00:05", NEXT_WEEK);
    const report = await weekTotals(db, WEEK, clock.now(), 10);
    say(`  ${NEXT_WEEK} 00:05 UTC  the week of ${WEEK}: due ${report.due}, attempted ${report.attempted}, missed ${report.missed}, pending ${report.pending}, approved ${report.approved}, published ${report.published}`);
    check("its report shows both stores as due and missed, none attempted", report.due === 2 && report.missed === 2 && report.attempted === 0 && report.pending === 0, report);

    // ---------------------------------------------------------------- 9
    say(); say(`9. Publishing at the cutoff, ${NEXT_WEEK} 00:00 UTC: two accounts watch tea.example`);
    await fresh(); await store("tea.example"); await watcher("ana", "tea.example"); await watcher("ben", "tea.example");
    const p0 = await runAt("publish", "00:00", ON, NEXT_WEEK);
    check("without WATCH_PUBLISH=on the publishing run does nothing", p0.did === "off" && /WATCH_PUBLISH/.test(p0.why ?? "") && (await frozenWeeks()) === 0 && (await issues()) === 0,
      { did: p0.did, why: p0.why, frozen: await frozenWeeks(), issues: await issues() });
    const p1 = await runAt("publish", "00:00", PUBLISH, NEXT_WEEK);
    check(`00:00 it publishes the week of ${WEEK}: the list frozen (2 accounts, 2 stores) and 2 issues made`,
      p1.week === WEEK && p1.published?.frozen === true && p1.published.accounts === 2 && p1.published.stores === 2 && p1.published.made === 2 && (await issues()) === 2, p1.published);
    const p2 = await runAt("publish", "00:05", PUBLISH, NEXT_WEEK);
    const p3 = await runAt("publish", "00:10", { ...PUBLISH, WATCH_STOP: "on" }, NEXT_WEEK);
    check("run again it adds nothing, and stopped it starts nothing", p2.published?.frozen === false && p2.published.made === 0 && p2.published.issues === 2 && p3.did === "stopped" && (await issues()) === 2,
      { again: p2.published, stopped: p3.did });

    // ---------------------------------------------------------------- 10
    say(); say(`10. The publishing run never comes (two accounts watch tea.example)`);
    await fresh(); await store("tea.example"); await watcher("ana", "tea.example"); await watcher("ben", "tea.example");
    await runAt("wakeup", "02:00", ON, NEXT_WEEK);
    const quiet = (await alerts.read()).length;
    await runAt("wakeup", "01:55", PUBLISH, NEXT_WEEK);
    const early = (await alerts.read()).length;
    const due10 = await runAt("wakeup", "02:00", PUBLISH, NEXT_WEEK);
    await runAt("wakeup", "02:05", PUBLISH, NEXT_WEEK);
    const log10 = await alerts.read();
    for (const a of log10) say(`  alert log: ${JSON.stringify(a)}`);
    check("no alert while publishing is off, nor before 02:00; at 02:00 one missed-publish alert for the week, counting 2 accounts, and none after",
      quiet === 0 && early === 0 && log10.length === 1 && log10[0].kind === "missed-publish" && log10[0].week === WEEK && log10[0].runId === due10.id && /2 account/.test(log10[0].message),
      { quiet, early, log: log10 });
    const late10 = await runAt("publish", "02:30", PUBLISH, NEXT_WEEK);
    check("a late publishing run makes each issue once, from the list as it was at the cutoff", late10.published?.made === 2 && (await issues()) === 2, late10.published);

    // ---------------------------------------------------------------- 11
    say(); say(`11. A publishing run cut short after one issue (two accounts watch tea.example)`);
    await fresh(); await store("tea.example"); await watcher("ana", "tea.example"); await watcher("ben", "tea.example");
    at("00:00", NEXT_WEEK);
    const cut = await publishWeek(db, WEEK, clock.now(), { limit: 1 });
    say(`  ${NEXT_WEEK} 00:00 UTC  a publishing run makes one issue and dies (${cut.made} made, ${cut.left} account left)`);
    await runAt("wakeup", "02:00", PUBLISH, NEXT_WEEK);
    const log11 = await alerts.read();
    for (const a of log11) say(`  alert log: ${JSON.stringify(a)}`);
    const rest = await runAt("publish", "02:10", PUBLISH, NEXT_WEEK);
    await runAt("wakeup", "02:15", PUBLISH, NEXT_WEEK);
    check("02:00 the alert counts the one account left; the next run makes that issue alone, and no alert follows",
      cut.made === 1 && log11.length === 1 && /1 account/.test(log11[0].message) && rest.published?.made === 1 && rest.published.issues === 2 && (await alerts.read()).length === 1,
      { cut: { made: cut.made, left: cut.left }, alerts: log11.map((a) => a.message), rest: rest.published });

    // ---------------------------------------------------------------- 12
    say(); say("12. A store two accounts ask for, beanpost.example (WATCH_REQUESTS=on, WATCH_CAPACITY=5)");
    await fresh();
    const [ana, ben] = [await person("ana"), await person("ben")], ASKED = { ...ON, WATCH_REQUESTS: "on", WATCH_CAPACITY: "5" };
    at("10:00", "2027-01-05");
    const { storefront } = await saveRequest(db, ana, "beanpost.example");
    await saveRequest(db, ben, "https://www.beanpost.example/");
    const told = async () => [(await requestOf(db, ana, storefront!)).status, (await requestOf(db, ben, storefront!)).status];
    const rows = async () => (await db`SELECT (SELECT count(*)::int FROM watch_profiles) AS profiles, (SELECT count(*)::int FROM watch_checks) AS checks, (SELECT count(*)::int FROM watch_reviews) AS decisions,
      (SELECT count(*)::int FROM watch_candidates WHERE state = 'published') AS published`)[0];
    const approveOne = async () => {
      const [c] = await db`SELECT id FROM watch_checks WHERE state = 'in-review'`;
      await decideCheck(db, c.id as string, null, { approve: true, reason: "Both pages loaded in full" });
      say(`  ${clock.now().toISOString().slice(0, 16).replace("T", " ")} UTC  a person approves the week's check`);
    };
    const left = await runAt("wakeup", "10:01", ON, "2027-01-05"), none12 = await runAt("wakeup", "10:02", { ...ON, WATCH_REQUESTS: "on" }, "2027-01-05");
    check("without WATCH_REQUESTS=on the wakeup leaves the requests alone, and without a capacity it admits none",
      left.requests === null && none12.requests?.held === 1 && none12.requests.admitted === 0 && (await rows()).profiles === 0 && (await alerts.read()).length === 0, { off: left.requests, none: none12.requests, alerts: await alerts.read() });
    const took = await runAt("wakeup", "10:05", ASKED, "2027-01-05");
    await runAt("wakeup", "10:10", ASKED, "2027-01-05");
    check("10:05 the wakeup admits it once and looks at its first check, which waits for review; the next wakeup adds nothing",
      took.requests?.admitted === 1 && took.looked === 1 && look.calls["beanpost.example"] === 1 && (await weekChecks()).join() === "beanpost.example in-review 1" && (await rows()).profiles === 1, { run: took.requests, checks: await weekChecks() });
    await approveOne();
    const one = await runAt("wakeup", "10:15", ASKED, "2027-01-05");
    check("after one approved check nothing is published, and both accounts still read that they asked", one.requests?.published === 0 && (await told()).join() === "requested,requested", { run: one.requests, told: await told() });
    await runAt("weekly", "06:00", ASKED, NEXT_WEEK);
    await approveOne();
    const out12 = await runAt("wakeup", "06:05", ASKED, NEXT_WEEK), after12 = await runAt("wakeup", "06:10", ASKED, NEXT_WEEK);
    check("after the second, the next wakeup publishes it by itself, once, and tells both accounts: two decisions in all",
      out12.requests?.published === 1 && out12.requests.told === 2 && after12.requests?.published === 0 && (await told()).join() === "published,published" && (await rows()).published === 1 && (await rows()).decisions === 2 && (await rows()).checks === 2,
      { run: out12.requests, next: after12.requests, told: await told(), rows: await rows() });

    // ---------------------------------------------------------------- 13
    say(); say("13. The weekly run never comes in a week that has a check already: a.example and b.example are due, and an account asks for beanpost.example");
    await fresh(); await store("a.example"); await store("b.example");
    const cleo = await person("cleo");
    at("05:00"); await saveRequest(db, cleo, "beanpost.example");
    await runAt("wakeup", "05:05", ASKED);
    const has13 = await weekChecks();
    await runAt("wakeup", "07:55", ASKED);
    const early13 = (await alerts.read()).length;
    await runAt("wakeup", "08:00", ASKED); await runAt("wakeup", "08:05", ASKED);
    const log13 = await show();
    check("the requested store has its check, and at 08:00 the missed-run alert still comes, once, counting the two stores that waited for the weekly run",
      has13.join() === "beanpost.example in-review 1" && early13 === 0 && log13.length === 1 && log13[0].kind === "missed-run" && /: 2 store/.test(log13[0].message), { checks: has13, early: early13, alerts: log13 });
    const late13 = await runAt("weekly", "09:00", ASKED);
    check("the weekly run started late queues those two alone", late13.queued === 2 && (await weekChecks()).length === 3, late13);

    await fresh(); await store("a.example"); await store("back.example");
    const [{ id: backId }] = await db`SELECT p.id FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'back.example'`;
    at("05:00"); await pauseProfile(db, backId as string, { by: null, reason: "Its shop was closed" });
    await runAt("weekly", "06:00");
    at("07:00");
    await resumeProfile(db, backId as string, { cap: 10, by: null, reason: "It is open again" });
    await admitStores(db, [{ store: "new.example", market: "IE" }], { cap: 10, apply: true });
    say(`  ${hhmm()} UTC  staff resume back.example and admit new.example`);
    await runAt("wakeup", "08:00"); await runAt("wakeup", "12:00", ON, "2027-01-06");
    check("a store resumed and one admitted after the weekly run wait for the next one, and no missed-run alert is raised for them",
      (await weekChecks()).join() === "a.example in-review 1" && !(await alerts.read()).some((a) => a.kind === "missed-run"), { checks: await weekChecks(), alerts: await alerts.read() });

    // ---------------------------------------------------------------- 14
    say(); say("14. Checks nobody decides on: a.example and b.example");
    await fresh(); await store("a.example"); await store("b.example");
    const decide = async (host: string) => {
      const [c] = await db`SELECT c.id FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id WHERE s.host = ${host} AND c.state = 'in-review'`;
      await decideCheck(db, c.id as string, null, { approve: true, reason: "The page loaded in full" });
      say(`  ${clock.now().toISOString().slice(0, 16).replace("T", " ")} UTC  a person decides on ${host}`);
    };
    await runAt("weekly", "09:00");
    await runAt("wakeup", "08:55", ON, "2027-01-06");
    const early14 = (await alerts.read()).length;
    const due14 = await runAt("wakeup", "09:00", ON, "2027-01-06");
    await runAt("wakeup", "09:05", ON, "2027-01-06"); await runAt("wakeup", "23:55", ON, "2027-01-06");
    const log14 = await show();
    check("made on Monday at 09:00: none before 48 hours; Wednesday 09:00 one overdue-review alert, for the person who reviews, naming both stores, and none for the rest of the day",
      early14 === 0 && log14.length === 1 && log14[0].kind === "overdue-review" && log14[0].owner === "review-on-duty" && log14[0].runId === due14.id && /^2 check.*a\.example.*b\.example/.test(log14[0].message), { early: early14, alerts: log14 });
    await decide("a.example");
    await runAt("wakeup", "05:55", ON, "2027-01-07");
    const night14 = (await alerts.read()).length;
    await runAt("wakeup", "06:00", ON, "2027-01-07"); await runAt("wakeup", "12:00", ON, "2027-01-07");
    const next14 = (await alerts.read()).slice(1);
    for (const a of next14) say(`  alert log: ${JSON.stringify(a)}`);
    await decide("b.example");
    await runAt("wakeup", "06:00", ON, "2027-01-08");
    check("Thursday one more, at 06:00 and not in the night, naming only the one that still waits; once both are decided, none",
      night14 === 1 && next14.length === 1 && /^1 check/.test(next14[0].message) && !/a\.example/.test(next14[0].message) && (await alerts.read()).length === 2, await alerts.read());

    // ---------------------------------------------------------------- 15
    say(); say("15. More stores due than the cap (WATCH_CAP=1): a.example and b.example");
    await fresh(); await store("a.example"); at("00:01"); await store("b.example");
    const CAP1 = { ...ON, WATCH_CAP: "1" };
    const full15 = await runAt("weekly", "06:00", CAP1);
    await runAt("wakeup", "06:05", CAP1); await runAt("wakeup", "08:00", CAP1);
    const log15 = await show();
    check("the weekly run queues one and raises one week-full alert at once, naming the store left out; no more follow, and no missed-run one",
      full15.queued === 1 && log15.length === 1 && log15[0].kind === "week-full" && log15[0].runId === full15.id && /1 store\(s\) due have none: b\.example/.test(log15[0].message), { queued: full15.queued, alerts: log15 });
    const more15 = await runAt("weekly", "09:00", { ...ON, WATCH_CAP: "2" });
    check("with the cap raised, the weekly run again queues that store alone", more15.queued === 1 && (await weekChecks()).join() === "a.example in-review 1,b.example in-review 1" && (await alerts.read()).length === 1, await weekChecks());

    // ---------------------------------------------------------------- 16
    say(); say("16. More stores asked for than places (WATCH_CAPACITY=1): beanpost.example, then leafclub.example");
    await fresh();
    const dan = await person("dan"), ONE = { ...ASKED, WATCH_CAPACITY: "1" };
    at("10:00", "2027-01-05"); await saveRequest(db, dan, "beanpost.example");
    at("10:01", "2027-01-05"); await saveRequest(db, dan, "leafclub.example");
    const full16 = await runAt("wakeup", "10:05", ONE, "2027-01-05");
    await runAt("wakeup", "10:10", ONE, "2027-01-05");
    const log16 = await show();
    check("the wakeup admits the first, and raises one places-full alert for the one that waits; none on the wakeup after",
      full16.requests?.admitted === 1 && full16.requests.held === 1 && log16.length === 1 && log16[0].kind === "places-full" && log16[0].runId === full16.id && /1 store\(s\)/.test(log16[0].message), { run: full16.requests, alerts: log16 });
    const more16 = await runAt("wakeup", "10:15", { ...ASKED, WATCH_CAPACITY: "2" }, "2027-01-05");
    check("with a place more, the next wakeup admits it and makes its first check",
      more16.requests?.admitted === 1 && more16.requests.held === 0 && (await weekChecks()).join() === "beanpost.example in-review 1,leafclub.example in-review 1" && (await alerts.read()).length === 1, { run: more16.requests, checks: await weekChecks() });

    // ---------------------------------------------------------------- 17
    say(); say("17. The wakeups stop coming while tea.example waits for its next try");
    await fresh({ "tea.example": ["timeout", "timeout", "ok"] }); await store("tea.example");
    await runAt("weekly", "06:00");
    const near17 = await runAt("wakeup", "08:25");
    const gap17 = await runAt("wakeup", "10:55");
    await runAt("wakeup", "11:00");
    const log17 = await show();
    check("due at 06:30 and tried at 08:25: no alert; due at 08:55 and no wakeup before 10:55: one missed-wakeup alert, naming the store and since when, and its try is made; none on the wakeup after",
      near17.retried === 1 && near17.alerts.length === 0 && gap17.looked === 1 && log17.length === 1 && log17[0].kind === "missed-wakeup" && log17[0].owner === "ops-on-duty" && log17[0].runId === gap17.id
        && /^1 check\(s\) .*since 2027-01-04T08:55:00\.000Z: tea\.example \(week of 2027-01-04\)/.test(log17[0].message) && (await weekChecks()).join() === "tea.example in-review 3", { near: near17.alerts, alerts: log17, checks: await weekChecks() });
    await fresh({ "tea.example": ["timeout", "ok"] }); await store("tea.example");
    await runAt("weekly", "06:00");
    const back17 = await runAt("weekly", "06:00", ON, NEXT_WEEK);
    const log17b = await show();
    check("away until the next weekly run: that run raises it, the old check is missed, and the store has its check of the new week",
      log17b.length === 1 && log17b[0].kind === "missed-wakeup" && log17b[0].runId === back17.id && /tea\.example \(week of 2027-01-04\)/.test(log17b[0].message)
        && (await weekChecks()).join() === "tea.example missed 1" && (await weekChecks(NEXT_WEEK)).join() === "tea.example in-review 1", { alerts: log17b, old: await weekChecks(), new: await weekChecks(NEXT_WEEK) });
  } finally {
    await sql?.end();
    await local?.stop();
    clock.restore();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
  return { lines, checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await replay();
  for (const line of r.lines) console.log(line);
  console.log("");
  for (const c of r.checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `\n      saw: ${c.saw}`}`);
  const failed = r.checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} of ${r.checks.length} checks failed` : `\nAll ${r.checks.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}
