// The schedule of Competitor Watch: when the weekly job runs, what the wakeups between runs do, and when the person on
// duty is told. Off unless WATCH_SCHEDULE is exactly "on". WATCH_STOP=on stops all new work at once; once it is off
// again, work goes on where it was, with nothing done twice.
//
// Three triggers, each run with an id of its own:
//   - the weekly run, Monday 06:00 UTC (WATCH_WEEKLY_AT, like "tue 09:00", for another day or time): queues the week's
//     checks (queueWeek, up to the cap) and looks at those due;
//   - a wakeup every 5 minutes: ends what can no longer happen (settle), looks at the checks due again (a look that
//     failed, once its 30-minute wait is over; a run that died, once its 10-minute lease has ended) and raises alerts.
//     With WATCH_REQUESTS on it first works through the stores accounts asked for, as npm run watch-requests does: it
//     admits what waits, up to WATCH_CAPACITY (none unless set), and publishes a store once its two comparable checks
//     are approved, so nobody approves or runs anything a third time;
//   - the publishing run, Monday 00:00 UTC, the cutoff of the week that has just ended: freezes that week's list and
//     gives each account in the pilot its issue (publishWeek, web/src/server/watch-issues.ts, as npm run watch-publish
//     does). Off unless WATCH_PUBLISH is "on" as well.
//
// The weekly run and the wakeups reuse the weekly job (watch-run.ts) as it is: a look that fails is tried three times in
// all, and a check is never queued twice in a week, however often a run is repeated or how many run at once. The
// publishing run is as safe to repeat: the list is frozen once, and an account that has its issue is left alone.
//
// Alerts go to an alert log (a file, one JSON line an alert), each once. To the person on duty for the runs:
//   - missed-run: two hours after the weekly run was due (Monday 08:00 UTC) a store that was due by then has no check,
//     though the cap leaves room for it. A store an account asked for has its first check from a wakeup, so checks in
//     the week are no sign that the weekly run came;
//   - missed-wakeup: a check waited two hours past the time of its next try, so the wakeups did not come. The wakeups
//     raise the alerts, so this one comes from the first run after the gap;
//   - retries-exhausted: a check failed its last try: the third, or the first when trying again would not help, as with a
//     store that refuses us;
//   - missed-publish: by Monday 02:00 UTC (the same grace) an account in the pilot that watched a store at the cutoff
//     has no issue for the week that ended. Raised by the wakeups, which never publish themselves;
//   - week-full: the week has all the checks the cap allows, and a store that is due has none;
//   - places-full: a store an account asked for waits because every place (WATCH_CAPACITY) is taken.
// To the person who reviews the checks, once a day from 06:00 UTC for as long as it lasts:
//   - overdue-review: a check has waited two days for a decision.
// docs/WATCH-RECOVERY.md says what to do about each. Each run prints its id and the week's totals: due, attempted,
// missed, pending, approved and published.
//
// npm run watch-schedule-replay plays all of it on a test clock with a made-up look; npm run watch:lab (web/) runs it
// on a test clock with the web app on the same throwaway database, for staff to review the checks it makes. One run now,
// on a database on this computer and with made-up pages (nothing here looks at a real store):
//
//   WATCH_SCHEDULE=on npm run watch-schedule -- weekly --fixtures ../fixtures/watch --alerts alerts.jsonl
//   (or wakeup, with the same options; or publish, with WATCH_PUBLISH=on as well and no options)
//
// ops/aws/watch-schedules.json is how AWS would start the three, all of them disabled: docs/WATCH.md, "The schedule".

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { nextWeek, weekOf } from "../../web/src/lib/watch.ts";
import { cutoffOf, publishWeek, type Published } from "../../web/src/server/watch-issues.ts";
import { workRequests, type Worked } from "../../web/src/server/watch-requests.ts";
import { blockedHosts, blockList, capacityOf, copyBlockList, databaseIsHere } from "./watch-admit.ts";
import { lastEndedWeek, report } from "./watch-publish.ts";
import { fixtureLook, runWeek, TRIES, type Look } from "./watch-run.ts";

type Sql = postgres.Sql;
type Env = Record<string, string | undefined>;

