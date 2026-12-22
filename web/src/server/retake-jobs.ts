// Instant retakes (migration 0035): the jobs and runs behind "Retake page", read by the app and written by the
// retake run and its dispatcher in AWS (platform/src/retake-run.ts, platform/src/retake-dispatch.ts).
//
//   - A job is queued by the database itself when a retake opens (the trigger on block_reviews), or by
//     requestRetake() when a person asks to try a failed one again.
//   - The dispatcher sees a queued job, opens a run (openRun: one unfinished run at a time) and starts the
//     sectionary-crawler task with `retake-run --run <id>`.
//   - The run claims the queued jobs (claimQueued), moves them through starting, capturing, uploading and
//     importing with an estimate each time (setJobs), and ends each one done, with its new capture, or failed
//     (finishJob). It writes a heartbeat every 20 seconds; a run that stops answering is closed by the
//     dispatcher (closeStaleRuns), and its unfinished jobs fail with it.
//   - A retake asked while its page's job runs queues nothing (the trigger finds the job unfinished): the job, once
//     done, queues one more for it (finishJob), since its capture was taken before it was asked.
//
// Shared with the platform's scripts: relative imports with their extension only, no "@/".

import type postgres from "postgres";
import type { ReviewAbout } from "../lib/review-rules.ts";
import { askedAgainNote, type RetakeJob, type RetakeState, type RetakeStatus } from "../lib/retake-progress.ts";

/** A connection or a transaction: either can read and write here. */
type Q = postgres.ISql;

/** A text[] literal, written the way pgArray (server/db.ts) writes one. */
const textArray = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
const iso = (v: unknown) => (v == null ? null : new Date(v as string | Date).toISOString());

/** How long the app keeps showing a job after it ended, so its toast and its line reach whoever is looking. */
export const RECENT_MINUTES = 20;
/** A run that has not written its heartbeat for this long has stopped. */
export const STALE_SECONDS = 180;

/**
 * The tables a run and its jobs are in: page retakes (migration 0035) and A/B pictures (migration 0051,
 * server/ab-jobs.ts) keep their runs the same way, so what opens, follows and closes a run takes either.
 */
export type RunTables = { runs: "retake_runs" | "ab_picture_runs"; jobs: "retake_jobs" | "ab_picture_jobs"; what: string; unfinished: string };
export const RETAKE_TABLES: RunTables = { runs: "retake_runs", jobs: "retake_jobs", what: "The retake run", unfinished: "The retake run ended before this page was done." };

const COLUMNS = "id, host, url, state, attempt, recipe, note, capture_id, requested_at, started_at, eta_at, finished_at, updated_at";

function jobOf(r: postgres.Row): RetakeJob {
  return {
    id: r.id as string, host: r.host as string, url: r.url as string, state: r.state as RetakeState,
    attempt: (r.attempt as number | null) ?? null, recipe: (r.recipe as string | null) ?? null, note: (r.note as string | null) ?? null,
    captureId: (r.capture_id as string | null) ?? null, requestedAt: iso(r.requested_at)!, startedAt: iso(r.started_at),
    etaAt: iso(r.eta_at), finishedAt: iso(r.finished_at), updatedAt: iso(r.updated_at)!,
  };
}

// ---- What the app reads and asks ------------------------------------------------------------------------------

/**
 * A failed job (`j`) that is its page's newest, where the page's retake is still open and was not left for later. A run
 * takes queued jobs only, so nothing tries such a page again by itself: it waits for Try again (requestRetake).
 */
const STUCK = `(j.state = 'failed'
    AND NOT EXISTS (SELECT 1 FROM retake_jobs n WHERE n.host = j.host AND n.url = j.url AND n.id <> j.id AND n.requested_at >= j.requested_at)
    AND EXISTS (SELECT 1 FROM block_reviews r WHERE r.action = 'retake' AND r.status = 'open' AND NOT r.retake_later
      AND r.capture_key->>'host' = j.host AND r.capture_key->>'url' = j.url))`;

/**
 * The jobs on their way, those that ended in the last RECENT_MINUTES, and the failed ones that wait to be tried again,
 * however long ago they failed (`again`); newest first. And how long one took lately.
 */
