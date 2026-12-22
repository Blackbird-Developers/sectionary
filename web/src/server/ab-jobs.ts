// A/B pictures now or later (migration 0051): the jobs behind "Can picture" on /review/ab, read by the app and written
// by the A/B run and its dispatcher in AWS (platform/src/ab-run.ts, platform/src/retake-dispatch.ts).
//
//   - An answer for now queues its job by itself (the trigger on ab_test_reviews); one for later waits with later_at
//     set, until Start all (startLaterAnswers) or the first 02:00 UTC after it.
//   - The dispatcher sees a queued job, opens a run and starts the sectionary-crawler task with `ab-run --run <id>`.
//     Runs are kept as page retakes keep theirs (server/retake-jobs.ts, with AB_TABLES).
//   - The run claims the queued jobs, moves them on, and ends each one: done (how it went is the answer's newest
//     ab_answer_runs row), failed (the run itself broke), or put back for the next night (waitLonger).
//
// Shared with the platform's scripts: relative imports with their extension only, no "@/".

import type postgres from "postgres";
import type { AbJobState } from "../lib/ab-review.ts";
import type { RunTables } from "./retake-jobs.ts";

/** A connection or a transaction: either can read and write here. */
type Q = postgres.ISql;

export const AB_TABLES: RunTables = { runs: "ab_picture_runs", jobs: "ab_picture_jobs", what: "The A/B run", unfinished: "The A/B run ended before this test was done." };

/** A text[] literal, written the way pgArray (server/db.ts) writes one. */
const ids = (values: readonly string[]) => `{${values.join(",")}}`;

/** Answers left for later that still count: the newest of a live test, not taken back, and not tried since (by the command run by hand). */
const waits = (q: Q) => q`a.later_at IS NOT NULL AND a.undone_at IS NULL
  AND a.id = (SELECT n.id FROM ab_test_reviews n WHERE n.experiment_id = a.experiment_id AND n.undone_at IS NULL ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM ab_answer_runs r WHERE r.review_id = a.id AND r.at >= a.later_at)
  AND EXISTS (SELECT 1 FROM ab_tests_review t WHERE t.id = a.experiment_id AND t.live)`;

// ---- What the app asks ----------------------------------------------------------------------------------------

/**
 * Starts the answers left for later: every one (Start all), or those waiting since before `before` (the night's start,
 * in the dispatcher). Clearing later_at fires the trigger, which queues each one's job. The count started.
 */
export async function startLaterAnswers(q: Q, before?: Date): Promise<number> {
  const rows = before
    ? await q`UPDATE ab_test_reviews a SET later_at = NULL WHERE ${waits(q)} AND a.later_at < ${before.toISOString()}::timestamptz RETURNING a.id`
    : await q`UPDATE ab_test_reviews a SET later_at = NULL WHERE ${waits(q)} RETURNING a.id`;
  return rows.length;
}

/** Try again, now: queues a job for the newest answer of a live test. Null when the answer is no longer that. */
export async function requestPicture(q: Q, reviewId: string, by: string | null): Promise<string | null> {
  const [r] = await q`SELECT queue_ab_picture(${reviewId}::uuid, ${by}::uuid) AS id`;
  return (r?.id as string | null) ?? null;
}

/** Try again, later: the newest answer of a live test waits for the night. False when it is no longer that, or is on its way already. */
export async function pictureLater(q: Q, reviewId: string): Promise<boolean> {
  const rows = await q`UPDATE ab_test_reviews a SET later_at = now()
    WHERE a.id = ${reviewId} AND a.verdict = 'can' AND a.undone_at IS NULL AND a.page_url IS NOT NULL
      AND a.id = (SELECT n.id FROM ab_test_reviews n WHERE n.experiment_id = a.experiment_id AND n.undone_at IS NULL ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
      AND EXISTS (SELECT 1 FROM ab_tests_review t WHERE t.id = a.experiment_id AND t.live)
      AND NOT EXISTS (SELECT 1 FROM ab_picture_jobs j WHERE j.review_id = a.id AND j.state NOT IN ('done', 'failed'))
    RETURNING a.id`;
  return rows.length > 0;
}

// ---- What the run writes --------------------------------------------------------------------------------------

/** A job the run took: the answer it is for, and when it was asked. */
export type AbJobRow = { id: string; reviewId: string; requestedAt: string };

/** The run takes every queued job: they are starting, with the estimate given. Oldest first. */
export async function claimPictures(q: Q, runId: string, etaSeconds: number): Promise<AbJobRow[]> {
  const rows = await q`UPDATE ab_picture_jobs SET state = 'starting', run_id = ${runId}, started_at = coalesce(started_at, now()), note = NULL,
      eta_at = now() + make_interval(secs => ${etaSeconds}), updated_at = now()
    WHERE id IN (SELECT id FROM ab_picture_jobs WHERE state = 'queued' ORDER BY requested_at FOR UPDATE SKIP LOCKED)
    RETURNING id, review_id, requested_at`;
  return rows.map((r) => ({ id: r.id as string, reviewId: r.review_id as string, requestedAt: new Date(r.requested_at as string).toISOString() }))
    .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt) || a.id.localeCompare(b.id));
}

/** Moves jobs on: their state and estimate. Jobs that ended stay as they are. */
export async function movePictures(q: Q, jobIds: readonly string[], state: Exclude<AbJobState, "done" | "failed">, etaSeconds: number): Promise<void> {
  if (!jobIds.length) return;
  await q`UPDATE ab_picture_jobs SET state = ${state}, eta_at = now() + make_interval(secs => ${etaSeconds}), updated_at = now()
    WHERE id = ANY(${ids(jobIds)}::uuid[]) AND state NOT IN ('done', 'failed')`;
}

/** The queued jobs' estimate, once the crawler is starting for them. */
export async function estimateQueued(q: Q, etaSeconds: number): Promise<void> {
  await q`UPDATE ab_picture_jobs SET eta_at = now() + make_interval(secs => ${etaSeconds}), note = NULL, updated_at = now() WHERE state = 'queued'`;
}

/** Ends a job: done (the answer's newest run says how it went) or failed, saying why. */
export async function endPicture(q: Q, id: string, state: "done" | "failed", note: string | null = null): Promise<void> {
  await q`UPDATE ab_picture_jobs SET state = ${state}, note = ${note}, eta_at = NULL, finished_at = now(), updated_at = now()
    WHERE id = ${id} AND state NOT IN ('done', 'failed')`;
}

/** Back in the queue, for the run's next round: its page was taken by another test of this round. */
export async function requeuePicture(q: Q, id: string): Promise<void> {
  await q`UPDATE ab_picture_jobs SET state = 'queued', run_id = NULL, updated_at = now() WHERE id = ${id} AND state NOT IN ('done', 'failed')`;
}

/** Ends a job that could not go today, and leaves its answer for the next night (unless it was answered anew meanwhile). */
export async function waitLonger(q: Q, job: Pick<AbJobRow, "id" | "reviewId">, note: string): Promise<void> {
  await endPicture(q, job.id, "done", note);
  await q`UPDATE ab_test_reviews SET later_at = now() WHERE id = ${job.reviewId} AND verdict = 'can' AND undone_at IS NULL`;
}