/** The schedule. Times are UTC; a week starts on Monday. */
export const SCHEDULE = {
  /** The weekly run: Monday, at this hour, unless WATCH_WEEKLY_AT says otherwise. */
  weeklyHourUtc: 6,
  /** How long after the weekly run's time a week still without checks is reported, and after the cutoff a week whose issues are not all out. */
  graceMinutes: 120,
  /** How often a wakeup runs. */
  wakeupMinutes: 5,
  /** How long a look that failed waits before it is tried again. */
  retryMinutes: 30,
  /** The most checks in a week, unless WATCH_CAP says otherwise. */
  cap: 10,
  /** How long a check may wait for a person's decision before it is reported, and from which hour of the day (UTC). */
  reviewHours: 48,
  reviewFromHourUtc: 6,
} as const;

const HOUR = 3_600_000, DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
/**
 * How long after Monday 00:00 UTC the weekly run is due: WATCH_WEEKLY_AT, a day and a time in UTC ("tue 09:00"), or
 * Monday 06:00. Null when it is not written so, or is so late that a run that did not happen could not be reported in
 * its own week.
 */
export function weeklyAfter(raw: string | undefined): number | null {
  if (!raw?.trim()) return SCHEDULE.weeklyHourUtc * HOUR;
  const m = /^([a-z]{3}) ([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim().toLowerCase());
  if (!m || !DAYS.includes(m[1])) return null;
  const after = (DAYS.indexOf(m[1]) * 24 + Number(m[2])) * HOUR + Number(m[3]) * 60_000;
  return after + SCHEDULE.graceMinutes * 60_000 < 7 * 24 * HOUR ? after : null;
}
/** When the week's weekly run is due: `after` Monday 00:00 UTC (weeklyAfter). */
export const weeklyAt = (week: string, after: number = SCHEDULE.weeklyHourUtc * HOUR) => new Date(Date.parse(`${week}T00:00:00Z`) + after);
/** From when a week still without checks is reported. */
export const reportMissedAt = (week: string, after?: number) => new Date(weeklyAt(week, after).getTime() + SCHEDULE.graceMinutes * 60_000);
/** When the week's publishing run is due: its cutoff, the Monday after it at 00:00 UTC. */
export const publishAt = (week: string) => cutoffOf(week);
/** From when a week whose issues are not all out is reported. */
export const reportUnpublishedAt = (week: string) => new Date(publishAt(week).getTime() + SCHEDULE.graceMinutes * 60_000);
/** From when a check that still waits for a decision is reported, by when it began to wait. */
export function reportUnreviewedAt(since: Date): Date {
  const at = since.getTime() + SCHEDULE.reviewHours * HOUR, day = Math.floor(at / (24 * HOUR)) * 24 * HOUR;
  return new Date(Math.max(at, day + SCHEDULE.reviewFromHourUtc * HOUR));
}

/** `weekly`: weeklyAfter(). `requests`: the most stores the wakeups may admit from what was asked for, or null: they leave requests alone. */
export type Switches = { on: boolean; stopped: boolean; publish: boolean; cap: number | null; weekly: number | null; requests: number | null };

/** The switches, read again by every run, so turning one on or off needs no restart. `cap` null: WATCH_CAP is not a whole number. */
export function switchesFrom(env: Env): Switches {
  const raw = env.WATCH_CAP?.trim();
  const cap = raw ? Number(raw) : SCHEDULE.cap;
  return { on: env.WATCH_SCHEDULE === "on", stopped: env.WATCH_STOP === "on", publish: env.WATCH_PUBLISH === "on", cap: Number.isInteger(cap) && cap >= 0 ? cap : null,
    weekly: weeklyAfter(env.WATCH_WEEKLY_AT), requests: env.WATCH_REQUESTS === "on" ? capacityOf(undefined, env.WATCH_CAPACITY) ?? 0 : null };
}

export type AlertKind = "missed-run" | "missed-wakeup" | "retries-exhausted" | "missed-publish" | "week-full" | "places-full" | "overdue-review";
/** Who each alert is for: whoever looks after the runs, or whoever reviews the checks. One person may be both. */
export const OWNERS: Record<AlertKind, "ops-on-duty" | "review-on-duty"> = {
  "missed-run": "ops-on-duty", "missed-wakeup": "ops-on-duty", "retries-exhausted": "ops-on-duty", "missed-publish": "ops-on-duty", "week-full": "ops-on-duty", "places-full": "ops-on-duty",
  "overdue-review": "review-on-duty",
};
export type Alert = { key: string; kind: AlertKind; owner: string; week: string; runId: string; at: string; message: string };

export interface AlertLog {
  /** Writes the alert unless one with its key is there already. True when written. */
  raise(alert: Alert): Promise<boolean>;
  read(): Promise<Alert[]>;
}

/** The local alert log: a file, one alert a line. One process writes it at a time. */
export function fileAlertLog(file: string): AlertLog {
  const read = async (): Promise<Alert[]> => {
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Alert);
  };
  return {
    read,
    async raise(alert) {
      if ((await read()).some((a) => a.key === alert.key)) return false;
      await mkdir(dirname(file), { recursive: true });
      await appendFile(file, `${JSON.stringify(alert)}\n`);
      return true;
    },
  };
}