export async function retakeStatus(q: Q, now = new Date()): Promise<RetakeStatus> {
  const rows = await q.unsafe(`SELECT * FROM (SELECT ${COLUMNS}, ${STUCK} AS again FROM retake_jobs j) jobs
    WHERE state NOT IN ('done', 'failed') OR again OR updated_at > $1::timestamptz - make_interval(mins => ${RECENT_MINUTES})
    ORDER BY requested_at DESC LIMIT 200`, [now.toISOString()]);
  const [typical] = await q`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS seconds FROM (
      SELECT extract(epoch FROM finished_at - requested_at) AS seconds FROM retake_jobs
      WHERE state = 'done' AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 20) recent`;
  const seconds = typical?.seconds == null ? null : Math.round(Number(typical.seconds));
  return { jobs: rows.map((r) => ({ ...jobOf(r), again: Boolean(r.again) })), typicalSeconds: seconds, now: now.toISOString() };
}

// ---- Retakes for later (migration 0047) ---------------------------------------------------------------------------

/** A page retake left for later: open, with retake_later set, so no job is queued for it yet. */
export type LaterRetake = {
  reviewId: string; host: string; url: string; issue: string | null; by: string; createdAt: string;
  /** What it was asked for (migration 0050): one block of the page (`block`: its type and viewport), the full page, or the whole site. */
  about: ReviewAbout; block: { type: string; viewport: string } | null;
};

/** The retakes waiting to be started, oldest first. */
export async function laterRetakes(q: Q): Promise<LaterRetake[]> {
  const rows = await q`SELECT id, capture_key->>'host' AS host, capture_key->>'url' AS url, capture_key->>'type' AS type, capture_key->>'viewport' AS viewport, about, issue, reviewer_label, created_at FROM block_reviews
    WHERE retake_later AND action = 'retake' AND status = 'open' ORDER BY created_at, id LIMIT 500`;
  return rows.map((r) => ({ reviewId: r.id as string, host: r.host as string, url: r.url as string, issue: (r.issue as string | null) ?? null,
    by: r.reviewer_label as string, createdAt: iso(r.created_at)!, about: r.about as ReviewAbout,
    block: r.about === "block" && r.type ? { type: r.type as string, viewport: (r.viewport as string | null) ?? "desktop" } : null }));
}

/**
 * Starts retakes left for later: every one (Start all), or those opened before `before` (the night's start, in the
 * dispatcher). Clearing retake_later fires the trigger on block_reviews, which queues each page's job. The count started.
 */
export async function startLater(q: Q, before?: Date): Promise<number> {
  const rows = before
    ? await q`UPDATE block_reviews SET retake_later = false, updated_at = now()
        WHERE retake_later AND action = 'retake' AND status = 'open' AND created_at < ${before.toISOString()}::timestamptz RETURNING id`
    : await q`UPDATE block_reviews SET retake_later = false, updated_at = now()
        WHERE retake_later AND action = 'retake' AND status = 'open' RETURNING id`;
  return rows.length;
}

/** The last time it was `hour`:00 UTC at or before `now`: retakes left for later before then start (the nightly run). */
export function lastNightly(now: Date, hour: number): Date {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  if (at.getTime() > now.getTime()) at.setUTCDate(at.getUTCDate() - 1);
  return at;
}

/** Try again: queues a job for a page whose retake is still open. Null when no retake waits for the page. */
export async function requestRetake(q: Q, host: string, url: string, by: string | null): Promise<string | null> {
  const [r] = await q`SELECT queue_retake(${host}, ${url}, ${by}::uuid) AS id`;
  return (r?.id as string | null) ?? null;
}

/** The pages of a site, or the one given, whose retake is open and failed last (STUCK). */
export async function failedRetakes(q: Q, host: string, url?: string): Promise<string[]> {
  const rows = await q.unsafe(`SELECT j.url FROM retake_jobs j WHERE j.host = $1 AND ($2::text IS NULL OR j.url = $2) AND ${STUCK} ORDER BY j.url`, [host, url ?? null]);
  return rows.map((r) => r.url as string);
}

/**
 * A retake asked again for a page (or a site) whose last one failed: a new job for each, as Try again would queue.
 * Without it the ask only joins the open retake, which no run ever looks at again. How many were queued.
 */
export async function retryFailed(q: Q, host: string, url: string | undefined, by: string | null): Promise<number> {
  const urls = await failedRetakes(q, host, url);
  for (const u of urls) await requestRetake(q, host, u, by);
  return urls.length;
}

// ---- What the run and the dispatcher write ----------------------------------------------------------------------

export type RunRow = { id: string; status: string; taskArn: string | null; startedAt: string; heartbeatAt: string };

