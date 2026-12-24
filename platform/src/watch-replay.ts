// The pilot test of the publishing command, as one command: made-up accounts and stores, Ireland, the week of 14 to 20
// December 2026 and its cutoff, Monday 21 December 00:00 UTC (Art, 21 December 2026, BLIMP-71).
//
//   npm run watch-replay            from platform/
//
// It starts a throwaway database on this machine (PGlite, every migration), puts the made-up accounts' choices in it
// with their dates, and runs the real command, `npm run watch-publish`, as its own process each time, the way a person
// or a scheduler would. It prints every command with what the command printed, then what it checked. Nothing is kept:
// the database is gone when it ends. It sends nothing, visits nothing and touches no other database.
//
// The five cases:
//   1. Two accounts on one store. The run is stopped after one issue (--limit 1) and run twice more: two private
//      issues in all. Between the runs both accounts change their stores: the issues keep what was watched at the cutoff.
//      A third account that took the store at the cutoff's exact instant is left for the next week.
//   2. A week nobody ran (7 to 13 December), made up now from the history of what was watched.
//   3. An account taken out of the pilot before its issue was written: it gets none, on that run or the next ones, and
//      the other account has exactly one.
//   4. The switch: without WATCH_PUBLISH=on, and for a week whose cutoff has not come, the command does nothing.
//   5. A cutoff nobody ran, and goals changed on stores still watched, at the cutoff's exact instant and after it: the
//      week keeps the goals it had, its stores in the same order, a one-place plan keeps the same store, and the export
//      dates each goal (BLIMP-71, migration 69).

import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { startLocalDb, type LocalDb } from "./local-db.ts";
import { nextWeek, weekOf } from "../../web/src/lib/watch.ts";

const run = promisify(execFile);
const PLATFORM = resolve(import.meta.dirname, "..");
export const WEEK = "2026-12-14", WEEK_BEFORE = "2026-12-07", CUTOFF = "2026-12-21T00:00:00.000Z";
const GOAL = "increase-paid-subscriptions";

export type ReplayCheck = { name: string; ok: boolean; saw: string };
export type Replay = { lines: string[]; checks: ReplayCheck[] };