export type Totals = { due: number; attempted: number; missed: number; pending: number; approved: number; published: number };

/** From when a check waits for a person: its page was looked at. A made-up page may give a day from before the check was there. */
export const waitsSince = (sql: Sql) => sql`greatest(c.observed_at, c.created_at)`;
// Who is due a check: the stores queueWeek takes.
const due = (sql: Sql) => sql`p.funded AND p.status IN ('new', 'active') AND watch_allowed(p.site_id)`;

/** Checks that are past the grace for their next try, or to be taken over from a run that died, by when that was due. */
const overdueTries = (sql: Sql, at: Date) => sql`SELECT s.host, c.week::text AS week, x.since FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
    CROSS JOIN LATERAL (SELECT CASE c.state WHEN 'running' THEN c.lease_until ELSE c.not_before END AS since) x
  WHERE c.state IN ('queued', 'running') AND ${due(sql)} AND x.since <= ${new Date(at.getTime() - SCHEDULE.graceMinutes * 60_000)} ORDER BY x.since, s.host, c.id`;

/** The week's totals. A store due but never queued counts as due, and as missed once the week is over. */
export async function weekTotals(sql: Sql, week: string, now: Date, cap: number): Promise<Totals> {
  const [c] = await sql`SELECT count(*)::int AS checks,
      count(*) FILTER (WHERE attempts > 0)::int AS attempted,
      count(*) FILTER (WHERE state = 'missed')::int AS missed,
      count(*) FILTER (WHERE state IN ('queued', 'running', 'in-review'))::int AS pending,
      count(*) FILTER (WHERE state = 'approved')::int AS approved
    FROM watch_checks WHERE week = ${week}::date`;
  const [u] = await sql`SELECT count(*)::int AS n FROM watch_profiles p WHERE ${due(sql)}
    AND NOT EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.week = ${week}::date)`;
  const [i] = await sql`SELECT count(*)::int AS n FROM watch_issues WHERE week = ${week}::date`;
  const unqueued = Math.min(u.n, Math.max(0, cap - c.checks));
  const over = now.getTime() >= Date.parse(`${nextWeek(week)}T00:00:00Z`);
  return { due: c.checks + unqueued, attempted: c.attempted, missed: c.missed + (over ? unqueued : 0), pending: c.pending, approved: c.approved, published: i.n };
}

export type RunKind = "weekly" | "wakeup" | "publish";
export type Run = {
  /** `week`: the week checked, or for the publishing run the week published. */
  id: string; kind: RunKind; week: string; at: string;
  /** "ran", or why it did nothing. */
  did: "ran" | "off" | "stopped" | "refused";
  why: string | null;
  queued: number; looked: number; retried: number; missed: number;
  alerts: Alert[];
  totals: Totals | null;
  /** What the publishing run did. */
  published: Published | null;
  /** What a wakeup did about the stores accounts asked for; null when it leaves them alone. */
  requests: Worked | null;
};

export type Deps = {
  sql: Sql;
  look: Look;
  alerts: AlertLog;
  /** The clock. The database's own now() must agree with it. */
  now?: () => Date;
  env?: Env;
  log?: (line: string) => void;
  /** The most issues the publishing run makes: only for a test of a run that stops half-way. The next run makes the rest. */
  publishLimit?: number;
};