/** The unfinished run, if there is one. */
export async function liveRun(q: Q, t: RunTables = RETAKE_TABLES): Promise<RunRow | null> {
  const [r] = await q`SELECT id, status, task_arn, started_at, heartbeat_at FROM ${q(t.runs)} WHERE finished_at IS NULL LIMIT 1`;
  return r ? { id: r.id as string, status: r.status as string, taskArn: (r.task_arn as string | null) ?? null, startedAt: iso(r.started_at)!, heartbeatAt: iso(r.heartbeat_at)! } : null;
}

/** Opens a run. Null when another is unfinished: there is one at a time. */
export async function openRun(q: Q, note: string | null = null, t: RunTables = RETAKE_TABLES): Promise<string | null> {
  const rows = await q`INSERT INTO ${q(t.runs)} (note) VALUES (${note}) ON CONFLICT DO NOTHING RETURNING id`;
  return (rows[0]?.id as string | undefined) ?? null;
}

/** The task the run is, once ECS has given it an ARN. */
export async function setRunTask(q: Q, runId: string, taskArn: string, t: RunTables = RETAKE_TABLES): Promise<void> {
  await q`UPDATE ${q(t.runs)} SET task_arn = ${taskArn} WHERE id = ${runId}`;
}

/** The run is alive: its heartbeat, and 'running' once it has started. False when the run was closed meanwhile. */
export async function heartbeat(q: Q, runId: string, running = true, t: RunTables = RETAKE_TABLES): Promise<boolean> {
  const rows = await q`UPDATE ${q(t.runs)} SET heartbeat_at = now(), status = CASE WHEN ${running} THEN 'running' ELSE status END
    WHERE id = ${runId} AND finished_at IS NULL RETURNING id`;
  return rows.length > 0;
}

/** Ends a run, and with it every job of it that has not ended: they fail, saying why. */
export async function finishRun(q: Q, runId: string, status: "done" | "failed", note: string | null = null, t: RunTables = RETAKE_TABLES): Promise<void> {
  await q`UPDATE ${q(t.runs)} SET status = ${status}, note = coalesce(${note}, note), finished_at = now(), heartbeat_at = now()
    WHERE id = ${runId} AND finished_at IS NULL`;
  await q`UPDATE ${q(t.jobs)} SET state = 'failed', note = coalesce(note, ${note ?? t.unfinished}),
      finished_at = now(), updated_at = now()
    WHERE run_id = ${runId} AND state NOT IN ('done', 'failed')`;
}

/** Closes the runs that stopped answering (no heartbeat for STALE_SECONDS). Returns how many. */
export async function closeStaleRuns(q: Q, seconds = STALE_SECONDS, t: RunTables = RETAKE_TABLES): Promise<number> {
  const stale = await q`SELECT id FROM ${q(t.runs)} WHERE finished_at IS NULL AND heartbeat_at < now() - make_interval(secs => ${seconds})`;
  for (const r of stale) await finishRun(q, r.id as string, "failed", `${t.what} stopped answering. Press Try again.`, t);
  return stale.length;
}

/** How many jobs wait for a run. */
export async function queuedCount(q: Q, t: RunTables = RETAKE_TABLES): Promise<number> {
  const [r] = await q`SELECT count(*)::int AS n FROM ${q(t.jobs)} WHERE state = 'queued'`;
  return (r?.n as number) ?? 0;
}

/** Says something on every queued job (the crawler could not be started, say), without changing its state. */
export async function noteQueued(q: Q, note: string | null, t: RunTables = RETAKE_TABLES): Promise<void> {
  await q`UPDATE ${q(t.jobs)} SET note = ${note}, updated_at = now() WHERE state = 'queued' AND note IS DISTINCT FROM ${note}`;
}

/** The run takes every queued job: they are starting, with the estimate given. Oldest first. */
export async function claimQueued(q: Q, runId: string, etaSeconds: number): Promise<RetakeJob[]> {
  const rows = await q.unsafe(`UPDATE retake_jobs SET state = 'starting', run_id = $1, started_at = now(), note = NULL,
      eta_at = now() + make_interval(secs => $2), updated_at = now()
    WHERE id IN (SELECT id FROM retake_jobs WHERE state = 'queued' ORDER BY requested_at FOR UPDATE SKIP LOCKED)
    RETURNING ${COLUMNS}`, [runId, etaSeconds]);
  return rows.map(jobOf).sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
}

export type JobPatch = { state?: Exclude<RetakeState, "done" | "failed">; etaSeconds?: number; note?: string | null; attempt?: number | null; recipe?: string | null };

