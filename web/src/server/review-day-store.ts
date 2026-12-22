// My day (migration 0056): who reviews what today, and how long it took. Relative imports only, like design-store.ts,
// on a connection or transaction it is given.
//
// Two rules hold it together. The decision is the truth: finishing a task is part of the transaction that saves the
// verdict or the rating (afterVerdict, afterRating), never a button. And what a store needs next is worked out from how
// the store stands (nextFor), so an undo, a retry or a decision made outside My day all end in the same place.

import type postgres from "postgres";
import { CALIBRATION_STORES } from "../lib/design-rating.ts";
import { HISTORY_DAYS, LEASE_SECONDS, type DayHistory, type DaySync, type DayTask, type DayTaskKind, type DayTaskStatus, type MyDay, type TeamDay } from "../lib/review-day.ts";
import { DesignError, RATEABLE, VERDICT } from "./design-store.ts";

type Sql = postgres.Sql | postgres.TransactionSql;

/** Off unless it says exactly "on": then nothing here is read or written. */
export const dayOn = () => process.env.REVIEW_DAY === "on";
/** Whether a task board is connected (none is yet, outside the demo): only changes what My day says. */
const boardOn = () => process.env.REVIEW_DAY_BOARD === "on";

/** The team's working day. Times are kept in UTC; only the date is local. */
const TODAY = (sql: Sql) => sql`(now() AT TIME ZONE 'Europe/Belgrade')::date`;
const OPEN = (sql: Sql) => sql`t.status IN ('open', 'blocked')`;
/**
 * What is on a person's list now: today's tasks, and anything unfinished from an earlier day. The morning run moves unfinished
 * tasks to today, but it does not run at a weekend, on a day off or before 06:00, and the work is still theirs then.
 */
const ON_LIST = (sql: Sql) => sql`(t.work_date=${TODAY(sql)} OR ${OPEN(sql)})`;
/** Seconds over `review_time x`: a running stretch counts up to now, or to where its page was last heard from if it went quiet. */
export const SECONDS = (sql: Sql) => sql`coalesce(round(extract(epoch FROM sum(coalesce(x.ended_at, CASE WHEN now() - x.seen_at <= make_interval(secs => ${LEASE_SECONDS}) THEN now() ELSE x.seen_at END) - x.started_at))), 0)::int`;
/** What a person (`who`) spent on reviews on a day, whatever became of the task: carried over or replaced, the time was theirs. */
export const DAY_SECONDS = (sql: Sql, who: postgres.PendingQuery<postgres.Row[]> | string, date: postgres.PendingQuery<postgres.Row[]> | string) =>
  sql`(SELECT ${SECONDS(sql)} FROM review_time x WHERE x.user_id=${who as string} AND (x.started_at AT TIME ZONE 'Europe/Belgrade')::date=${date as string})`;
/** The pictures a store is judged on, as one short value. */
const EVIDENCE = (sql: Sql, siteId: string) => sql`(SELECT md5(coalesce(string_agg(p.live_capture_id::text, ',' ORDER BY p.live_capture_id), '')) FROM pages p WHERE p.site_id=${siteId} AND p.live_capture_id IS NOT NULL)`;

/** A store with a page users see that nobody has reviewed: the Unreviewed pile's own rule (site-reviews.ts). */
const UNREVIEWED = (sql: Sql, siteId: postgres.PendingQuery<postgres.Row[]>) => sql`(EXISTS (SELECT 1 FROM pages g WHERE g.site_id=${siteId} AND g.live_capture_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM site_reviews r WHERE r.site_id=${siteId} AND r.page_url IS NULL AND r.status<>'rejected'))`;

const LABELS: Record<DayTaskKind, string> = { site: "Is this store worth having?", design: "Rate the design", second: "Rate the design", settle: "Settle a disagreement" };
const SCREENS: Record<DayTaskKind, string> = { site: "/review/sites?source=unreviewed", design: "/review/design?source=rate", second: "/review/design?source=second", settle: "/review/design?source=settle" };

