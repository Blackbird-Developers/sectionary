// Builds each account's private weekly issue (Competitor Watch, migrations 60 and 63) and reads one back. An issue keeps
// which stores the account watched at the week's cutoff; what happened at them is read through the shared check each time, so a check
// approved late or a finding corrected shows in every issue that has it, and one store's change is written once.
import type postgres from "postgres";
import type { Plan, WatchAnswer, WatchFinding, WatchFindingKind, WatchGoal, WatchIssue, WatchIssueStore, WatchIssueSummary } from "../contracts/api.ts";
import { DEFAULT_GOAL, issueTitle, isWeek, nextWeek, wasChecked, WATCH_SLOTS, watchNote, watchState, type CheckRow } from "../lib/watch.ts";
import { accessOf, isPaid } from "./plans.ts";
import { recommendFor } from "./watch-recommend.ts";

type Sql = postgres.Sql;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

/**
 * How many stores an account may watch at once: the trial counts as Pro. Asked of the plan itself, not through can(),
 * which allows everything while PLAN_GATES is off.
 */
export const watchSlots = (user: { plan: Plan; trialEndsAt: string | null }) => (isPaid(accessOf(user)) ? WATCH_SLOTS.paid : WATCH_SLOTS.free);

/**
 * When a week's list of stores is frozen: the Monday after it, 00:00 UTC. The week of Monday 14 December (14 to 20
 * December) is frozen at Monday 21 December 00:00 UTC. A store added, swapped or stopped at that instant or after it
 * counts from the next week's issue.
 */
export const cutoffOf = (week: string) => new Date(`${nextWeek(week)}T00:00:00.000Z`);

export type Frozen = { frozen: boolean; accounts: number; stores: number };
/**
 * Freezes the week's list (migration 63): for every account in the pilot, the stores it watched when the cutoff came
 * (taken before it, and not stopped before it), the longest watched first, as many as its plan allows. Read from the history of what was watched
 * (watch_selection_spans), not from what is watched now, so it gives the same list whenever it runs: on time, late, or
 * weeks later for a cutoff that was missed. Written once, in one transaction: run again, it finds the week frozen and
 * changes nothing, whatever the accounts did meanwhile. `frozen` says whether this call did it.
 *
 * Two things are read as they are when it runs, because no history of them is kept: who is in the pilot, and the plan.
 * The pilot is asked once more when each issue is written (buildIssues).
 */
export async function freezeWeek(sql: Sql, week: string, now = new Date()): Promise<Frozen> {
  if (!isWeek(week)) throw new Error(`${week} is not a Monday written as a date`);
  const cutoff = cutoffOf(week);
  if (now.getTime() < cutoff.getTime()) throw new Error(`The week of ${week} cannot be frozen before its cutoff, ${cutoff.toISOString()}`);
  return await sql.begin(async (tx) => {
    // Whoever is second waits here for the first, then finds the row.
    const [mine] = await tx`INSERT INTO watch_weeks (week, cutoff_at) VALUES (${week}::date, ${cutoff}) ON CONFLICT (week) DO NOTHING RETURNING week`;
    if (!mine) {
      const [w] = await tx`SELECT accounts, stores FROM watch_weeks WHERE week = ${week}::date`;
      return { frozen: false, accounts: w.accounts as number, stores: w.stores as number };
    }
    // "At or after the cutoff belongs to the next week": taken before it (<) counts, and so does stopped at it or later (>=).
    // The same for a goal changed: the change ends one stretch and starts the next at the same instant (migration 69),
    // so the cutoff falls in one of them. Ordered by when the watch began, which a goal change keeps.
    const rows = await tx`SELECT h.user_id, h.profile_id, h.goal, u.plan, u.trial_ends_at
      FROM watch_selection_spans h JOIN users u ON u.id = h.user_id
      WHERE u.watch_pilot AND h.started_at < ${cutoff} AND (h.ended_at IS NULL OR h.ended_at >= ${cutoff})
      ORDER BY h.user_id, h.watched_since, h.profile_id`;
    const accounts = new Map<string, typeof rows[number][]>();
    for (const r of rows) accounts.set(r.user_id, [...(accounts.get(r.user_id) ?? []), r]);
    let stores = 0;
    for (const [userId, all] of accounts) {
      const kept = all.slice(0, watchSlots({ plan: all[0].plan as Plan, trialEndsAt: iso(all[0].trial_ends_at) }));
      for (const [i, r] of kept.entries()) {
        await tx`INSERT INTO watch_week_selections (week, user_id, profile_id, goal, position) VALUES (${week}::date, ${userId}, ${r.profile_id}, ${r.goal}, ${i})`;
      }
      stores += kept.length;
    }
    await tx`UPDATE watch_weeks SET accounts = ${accounts.size}, stores = ${stores} WHERE week = ${week}::date`;
    return { frozen: true, accounts: accounts.size, stores };
  }) as Frozen;
}