const runId = (kind: RunKind, at: Date) => `${kind}-${at.toISOString().slice(0, 16).replace(/[-:]/g, "")}Z-${randomUUID().slice(0, 6)}`;

/** The weekly run: queues the week's checks, then looks at those due. Run again, it adds nothing. */
export const weeklyRun = (d: Deps) => go("weekly", d);
/** A wakeup: works through what was asked for, ends what can no longer happen, looks at the checks due again, and raises alerts. It queues no week. */
export const wakeup = (d: Deps) => go("wakeup", d);
/** The publishing run: the week that has ended most recently, its list frozen and each issue made once. Run again, it adds nothing. */
export const publishRun = (d: Deps) => go("publish", d);

async function go(kind: RunKind, d: Deps): Promise<Run> {
  const at = (d.now ?? (() => new Date()))();
  const week = kind === "publish" ? lastEndedWeek(at) : weekOf(at);
  const s = switchesFrom(d.env ?? process.env);
  const run: Run = { id: runId(kind, at), kind, week, at: at.toISOString(), did: "ran", why: null, queued: 0, looked: 0, retried: 0, missed: 0, alerts: [], totals: null, published: null, requests: null };
  if (!s.on) Object.assign(run, { did: "off", why: `The schedule is off (WATCH_SCHEDULE is not "on"). Nothing was done.` });
  else if (s.stopped) Object.assign(run, { did: "stopped", why: "Stopped (WATCH_STOP=on): no new work was started. Nothing was done." });
  else if (kind === "publish") {
    if (!s.publish) Object.assign(run, { did: "off", why: `Publishing is off (WATCH_PUBLISH is not "on"). Nothing was done.` });
    else run.published = await publishWeek(d.sql, week, at, d.publishLimit === undefined ? undefined : { limit: d.publishLimit });
  }
  else if (s.cap === null) Object.assign(run, { did: "refused", why: "WATCH_CAP is not a whole number of 0 or more. Nothing was done." });
  else if (s.weekly === null) Object.assign(run, { did: "refused", why: `WATCH_WEEKLY_AT is not a day and a time in UTC like "tue 09:00", at the latest Sunday 21:59. Nothing was done.` });
  else {
    // Before the looks, so a store admitted now has its first check looked at now.
    if (kind === "wakeup" && s.requests !== null) {
      await copyBlockList(d.sql, await blockedHosts());
      run.requests = await workRequests(d.sql, { cap: s.requests, listed: await blockList(), now: at });
    }
    // Asked before this run takes them.
    const late = await overdueTries(d.sql, at);
    // A wakeup queues nothing: a cap of 0 to the weekly job. Both wait 30 minutes after a look that failed.
    const r = await runWeek(d.sql, { week, look: d.look, cap: kind === "weekly" ? s.cap : 0, waitMinutes: SCHEDULE.retryMinutes });
    Object.assign(run, { queued: r.queued, looked: r.seen, retried: r.retried, missed: r.missed });
    if (kind === "weekly" && s.cap === 0) run.why = "the cap is 0 (WATCH_CAP), so nothing was queued";
    run.alerts = await raiseAlerts(d, run, { ...s, cap: s.cap, weekly: s.weekly }, at, late);
    run.totals = await weekTotals(d.sql, week, at, s.cap);
  }
  (d.log ?? console.log)(describe(run));
  return run;
}

/** The first few of a list of stores, for a sentence. */
const named = (stores: string[]) => stores.slice(0, 5).join(", ") + (stores.length > 5 ? ` and ${stores.length - 5} more` : "");

