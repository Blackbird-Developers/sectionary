// A person's decisions about a weekly check (Competitor Watch, migration 60). A check and its findings are shared by
// every account that watches the store, so one decision here reaches all of them. Nothing a check saw is shown before
// it is approved. Every decision keeps its reason, and the words before and after, in watch_reviews, for the review
// learner later; it holds no customer, goal or watchlist.
import type postgres from "postgres";
import type { WatchFindingDecision, WatchTopic } from "../contracts/api.ts";
import { CONNECTION_LENGTH, isWatchQuestion } from "../lib/watch-questions.ts";
import { compareChecks, type Observation } from "./watch-compare.ts";

type Sql = postgres.Sql;
type Words = { fact: string; interpretation: string | null };

/** A decision that cannot be taken as asked. `conflict`: things moved on since the person looked, and nothing is wrong with what they sent. */
export class WatchReviewError extends Error {
  readonly conflict: boolean;
  constructor(message: string, conflict = false) { super(message); this.conflict = conflict; }
}

/**
 * Compares what a check saw with the profile's last approved check and writes the changes as drafts, in place of any
 * it had. The caller holds the profile's row.
 */
export async function compareWithLast(tx: postgres.TransactionSql, profileId: string, checkId: string, seen: Observation): Promise<void> {
  const [last] = await tx`SELECT c.id, c.observation FROM watch_profiles p JOIN watch_checks c ON c.id = p.last_check_id WHERE p.id = ${profileId}`;
  const result = compareChecks((last?.observation as Observation | undefined) ?? null, seen);
  await tx`DELETE FROM watch_findings WHERE check_id = ${checkId} AND state = 'draft'`;
  for (const f of result.findings) {
    await tx`INSERT INTO watch_findings (check_id, event_key, kind, before_text, after_text, fact, interpretation, before_section, after_section)
      VALUES (${checkId}, ${f.key}, ${f.kind}, ${f.before}, ${f.after}, ${f.fact}, ${f.interpretation}, ${f.beforeSection}, ${f.afterSection}) ON CONFLICT (check_id, event_key) DO NOTHING`;
  }
  await tx`UPDATE watch_checks SET outcome = ${result.outcome}, problem = ${result.outcome === "not-comparable" ? result.problem : null}, previous_id = ${last?.id ?? null}, updated_at = now()
    WHERE id = ${checkId}`;
}

const reasonOf = (reason: string) => {
  const r = reason.trim();
  if (r.length < 3 || r.length > 1000) throw new WatchReviewError("Say why, in 3 to 1,000 characters");
  return r;
};
function corrected(was: Words, d: { fact?: string; interpretation?: string | null }): Words {
  const fact = (d.fact ?? was.fact).trim();
  if (!fact) throw new WatchReviewError("A correction needs the fact in words");
  return { fact, interpretation: d.interpretation === undefined ? was.interpretation : d.interpretation?.trim() || null };
}
/**
 * The words as a decision leaves them, with the shopper question the person gave the change, if they gave one. The
 * question holds for this decision alone: `revision` is how many decisions the change has with it, so the next one
 * leaves it behind (topicNow, watch-recommend.ts). The caller holds the finding's row, so no other decision is counted.
 */
async function withTopic(tx: postgres.TransactionSql, findingId: string, became: Words, topic: WatchTopic | null | undefined): Promise<Words & { topic?: WatchTopic & { revision: number } }> {
  if (!topic) return became;
  const connection = topic.connection.trim();
  if (!isWatchQuestion(topic.question)) throw new WatchReviewError("Choose the shopper question from the list");
  if (connection.length < CONNECTION_LENGTH.min || connection.length > CONNECTION_LENGTH.max) throw new WatchReviewError("Say how the change speaks to the question, in 3 to 500 characters");
  if (/https?:\/\/|www\./i.test(connection)) throw new WatchReviewError("The sentence about the question takes no links");
  const [{ n }] = await tx`SELECT count(*)::int AS n FROM watch_reviews WHERE finding_id = ${findingId}`;
  return { ...became, topic: { question: topic.question, connection, revision: (n as number) + 1 } };
}

/**
 * Approves a check with a decision on each of its findings, or rejects it whole. Approved, it is what the profile's
 * next check is compared with, and a new profile with two comparable ones can be watched. Rejected, the week counts as
 * missed and the last approved check stays. A check too different to compare can be approved as just that: the next
 * one is then compared with it, so a redesign does not block the store for good. The same goes for another address or
 * another view. An empty page never becomes what the next check is compared with, even approved: that is our look
 * failing, not the store changing, so the last good check stays where it was (BLIMP-77, agreed 22 Dec on BLIMP-63).
 *
 * Weeks of one store are approved in order. A later one already waiting is compared again with the one just approved,
 * so a change is reported once, in the week it was first seen.
 *
 * A change can be given the shopper question it speaks to (WatchTopic): kept with the decision, it is what an example
 * from another store is chosen by.
 */