export type BuildOptions = {
  /** Told every account as its issue is about to be written (the tests stop a run there). */
  each?: (userId: string) => void;
  /** Write at most this many issues in this run, then stop: the rest are for the next run. */
  limit?: number;
};
export type Built = { made: number; skipped: number; left: number };
/**
 * An issue for every account in the week's frozen list that is still in the pilot; run again, it adds nothing. Each
 * account's issue is written on its own, so a run that died part of the way, or was stopped by `limit`, is finished by
 * running it again. A week that is not frozen yet has none.
 *
 * An account taken out of the pilot after the list was frozen gets no issue, now or on a later run: the pilot is asked
 * in the transaction that writes the issue, and the row is held so the answer cannot change under it. An issue it
 * already had stays in the database, where no route gives it to an account outside the pilot (watchAccess).
 * `made`: issues this run wrote. `skipped`: accounts in the list that are out of the pilot and have no issue.
 * `left`: accounts still in the pilot that have none yet.
 */
export async function buildIssues(sql: Sql, week: string, opts: BuildOptions = {}): Promise<Built> {
  const rows = await sql`SELECT user_id, profile_id, goal, position FROM watch_week_selections WHERE week = ${week}::date ORDER BY user_id, position`;
  const accounts = new Map<string, typeof rows[number][]>();
  for (const r of rows) accounts.set(r.user_id, [...(accounts.get(r.user_id) ?? []), r]);
  let made = 0;
  for (const [userId, stores] of accounts) {
    if (opts.limit !== undefined && made >= opts.limit) break;
    opts.each?.(userId);
    made += await sql.begin(async (tx) => {
      const [invited] = await tx`SELECT 1 FROM users WHERE id = ${userId} AND watch_pilot FOR SHARE`;
      if (!invited) return 0;
      const [issue] = await tx`INSERT INTO watch_issues (user_id, week) VALUES (${userId}, ${week}::date) ON CONFLICT (user_id, week) DO NOTHING RETURNING id`;
      if (!issue) return 0;
      for (const s of stores) {
        await tx`INSERT INTO watch_issue_stores (issue_id, profile_id, goal, position) VALUES (${issue.id}, ${s.profile_id}, ${s.goal}, ${s.position})`;
      }
      return 1;
    }) as number;
  }
  const [after] = await sql`SELECT count(*) FILTER (WHERE NOT u.watch_pilot)::int AS skipped, count(*) FILTER (WHERE u.watch_pilot)::int AS left
    FROM (SELECT DISTINCT user_id FROM watch_week_selections WHERE week = ${week}::date) l JOIN users u ON u.id = l.user_id
    WHERE NOT EXISTS (SELECT 1 FROM watch_issues i WHERE i.user_id = l.user_id AND i.week = ${week}::date)`;
  return { made, skipped: after.skipped as number, left: after.left as number };
}

export type Published = Frozen & Built & { week: string; issues: number };
/**
 * A week's issues, start to finish: freeze its list if nobody has, then build what is missing. Safe to run as often as
 * wanted, at the same time too. `made` is what this run added, `issues` how many the week now has; the week is
 * complete when `left` is 0.
 */