const log = (tx: Sql, taskId: string, userId: string | null, event: string, detail: string | null = null) =>
  tx`INSERT INTO review_task_events (task_id, user_id, event, detail) VALUES (${taskId}, ${userId}, ${event}, ${detail})`;

/** A person's day changed: the task board is told again. */
async function touch(tx: Sql, userId: string | null, date: string): Promise<void> {
  if (!userId) return;
  await tx`INSERT INTO review_day_sync (user_id, work_date) VALUES (${userId}, ${date})
    ON CONFLICT (user_id, work_date) DO UPDATE SET version=review_day_sync.version+1, next_try_at=now(), attempts=0`;
}
const dateOf = (t: Record<string, unknown>) => t.day as string;

/** Ends a person's running stretch: now, or where their page was last heard from if it went quiet. */
async function stopClock(tx: Sql, userId: string, taskId?: string): Promise<void> {
  const ended = await tx`UPDATE review_time SET ended_at=CASE WHEN now() - seen_at <= make_interval(secs => ${LEASE_SECONDS}) THEN now() ELSE seen_at END
    WHERE user_id=${userId} AND ended_at IS NULL ${taskId ? tx`AND task_id=${taskId}` : tx``} RETURNING task_id`;
  for (const e of ended) {
    const [t] = await tx`SELECT work_date::text AS day FROM review_tasks WHERE id=${e.task_id}`;
    await touch(tx, userId, dateOf(t));
  }
}

/**
 * Who takes a design task on this store: someone who may, has no say on it yet, and has the least open. `first` goes
 * to them when they can. Null: nobody can, and it waits. A disagreement goes to a person chosen to settle them even when
 * they are one of the two who disagree, if there is no other: it would wait for good.
 */
async function personFor(tx: Sql, siteId: string, kind: "design" | "second" | "settle", first: string | null): Promise<string | null> {
  const rated = tx`EXISTS (SELECT 1 FROM design_ratings r WHERE r.site_id=${siteId} AND r.kind='rating' AND r.status='active' AND NOT r.settles AND r.reviewer_id=p.user_id)`;
  const [p] = await tx`SELECT p.user_id FROM review_people p JOIN users u ON u.id=p.user_id
    WHERE p.active AND u.is_staff AND ${kind === "settle" ? tx`p.can_settle` : tx`p.can_design AND NOT ${rated}`}
    ORDER BY ${rated}, (p.user_id IS NOT DISTINCT FROM ${first}::uuid) DESC, (SELECT count(*) FROM review_tasks t WHERE t.user_id=p.user_id AND ${OPEN(tx)}), u.email LIMIT 1`;
  return (p?.user_id as string | undefined) ?? null;
}

/** Closes open tasks that no longer make sense. The time spent on them stays with whoever spent it. */
async function replace(tx: Sql, siteId: string, kinds: readonly DayTaskKind[], why: string): Promise<void> {
  if (!kinds.length) return;
  const rows = await tx`UPDATE review_tasks t SET status='replaced', note=${why} WHERE t.site_id=${siteId} AND ${OPEN(tx)} AND t.kind IN ${tx(kinds as string[])} RETURNING t.id, t.user_id, t.work_date::text AS day`;
  for (const t of rows) {
    if (t.user_id) await stopClock(tx, t.user_id as string, t.id as string);
    await log(tx, t.id as string, null, "replaced", why);
    await touch(tx, t.user_id as string | null, dateOf(t));
  }
}

/**
 * The one design task a store needs now, from how it stands, given to someone if nobody has it. A store judged of value is
 * rated; one of the calibration, or a 4, is rated again by someone else; two people two tiers apart are settled by whoever was chosen for it.
 * Answers the settlement it just gave someone, for them to be told (review-day-notice.ts).
 */
