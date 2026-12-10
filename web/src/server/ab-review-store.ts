// The A/B tests review (/review/ab, migration 0043): what it reads and writes, on a connection given to it. No
// imports from the app's server code, so the platform's tests run it as the app's role against a real Postgres
// (platform/src/ab-review.test.ts). The routes check for staff before calling any of it (server/ab-review.ts).
import type postgres from "postgres";
import { AbReviewError, answerOf, cleanAnswer, isUuid, reviewList, type AbReviewAnswer, type AbReviewList } from "../lib/ab-review.ts";

type Sql = postgres.Sql | postgres.TransactionSql;

/** A person who answers: their user id and their email, as the other reviews keep them. */
export type AbReviewer = { id: string | null; label: string };

/** Every live test of the stores we have, with its newest answer not taken back, store by store. */
export async function abReviewListIn(sql: Sql): Promise<AbReviewList> {
  const rows = await sql`SELECT t.id, t.host, t.origin, t.tool, t.tool_id, t.name, t.type, t.pages, t.audience, t.first_live_at, t.last_seen_at, t.live, t.ended_at, t.variations, t.pictured,
      r.id AS answer_id, r.verdict, r.reason, r.page_url, r.note, r.reviewer_label, r.created_at AS answered_at
    FROM ab_tests_review t
    LEFT JOIN LATERAL (
      SELECT a.id, a.verdict, a.reason, a.page_url, a.note, a.reviewer_label, a.created_at FROM ab_test_reviews a
      WHERE a.experiment_id = t.id AND a.undone_at IS NULL ORDER BY a.created_at DESC LIMIT 1
    ) r ON true
    ORDER BY t.host, t.first_live_at, t.id`;
  return reviewList(rows as unknown as Record<string, unknown>[]);
}

/** Keep one person's answer about a live test. */
export async function abAnswerIn(tx: Sql, by: AbReviewer, input: Record<string, unknown>): Promise<{ answer: AbReviewAnswer }> {
  const a = cleanAnswer(input);
  const [test] = await tx`SELECT id, host, tool, tool_id FROM ab_tests_review WHERE id = ${a.testId} AND live`;
  if (!test) throw new AbReviewError("That test has finished: it is under Finished now.", 404, "NOT_FOUND");
  const [row] = await tx`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, reason, page_url, note, reviewer_id, reviewer_label)
    VALUES (${test.id}, ${test.host}, ${test.tool}, ${test.tool_id}, ${a.verdict}, ${a.reason}, ${a.pageUrl}, ${a.note}, ${by.id}, ${by.label})
    RETURNING id AS answer_id, verdict, reason, page_url, note, reviewer_label, created_at AS answered_at`;
  const answer = answerOf(row);
  if (!answer) throw new AbReviewError("The answer could not be kept.", 500, "INTERNAL");
  return { answer };
}

/** Take back one of your own answers. The test's answer is then the one before it, if any. */
export async function abUndoIn(tx: Sql, by: AbReviewer, id: unknown): Promise<{ answer: AbReviewAnswer | null }> {
  if (!isUuid(id)) throw new AbReviewError("id must be an answer's id.");
  const [done] = await tx`UPDATE ab_test_reviews SET undone_at = now()
    WHERE id = ${id} AND undone_at IS NULL AND reviewer_id IS NOT DISTINCT FROM ${by.id} RETURNING experiment_id`;
  if (!done) throw new AbReviewError("That answer is not yours, or it was already taken back.", 404, "NOT_FOUND");
  const [row] = await tx`SELECT id AS answer_id, verdict, reason, page_url, note, reviewer_label, created_at AS answered_at FROM ab_test_reviews
    WHERE experiment_id = ${done.experiment_id} AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1`;
  return { answer: row ? answerOf(row) : null };
}