export async function publishWeek(sql: Sql, week: string, now = new Date(), opts: BuildOptions = {}): Promise<Published> {
  const frozen = await freezeWeek(sql, week, now);
  const built = await buildIssues(sql, week, opts);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM watch_issues WHERE week = ${week}::date`;
  return { week, ...frozen, ...built, issues: n as number };
}

export const findingOf = (r: Record<string, unknown>): WatchFinding => ({
  id: r.id as string, kind: r.kind as WatchFindingKind, before: (r.before_text as string | null) ?? null, after: (r.after_text as string | null) ?? null,
  fact: r.fact as string, interpretation: (r.interpretation as string | null) ?? null, source: r.page_url as string,
  beforeAt: iso(r.before_at), afterAt: iso(r.after_at)!, corrected: Boolean(r.corrected_at),
});

/** `withdrawn`: a change was in the issue and was taken back after review. `publishedAt`: when the issue was written. */
type IssueRow = { id: string; week: string; publishedAt: string; items: WatchIssueStore[]; goal: WatchGoal; withdrawn: boolean };

/** The account's issues with their stores, the newest first; `issueId`: that one alone. Every read is by the account's id. */
async function read(sql: Sql, userId: string, issueId: string | null, limit: number): Promise<IssueRow[]> {
  const issues = await sql`SELECT id, week::text AS week, created_at FROM watch_issues WHERE user_id = ${userId} ${issueId ? sql`AND id = ${issueId}` : sql``} ORDER BY week DESC LIMIT ${limit}`;
  if (!issues.length) return [];
  const ids = issues.map((i) => i.id as string);
  const stores = await sql`SELECT x.issue_id, x.goal, p.id AS profile_id, p.page_url, p.market, p.viewport, p.status, s.host, s.brand, watch_allowed(s.id) AS allowed,
      c.id AS check_id, c.state, c.outcome, c.problem, c.observed_at,
      (SELECT max(b.observed_at) FROM watch_checks b WHERE b.profile_id = p.id AND b.state = 'approved' AND b.week < i.week) AS last_at
    FROM watch_issue_stores x JOIN watch_issues i ON i.id = x.issue_id JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id
    LEFT JOIN watch_checks c ON c.profile_id = p.id AND c.week = i.week
    WHERE i.user_id = ${userId} AND x.issue_id IN ${sql(ids)} ORDER BY x.position`;
  const checks = stores.flatMap((s) => (s.check_id && s.state === "approved" && s.allowed ? [s.check_id as string] : []));
  const findings = checks.length
    ? await sql`SELECT f.id, f.check_id, f.kind, f.state, f.before_text, f.after_text, f.fact, f.interpretation, f.corrected_at, p.page_url,
          c.observed_at AS after_at, b.observed_at AS before_at
        FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id JOIN watch_profiles p ON p.id = c.profile_id LEFT JOIN watch_checks b ON b.id = c.previous_id
        WHERE f.check_id IN ${sql(checks)} AND f.state IN ('approved', 'withdrawn')
        ORDER BY array_position(ARRAY['headline', 'offer', 'button', 'section-changed', 'section-added', 'section-removed'], f.kind), f.created_at, f.id`
    : [];
  return issues.map((issue) => {
    const own = stores.filter((s) => s.issue_id === issue.id);
    return {
      id: issue.id as string, week: issue.week as string, publishedAt: iso(issue.created_at)!, goal: (own[0]?.goal as WatchGoal | undefined) ?? DEFAULT_GOAL,
      withdrawn: own.some((s) => findings.some((f) => f.check_id === s.check_id && f.state === "withdrawn")),
      items: own.map((s) => {
        const of = findings.filter((f) => f.check_id === s.check_id);
        const approved = of.filter((f) => f.state === "approved").map(findingOf);
        const row: CheckRow = { allowed: Boolean(s.allowed), profile: s.status, state: s.state, outcome: s.outcome, problem: s.problem,
          checkedAt: iso(s.observed_at), lastChecked: iso(s.last_at), findings: approved.length, withdrawn: of.length - approved.length };
        const state = watchState(row);
        const host = String(s.host);
        return {
          profileId: s.profile_id as string, host, brand: (s.brand as string | null)?.trim() || host,
          view: { url: s.page_url as string, market: s.market as string, viewport: s.viewport as "desktop" | "mobile" },
          state, note: watchNote(state, row, issue.week as string),
          checkedAt: wasChecked(state) ? row.checkedAt : null, lastChecked: state === "unavailable" ? null : row.lastChecked,
          findings: state === "changed" ? approved : [],
        };
      }),
    };
  });
}

const summary = (r: IssueRow): WatchIssueSummary => ({
  id: r.id, week: r.week, title: issueTitle(r.items, r.withdrawn), changes: r.items.reduce((n, i) => n + i.findings.length, 0),
  checked: r.items.filter((i) => wasChecked(i.state)).length, stores: r.items.length,
});

export const listIssues = async (sql: Sql, userId: string): Promise<WatchIssueSummary[]> => (await read(sql, userId, null, 26)).map(summary);

/** One issue of the account's own, or null: another account's is not told apart from one that does not exist. */
export async function readIssue(sql: Sql, userId: string, issueId: string): Promise<WatchIssue | null> {
  const [issue] = await read(sql, userId, issueId, 1);
  if (!issue) return null;
  const recommendation = await recommendFor(sql, issue);
  return { ...summary(issue), goal: issue.goal, items: issue.items, ...(await feedbackOf(sql, userId, issueId)), ...(recommendation && { recommendation }) };
}

/** The account's own answers in its own issue, and the notes it wrote beside them. */
async function feedbackOf(sql: Sql, userId: string, issueId: string): Promise<{ answers: Record<string, WatchAnswer>; notes: Record<string, string> }> {
  const rows = await sql`SELECT b.finding_id, b.answer, b.note FROM watch_feedback b JOIN watch_issues i ON i.id = b.issue_id WHERE i.id = ${issueId} AND i.user_id = ${userId}`;
  return {
    answers: Object.fromEntries(rows.map((r) => [r.finding_id as string, r.answer as WatchAnswer])),
    notes: Object.fromEntries(rows.flatMap((r) => (r.note ? [[r.finding_id as string, r.note as string]] : []))),
  };
}

/** What the account says about a finding in its own issue; null takes it back. Null back when the issue does not hold that finding. */
export async function answerFinding(sql: Sql, userId: string, issueId: string, findingId: string, answer: WatchAnswer | null, note: string | null): Promise<Record<string, WatchAnswer> | null> {
  const issue = await readIssue(sql, userId, issueId);
  if (!issue?.items.some((s) => s.findings.some((f) => f.id === findingId))) return null;
  if (answer === null) await sql`DELETE FROM watch_feedback WHERE issue_id = ${issueId} AND finding_id = ${findingId}`;
  else {
    await sql`INSERT INTO watch_feedback (issue_id, finding_id, answer, note) VALUES (${issueId}, ${findingId}, ${answer}, ${note})
      ON CONFLICT (issue_id, finding_id) DO UPDATE SET answer = EXCLUDED.answer, note = EXCLUDED.note, updated_at = now()`;
  }
  return (await feedbackOf(sql, userId, issueId)).answers;
}
