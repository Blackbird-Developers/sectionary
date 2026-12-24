// One idea for an account's weekly issue (Competitor Watch): the example selector (lib/watch-recommendations.ts) fed
// with what is saved. The change, its check and the shopper question a person approved with it are read each time the
// issue is read, so a correction, a withdrawal, a removed store or an example taken down is in the next read of every
// issue that had it, and no old advice is kept anywhere.
//
// The examples come from the database (migration 71: watch_examples, with each store's category in
// watch_store_categories), where no made-up example can be stored. For a private test on this computer they come from
// a file in its place: WATCH_LIBRARY names it. A production build never reads the file, whatever the switch says, so its
// made-up examples reach no customer. The chosen example saved with its issue is still to come; until then the choice
// is worked out again on each read, and is the same for as long as the records are.

import { readFile } from "node:fs/promises";
import type postgres from "postgres";
import type { WatchGoal, WatchIssueStore, WatchRecommendation, WatchTopic } from "../contracts/api.ts";
import { selectRecommendation, type EditorialExample, type RecommendationInput } from "../lib/watch-recommendations.ts";

type Sql = postgres.Sql | postgres.TransactionSql;

export type WatchLibrary = {
  /** The category of each store that can be watched, from the examples' own list of categories. */
  categories: Record<string, string>;
  /** The question a quiet week may speak to, by category. There is no change to ask it of, so the library's reviewers choose it. */
  quiet: Record<string, string>;
  examples: EditorialExample[];
  /** From the file of a private test: only then may a made-up example be shown. */
  fromFile?: boolean;
};

/** The file of examples, or null: WATCH_LIBRARY is not set, or this is a production build. */
export const libraryFile = (env: Record<string, string | undefined> = process.env) => (env.NODE_ENV === "production" ? null : env.WATCH_LIBRARY || null);

/**
 * Read again on each call, so an example taken down is gone from the next read of every issue. The file when there is
 * one, as a private test has; otherwise the database's reviewed examples, or null when it has none. Quiet-week
 * questions are in the file only, so far.
 */
export async function readLibrary(env: Record<string, string | undefined> = process.env, sql?: Sql): Promise<WatchLibrary | null> {
  const file = libraryFile(env);
  if (file) {
    const { categories = {}, quiet = {}, examples = [] } = JSON.parse(await readFile(file, "utf8")) as Partial<WatchLibrary>;
    return { categories, quiet, examples, fromFile: true };
  }
  if (!sql) return null;
  const examples = (await sql`SELECT example FROM watch_examples ORDER BY id`).map((r) => r.example as EditorialExample);
  if (!examples.length) return null;
  const categories = Object.fromEntries((await sql`SELECT host, category FROM watch_store_categories`).map((r) => [r.host as string, r.category as string]));
  return { categories, quiet: {}, examples, fromFile: false };
}

/** The topic as a decision keeps it (watch_reviews.became): `revision` is how many decisions its change had with that one. */
type KeptTopic = WatchTopic & { revision: number };
export type FindingReview = {
  /** How many decisions people have taken about the change: every approval and correction moves it on, one that only changes the reading too. */
  revision: number;
  /** The newest question a person gave it, which may be older than its newest decision. */
  topic: KeptTopic | null;
};

/** What people decided about these changes, by finding id. */
export async function reviewsOf(sql: Sql, findingIds: string[]): Promise<Map<string, FindingReview>> {
  const out = new Map<string, FindingReview>();
  if (!findingIds.length) return out;
  const rows = await sql`SELECT finding_id, became -> 'topic' AS topic FROM watch_reviews WHERE finding_id IN ${sql(findingIds)}`;
  for (const r of rows) {
    const had = out.get(r.finding_id as string) ?? { revision: 0, topic: null };
    const topic = r.topic as KeptTopic | null;
    out.set(r.finding_id as string, { revision: had.revision + 1, topic: topic && topic.revision > (had.topic?.revision ?? 0) ? topic : had.topic });
  }
  return out;
}