/** Moves jobs on: their state, estimate, note, try and recipe, each only when given. Jobs that ended stay as they are. */
export async function setJobs(q: Q, ids: readonly string[], patch: JobPatch): Promise<void> {
  if (!ids.length) return;
  await q`UPDATE retake_jobs SET
      state = coalesce(${patch.state ?? null}, state),
      eta_at = CASE WHEN ${patch.etaSeconds ?? null}::int IS NULL THEN eta_at ELSE now() + make_interval(secs => ${patch.etaSeconds ?? 0}) END,
      note = CASE WHEN ${"note" in patch} THEN ${patch.note ?? null} ELSE note END,
      attempt = CASE WHEN ${"attempt" in patch} THEN ${patch.attempt ?? null}::smallint ELSE attempt END,
      recipe = CASE WHEN ${"recipe" in patch} THEN ${patch.recipe ?? null} ELSE recipe END,
      updated_at = now()
    WHERE id = ANY(${textArray(ids)}::uuid[]) AND state NOT IN ('done', 'failed')`;
}

/**
 * Ends a job: done with its new capture, or failed saying why. Returns the job a done one queued after it, or null.
 *
 * A retake asked while its page's job runs queues nothing (the trigger finds that job unfinished), and the import closes
 * only the retakes asked before the capture was taken (platform/src/import.ts). Nothing else would ever take the ones
 * asked in between (nike.com, 21 Dec 2026: seven blocks marked during a retake stayed open with no job). So a done job
 * queues one more for those still open and not left for later, and its note says so (askedAgainNote). Only retakes
 * asked since its capture count: the next capture is newer than them and closes them, so this ends once nobody asks
 * again, and one the import did not close for another reason does not start a retake after every retake. A failed job
 * queues nothing: its page shows under Failed, for Try again.
 */
export async function finishJob(q: Q, id: string, end: { state: "done"; captureId: string | null; note?: string | null } | { state: "failed"; note: string }): Promise<string | null> {
  const ended = await q`UPDATE retake_jobs SET state = ${end.state}, capture_id = ${end.state === "done" ? end.captureId : null}::uuid,
      note = ${end.note ?? null}, eta_at = NULL, finished_at = now(), updated_at = now()
    WHERE id = ${id} AND state NOT IN ('done', 'failed') RETURNING id`;
  return ended.length && end.state === "done" ? queueAskedMeanwhile(q, id) : null;
}

/** One more job for the retakes of a done job's page asked since its capture was taken (finishJob). Its id, or null. */
async function queueAskedMeanwhile(q: Q, id: string): Promise<string | null> {
  const [next] = await q`WITH job AS (
        SELECT j.host, j.url, coalesce(c.captured_at, j.started_at, j.requested_at) AS taken
        FROM retake_jobs j LEFT JOIN captures c ON c.id = j.capture_id WHERE j.id = ${id} AND j.state = 'done'),
      asked AS (
        SELECT r.id, r.reviewer_id, r.created_at FROM job JOIN block_reviews r ON r.action = 'retake' AND r.status = 'open' AND NOT r.retake_later
          AND r.capture_key->>'host' = job.host AND r.capture_key->>'url' = job.url AND r.created_at >= job.taken),
      queued AS (
        INSERT INTO retake_jobs (host, url, review_id, requested_by_id)
        SELECT job.host, job.url, a.id, a.reviewer_id FROM job, (SELECT id, reviewer_id FROM asked ORDER BY created_at DESC LIMIT 1) a
        ON CONFLICT (host, url) WHERE state NOT IN ('done', 'failed') DO NOTHING RETURNING id)
    SELECT (SELECT id FROM queued) AS id, (SELECT count(*) FROM asked)::int AS asked`;
  if (!next?.id) return null;
  await q`UPDATE retake_jobs SET note = concat_ws(' ', note, ${askedAgainNote(next.asked as number)}::text), updated_at = now() WHERE id = ${id}`;
  return next.id as string;
}

/** The capture of a page made at a time, as the importer wrote it: what a finished job points to. */
export async function captureAt(q: Q, host: string, url: string, capturedAt: string): Promise<string | null> {
  const [r] = await q`SELECT c.id FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    WHERE s.host = ${host.toLowerCase()} AND p.url = ${url} AND c.captured_at = ${capturedAt}::timestamptz LIMIT 1`;
  return (r?.id as string | undefined) ?? null;
}