async function nextFor(tx: Sql, siteId: string, first: string | null): Promise<string | null> {
  const [s] = await tx`SELECT s.design_tier, s.design_raters, s.design_settle, ${VERDICT(tx)} AS verdict, ${RATEABLE(tx)} AS rateable,
      s.id IN (SELECT site_id FROM (SELECT site_id, min(created_at) AS at FROM design_ratings WHERE kind='rating' AND status='active' AND site_id IS NOT NULL
        GROUP BY site_id ORDER BY at, site_id LIMIT ${CALIBRATION_STORES}) c) AS calibration
    FROM sites s WHERE s.id=${siteId}`;
  const need: "design" | "second" | "settle" | null = !s?.rateable ? null
    : s.design_settle ? "settle"
    : s.design_raters === 1 && (s.design_tier === 4 || s.calibration) ? "second"
    : s.design_raters === 0 && s.verdict === "valuable" ? "design" : null;
  await replace(tx, siteId, (["design", "second", "settle"] as const).filter((k) => k !== need), "No longer needed");
  if (!need) return null;
  const [has] = await tx`SELECT t.id, t.user_id FROM review_tasks t WHERE t.site_id=${siteId} AND t.kind=${need} AND ${OPEN(tx)}`;
  if (has?.user_id) return null;
  const who = await personFor(tx, siteId, need, first);
  if (has && !who) return null;
  const [t] = has
    ? await tx`UPDATE review_tasks SET user_id=${who}, work_date=${TODAY(tx)} WHERE id=${has.id} RETURNING id, work_date::text AS day`
    : await tx`INSERT INTO review_tasks (user_id, kind, site_id, work_date, first_date) VALUES (${who}, ${need}, ${siteId}, ${TODAY(tx)}, ${TODAY(tx)}) RETURNING id, work_date::text AS day`;
  if (who) await log(tx, t.id as string, who, "given");
  await touch(tx, who, dateOf(t));
  return who && need === "settle" ? (t.id as string) : null;
}

/** A decision was saved: close the task it answers, credited to whoever decided, and work out what the store needs next. */
async function decided(tx: Sql, by: string, siteId: string, kind: DayTaskKind, decisionId: string): Promise<void> {
  let [task] = await tx`SELECT t.id, t.user_id, t.work_date::text AS day, t.evidence, t.evidence IS NOT DISTINCT FROM ${EVIDENCE(tx, siteId)} AS same FROM review_tasks t
    WHERE t.site_id=${siteId} AND t.kind=${kind} AND ${OPEN(tx)} FOR UPDATE`;
  if (task?.user_id === by && task.evidence && !task.same) {
    throw new DesignError("This store's pictures changed after you started. Reload the page, look again and press Start.", 409, "PICTURES_CHANGED");
  }
  if (task?.user_id && task.user_id !== by) {
    await replace(tx, siteId, [kind], "Someone else reviewed it first");
    task = undefined as never;
  }
  const [takesPart] = await tx`SELECT 1 FROM review_people WHERE user_id=${by}`;
  if (!task && !takesPart) return;
  // From the ordinary piles, with no task of theirs: it counts for them all the same, with no time to show.
  // A task finished before the day's list was made (a weekend, a day off, early morning) counts for the day it was finished.
  const [done] = task
    ? await tx`UPDATE review_tasks SET user_id=${by}, status='done', note=NULL, done_at=now(), decision_id=${decisionId}, work_date=${TODAY(tx)} WHERE id=${task.id} RETURNING id, work_date::text AS day`
    : await tx`INSERT INTO review_tasks (user_id, kind, site_id, work_date, first_date, status, done_at, decision_id)
        VALUES (${by}, ${kind}, ${siteId}, ${TODAY(tx)}, ${TODAY(tx)}, 'done', now(), ${decisionId}) RETURNING id, work_date::text AS day`;
  await stopClock(tx, by, done.id as string);
  await log(tx, done.id as string, by, "done");
  await touch(tx, by, dateOf(done));
  if (task && dateOf(task) !== dateOf(done)) await touch(tx, by, dateOf(task));
}