export async function decideCheck(sql: Sql, checkId: string, reviewerId: string | null, d: { approve: boolean; reason: string; findings?: WatchFindingDecision[] }): Promise<void> {
  const reason = reasonOf(d.reason);
  await sql.begin(async (tx) => {
    // The profile first: the weekly job and two people deciding at once take turns on it.
    await tx`SELECT 1 FROM watch_profiles WHERE id = (SELECT profile_id FROM watch_checks WHERE id = ${checkId}) FOR UPDATE`;
    const [check] = await tx`SELECT id, profile_id, state, outcome, problem FROM watch_checks WHERE id = ${checkId} FOR UPDATE`;
    if (check?.state !== "in-review") throw new WatchReviewError("This check is not waiting for review", true);
    // A store whose removal was approved since: the queue no longer shows its check, and a decision sent from a page
    // that still did is refused, so nothing it saw is approved after the fact.
    const [{ allowed }] = await tx`SELECT watch_allowed(site_id) AS allowed FROM watch_profiles WHERE id = ${check.profile_id}`;
    if (!allowed) throw new WatchReviewError("This store can no longer be shown, so its check cannot be decided", true);
    const drafts = await tx`SELECT id, fact, interpretation FROM watch_findings WHERE check_id = ${checkId} AND state = 'draft' ORDER BY created_at, id FOR UPDATE`;
    const note = (findingId: string | null, decision: string, why: string, was: Words | null = null, became: Words | null = null) =>
      tx`INSERT INTO watch_reviews (check_id, finding_id, decision, reason, was, became, reviewer_id)
        VALUES (${checkId}, ${findingId}, ${decision}, ${why}, ${was && tx.json(was)}, ${became && tx.json(became)}, ${reviewerId})`;

    if (!d.approve) {
      await tx`UPDATE watch_findings SET state = 'dismissed', updated_at = now() WHERE check_id = ${checkId} AND state = 'draft'`;
      await tx`UPDATE watch_checks SET state = 'rejected', updated_at = now() WHERE id = ${checkId}`;
      await note(null, "reject", reason);
      return;
    }

    const [earlier] = await tx`SELECT 1 FROM watch_checks WHERE profile_id = ${check.profile_id} AND state = 'in-review' AND week < (SELECT week FROM watch_checks WHERE id = ${checkId})`;
    if (earlier) throw new WatchReviewError("An earlier week of this store is still waiting. Decide on that one first.", true);
    const given = new Map((d.findings ?? []).map((f) => [f.id, f]));
    if (given.size !== drafts.length || drafts.some((f) => !given.has(f.id as string))) throw new WatchReviewError("Decide on every change before approving the check", true);
    let kept = 0;
    for (const f of drafts) {
      const g = given.get(f.id as string)!;
      const was: Words = { fact: f.fact as string, interpretation: f.interpretation as string | null };
      const became = g.decision === "correct" ? corrected(was, g) : was;
      await tx`UPDATE watch_findings SET state = ${g.decision === "dismiss" ? "dismissed" : "approved"}, fact = ${became.fact}, interpretation = ${became.interpretation}, updated_at = now()
        WHERE id = ${f.id}`;
      await note(f.id as string, g.decision, reasonOf(g.reason), was, g.decision === "dismiss" ? null : await withTopic(tx, f.id as string, became, g.topic));
      if (g.decision !== "dismiss") kept++;
    }
    // Every change dismissed: nothing changed, as far as anyone is told.
    const outcome = check.outcome === "changed" && !kept ? "unchanged" : check.outcome;
    await tx`UPDATE watch_checks SET state = 'approved', outcome = ${outcome}, updated_at = now() WHERE id = ${checkId}`;
    // An older week approved late does not replace a newer one, and an empty page replaces nothing.
    const emptyPage = outcome === "not-comparable" && check.problem === "empty-page";
    if (!emptyPage) {
      await tx`UPDATE watch_profiles p SET last_check_id = ${checkId}, updated_at = now() WHERE p.id = ${check.profile_id}
        AND NOT EXISTS (SELECT 1 FROM watch_checks n WHERE n.id = p.last_check_id AND n.week > (SELECT week FROM watch_checks WHERE id = ${checkId}))`;
    }
    if (outcome === "changed" || outcome === "unchanged") {
      await tx`UPDATE watch_profiles SET status = 'active', updated_at = now() WHERE id = ${check.profile_id} AND status = 'new'`;
    }
    await note(null, "approve", reason);
    const later = await tx`SELECT id, observation FROM watch_checks WHERE profile_id = ${check.profile_id} AND state = 'in-review' ORDER BY week`;
    for (const l of later) await compareWithLast(tx, check.profile_id as string, l.id as string, l.observation as Observation);
  });
}

/**
 * Changes an approved finding's words, or withdraws it, for every account that has it. Any change of words drops the
 * shopper question it spoke to unless one is given with it. A question given with the words as they were is not a
 * correction to anyone reading the change, so it is not marked as one.
 */
export async function amendFinding(sql: Sql, findingId: string, reviewerId: string | null, d: { withdraw?: boolean; fact?: string; interpretation?: string | null; topic?: WatchTopic | null; reason: string }): Promise<void> {
  const reason = reasonOf(d.reason);
  await sql.begin(async (tx) => {
    const [f] = await tx`SELECT check_id, fact, interpretation, state FROM watch_findings WHERE id = ${findingId} FOR UPDATE`;
    if (f?.state !== "approved") throw new WatchReviewError("Only an approved change can be corrected or withdrawn", true);
    const was: Words = { fact: f.fact as string, interpretation: f.interpretation as string | null };
    const became = d.withdraw ? null : await withTopic(tx, findingId, corrected(was, d), d.topic);
    const onlyTopic = Boolean(became?.topic) && became!.fact === was.fact && became!.interpretation === was.interpretation;
    if (became) await tx`UPDATE watch_findings SET fact = ${became.fact}, interpretation = ${became.interpretation}, corrected_at = CASE WHEN ${onlyTopic} THEN corrected_at ELSE now() END, updated_at = now() WHERE id = ${findingId}`;
    else await tx`UPDATE watch_findings SET state = 'withdrawn', updated_at = now() WHERE id = ${findingId}`;
    await tx`INSERT INTO watch_reviews (check_id, finding_id, decision, reason, was, became, reviewer_id)
      VALUES (${f.check_id}, ${findingId}, ${d.withdraw ? "withdraw" : "correct"}, ${reason}, ${tx.json(was)}, ${became && tx.json(became)}, ${reviewerId})`;
  });
}