async function raiseAlerts(d: Deps, run: Run, { cap, weekly, publish: publishing, requests: places }: { cap: number; weekly: number; publish: boolean; requests: number | null }, at: Date, late: Record<string, unknown>[]): Promise<Alert[]> {
  const raised: Alert[] = [];
  /** `of`: what the alert is about. With its kind it is the alert's key, so the same one is raised once. */
  const raise = async (kind: AlertKind, of: string, message: string, week = run.week) => {
    const alert: Alert = { key: `${kind}:${of}`, kind, owner: OWNERS[kind], week, runId: run.id, at: run.at, message };
    if (await d.alerts.raise(alert)) raised.push(alert);
  };
  // The wakeups did not come: this run is the first to find what they left. Once a day at most.
  if (late.length) {
    await raise("missed-wakeup", run.at.slice(0, 10), `${late.length} check(s) waited ${SCHEDULE.graceMinutes / 60} hours or more for their next try, the first since ${new Date(late[0].since as string).toISOString()}: ${named(late.map((c) => `${c.host} (week of ${c.week})`))}. `
      + "The wakeups did not come, or the schedule was stopped: see that they come again. This run goes on with the checks of this week; one whose week is over is missed.");
  }
  // Stores that are due and have no check this week. Asked in one question, so a weekly run that commits meanwhile is
  // seen whole or not at all. `since`: from when the store has been due, its last admission or resume.
  const left = cap > 0 ? await d.sql`SELECT s.host, (SELECT count(*)::int FROM watch_checks WHERE week = ${run.week}::date) AS checks,
      coalesce((SELECT max(a.created_at) FROM watch_admissions a WHERE a.profile_id = p.id AND a.outcome IN ('admitted', 'resumed')), p.created_at) AS since
    FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE ${due(d.sql)}
      AND NOT EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.week = ${run.week}::date) ORDER BY p.created_at, p.id` : [];
  if (left.length && left[0].checks >= cap) {
    // The cap leaves no room for them, whether or not the weekly run has come.
    await raise("week-full", run.week, `The week of ${run.week} has all the checks its cap allows (WATCH_CAP, ${cap}), and ${left.length} store(s) due have none: ${named(left.map((p) => p.host as string))}. `
      + "Raise the cap and start the weekly run again, which queues only those, or pause a store.");
  } else if (at.getTime() >= reportMissedAt(run.week, weekly).getTime()) {
    // The weekly run did not happen, or left stores out: it queues every store due when it runs. One admitted or resumed
    // after its time waits for the next, and is not missed.
    const missed = left.filter((p) => new Date(p.since as string).getTime() < weeklyAt(run.week, weekly).getTime());
    if (missed.length) {
      await raise("missed-run", run.week, `The weekly run of the week of ${run.week} has not happened, or left stores out: ${missed.length} store(s) due have no check by ${reportMissedAt(run.week, weekly).toISOString()}. `
        + "Start the weekly run again; it queues each check once.");
    }
  }
  // A check that failed its last try. One that ended because its store was paused or removed is no failure.
  const out = await d.sql`SELECT c.id, c.problem, c.attempts, s.host FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
    WHERE c.week = ${run.week}::date AND c.state = 'missed' AND c.attempts > 0 AND c.problem IS DISTINCT FROM 'paused' ORDER BY c.updated_at, c.id`;
  for (const c of out) {
    const why = `(${c.problem ?? "no reason given"})`;
    await raise("retries-exhausted", c.id as string, `${c.host} ${c.attempts >= TRIES ? `failed all ${TRIES} tries in the week of ${run.week} ${why}` : `could not be checked in the week of ${run.week} ${why}, and trying again would not help`}; it is missed this week.`);
  }
  // The publishing run did not happen, or did not finish: by the grace's end an account in the pilot that watched a store
  // at the cutoff has no issue for the week that ended. Asked of what was watched, so a week nobody watched in is quiet.
  const ended = lastEndedWeek(at);
  if (publishing && at.getTime() >= reportUnpublishedAt(ended).getTime()) {
    const cutoff = cutoffOf(ended);
    const [w] = await d.sql`SELECT count(DISTINCT h.user_id)::int AS n FROM watch_selection_spans h JOIN users u ON u.id = h.user_id
      WHERE u.watch_pilot AND h.started_at < ${cutoff} AND (h.ended_at IS NULL OR h.ended_at >= ${cutoff})
        AND NOT EXISTS (SELECT 1 FROM watch_issues i WHERE i.user_id = h.user_id AND i.week = ${ended}::date)`;
    if (w.n > 0) {
      await raise("missed-publish", ended,
        `The issues of the week of ${ended} are not all out: ${w.n} account(s) in the pilot have none by ${reportUnpublishedAt(ended).toISOString()}. Run the publishing again (npm run watch-publish -- --week ${ended}); it makes each issue once.`, ended);
    }
  }
  // A store an account asked for that only waits for a place: asked after this wakeup looked at what waits. No
  // places at all (no WATCH_CAPACITY) is a choice, not a limit that was reached.
  if (run.requests && places) {
    const [w] = await d.sql`SELECT count(*)::int AS n FROM watch_candidates c WHERE c.state = 'waiting' AND c.hold LIKE 'no place:%'
      AND EXISTS (SELECT 1 FROM watch_requests r WHERE r.candidate_id = c.id AND r.state = 'requested')`;
    if (w.n > 0) {
      await raise("places-full", run.week, `Every place is taken (WATCH_CAPACITY, ${places}), and ${w.n} store(s) that accounts asked for wait for one. `
        + "Raise it, or pause a store: the next wakeup then admits the one that has waited longest.");
    }
  }
  // A check nobody has decided on in time: the same checks staff's list shows (reviewQueue). Again every day while one waits.
  const waiting = at.getUTCHours() < SCHEDULE.reviewFromHourUtc ? [] : await d.sql`SELECT s.host, c.week::text AS week FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
    WHERE c.state = 'in-review' AND watch_allowed(s.id) AND ${waitsSince(d.sql)} <= ${new Date(at.getTime() - SCHEDULE.reviewHours * HOUR)} ORDER BY ${waitsSince(d.sql)}, s.host, c.id`;
  if (waiting.length) {
    await raise("overdue-review", run.at.slice(0, 10), `${waiting.length} check(s) have waited ${SCHEDULE.reviewHours} hours or more for a decision: ${named(waiting.map((c) => `${c.host} (week of ${c.week})`))}. `
      + "Decide on them at /review/watch; until then the accounts that watch these stores only read that a review is waiting.");
  }
  return raised;
}