/** Holds a store's row. Not FOR UPDATE: saving a review already shares the row, so two people judging one store at once would each wait for the other. */
const hold = (tx: Sql, siteId: string) => tx`SELECT 1 FROM sites WHERE id=${siteId} FOR NO KEY UPDATE`;

/** A person said what a store is worth, in the transaction that saves it. */
export async function afterVerdict(tx: Sql, by: string, siteId: string, reviewId: string): Promise<void> {
  await hold(tx, siteId);
  await decided(tx, by, siteId, "site", reviewId);
  await nextFor(tx, siteId, by);
}

/**
 * A person hid a store or sent it for a retake, in the transaction that saves it. They looked at it and said what it needs,
 * so a task to judge it is done: the store has left the pile it opens. With no such task there is nothing to count.
 */
export async function afterAction(tx: Sql, by: string, siteId: string, reviewId: string): Promise<void> {
  await hold(tx, siteId);
  const [task] = await tx`SELECT 1 FROM review_tasks t WHERE t.site_id=${siteId} AND t.kind='site' AND ${OPEN(tx)}`;
  if (task) await decided(tx, by, siteId, "site", reviewId);
}

/**
 * A person rated a store, in the transaction that saves it (which holds the store's row). Rating it again later is a change,
 * not another review, unless it settles a disagreement. Answers the settlement this led to, if it was given to someone.
 */
export async function afterRating(tx: Sql, by: string, siteId: string, rating: { id: string; settles: boolean }): Promise<string | null> {
  const [had] = await tx`SELECT count(*) FILTER (WHERE reviewer_id=${by})::int AS mine, count(DISTINCT reviewer_id)::int AS others
    FROM design_ratings WHERE site_id=${siteId} AND kind='rating' AND status='active' AND id<>${rating.id}`;
  if (rating.settles || !had.mine) await decided(tx, by, siteId, rating.settles ? "settle" : had.others ? "second" : "design", rating.id);
  return nextFor(tx, siteId, by);
}

/** A decision was taken back: its task opens again for the same person today, its time kept, and what followed from it is worked out again. */
export async function afterUndo(tx: Sql, by: string, siteId: string, decisionId: string): Promise<void> {
  await hold(tx, siteId);
  const [task] = await tx`SELECT t.id, t.kind, t.user_id, t.work_date::text AS day FROM review_tasks t WHERE t.decision_id=${decisionId} AND t.status='done' FOR UPDATE`;
  if (task) {
    const [other] = await tx`SELECT 1 FROM review_tasks t WHERE t.site_id=${siteId} AND t.kind=${task.kind} AND ${OPEN(tx)}`;
    // What the undone decision led to goes first, so that a reopened rating is not mistaken for one already given out.
    const [now] = await tx`UPDATE review_tasks SET status=${other ? "replaced" : "open"}, done_at=NULL, decision_id=NULL, evidence=NULL, work_date=${TODAY(tx)} WHERE id=${task.id} RETURNING work_date::text AS day`;
    await log(tx, task.id as string, by, "reopened", "The decision was taken back");
    await touch(tx, task.user_id as string | null, dateOf(task));
    if (dateOf(now) !== dateOf(task)) await touch(tx, task.user_id as string | null, dateOf(now));
  }
  await nextFor(tx, siteId, task?.user_id as string | null ?? null);
}

/**
 * Today's list: what is unfinished comes first, then second opinions and settlements, then each person's number of
 * new stores, on top of what they still have, best ranked first. Run again it only fills gaps. Answers how many tasks
 * it gave out, and which settlements, for those they went to to be told.
 *
 * Someone who no longer takes part keeps nothing: what they had goes to others.
 */
