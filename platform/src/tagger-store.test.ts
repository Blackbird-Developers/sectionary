// npm test: persistence against a real Postgres (PGlite, every migration applied).
import { PROMPT_VERSION } from "./taxonomy.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import {
  applyOutcome, blockInputs, committedUsd, latestAnswers, ledger, markCollected, openBatches, pendingHashes, recordBatch, setBatchStatus, taggedHashes,
} from "./tagger-store.js";
import { customIdOf, type Outcome } from "./tagging.js";
import type { BlockTags } from "./taxonomy.js";

let local: LocalDb;
let sql: postgres.Sql;
const ids: string[] = [];

const tags = (block_type: BlockTags["block_type"]): BlockTags => ({
  block_type, page_role: "conversion", style_tags: ["minimal"], industry: "pets", description: `A ${block_type}`,
  patterns: ["savings badge"], has_price: true, has_reviews: false, has_video: false,
});
const usage = { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 1500 };
const ok = (t: BlockTags): Outcome => ({ status: "succeeded", tags: t, usage });

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  const [site] = await sql`INSERT INTO sites (host, origin, industry) VALUES ('nativepet.com', 'https://nativepet.com', 'pets') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, 'https://nativepet.com/products/x', 'product', 'products-x') RETURNING id`;
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at, review_status) VALUES (${page.id}, now(), 'approved') RETURNING id`;
  for (let i = 0; i < 3; i++) {
    const [b] = await sql`
      INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background, image_key)
      VALUES (${capture.id}, ${`b${i}`}, ${i}, 'desktop', 'main-product', ${i * 500}, 500, 1440, ${`Subscribe and save ${i}`}, 20, 1, 1, 0, '#fff', ${i < 2 ? `/x/${i}.webp` : null})
      RETURNING id`;
    ids.push(b.id);
  }
});
after(async () => { await sql.end(); await local.stop(); });

test("every migration applies on a fresh Postgres 17, in order", () => {
  assert.deepEqual(local.migrations, [
    "0001_schema_v1.sql", "0002_image_pipeline_and_diffs.sql", "0002_waitlist.sql", "0003_boards_sharing.sql",
    "0004_search.sql", "0005_image_slices.sql", "0006_tagger.sql", "0007_search_terms_taxonomy.sql", "0008_rls_new_tables.sql",
    "0009_accounts_billing.sql", "0010_trial_two_step.sql", "0011_security_hardening.sql", "0012_app_role.sql", "0013_api_keys.sql",
    "0014_design_metadata.sql", "0015_block_clips.sql", "0016_saved_library_and_sites.sql",
    "0017_wall_covering_indexes.sql", "0018_wall_shown.sql", "0019_blocks_wall_hidden.sql",
    "0020_onboarding.sql", "0021_onboarding_existing_accounts.sql", "0022_block_reviews.sql", "0023_manual_tags.sql",
    "0024_learner_runs.sql", "0025_site_reviews_and_regions.sql", "0026_incoming_approval.sql", "0027_design_rebuild.sql",
    "0028_design_ratings.sql", "0029_retake_outcome_capture_settings.sql", "0030_capture_recipes.sql",
    "0031_ai_foundation.sql", "0032_design_weak_points.sql", "0033_ab_tests.sql", "0034_store_follows.sql", "0035_retake_jobs.sql",
    "0036_app_transaction_timeout.sql", "0037_ab_described.sql", "0038_functions_closed.sql", "0039_people_text.sql", "0040_account_deletion.sql", "0041_content_changes.sql",
    "0042_account_delete_codes.sql", "0043_ab_test_reviews.sql", "0044_ab_tests_review_live.sql", "0045_ab_tests_review_finished.sql", "0045_live_replaces.sql", "0046_crawl_replaces_type.sql", "0047_retake_later.sql", "0048_design_why_optional.sql", "0049_ab_review_parts.sql", "0050_review_about.sql", "0051_ab_picture_jobs.sql", "0052_page_names.sql", "0053_page_names_policy.sql", "0056_review_day.sql", "0057_settler_rates_too.sql", "0058_also_types.sql", "0059_block_layout.sql", "0060_watch.sql", "0061_watch_review.sql", "0062_watch_pilot.sql", "0063_watch_cutoff.sql", "0064_watch_removal.sql", "0065_watch_admission.sql", "0066_watch_requests.sql", "0067_watch_unavailable.sql", "0068_watch_removal_approved.sql", "0069_watch_goal_history.sql", "0070_watch_export_and_overlap.sql", "0071_watch_examples.sql", "0072_watch_shots.sql",
  ]);
});

test("blockInputs reads the live capture's blocks with their site context, and never a capture waiting for approval", async () => {
  // A recapture that nobody approved: the tagger costs money, and this capture may be rejected.
  const [page] = await sql`SELECT page_id AS id FROM captures LIMIT 1`;
  const [waiting] = await sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, now() + interval '1 hour') RETURNING id, review_status`;
  assert.equal(waiting.review_status, "pending", "a capture written without a status waits");
  await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background, image_key)
    VALUES (${waiting.id}, 'w0', 0, 'desktop', 'main-product', 0, 500, 1440, 'Waiting', 7, 0, 0, 0, '#fff', '/x/w.webp')`;
  const rows = await blockInputs(sql, { limit: 10 });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].host, "nativepet.com");
  assert.equal(rows[0].siteIndustry, "pets");
  assert.deepEqual((await blockInputs(sql, { limit: 10, ids: [ids[1]] })).map((b) => b.id), [ids[1]]);
});

test("recording a batch is idempotent and makes its blocks pending", async () => {
  const requests = ids.slice(0, 2).map((id) => ({ blockId: id, customId: customIdOf(id), inputHash: `h-${id}`, estimatedUsd: 0.004 }));
  await recordBatch(sql, { id: "msgbatch_1", runLabel: "default", model: "claude-sonnet-5-5", estimatedUsd: 0.008 }, requests);
  await recordBatch(sql, { id: "msgbatch_1", runLabel: "default", model: "claude-sonnet-5-5", estimatedUsd: 0.008 }, requests);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM tag_requests WHERE batch_id = 'msgbatch_1'`;
  assert.equal(n, 2);
  const pending = await pendingHashes(sql, ids);
  assert.ok(pending.get(ids[0])?.has(`h-${ids[0]}`));
  assert.equal(pending.has(ids[2]), false);
  assert.deepEqual(await committedUsd(sql, "default"), { spent: 0, inFlight: 0.008 });
  assert.deepEqual((await openBatches(sql)).map((b) => b.id), ["msgbatch_1"]);
});