/** One line for the log: the run's id, what it did and the week's totals. */
export function describe(r: Run): string {
  const head = `[watch-schedule] ${r.id} ${r.kind} run, week of ${r.week}`;
  if (r.did === "ran" && r.published) return `${head}: ${report(r.published).replace(/^Week of \S+: /, "")}`;
  if (r.did !== "ran" || !r.totals) return `${head}: ${r.why}`;
  const t = r.totals;
  const q = r.requests, told = q && q.looked + q.published + q.ended + q.stuck > 0
    ? ` Requested stores: ${q.looked} looked at, ${q.admitted} admitted, ${q.held} still waiting; ${q.published} published, ${q.told} request(s) told${q.ended ? `, ${q.ended} ended` : ""}${q.stuck ? `, ${q.stuck} stuck` : ""}.` : "";
  const alerts = r.alerts.length ? `; alert: ${r.alerts.map((a) => a.kind).join(", ")}` : "";
  return `${head}: ${r.queued} queued, ${r.looked} looked at, ${r.retried} to try again, ${r.missed} missed${r.why ? ` (${r.why})` : ""}${alerts}. `
    + `Week: due ${t.due}, attempted ${t.attempted}, missed ${t.missed}, pending ${t.pending}, approved ${t.approved}, published ${t.published}.${told}`;
}

/** Why the command may not run as asked, or null. The switches are the run's own to read: one that is off says so itself. */
export function refusal(kind: string | undefined, env: Env, o: { fixtures?: string; alerts?: string }): string | null {
  if (kind !== "weekly" && kind !== "wakeup" && kind !== "publish") return "Say which run: weekly, wakeup or publish. Nothing was done.";
  if (!databaseIsHere(env.DATABASE_URL)) return "This runs only on a database on this computer: the schedule is not approved for any other. Nothing was done.";
  if (kind === "publish") return null;
  if (!o.fixtures) return "--fixtures FOLDER is needed: made-up pages are the only ones this command has. Nothing was done.";
  return o.alerts ? null : "--alerts FILE is needed: the alert log, which keeps an alert from being raised twice. Nothing was done.";
}

async function main() {
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const kind = process.argv[2], fixtures = arg("fixtures"), alerts = arg("alerts");
  const no = refusal(kind, process.env, { fixtures, alerts });
  if (no) { console.log(no); return; }
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const run = await go(kind as RunKind, { sql, look: fixtureLook(fixtures ?? ""), alerts: fileAlertLog(alerts ?? "") });
    for (const a of run.alerts) console.log(`[alert for ${a.owner}] ${a.message}`);
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