export async function planDay(tx: Sql): Promise<{ date: string; given: number; carried: number; settle: string[] }> {
  await tx`SELECT pg_advisory_xact_lock(hashtext('review-day'))`;
  const [{ date }] = await tx`SELECT ${TODAY(tx)}::text AS date`;
  // Every store this may touch, then every task, held from the start and in one order: a decision saved meanwhile waits its turn.
  const stores = await tx`SELECT s.id FROM sites s WHERE s.design_settle OR s.design_raters=1 OR EXISTS (SELECT 1 FROM review_tasks t WHERE t.site_id=s.id AND ${OPEN(tx)}) ORDER BY s.id FOR NO KEY UPDATE`;
  await tx`SELECT 1 FROM review_tasks t WHERE ${OPEN(tx)} ORDER BY t.id FOR UPDATE`;
  const left = await tx`SELECT t.site_id, t.kind FROM review_tasks t JOIN users u ON u.id=t.user_id LEFT JOIN review_people p ON p.user_id=t.user_id
    WHERE ${OPEN(tx)} AND (p.active IS NOT TRUE OR NOT u.is_staff)`;
  for (const t of left) await replace(tx, t.site_id as string, [t.kind as DayTaskKind], "Its reviewer no longer takes part");
  // A store to judge that has left the unreviewed pile some other way (someone flagged it, its pages went): its link would open nothing.
  const gone = await tx`SELECT t.site_id FROM review_tasks t WHERE ${OPEN(tx)} AND t.kind='site' AND NOT ${UNREVIEWED(tx, tx`t.site_id`)}`;
  for (const t of gone) await replace(tx, t.site_id as string, ["site"], "It no longer waits to be judged");
  const before = await tx`SELECT t.id, t.user_id, t.work_date::text AS day FROM review_tasks t WHERE ${OPEN(tx)} AND t.work_date < ${date} AND t.user_id IS NOT NULL ORDER BY t.id`;
  for (const t of before) {
    await tx`UPDATE review_tasks SET work_date=${date} WHERE id=${t.id}`;
    await log(tx, t.id as string, t.user_id as string, "carried", `From ${dateOf(t)}`);
    await touch(tx, t.user_id as string, dateOf(t));
    await touch(tx, t.user_id as string, date as string);
  }
  const given = async () => (await tx`SELECT count(*)::int AS n FROM review_task_events WHERE event='given'`)[0].n as number;
  const start = await given();
  // Stores part way through, longest waiting first. nextFor gives out what nobody has.
  const partWay = stores.length ? await tx`SELECT s.id FROM sites s WHERE s.id IN ${tx(stores.map((s) => s.id as string))} ORDER BY s.design_rated_at, s.host` : [];
  const settle: string[] = [];
  for (const s of partWay) {
    const gave = await nextFor(tx, s.id as string, null);
    if (gave) settle.push(gave);
  }
  // New stores each day on top of what is left: only stores first given (or judged) today count toward the number.
  const people = await tx`SELECT p.user_id, p.stores_a_day - (SELECT count(*)::int FROM review_tasks t WHERE t.user_id=p.user_id AND t.kind='site' AND t.first_date=${date} AND t.status<>'replaced') AS room
    FROM review_people p JOIN users u ON u.id=p.user_id WHERE p.active AND p.can_sites AND u.is_staff ORDER BY u.email`;
  for (let round = 0; people.some((p) => (p.room as number) > round); round++) {
    for (const p of people.filter((x) => (x.room as number) > round)) {
      const [t] = await tx`INSERT INTO review_tasks (user_id, kind, site_id, work_date, first_date)
        SELECT ${p.user_id}, 'site', s.id, ${date}, ${date} FROM sites s
        WHERE ${UNREVIEWED(tx, tx`s.id`)}
          AND NOT EXISTS (SELECT 1 FROM review_tasks t WHERE t.site_id=s.id AND t.kind='site' AND ${OPEN(tx)})
        ORDER BY s.rank NULLS LAST, s.host LIMIT 1 ON CONFLICT DO NOTHING RETURNING id`;
      if (!t) return { date: date as string, given: (await given()) - start, carried: before.length, settle };
      await log(tx, t.id as string, p.user_id as string, "given");
      await touch(tx, p.user_id as string, date as string);
    }
  }
  return { date: date as string, given: (await given()) - start, carried: before.length, settle };
}

