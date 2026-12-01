// npm test: the review learner against a real Postgres (PGlite, every migration applied), with the
// model and the thumbnails stood in for. web/src/server/learner-run.ts, migration 24.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { claimDailyRun, latestLessons, recentRuns, runLearner, type FetchShot } from "../../web/src/server/learner-run.ts";
import type { Answer } from "../../web/src/lib/learner.ts";

let local: LocalDb;
let sql: postgres.Sql;
let blockId: string;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES ('l-r-g.com', 'https://l-r-g.com') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, 'https://l-r-g.com/collections/new-tees', 'collection', 'new-tees') RETURNING id`;
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at, desktop) VALUES (${page.id}, now(), ${sql.json({ strategy: "shopify-sections", fullHeight: 6000 })}) RETURNING id`;
  const [b] = await sql`
    INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background, image_key, thumbnail_key)
    VALUES (${capture.id}, 'b0', 3, 'desktop', 'collection-grid', 320, 88, 1440, '', 0, 0, 0, 0, '#fff', 'https://cdn.test/g.webp', 'https://cdn.test/g_thumb.webp')
    RETURNING id`;
  blockId = b.id;
});
after(async () => { await sql.end(); await local.stop(); });

const shot: FetchShot = async () => ({ data: "AAAA", mediaType: "image/webp", width: 600, height: 40 });
const answer: Answer = {
  summary: "Thin blank grid strips.",
  causes: [{ id: "blank-grid-strips", title: "Thin blank grid strips", issue: "blank", what_goes_wrong: "w", likely_cause: "grid not loaded", fix_where: "harvester", fix_change: "wait for products", stores: ["l-r-g.com"], examples: [], new_cases: 1, confidence: "low" }],
  store_notes: [{ host: "l-r-g.com", note: "grids blank", for_retake: "scroll slowly", examples: [] }],
  team_rules: [], tagger_fixes: [], questions: [],
};
/** A model that answers `answer` (or throws), counting what it is asked. */
function model(reply: Answer | Error) {
  const asked: unknown[] = [];
  const client = {
    messages: {
      stream: (params: unknown) => {
        asked.push(params);
        return { finalMessage: async () => {
          if (reply instanceof Error) throw reply;
          return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 10_000, output_tokens: 2_000 } };
        } };
      },
    },
  };
  return { client: client as never, asked };
}
/** A person's review, changed `ago` minutes ago (a run reads only decisions at least a minute old). */
const review = (ago: number, more: { action?: string; status?: string; comment?: string } = {}) => sql`
  INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, status, comment, updated_at)
  VALUES (${blockId}, ${sql.json({ host: "l-r-g.com", url: "https://l-r-g.com/collections/new-tees", viewport: "desktop", index: 3, top: 320, height: 88, type: "collection-grid" })},
    'person', 'leke@blimp.test', ${more.action ?? "hide"}, 'blank', ${more.status ?? "applied"}, ${more.comment ?? null}, now() - make_interval(mins => ${ago}))
  RETURNING id`;

test("the day goes to one server; a stopped run is taken over after an hour; a failed one waits for tomorrow", async () => {
  const first = await claimDailyRun(sql);
  assert.ok(first);
  assert.equal(await claimDailyRun(sql), null, "a second server finds the day taken");
  await sql`UPDATE learner_runs SET started_at = now() - interval '2 hours' WHERE id = ${first}`;
  assert.equal(await claimDailyRun(sql), first, "a run that went quiet for an hour is taken over");
  await sql`UPDATE learner_runs SET status = 'failed', started_at = now() - interval '2 hours' WHERE id = ${first}`;
  assert.equal(await claimDailyRun(sql), null, "a failed day is not run again");
  await sql`DELETE FROM learner_runs`;
});

test("a run learns from the new decisions, keeps the lessons, and reads nothing twice", async () => {
  await review(10, { comment: "the section is blank" });
  const dry = await runLearner(sql, { trigger: "manual", dryRun: true, fetchShot: shot, client: model(answer).client });
  assert.equal(dry.status, "dry-run");
  assert.equal((await recentRuns(sql)).length, 0, "a dry run writes nothing");

  const m = model(answer);
  const run = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: m.client });
  assert.equal(run.status, "done");
  assert.equal(run.read, 1);
  assert.equal(m.asked.length, 1);
  assert.ok(run.usd > 0);
  const content = JSON.stringify((m.asked[0] as { messages: unknown }).messages);
  assert.match(content, /the section is blank/);
  assert.match(content, /image\/webp/, "the thumbnail is sent");

  const lessons = await latestLessons(sql);
  assert.deepEqual(lessons?.causes.map((c) => [c.id, c.seen]), [["blank-grid-strips", 1]]);
  assert.equal(lessons?.storeNotes[0].forRetake, "scroll slowly");
  assert.equal(lessons?.stats.decisions, 1);

  const again = model(answer);
  const second = await runLearner(sql, { trigger: "daily", fetchShot: shot, client: again.client });
  assert.equal(second.status, "skipped");
  assert.equal(again.asked.length, 0, "nothing new: the model is not asked, and nothing is spent");

  await review(0);
  const fresh = model(answer);
  assert.equal((await runLearner(sql, { trigger: "manual", fetchShot: shot, client: fresh.client })).status, "skipped", "a decision under a minute old waits for the next run");
  await sql`DELETE FROM block_reviews WHERE updated_at > now() - interval '1 minute'`;
  assert.deepEqual((await latestLessons(sql))?.causes.map((c) => c.seen), [1], "a skipped run leaves the lessons as they were");

  // An undo changes the review, so it is read again.
  await sql`UPDATE block_reviews SET status = 'rejected', updated_at = now() - interval '5 minutes'`;
  const third = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: model(answer).client });
  assert.equal(third.read, 1);
  assert.deepEqual((await latestLessons(sql))?.causes.map((c) => c.seen), [2]);
});

test("a model fault fails the run and keeps the lessons from before it", async () => {
  await review(4);
  const run = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: model(new Error("overloaded")).client });
  assert.equal(run.status, "failed");
  assert.match(run.message, /overloaded/);
  assert.deepEqual((await latestLessons(sql))?.causes.map((c) => c.seen), [2], "the last good lessons are still the current ones");
  const [last] = await recentRuns(sql, 1);
  assert.equal(last.status, "failed");
});

test("the cap stops a run before it spends past it", async () => {
  // The decision the failed run could not learn from is still waiting.
  const m = model(answer);
  const run = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: m.client, capUsd: 0.001 });
  assert.equal(m.asked.length, 0);
  assert.equal(run.status, "skipped");
  assert.match(run.message, /cap/);
});
