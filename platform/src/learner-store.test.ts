// npm test: the review learner against a real Postgres (PGlite, every migration applied), with the
// model and the thumbnails stood in for. web/src/server/learner-run.ts, migration 24.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { claimDailyRun, incomingCounts, latestLessons, loadDecisions, recentRuns, runLearner, type FetchShot } from "../../web/src/server/learner-run.ts";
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

test("it reads the parts people marked, whether a retake worked, the pages rejected in Incoming and the verdicts on stores", async () => {
  const settings = { crawler: "SectionaryBot/0.8", commit: "1a2b3c4", options: { only: null, maxBlocks: 40, moments: [], clips: true, styles: false } };
  const [{ page_id: pageId, site_id: siteId }] = await sql`SELECT c.page_id, p.site_id FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE b.id = ${blockId}`;
  await sql`UPDATE captures SET settings = ${sql.json(settings)} WHERE page_id = ${pageId}`;
  // Three newer captures of the page: one a person rejected (the answer to the retake below), one a person
  // approved, and one the importer set aside for a newer one (nobody's decision).
  const capture = async (hours: number, status: string, by: string, note: string | null) => (await sql`
    INSERT INTO captures (page_id, captured_at, desktop, settings, review_status, reviewed_by, reviewed_at, review_note)
    VALUES (${pageId}, now() + make_interval(hours => ${hours}), ${sql.json({ strategy: "shopify-sections", fullHeight: 5800 })}, ${sql.json(settings)},
      ${status}, ${by}, now() - interval '3 minutes', ${note})
    RETURNING id`)[0].id as string;
  const rejected = await capture(1, "rejected", "leke@blimp.test", "Still blank");
  const superseded = await capture(2, "rejected", "import", "Superseded before anyone reviewed it.");
  await capture(3, "approved", "leke@blimp.test", null);
  const [retake] = await sql`
    INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, status, comment, regions, resolved_by, outcome, answer_capture_id, updated_at)
    VALUES (${blockId}, ${sql.json({ host: "l-r-g.com", url: "https://l-r-g.com/collections/new-tees", viewport: "desktop", index: 3, top: 320, height: 88, type: "collection-grid" })},
      'person', 'leke@blimp.test', 'retake', 'blank', 'applied', 'the grid did not load',
      ${sql.json([{ x: 0, y: 0, w: 0.5, h: 1, element: "button", issue: "cut-off", note: "Half a button" }])}, 'import', 'failed', ${rejected}, now() - interval '3 minutes')
    RETURNING id`;
  await sql`INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, verdict, comment, status, updated_at)
    VALUES (${siteId}, 'l-r-g.com', 'person', 'leke@blimp.test', 'not-valuable', 'Only a logo and a grid', 'applied', now() - interval '3 minutes')`;
  // An agent's flag nobody has decided is not a person's decision.
  await sql`INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, issue, status) VALUES (${siteId}, 'l-r-g.com', 'agent', 'claude', 'overlay', 'open')`;

  const all = await loadDecisions(sql);
  const r = all.find((d) => d.id === retake.id)!;
  assert.deepEqual(r.marked, ["Button, cut off: desktop, 320 to 408px down the page, 0% to 50% across. Half a button"]);
  assert.equal(r.outcome, "failed");
  assert.equal(r.outcomeNote, "Still blank", "why the capture that answered it was turned down");
  assert.equal(r.settings, "crawler SectionaryBot/0.8 (1a2b3c4) with clips");
  const page = all.find((d) => d.id === rejected)!;
  assert.deepEqual([page.source, page.action, page.by, page.comment, page.host, page.pageType, page.pageHeight, page.settings],
    ["capture", "reject", "leke", "Still blank", "l-r-g.com", "collection", 5800, "crawler SectionaryBot/0.8 (1a2b3c4) with clips"]);
  assert.ok(!all.some((d) => d.id === superseded), "the importer setting a capture aside is nobody's decision");
  assert.deepEqual(all.filter((d) => d.source === "site").map((d) => [d.action, d.verdict, d.kind, d.by, d.comment, d.scope]),
    [["verdict", "not-valuable", "own", "leke", "Only a logo and a grid", "site"]]);
  assert.deepEqual(await incomingCounts(sql), [["approved", 1], ["rejected", 1]], "only what people decided; approvals are counted, not read");

  const m = model(answer);
  const run = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: m.client });
  assert.equal(run.status, "done");
  const sent = JSON.stringify((m.asked[0] as { messages: unknown }).messages);
  assert.match(sent, /asked for a retake of this block \(the crawler captures its page again\), and it did not work: the new capture was turned down/);
  assert.match(sent, /why the new capture was turned down: \\"Still blank\\"/);
  assert.match(sent, /marked: Button, cut off/);
  assert.match(sent, /c:[0-9a-f]{8} · leke rejected the page's new capture in Incoming/);
  assert.match(sent, /s:[0-9a-f]{8} · leke judged the store not valuable/);
  assert.match(sent, /crawler SectionaryBot\/0\.8 \(1a2b3c4\) with clips/);
  const stats = (await latestLessons(sql))!.stats;
  assert.deepEqual(stats.incoming, [["approved", 1], ["rejected", 1]]);
  assert.deepEqual(stats.retakeOutcomes, [["did not work", 1]]);
  assert.deepEqual(stats.failedRetakesByIssue, [["blank", 1]]);
  assert.deepEqual(stats.markedParts, [["Button, cut off", 1]]);
  assert.deepEqual(stats.siteVerdicts, [["not-valuable", 1]]);
});