/** Days nobody works, first and last included. Written here for now: leave and holidays are kept in another tool. */
const DAYS_OFF = [["2026-12-25", "2026-12-28"], ["2027-01-01", "2027-01-04"]] as const;

/** Whether the team is at work: a weekday that is not a day off, between 06:00 and 20:00 in Belgrade. */
export function atWork(at = new Date()): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Belgrade", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`, hour = Number(p.hour);
  return !["Sat", "Sun"].includes(p.weekday) && hour >= 6 && hour < 20 && !DAYS_OFF.some(([first, last]) => day >= first && day <= last);
}

/** Deletes times older than 12 months, and the events that would tell them. The decisions stay. The database refuses anything newer. */
export async function forgetTimes(sql: Sql): Promise<number> {
  const times = await sql`DELETE FROM review_time WHERE started_at < now() - interval '12 months'`;
  await sql`DELETE FROM review_task_events WHERE event IN ('started', 'paused') AND at < now() - interval '12 months'`;
  return times.count;
}

/** Start, keep going, pause, or say it cannot be done. Only on one's own open task; the clock is the server's. */
export async function actOn(tx: Sql, me: string, id: string, action: unknown, note: unknown): Promise<void> {
  const [t] = /^[0-9a-f-]{36}$/i.test(id) ? await tx`SELECT t.id, t.site_id, t.status, t.work_date::text AS day FROM review_tasks t WHERE t.id=${id} AND t.user_id=${me} FOR UPDATE` : [];
  if (!t) throw new DesignError("That task is not on your list.", 404, "NOT_FOUND");
  // A last beat or pause can arrive just after the decision did.
  if (action === "beat" || action === "pause") {
    if (action === "beat" && (await tx`UPDATE review_time SET seen_at=now() WHERE task_id=${id} AND user_id=${me} AND ended_at IS NULL AND now() - seen_at <= make_interval(secs => ${LEASE_SECONDS}) RETURNING id`).length) return;
    const [running] = await tx`SELECT 1 FROM review_time WHERE task_id=${id} AND user_id=${me} AND ended_at IS NULL`;
    if (!running) return;
    await stopClock(tx, me, id);
    return void (await log(tx, id, me, "paused", action === "beat" ? "The page went quiet" : null));
  }
  if (t.status !== "open" && t.status !== "blocked") throw new DesignError("That task is already closed.", 409, "CLOSED");
  if (action === "start") {
    const [running] = await tx`SELECT 1 FROM review_time WHERE task_id=${id} AND user_id=${me} AND ended_at IS NULL AND now() - seen_at <= make_interval(secs => ${LEASE_SECONDS})`;
    if (running) return;
    await stopClock(tx, me);
    await tx`UPDATE review_tasks SET status='open', note=NULL, evidence=${EVIDENCE(tx, t.site_id as string)} WHERE id=${id}`;
    await tx`INSERT INTO review_time (task_id, user_id) VALUES (${id}, ${me})`;
    await log(tx, id, me, "started");
  } else if (action === "block") {
    const why = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (why.length < 3) throw new DesignError("Say in a few words what is in the way.", 400, "BAD_REQUEST");
    await stopClock(tx, me, id);
    await tx`UPDATE review_tasks SET status='blocked', note=${why} WHERE id=${id}`;
    await log(tx, id, me, "blocked", why);
  } else throw new DesignError("action must be start, beat, pause or block.", 400, "BAD_REQUEST");
  await touch(tx, me, dateOf(t));
}

