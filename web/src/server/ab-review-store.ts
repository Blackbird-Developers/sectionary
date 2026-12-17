// The A/B tests review (/review/ab, migration 0043): what it reads and writes, on a connection given to it. No
// imports from the app's server code, so the platform's tests run it as the app's role against a real Postgres
// (platform/src/ab-review.test.ts). The routes check for staff before calling any of it (server/ab-review.ts).
import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import {
  AB_PICTURE_LIMITS, AbReviewError, answerOf, cleanAnswer, cleanPart, isUuid, isWhen, pictureType, pictureUrl, reviewList, samePlace,
  type AbPart, type AbPicture, type AbReviewAnswer, type AbReviewList,
} from "../lib/ab-review.ts";
import { pictureLater, requestPicture, startLaterAnswers } from "./ab-jobs.ts";

type Sql = postgres.Sql | postgres.TransactionSql;

/** A person who answers: their user id and their email, as the other reviews keep them. */
export type AbReviewer = { id: string | null; label: string };

/** An answer's pictures ([{ id, version }]), the crawler's newest run for it (migration 0049) and its newest job (0051), as answerOf reads them. */
const extras = (sql: Sql, alias: string) => sql`
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'version', p.variation_tool_id) ORDER BY p.created_at, p.id), '[]'::jsonb)
    FROM ab_review_pictures p WHERE p.id = ANY(${sql(alias)}.pictures)) AS pictures,
  (SELECT to_jsonb(x) FROM (SELECT u.at, u.outcome, u.pictures, u.reason, u.checked FROM ab_answer_runs u
    WHERE u.review_id = ${sql(alias)}.id ORDER BY u.at DESC LIMIT 1) x) AS run,
  (SELECT to_jsonb(y) FROM (SELECT j.id, j.state, j.note, j.requested_at, j.eta_at, j.finished_at FROM ab_picture_jobs j
    WHERE j.review_id = ${sql(alias)}.id ORDER BY j.requested_at DESC, j.updated_at DESC LIMIT 1) y) AS job`;

/** One answer, as answerOf reads it. */
async function answerById(sql: Sql, id: string): Promise<AbReviewAnswer | null> {
  const [row] = await sql`SELECT a.id AS answer_id, a.verdict, a.reason, a.page_url, a.note, a.part, a.later_at, a.reviewer_label, a.created_at AS answered_at, ${extras(sql, "a")}
    FROM ab_test_reviews a WHERE a.id = ${id}`;
  return row ? answerOf(row) : null;
}

/** Every live test of the stores we have, with its newest answer not taken back, store by store. */
export async function abReviewListIn(sql: Sql): Promise<AbReviewList> {
  const rows = await sql`SELECT t.id, t.host, t.origin, t.tool, t.tool_id, t.name, t.type, t.pages, t.audience, t.first_live_at, t.last_seen_at, t.live, t.ended_at, t.variations, t.pictured,
      r.id AS answer_id, r.verdict, r.reason, r.page_url, r.note, r.part, r.later_at, r.reviewer_label, r.created_at AS answered_at, ${extras(sql, "r")}
    FROM ab_tests_review t
    LEFT JOIN LATERAL (
      SELECT a.id, a.verdict, a.reason, a.page_url, a.note, a.part, a.pictures, a.later_at, a.reviewer_label, a.created_at FROM ab_test_reviews a
      WHERE a.experiment_id = t.id AND a.undone_at IS NULL ORDER BY a.created_at DESC LIMIT 1
    ) r ON true
    ORDER BY t.host, t.first_live_at, t.id`;
  return reviewList(rows as unknown as Record<string, unknown>[]);
}