test("a valid answer becomes the block's tags; storing it twice changes nothing", async () => {
  const outcome = ok(tags("subscription-picker"));
  await applyOutcome(sql, "msgbatch_1", customIdOf(ids[0]), outcome, 0.0031, "claude-sonnet-5-5");
  const [first] = await sql`SELECT block_type, tags, ai_description, ai_response, tag_model, tag_input_hash, tagged_at, search_tsv::text AS tsv FROM blocks WHERE id = ${ids[0]}`;
  assert.equal(first.block_type, "subscription-picker");
  assert.deepEqual(first.tags, ["minimal"]);
  assert.equal(first.ai_response.has_price, true);
  assert.equal(first.ai_response.prompt_version, PROMPT_VERSION);
  assert.equal(first.tag_input_hash, `h-${ids[0]}`);
  assert.match(first.tsv, /'subscript/); // the description and type now feed full-text search

  await applyOutcome(sql, "msgbatch_1", customIdOf(ids[0]), outcome, 0.0031, "claude-sonnet-5-5");
  const [second] = await sql`SELECT block_type, tags, ai_description, ai_response, tag_model, tag_input_hash, tagged_at, search_tsv::text AS tsv FROM blocks WHERE id = ${ids[0]}`;
  assert.deepEqual(second, first);
  assert.equal((await taggedHashes(sql, ids)).get(ids[0]), `h-${ids[0]}`);
});

test("an invalid answer is recorded on the request and leaves the block untagged", async () => {
  await applyOutcome(sql, "msgbatch_1", customIdOf(ids[1]), { status: "invalid", error: "block_type \"x\" is not in the taxonomy", usage }, 0.003, "claude-sonnet-5-5");
  const [req] = await sql`SELECT status, error, output_tokens FROM tag_requests WHERE batch_id = 'msgbatch_1' AND block_id = ${ids[1]}`;
  assert.deepEqual(req, { status: "invalid", error: "block_type \"x\" is not in the taxonomy", output_tokens: 200 });
  const [b] = await sql`SELECT block_type, tag_input_hash FROM blocks WHERE id = ${ids[1]}`;
  assert.deepEqual(b, { block_type: null, tag_input_hash: null });
});

test("collecting a batch totals it, prices it, and turns it from in flight into spent", async () => {
  await setBatchStatus(sql, "msgbatch_1", "ended", new Date().toISOString());
  await markCollected(sql, "msgbatch_1");
  await markCollected(sql, "msgbatch_1"); // again: same totals
  const [b] = await sql`SELECT status, succeeded, invalid, errored, actual_cost_usd::float8 AS cost, input_tokens::int, output_tokens::int, cache_read_tokens::int FROM tag_batches WHERE id = 'msgbatch_1'`;
  assert.deepEqual(b, { status: "collected", succeeded: 1, invalid: 1, errored: 0, cost: 0.0061, input_tokens: 2000, output_tokens: 400, cache_read_tokens: 3000 });
  const committed = await committedUsd(sql, "default");
  assert.ok(Math.abs(committed.spent - 0.0061) < 1e-9 && committed.inFlight === 0);
  assert.deepEqual(await openBatches(sql), []);
  // Collected batches never reopen.
  await setBatchStatus(sql, "msgbatch_1", "in_progress", null);
  assert.deepEqual(await openBatches(sql), []);
});

test("a request missing from the results is marked errored so the next run retries it", async () => {
  await recordBatch(sql, { id: "msgbatch_2", runLabel: "default", model: "claude-sonnet-5-5", estimatedUsd: 0.004 },
    [{ blockId: ids[1], customId: customIdOf(ids[1]), inputHash: `h2-${ids[1]}`, estimatedUsd: 0.004 }]);
  await markCollected(sql, "msgbatch_2");
  const [req] = await sql`SELECT status, error FROM tag_requests WHERE batch_id = 'msgbatch_2'`;
  assert.deepEqual(req, { status: "errored", error: "missing from batch results" });
  assert.equal((await pendingHashes(sql, [ids[1]])).size, 0);
});

test("an answer from an older batch never overwrites tags from a newer one", async () => {
  await sql`INSERT INTO tag_batches (id, model, prompt_version, request_count, estimated_cost_usd, submitted_at) VALUES ('msgbatch_old', 'claude-sonnet-5-5', 'tagger-v1.0', 1, 0.004, now() - interval '1 day')`;
  await sql`INSERT INTO tag_batches (id, model, prompt_version, request_count, estimated_cost_usd, submitted_at) VALUES ('msgbatch_new', 'claude-sonnet-5-5', 'tagger-v1.0', 1, 0.004, now())`;
  for (const b of ["msgbatch_old", "msgbatch_new"]) await sql`INSERT INTO tag_requests (batch_id, custom_id, block_id, input_hash, estimated_cost_usd) VALUES (${b}, ${customIdOf(ids[2])}, ${ids[2]}, ${`h-${b}`}, 0.004)`;
  await applyOutcome(sql, "msgbatch_new", customIdOf(ids[2]), ok(tags("buy-box")), 0.003, "claude-sonnet-5-5");
  await applyOutcome(sql, "msgbatch_old", customIdOf(ids[2]), ok(tags("hero")), 0.003, "claude-sonnet-5-5");
  const [b] = await sql`SELECT block_type, tag_input_hash FROM blocks WHERE id = ${ids[2]}`;
  assert.deepEqual(b, { block_type: "buy-box", tag_input_hash: "h-msgbatch_new" });
});

test("the ledger and the eval's latest answers read back what was stored", async () => {
  const l = await ledger(sql, "default");
  assert.equal(l.batches, 4);
  assert.equal(l.byStatus.succeeded, 3);
  assert.equal(l.byStatus.invalid, 1);
  const answers = await latestAnswers(sql, "default", ids);
  assert.equal(answers.get(ids[2])?.blockType, "buy-box");
  assert.equal(answers.get(ids[0])?.blockType, "subscription-picker");
  assert.equal(answers.get(ids[1])?.status, "errored"); // msgbatch_2 is its latest
});

test("a type a person set is never submitted and never overwritten, until it is handed back to the AI", async () => {
  // A reviewer corrects the block (a retag review, migration 0023).
  await sql`UPDATE blocks SET block_type = 'hero', tags = '{minimal}', tag_source = 'manual', tag_locked_at = now() WHERE id = ${ids[2]}`;
  assert.ok(!(await blockInputs(sql, { limit: 10 })).some((b) => b.id === ids[2]), "a run does not pick it up");
  assert.equal((await blockInputs(sql, { limit: 10, ids: [ids[2]] })).length, 0, "not even when named");
  assert.equal((await blockInputs(sql, { limit: 10, ids: [ids[2]], locked: true })).length, 1, "the eval, and --retag-locked, may ask about it");

  // An answer that arrives after the correction, from a batch newer than the block's tags.
  await sql`INSERT INTO tag_batches (id, model, prompt_version, request_count, estimated_cost_usd, submitted_at, run_label) VALUES ('msgbatch_later', 'claude-sonnet-5-5', 'tagger-v1.0', 1, 0.004, now() + interval '1 hour', 'lock')`;
  await sql`INSERT INTO tag_requests (batch_id, custom_id, block_id, input_hash, estimated_cost_usd) VALUES ('msgbatch_later', ${customIdOf(ids[2])}, ${ids[2]}, 'h-later', 0.004)`;
  await applyOutcome(sql, "msgbatch_later", customIdOf(ids[2]), ok(tags("footer")), 0.003, "claude-sonnet-5-5");
  let [b] = await sql`SELECT block_type, tags, tag_source, tag_locked_at IS NOT NULL AS locked FROM blocks WHERE id = ${ids[2]}`;
  assert.deepEqual(b, { block_type: "hero", tags: ["minimal"], tag_source: "manual", locked: true });
  const [req] = await sql`SELECT status, response->>'block_type' AS answered FROM tag_requests WHERE batch_id = 'msgbatch_later'`;
  assert.deepEqual(req, { status: "succeeded", answered: "footer" }, "the answer is kept on the request, for the eval to score");

  // --retag-locked: the one way back.
  await applyOutcome(sql, "msgbatch_later", customIdOf(ids[2]), ok(tags("footer")), 0.003, "claude-sonnet-5-5", true);
  [b] = await sql`SELECT block_type, tag_source, tag_locked_at IS NOT NULL AS locked FROM blocks WHERE id = ${ids[2]}`;
  assert.deepEqual(b, { block_type: "footer", tag_source: "ai", locked: false });
});