/** Whether this person is one of those chosen to settle disagreements. */
export const MAY_SETTLE = (sql: Sql, userId: string) => sql`EXISTS (SELECT 1 FROM review_people sp WHERE sp.user_id=${userId} AND sp.can_settle AND sp.active)`;

/** Who takes part, and whether they may see the whole team's day. Null: not in the team. */
export async function personOf(sql: Sql, userId: string): Promise<{ seesTeam: boolean } | null> {
  const [p] = await sql`SELECT sees_team FROM review_people WHERE user_id=${userId} AND (active OR sees_team)`;
  return p ? { seesTeam: p.sees_team as boolean } : null;
}

/** The calibration report compares people by name: with My day on it is for those who may see the team's day, otherwise for all staff as before. */
export const seesReport = async (sql: Sql, userId: string) => !dayOn() || Boolean((await personOf(sql, userId))?.seesTeam);

const syncOf = (r: Record<string, unknown> | undefined): DaySync =>
  !boardOn() ? "off" : !r ? "none" : r.problem === "no-member" || (r.attempts as number) >= 5 ? "attention" : (r.sent_version as number) >= (r.version as number) ? "sent" : "waiting";

export async function myDay(sql: Sql, me: string, seesTeam: boolean): Promise<MyDay> {
  const rows = await sql`SELECT t.id, t.kind, t.status, t.note, s.host, coalesce(s.brand, s.host) AS brand, CASE WHEN t.first_date < ${TODAY(sql)} THEN t.first_date::text END AS since,
      (SELECT ${SECONDS(sql)} FROM review_time x WHERE x.task_id=t.id AND x.user_id=${me}) AS seconds,
      EXISTS (SELECT 1 FROM review_time x WHERE x.task_id=t.id AND x.user_id=${me} AND x.ended_at IS NULL AND now() - x.seen_at <= make_interval(secs => ${LEASE_SECONDS})) AS running
    FROM review_tasks t JOIN sites s ON s.id=t.site_id WHERE t.user_id=${me} AND ${ON_LIST(sql)} AND t.status<>'replaced'
    ORDER BY t.first_date, t.created_at, t.id`;
  const [sync] = await sql`SELECT version, sent_version, attempts, problem FROM review_day_sync WHERE user_id=${me} AND work_date=${TODAY(sql)}`;
  const [{ date, seconds }] = await sql`SELECT ${TODAY(sql)}::text AS date, ${DAY_SECONDS(sql, me, TODAY(sql))} AS seconds`;
  const tasks = rows.map((r): DayTask => ({
    id: r.id as string, label: LABELS[r.kind as DayTaskKind], host: r.host as string, brand: r.brand as string, status: r.status as DayTaskStatus, note: r.note as string | null,
    href: `${SCREENS[r.kind as DayTaskKind]}&host=${encodeURIComponent(r.host as string)}&task=${r.id}`,
    seconds: r.seconds as number, running: r.running as boolean, since: (r.since as string | null) ?? null,
  }));
  return { date: date as string, tasks, done: tasks.filter((t) => t.status === "done").length, total: tasks.length, seconds: seconds as number, sync: syncOf(sync), seesTeam };
}