/** Keep one person's answer about a live test. "Can picture" for now queues its job by itself (migration 0051); for later, it waits. */
export async function abAnswerIn(tx: Sql, by: AbReviewer, input: Record<string, unknown>): Promise<{ answer: AbReviewAnswer }> {
  const a = cleanAnswer(input);
  const [test] = await tx`SELECT id, host, tool, tool_id FROM ab_tests_review WHERE id = ${a.testId} AND live`;
  if (!test) throw new AbReviewError("That test has finished: it is under Finished now.", 404, "NOT_FOUND");
  let part: AbPart | null = null;
  if (a.partId) {
    // Blimp's own part of the test's store, kept by its place: the crawler finds it again by these, whatever capture it is in.
    // Never its text: a part's words may name people, and only the people rules may read them (server/people-data.test.ts).
    const [b] = await tx`SELECT b.id, b.viewport, b.element_id, b.type_hint, b.block_index, b.top, b.height, p.url
      FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
      WHERE b.id = ${a.partId} AND regexp_replace(s.host, '^www\.', '') = regexp_replace(${test.host as string}, '^www\.', '')`;
    if (!b) throw new AbReviewError("That part is not one of this store’s.");
    if (!a.pageUrl || !samePlace(String(b.url), a.pageUrl)) throw new AbReviewError("The part you clicked is on another page than the page to picture.");
    part = cleanPart({
      blockId: b.id, pageUrl: b.url, viewport: b.viewport, elementId: b.element_id, type: b.type_hint,
      index: b.block_index, top: Math.max(0, Math.round(Number(b.top))), height: Math.max(1, Math.round(Number(b.height))), text: "",
    });
  }
  if (a.pictures.length) {
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM ab_review_pictures WHERE id = ANY(${a.pictures}::uuid[]) AND experiment_id = ${test.id}`;
    if (n !== a.pictures.length) throw new AbReviewError("A picture is not one given for this test.");
  }
  const [row] = await tx`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, reason, page_url, note, part, pictures, later_at, reviewer_id, reviewer_label)
    VALUES (${test.id}, ${test.host}, ${test.tool}, ${test.tool_id}, ${a.verdict}, ${a.reason}, ${a.pageUrl}, ${a.note},
      ${part ? tx.json(part as unknown as postgres.JSONValue) : null}, ${a.pictures}::uuid[],
      CASE WHEN ${a.verdict === "can" && a.when === "later"} THEN now() END, ${by.id}, ${by.label})
    RETURNING id`;
  const answer = await answerById(tx, row.id as string);
  if (!answer) throw new AbReviewError("The answer could not be kept.", 500, "INTERNAL");
  return { answer };
}

/** Take back one of your own answers. The test's answer is then the one before it, if any. */
export async function abUndoIn(tx: Sql, by: AbReviewer, id: unknown): Promise<{ answer: AbReviewAnswer | null }> {
  if (!isUuid(id)) throw new AbReviewError("id must be an answer's id.");
  const [done] = await tx`UPDATE ab_test_reviews SET undone_at = now()
    WHERE id = ${id} AND undone_at IS NULL AND reviewer_id IS NOT DISTINCT FROM ${by.id} RETURNING experiment_id`;
  if (!done) throw new AbReviewError("That answer is not yours, or it was already taken back.", 404, "NOT_FOUND");
  const [row] = await tx`SELECT id FROM ab_test_reviews WHERE experiment_id = ${done.experiment_id} AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1`;
  return { answer: row ? await answerById(tx, row.id as string) : null };
}

/** Picture a "Can picture" answer again, now or later: anyone on staff may ask, for the newest answer of a live test. */
export async function abAgainIn(tx: Sql, by: AbReviewer, input: { id: unknown; when: unknown }): Promise<{ answer: AbReviewAnswer }> {
  if (!isUuid(input.id)) throw new AbReviewError("id must be an answer's id.");
  if (!isWhen(input.when)) throw new AbReviewError("when must be now or later.");
  const ok = input.when === "now" ? !!(await requestPicture(tx, input.id, by.id)) : await pictureLater(tx, input.id);
  if (!ok) throw new AbReviewError(input.when === "now" ? "That answer was changed, or the test has finished." : "That test is on its way already, its answer was changed, or it has finished.", 409, "CONFLICT");
  const answer = await answerById(tx, input.id);
  if (!answer) throw new AbReviewError("No such answer.", 404, "NOT_FOUND");
  return { answer };
}

/** Start all: every answer left for later is queued now. */
export const abStartLaterIn = async (tx: Sql): Promise<{ started: number }> => ({ started: await startLaterAnswers(tx) });

/** Keeps a picture's bytes where pictures are kept (the private bucket, server/ab-review.ts); throws when it cannot. */
export type PutPicture = (key: string, bytes: Uint8Array, type: string) => Promise<void>;

/** Pictures one person may give a test in a day: enough for every version twice over, and a few tries. */
const PICTURES_A_DAY = 40;

/**
 * Keeps a reviewer's picture of one version of a live test: what its bytes say it is (never what the browser claims),
 * at most AB_PICTURE_LIMITS.bytes, put away first, then written down. `{ picture }` goes with the answer's `pictures`.
 */
export async function abPictureIn(tx: Sql, by: AbReviewer, input: { testId: unknown; versionId: unknown; bytes: Uint8Array }, put: PutPicture): Promise<{ picture: AbPicture }> {
  if (!isUuid(input.testId)) throw new AbReviewError("testId must be the test's id.");
  if (typeof input.versionId !== "string" || !input.versionId || input.versionId.length > 200) throw new AbReviewError("versionId must be a version of the test.");
  if (!input.bytes.length) throw new AbReviewError("The picture is empty.");
  if (input.bytes.length > AB_PICTURE_LIMITS.bytes) throw new AbReviewError("A picture may be at most 5 MB.", 413, "TOO_LARGE");
  const type = pictureType(input.bytes.subarray(0, 16));
  if (!type) throw new AbReviewError("Pictures must be PNG, JPEG or WebP.", 415, "UNSUPPORTED");
  const [test] = await tx`SELECT id, host, tool_id, variations FROM ab_tests_review WHERE id = ${input.testId} AND live`;
  if (!test) throw new AbReviewError("That test has finished: it is under Finished now.", 404, "NOT_FOUND");
  const versions = Array.isArray(test.variations) ? (test.variations as { id?: unknown }[]).map((v) => String(v.id)) : [];
  if (!versions.includes(input.versionId)) throw new AbReviewError("versionId must be a version of the test.");
  const [{ n }] = await tx`SELECT count(*)::int AS n FROM ab_review_pictures
    WHERE experiment_id = ${test.id} AND uploader_id IS NOT DISTINCT FROM ${by.id} AND created_at > now() - interval '1 day'`;
  if (n >= PICTURES_A_DAY) throw new AbReviewError("That is a lot of pictures for one test today. Try again tomorrow.", 429, "TOO_MANY");
  const id = randomUUID();
  const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  const key = `ab-review/${String(test.host).replace(/[^a-z0-9.-]/gi, "")}/${test.id}/${id}.${ext}`;
  await put(key, input.bytes, type);
  await tx`INSERT INTO ab_review_pictures (id, experiment_id, host, experiment_tool_id, variation_tool_id, s3_key, content_type, bytes, uploader_id, uploader_label)
    VALUES (${id}, ${test.id}, ${test.host}, ${test.tool_id}, ${input.versionId}, ${key}, ${type}, ${input.bytes.length}, ${by.id}, ${by.label})`;
  return { picture: { id, versionId: input.versionId, url: pictureUrl(id) } };
}

/** Where a picture is kept, to send it to staff; null for no such picture. */
export async function abPictureFileIn(sql: Sql, id: unknown): Promise<{ key: string; type: string } | null> {
  if (!isUuid(id)) return null;
  const [row] = await sql`SELECT s3_key, content_type FROM ab_review_pictures WHERE id = ${id}`;
  return row ? { key: String(row.s3_key), type: String(row.content_type) } : null;
}