export async function replay(now = new Date()): Promise<Replay> {
  const lines: string[] = [], checks: ReplayCheck[] = [];
  const say = (line = "") => lines.push(line);
  const check = (name: string, ok: boolean, saw: unknown) => checks.push({ name, ok, saw: typeof saw === "string" ? saw : JSON.stringify(saw) });
  if (now.getTime() < new Date(CUTOFF).getTime()) throw new Error(`This replay is of a cutoff that has passed, ${CUTOFF}: it cannot run before then.`);

  const local: LocalDb = await startLocalDb();
  const q = async <T = Record<string, unknown>,>(sql: string, params: unknown[] = []) => (await local.db.query<T>(sql, params)).rows;
  try {
    /** The real command, as its own process. Answers what it printed. */
    const publish = async (args: string[], env: Record<string, string> = { WATCH_PUBLISH: "on" }) => {
      const out = (await run(process.execPath, ["--import", "tsx", "src/watch-publish.ts", ...args],
        { cwd: PLATFORM, env: { ...process.env, WATCH_PUBLISH: "", DATABASE_URL: local.url, ...env } })).stdout.trim();
      say(`  $ ${env.WATCH_PUBLISH === "on" ? "WATCH_PUBLISH=on " : ""}npm run watch-publish${args.length ? ` -- ${args.join(" ")}` : ""}`);
      say(`  ${out}`);
      return out;
    };
    const person = async (name: string, pilot = true, plan = "pro") => {
      const id = crypto.randomUUID();
      await q("INSERT INTO auth.users (id) VALUES ($1)", [id]);
      await q("INSERT INTO users (id, email, plan, trial_ends_at, watch_pilot) VALUES ($1, $2, $4, now() - interval '1 day', $3)", [id, `${name}@studio.test`, pilot, plan]);
      return id;
    };
    const store = async (host: string) => {
      const [s] = await q<{ id: string }>("INSERT INTO sites (host, origin) VALUES ($1, $2) RETURNING id", [host, `https://${host}`]);
      const [p] = await q<{ id: string }>("INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES ($1, $2, 'IE', true, 'active') RETURNING id", [s.id, `https://${host}/`]);
      // One approved weekly check of the store, as in the pilot test: the issue reads what happened through it.
      await q(`INSERT INTO watch_checks (profile_id, week, state, attempts, outcome, observation, observed_at)
        VALUES ($1, $2, 'approved', 1, 'baseline', $3, '2026-12-15T09:00:00Z')`, [p.id, WEEK, JSON.stringify({ url: `https://${host}/`, market: "IE", viewport: "desktop", settingsVersion: 1, observedAt: "2026-12-15T09:00:00.000Z", sections: [] })]);
      return p.id;
    };
    /** Takes the store the way the app does (set_watch), in place of `replace` when given; `since` says when, or now. */
    const watch = async (user: string, profile: string, since: string | null, replace: string | null = null) => {
      const [{ r }] = await q<{ r: string }>("SELECT set_watch($1, $2, $3, 5, $4) AS r", [user, profile, GOAL, replace]);
      if (r !== "watching") throw new Error(`set_watch answered ${r}`);
      if (since) await q("UPDATE watch_selections SET started_at = $3 WHERE user_id = $1 AND profile_id = $2", [user, profile, since]);
    };
    const issuesOf = async (user: string, week: string) =>
      (await q<{ host: string }>(`SELECT s.host FROM watch_issues i JOIN watch_issue_stores x ON x.issue_id = i.id JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id
        WHERE i.user_id = $1 AND i.week = $2 ORDER BY x.position`, [user, week])).map((r) => r.host);
    const issues = async (week: string, user?: string) => Number((await q<{ n: number }>(`SELECT count(*)::int AS n FROM watch_issues WHERE week = $1 ${user ? "AND user_id = $2" : ""}`, user ? [week, user] : [week]))[0].n);
    const reset = async () => { for (const t of ["watch_weeks", "watch_issues", "sites", "users", "auth.users"]) await q(`DELETE FROM ${t}`); };

    say(`Watch publishing replay: made-up accounts and stores, market IE, week ${WEEK} to 2026-12-20, cutoff ${CUTOFF}`);
    say(`Run at ${now.toISOString()} on a throwaway local database.`);

    // ---------------------------------------------------------------- 1
    say();
    say("1. Two accounts on one store; stopped after one issue, run twice more; choices changed after the cutoff");
    const ana = await person("ana"), ben = await person("ben"), cara = await person("cara");
    const beanpost = await store("beanpost.example"), leafclub = await store("leafclub.example");
    await watch(ana, beanpost, "2026-12-10T09:00:00Z");
    await watch(ben, beanpost, "2026-12-16T15:30:00Z");
    await watch(cara, beanpost, CUTOFF);
    say("  ana took beanpost.example on 10 December, ben on 16 December, cara at the cutoff's exact instant.");
    const first = await publish(["--week", WEEK, "--limit", "1"]);
    check("stopped after one issue: one made, one account still to do", /list frozen now \(2 accounts, 2 stores\)\. 1 issue made, 1 in all\. 1 account still to do/.test(first) && (await issues(WEEK)) === 1, first);
    // After the cutoff, between the runs: ben swaps his store, ana adds one.
    await watch(ben, leafclub, null, beanpost);
    await watch(ana, leafclub, null);
    say("  now, after the cutoff: ben swaps beanpost.example for leafclub.example, ana adds leafclub.example.");
    const second = await publish(["--week", WEEK]);
    const third = await publish(["--week", WEEK]);
    check("run again: the second issue is made", /list was frozen before \(2 accounts, 2 stores\)\. 1 issue made, 2 in all\.$/.test(second), second);
    check("run a third time: nothing is added", /list was frozen before \(2 accounts, 2 stores\)\. 0 issues made, 2 in all\.$/.test(third), third);
    check("exactly two private issues, one an account", (await issues(WEEK)) === 2 && (await issues(WEEK, ana)) === 1 && (await issues(WEEK, ben)) === 1, { all: await issues(WEEK), ana: await issues(WEEK, ana), ben: await issues(WEEK, ben) });
    const [a1, b1] = [await issuesOf(ana, WEEK), await issuesOf(ben, WEEK)];
    check("each issue holds what was watched at the cutoff, not the choices made after it", a1.join() === "beanpost.example" && b1.join() === "beanpost.example", { ana: a1, ben: b1 });
    check("the account that took the store at the cutoff's exact instant has no issue for this week", (await issues(WEEK, cara)) === 0, await issues(WEEK, cara));
    const [frozen] = await q<{ cutoff_at: Date; accounts: number; stores: number }>("SELECT cutoff_at, accounts, stores FROM watch_weeks WHERE week = $1", [WEEK]);
    check("the list was frozen once, for the cutoff of Monday 21 December 00:00 UTC", new Date(frozen.cutoff_at).toISOString() === CUTOFF && Number((await q<{ n: number }>("SELECT count(*)::int AS n FROM watch_weeks WHERE week = $1", [WEEK]))[0].n) === 1, new Date(frozen.cutoff_at).toISOString());
    const [{ approved }] = await q<{ approved: number }>("SELECT count(*)::int AS approved FROM watch_checks WHERE profile_id = $1 AND week = $2 AND state = 'approved'", [beanpost, WEEK]);
    check("both issues read the store's one approved check of that week", Number(approved) === 1, approved);

    // ---------------------------------------------------------------- 2
    say();
    say(`2. A week nobody ran: ${WEEK_BEFORE} to 2026-12-13, cutoff ${nextWeek(WEEK_BEFORE)}T00:00:00.000Z, made up now`);
    const missed = await publish(["--week", WEEK_BEFORE]);
    const [a0, b0] = [await issuesOf(ana, WEEK_BEFORE), await issuesOf(ben, WEEK_BEFORE)];
    check("the missed week is made up from the history: ana, who watched then, has her issue", /list frozen now \(1 account, 1 store\)\. 1 issue made, 1 in all\.$/.test(missed) && a0.join() === "beanpost.example", { printed: missed, ana: a0 });
    check("ben, who took the store after that cutoff, has none for that week", b0.length === 0 && (await issues(WEEK_BEFORE, ben)) === 0, b0);
    check("making up the missed week changed nothing of the week already published", (await issues(WEEK)) === 2 && (await issuesOf(ana, WEEK)).join() === "beanpost.example", await issues(WEEK));

    // ---------------------------------------------------------------- 3
    await reset();
    say();
    say("3. An account taken out of the pilot before its issue was written");
    const dan = await person("dan"), eve = await person("eve"), finn = await person("finn");
    const suds = await store("suds.example");
    await watch(dan, suds, "2026-12-09T09:00:00Z");
    await watch(eve, suds, "2026-12-11T09:00:00Z");
    await watch(finn, suds, "2026-12-12T09:00:00Z");
    await q("UPDATE users SET watch_pilot = false WHERE id = $1", [finn]);
    say("  dan, eve and finn watch suds.example since before the cutoff. finn is taken out of the pilot before the list is frozen.");
    const stopped = await publish(["--week", WEEK, "--limit", "1"]);
    check("taken out before the list is frozen: not in the list at all", /list frozen now \(2 accounts, 2 stores\)\. 1 issue made, 1 in all\. 1 account still to do/.test(stopped), stopped);
    const has = (await issues(WEEK, dan)) === 1 ? dan : eve, waits = has === dan ? eve : dan;
    await q("UPDATE users SET watch_pilot = false WHERE id = $1", [waits]);
    say(`  ${waits === dan ? "dan" : "eve"}, in the frozen list and still without an issue, is taken out of the pilot.`);
    const after1 = await publish(["--week", WEEK]);
    const after2 = await publish(["--week", WEEK]);
    for (const [n, out] of [[1, after1], [2, after2]] as const) {
      check(`run ${n} after that: the account is skipped and nothing is made`, /list was frozen before \(2 accounts, 2 stores\)\. 0 issues made, 1 in all\. 1 account skipped: no longer in the pilot\.$/.test(out), out);
    }
    check("the account taken out has no issue; the other has exactly one; finn has none", (await issues(WEEK, waits)) === 0 && (await issues(WEEK, has)) === 1 && (await issues(WEEK, finn)) === 0 && (await issues(WEEK)) === 1,
      { takenOut: await issues(WEEK, waits), other: await issues(WEEK, has), finn: await issues(WEEK, finn), all: await issues(WEEK) });

    // ---------------------------------------------------------------- 4
    say();
    say("4. The switch, and a week whose cutoff has not come");
    await reset();
    const gus = await person("gus"), pawplan = await store("pawplan.example");
    await watch(gus, pawplan, "2026-12-09T09:00:00Z");
    const off = await publish(["--week", WEEK], {});
    check("without WATCH_PUBLISH=on the command does nothing", /is off/.test(off) && (await issues(WEEK)) === 0 && (await q("SELECT 1 FROM watch_weeks")).length === 0, off);
    const ahead = weekOf(now);
    const early = await publish(["--week", ahead]);
    check("the week we are in is refused: its cutoff has not come", /cannot be frozen before then\. Nothing was done\.$/.test(early) && (await q("SELECT 1 FROM watch_weeks")).length === 0, early);

    // ---------------------------------------------------------------- 5
    say();
    say("5. A cutoff nobody ran; goals changed on stores still watched, at the cutoff and after it");
    await reset();
    const NEW_GOAL = "grow-email-list";
    /** Changes the goal the way the app does (set_watch), and says the change came at `at`. */
    const regoal = async (user: string, profile: string, at: string) => {
      const [{ r }] = await q<{ r: string }>("SELECT set_watch($1, $2, $3, 5, NULL) AS r", [user, profile, NEW_GOAL]);
      if (r !== "watching") throw new Error(`set_watch answered ${r}`);
      await q("UPDATE watch_selection_spans SET ended_at = $3 WHERE user_id = $1 AND profile_id = $2 AND ended_at IS NOT NULL AND ended_at = (SELECT max(ended_at) FROM watch_selection_spans WHERE user_id = $1 AND profile_id = $2)", [user, profile, at]);
      await q("UPDATE watch_selection_spans SET started_at = $3 WHERE user_id = $1 AND profile_id = $2 AND ended_at IS NULL", [user, profile, at]);
    };
    const goalsOf = async (user: string, week: string) =>
      (await q<{ host: string; goal: string }>(`SELECT s.host, x.goal FROM watch_issues i JOIN watch_issue_stores x ON x.issue_id = i.id JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id
        WHERE i.user_id = $1 AND i.week = $2 ORDER BY x.position`, [user, week])).map((r) => `${r.host} ${r.goal}`);
    const hal = await person("hal"), ivy = await person("ivy", true, "free");
    const hearth = await store("hearth.example"), kiln = await store("kiln.example");
    for (const who of [hal, ivy]) {
      await watch(who, hearth, "2026-12-09T09:00:00Z");
      await watch(who, kiln, "2026-12-11T09:00:00Z");
    }
    await regoal(hal, hearth, CUTOFF);
    await regoal(hal, kiln, "2026-12-22T10:00:00Z");
    await regoal(ivy, hearth, "2026-12-22T10:00:00Z");
    say(`  hal (5 places) and ivy (1 place) took hearth.example on 9 December and kiln.example on 11 December, for ${GOAL}.`);
    say(`  hal changed hearth.example to ${NEW_GOAL} at the cutoff's exact instant and kiln.example on 22 December; ivy changed hearth.example on 22 December.`);
    const late = await publish(["--week", WEEK]);
    check("the late run freezes each store once, with no duplicate", /list frozen now \(2 accounts, 3 stores\)\. 2 issues made, 2 in all\.$/.test(late), late);
    const h5 = await goalsOf(hal, WEEK), i5 = await goalsOf(ivy, WEEK);
    check("the week keeps the goal each store had at its cutoff, in the order the stores were taken", h5.join() === `hearth.example ${GOAL},kiln.example ${GOAL}`, h5);
    check("the one-place plan keeps the store watched longest", i5.join() === `hearth.example ${GOAL}`, i5);
    const [{ data }] = await q<{ data: { watch_periods: { store: string; goal: string; from: string; to: string | null; watching_since: string }[] } }>("SELECT watch_data($1) AS data", [hal]);
    const periods = data.watch_periods.filter((p) => p.store === "hearth.example").map((p) => `${p.goal} ${new Date(p.from).toISOString()} to ${p.to ? new Date(p.to).toISOString() : "now"}, watching since ${p.watching_since ? new Date(p.watching_since).toISOString() : "not given"}`);
    check("the export dates each goal, and keeps when the store was first taken", periods.join(" | ") === [
      `${GOAL} 2026-12-09T09:00:00.000Z to ${CUTOFF}, watching since 2026-12-09T09:00:00.000Z`,
      `${NEW_GOAL} ${CUTOFF} to now, watching since 2026-12-09T09:00:00.000Z`].join(" | "), periods);
  } finally {
    await local.stop();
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