/** The question a change speaks to now: the one its newest decision gave it. Any later decision without one leaves none. */
export const topicNow = (r: FindingReview | undefined): WatchTopic | null =>
  r?.topic && r.topic.revision === r.revision ? { question: r.topic.question, connection: r.topic.connection } : null;

/** `publishedAt`: when the issue was written. Only an example approved before that, or before its week ended, can be in it. */
type Issue = { week: string; goal: WatchGoal; items: WatchIssueStore[]; publishedAt: string };

/**
 * The issue's one idea. The issue is the account's own already: this reads only shared records about its stores.
 *
 * One focus an issue, however many stores changed: the first change, in the order the issue shows them, whose question
 * finds an example; without one, the first change, with the reason there is none. Only an issue with no change, and with
 * none taken back, can have an idea from the library instead, and only for a store that was checked and had not changed.
 */
export async function recommendFor(sql: Sql, issue: Issue, now = new Date(), env: Record<string, string | undefined> = process.env): Promise<WatchRecommendation | null> {
  const library = await readLibrary(env, sql);
  if (!library || !issue.items.length) return null;
  const rows = await sql`SELECT c.profile_id, c.state, c.outcome, watch_allowed(p.site_id) AS allowed,
      (SELECT count(*)::int FROM watch_findings f WHERE f.check_id = c.id AND f.state = 'withdrawn') AS withdrawn
    FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id
    WHERE c.week = ${issue.week}::date AND c.profile_id IN ${sql(issue.items.map((s) => s.profileId))}`;
  const checks = new Map(rows.map((r) => [r.profile_id as string, { allowed: r.allowed === true, state: r.state, outcome: r.outcome, withdrawn: r.withdrawn } as RecommendationInput["check"]]));
  const reviews = await reviewsOf(sql, issue.items.flatMap((s) => s.findings.map((f) => f.id)));

  const select = (s: WatchIssueStore, findingId: string | null) => {
    const category = library.categories[s.host] ?? "";
    const kept = findingId ? reviews.get(findingId)?.topic : null;
    const quiet = library.quiet[category];
    return selectRecommendation({
      week: issue.week, asOf: now.toISOString(), publishedAt: issue.publishedAt, goal: issue.goal, category,
      store: {
        brand: s.brand, state: s.state, checkedAt: s.checkedAt, lastChecked: s.lastChecked,
        findings: s.findings.map((f) => ({ id: f.id, revision: String(reviews.get(f.id)?.revision ?? 0), fact: f.fact, before: f.before, after: f.after, beforeAt: f.beforeAt, afterAt: f.afterAt })),
      },
      check: checks.get(s.profileId) ?? { allowed: false, state: null, outcome: null, withdrawn: 0 },
      findingId,
      topic: findingId
        ? kept ? { decision: kept.question, findingId, revision: String(kept.revision), connection: kept.connection } : null
        : quiet ? { decision: quiet, findingId: null, revision: null, connection: "" } : null,
    }, library.examples, { allowFictional: library.fromFile === true });
  };
  const idea = (findingId: string | null, r: ReturnType<typeof select>): WatchRecommendation | null => {
    if (!r.recommendation) return null;
    const { id, source, decision: question, connection, limit, experiment } = r.recommendation;
    return { findingId, idea: { source, question, connection, limit, experiment }, reason: null, madeUp: library.examples.find((e) => e.id === id)?.fictional !== false };
  };

  let without: WatchRecommendation | null = null;
  const changed = issue.items.filter((s) => s.state === "changed");
  for (const s of changed) {
    for (const f of s.findings) {
      const r = select(s, f.id);
      const found = idea(f.id, r);
      if (found) return found;
      if (r.fact) without ??= { findingId: f.id, idea: null, reason: r.reason, madeUp: false };
    }
  }
  if (changed.length) return without;
  if ([...checks.values()].some((c) => c.withdrawn > 0)) return null;
  for (const s of issue.items) {
    const found = s.state === "quiet" ? idea(null, select(s, null)) : null;
    if (found) return found;
  }
  return null;
}