test("a decision about a full page or a whole site does not carry the block it names, and a page hidden whole is read once (migration 50)", async () => {
  await sql`DELETE FROM block_reviews`;
  const key = { host: "l-r-g.com", url: "https://l-r-g.com/collections/new-tees", viewport: "desktop", index: 3, top: 320, height: 88, type: "collection-grid" };
  const put = async (scope: string, about: string | null, action: string, issue: string | null, comment: string | null, parent: string | null = null) => (await sql`
    INSERT INTO block_reviews (block_id, capture_key, scope, about, parent_id, reviewer_kind, reviewer_label, action, issue, status, comment)
    VALUES (${blockId}, ${sql.json(key)}, ${scope}, ${about}, ${parent}, 'person', 'leke@blimp.test', ${action}, ${issue}, ${action === "hide" ? "applied" : "open"}, ${comment}) RETURNING id, about`)[0];

  // Left out, the database says it from the rest of the row: a script, or the app as it was before the migration.
  const block = await put("block", null, "hide", "blank", "block hide");
  assert.equal(block.about, "block");
  assert.equal((await put("page", null, "retake", "blank", "opened by a hide", block.id as string)).about, "block");
  assert.equal((await put("page", null, "retake", null, "page retake")).about, "page");
  assert.equal((await put("page", null, "retake", "whole-site", "site retake")).about, "site");
  assert.equal((await put("site", null, "hide", "whole-site", "site hide")).about, "site");
  assert.equal((await put("page", "block", "retake", "blank", "asked from the block's panel")).about, "block", "what the app says stands");
  await assert.rejects(put("block", "store", "hide", "blank", null));
  // One page hidden whole: a review per block, written in one statement here as in one transaction by the app.
  await sql`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_label, action, issue, status, comment)
    SELECT ${blockId}, ${sql.json(key)}, 'block', 'page', 'person', 'leke@blimp.test', 'hide', 'site-review', 'applied', 'page hide' FROM generate_series(1, 3)`;

  const all = await loadDecisions(sql);
  const of = (comment: string) => all.filter((d) => d.comment === comment);
  assert.deepEqual(of("page retake").map((d) => [d.about, d.blockType, d.top, d.blockId, d.thumbKey, d.viewport]), [["page", null, null, null, null, ""]]);
  assert.deepEqual(of("site retake").map((d) => [d.about, d.blockType, d.thumbKey]), [["site", null, null]]);
  assert.deepEqual(of("asked from the block's panel").map((d) => [d.about, d.blockType, d.thumbKey]), [["block", "collection-grid", "https://cdn.test/g_thumb.webp"]]);
  assert.deepEqual(of("page hide").map((d) => [d.about, d.covers]), [["page", 3]], "one decision, not three");

  const log = await sql`SELECT comment, about_block FROM feedback_log WHERE source = 'block'`;
  const about = new Map(log.map((r) => [r.comment as string, r.about_block as boolean]));
  assert.deepEqual(["block hide", "opened by a hide", "asked from the block's panel", "page retake", "site retake", "site hide", "page hide"].map((c) => about.get(c)), [true, true, true, false, false, false, false]);
});

test("an answer cut off at the limit is asked for again in halves, and a lone decision that cannot fit fails the run", async () => {
  // Everything the tests above left is read first, so only the three below are new.
  await runLearner(sql, { trigger: "manual", fetchShot: shot, client: model(answer).client });
  const before = (await latestLessons(sql))?.learnedFrom ?? 0;
  for (const [i, name] of ["first", "second", "third"].entries()) {
    const [r] = await review(1, { comment: `${name} of three` });
    await sql`UPDATE block_reviews SET updated_at = now() - make_interval(secs => ${70 - i}) WHERE id = ${r.id}`;
  }
  const sizes: number[] = [];
  /** Cut off whenever it is asked about more than `fits` decisions at once. */
  const tight = (fits: number) => ({
    messages: {
      stream: (params: { messages: { content: { type: string; text?: string }[] }[] }) => {
        const n = params.messages[0].content.filter((c) => c.type === "text" && / of three/.test(c.text ?? "")).reduce((sum, c) => sum + (c.text!.match(/ of three/g) ?? []).length, 0);
        sizes.push(n);
        return { finalMessage: async () => n > fits
          ? { stop_reason: "max_tokens", content: [{ type: "text", text: '{"summary":"cut' }], usage: { input_tokens: 10_000, output_tokens: 64_000 } }
          : { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(answer) }], usage: { input_tokens: 10_000, output_tokens: 2_000 } } };
      },
    },
  }) as never;

  const none = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: tight(0) });
  assert.equal(none.status, "failed", "one decision whose answer cannot fit still fails");
  assert.match(none.message, /max_tokens/);
  assert.deepEqual(sizes, [3, 2, 1], "it halved down to one decision before giving up");

  sizes.length = 0;
  const run = await runLearner(sql, { trigger: "manual", fetchShot: shot, client: tight(1) });
  assert.equal(run.status, "done");
  assert.equal(run.read, 3, "every decision was read");
  assert.deepEqual(sizes, [3, 2, 1, 1, 1], "three, then the older two, then one at a time, oldest first");
  assert.equal((await latestLessons(sql))?.learnedFrom, before + 3);
  assert.equal((await runLearner(sql, { trigger: "manual", fetchShot: shot, client: tight(1) })).status, "skipped", "nothing is read twice");
});