export async function teamDay(sql: Sql): Promise<TeamDay> {
  const [people, [all], [{ date }]] = [
    await sql`SELECT coalesce(u.name, u.email) AS name, count(t.id) FILTER (WHERE t.status<>'replaced')::int AS total, count(t.id) FILTER (WHERE t.status='done')::int AS done,
        count(t.id) FILTER (WHERE t.status='blocked')::int AS blocked, count(t.id) FILTER (WHERE t.status<>'replaced' AND t.first_date < ${TODAY(sql)})::int AS carried,
        ${DAY_SECONDS(sql, sql`u.id`, TODAY(sql))} AS seconds,
        count(t.id) FILTER (WHERE t.status='done' AND NOT EXISTS (SELECT 1 FROM review_time x WHERE x.task_id=t.id))::int AS untimed,
        y.version, y.sent_version, y.attempts, y.problem
      FROM review_people p JOIN users u ON u.id=p.user_id LEFT JOIN review_tasks t ON t.user_id=u.id AND ${ON_LIST(sql)}
        LEFT JOIN review_day_sync y ON y.user_id=u.id AND y.work_date=${TODAY(sql)}
      WHERE p.active GROUP BY u.id, y.id ORDER BY 1`,
    await sql`SELECT count(DISTINCT t.site_id) FILTER (WHERE t.status='done')::int AS stores, count(*) FILTER (WHERE t.status='done' AND t.kind='site')::int AS verdicts,
        count(*) FILTER (WHERE t.status='done' AND t.kind='design')::int AS first, count(*) FILTER (WHERE t.status='done' AND t.kind='second')::int AS second,
        count(*) FILTER (WHERE t.status='done' AND t.kind='settle')::int AS settled,
        (SELECT count(*)::int FROM review_tasks t WHERE ${OPEN(sql)} AND t.user_id IS NULL) AS unassigned
      FROM review_tasks t WHERE t.work_date=${TODAY(sql)}`,
    await sql`SELECT ${TODAY(sql)}::text AS date`,
  ];
  return {
    date: date as string,
    people: people.map((p) => ({ name: p.name as string, done: p.done as number, total: p.total as number, blocked: p.blocked as number, carried: p.carried as number, seconds: p.seconds as number, untimed: p.untimed as number, sync: syncOf(p.version == null ? undefined : p) })),
    stores: all.stores as number, verdicts: all.verdicts as number, firstRatings: all.first as number, secondRatings: all.second as number, settled: all.settled as number, unassigned: all.unassigned as number,
  };
}

/**
 * The days before today, newest first: what each person finished, what they left unfinished and the time they spent. Read from
 * what was saved then (when a task was done, the note made when it was carried over, the stretches timed), so a task that has
 * moved on since still counts for its day. Those who may see the team's day see everyone, the rest only themselves. Days on
 * which nothing happened are left out.
 */
export async function dayHistory(sql: Sql, me: string, seesTeam: boolean): Promise<DayHistory> {
  const rows = await sql`SELECT d.day::text AS day, coalesce(u.name, u.email) AS name,
      (SELECT count(*)::int FROM review_tasks t WHERE t.user_id=u.id AND t.status='done' AND (t.done_at AT TIME ZONE 'Europe/Belgrade')::date=d.day) AS done,
      (SELECT count(*)::int FROM review_task_events e WHERE e.event='carried' AND e.user_id=u.id AND e.detail='From ' || d.day::text)
        + (SELECT count(*)::int FROM review_tasks t WHERE t.user_id=u.id AND ${OPEN(sql)} AND t.work_date=d.day) AS unfinished,
      ${DAY_SECONDS(sql, sql`u.id`, sql`d.day`)} AS seconds
    FROM (SELECT generate_series(${TODAY(sql)} - ${HISTORY_DAYS}::int, ${TODAY(sql)} - 1, interval '1 day')::date AS day) d
      CROSS JOIN review_people p JOIN users u ON u.id=p.user_id
    WHERE ${seesTeam ? sql`(p.active OR u.id=${me})` : sql`u.id=${me}`}
    ORDER BY d.day DESC, 2`;
  const days: DayHistory["days"] = [];
  for (const r of rows) {
    if (days.at(-1)?.date !== r.day) days.push({ date: r.day as string, people: [] });
    days.at(-1)!.people.push({ name: r.name as string, done: r.done as number, unfinished: r.unfinished as number, seconds: r.seconds as number });
  }
  return { days: days.filter((d) => d.people.some((p) => p.done || p.unfinished || p.seconds)) };
}
