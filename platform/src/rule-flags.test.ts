// npm test: the capture rules (rule-flags.ts), against real images and a real Postgres (PGlite).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import sharp from "sharp";
import { RULE_LIMITS, RULES_REVIEWER } from "../../web/src/lib/review-rules.js";
import { startLocalDb, type LocalDb } from "./local-db.js";
import {
  blocksFromFiles, differingOf, factsOf, flagCapture, flaggedLine, flagsAt, flagSuspects, NOTHING_DONE, outcomeLine, scoreReport, scoreRules, suspectsAmong, sweepRules,
  type RuleBlock,
} from "./rule-flags.js";
import { withdrawRuleFlags } from "../../web/src/server/recapture.ts";

const flat = (width: number, height: number, colour = "#f4f1ea") => sharp({ create: { width, height, channels: 3, background: colour } });
/** A flat block with a patch of another colour covering `share` of it: a photo in a banner, or a line of text on a page. */
const withPatch = async (share: number) => {
  const side = Math.round(Math.sqrt(1200 * 600 * share));
  return flat(1200, 600).composite([{ input: await flat(side, side, "#27496d").png().toBuffer(), left: 100, top: 100 }]).jpeg({ quality: 80 }).toBuffer();
};

test("a screenshot of one flat colour has nothing that differs, whatever JPEG did to it", async () => {
  assert.equal(await differingOf(await flat(1200, 600).jpeg({ quality: 60 }).toBuffer()), 0);
  assert.equal(await differingOf(await flat(1440, 9000, "#111111").webp({ quality: 50 }).toBuffer()), 0, "a blank capture of a whole page");
  const photo = await differingOf(await withPatch(0.2));
  assert.ok(photo! > 0.15 && photo! < 0.25, `a fifth of it is a photo: ${photo}`);
  const line = await differingOf(await withPatch(0.004));
  assert.ok(line! > RULE_LIMITS.flatShare && line! < RULE_LIMITS.blankShare, `a line of text is more than flat and under 1%: ${line}`);
  assert.equal(await differingOf(Buffer.from("not an image")), null);
});

const block = (id: string, over: Partial<RuleBlock> = {}): RuleBlock => ({ id, viewport: "desktop", height: 600, text: "", images: 0, videos: 0, ...over });

test("the rules read every screenshot but a strip's: a failed capture can have its text in the page", async () => {
  let reads = 0;
  const blank = await flat(1200, 600).jpeg().toBuffer(), photo = await withPatch(0.2), line = await withPatch(0.004);
  const shot = (image: Buffer | null) => async () => { reads++; return image; };
  const found = await suspectsAmong([
    block("blank", { image: shot(blank) }),
    block("photo", { images: 1, image: shot(photo) }),
    block("header-not-rendered", { text: "Shop New arrivals Sale Cart", image: shot(blank) }),
    block("empty-cart", { text: "Your cart is empty", image: shot(line) }),
    block("faint", { image: shot(line) }),
    block("sliver", { height: 24, image: shot(blank) }),
    block("tall", { height: 2701, text: "A whole page of words", image: shot(photo) }),
    block("tall-and-blank", { height: 9000, text: "Words that did not render", image: shot(blank) }),
    block("no-file", { image: shot(null) }),
    block("no-reader"),
  ]);
  assert.deepEqual(found.map((s) => [s.id, s.issue]),
    [["blank", "blank"], ["header-not-rendered", "blank"], ["faint", "blank"], ["sliver", "sliver"], ["tall", "whole-page"], ["tall-and-blank", "blank"]]);
  assert.equal(reads, 8, "every block that has a screenshot to read, but the strip");
  assert.match(found[0].why, /^The screenshot is one flat colour: 0% of it differs \(rule: under 0\.1%\)\.$/);
  assert.match(found[1].why, /though the page has text there, so it did not render\.$/);
  assert.match(found[2].why, /^No text, and 0\.\d+% of the screenshot differs from its main colour \(rule: under 1%\)\.$/);
  assert.match(found[4].why, /^2,701px tall, 3\.0 screens \(rule: over 3\)\.$/);
  assert.match(found[3].why, /^24px tall with no text, image or video \(rule: under 60px\)\.$/);
});

test("the measurement: how a review answered the blocks a rule flags, and how many of the review's own finds the rule sees", () => {
  const answers = new Map([
    ["a", { action: "retake", issue: "not-loaded" }], ["b", { action: "hide", issue: "mostly-empty" }], ["c", { action: "hide", issue: "text-only" }],
    ["d", { action: "keep", issue: "none" }], ["e", { action: "keep", issue: "none" }], ["f", { action: "retake", issue: "cut-off" }], ["g", { action: "hide", issue: "tiny-fragment" }],
    ["h", { action: "keep", issue: "mostly-empty" }],
  ]);
  const flags = new Map([["a", "blank"], ["c", "blank"], ["d", "blank"], ["e", "whole-page"], ["g", "whole-page"], ["f", "whole-page"], ["zz", "sliver"]] as const);
  const [blank, tall, sliver] = scoreRules(answers, flags);
  assert.deepEqual(blank, { issue: "blank", flagged: 3, hide: 1, retake: 1, keep: 1, sameFault: 2, found: 1 }, "a kept block the review called mostly-empty is not a fault it found");
  assert.deepEqual(tall, { issue: "whole-page", flagged: 3, hide: 1, retake: 1, keep: 1, sameFault: 0, found: 0 });
  assert.deepEqual(sliver, { issue: "sliver", flagged: 0, hide: 0, retake: 0, keep: 0, sameFault: 1, found: 0 }, "a flag on a block with no answer is not scored");
  const report = scoreReport([blank, tall, sliver], { source: "the file answers.jsonl", answers: 8, hides: 3, retakes: 2, keeps: 3, unread: 0, missing: 1 });
  assert.match(report, /\| blank \| 3 \| 1 \| 1 \| 1 \| 33\.3% \|/);
  assert.match(report, /\| blank \| 2 \(blank, not-loaded, mostly-empty\) \| 1 \(50\.0%\) \|/);
  assert.match(report, /\| sliver \| 1 \(sliver, tiny-fragment\) \| 0 \(0\.0%\) \|/);
  assert.match(report, /1 answered blocks could not be found/);
  assert.match(scoreReport([blank], { source: "block_reviews", answers: 2, hides: 2, retakes: 0, keeps: 0, unread: 3, missing: 0 }), /no "keep" answers here[\s\S]*\| blank \| 3 \| 1 \| 1 \| 1 \| n\/a \|/);
  assert.equal(flaggedLine({ blank: 3, "whole-page": 0, sliver: 1 }), "3 blank, 1 sliver");
  assert.equal(flaggedLine({ blank: 0, "whole-page": 0, sliver: 0 }), "");
  assert.equal(outcomeLine(NOTHING_DONE()), "");
  assert.equal(outcomeLine({ flagged: { blank: 0, "whole-page": 4, sliver: 0 }, hidden: { blank: 2, "whole-page": 0, sliver: 1 }, retakes: 1 }),
    "hidden from the wall by the capture rules: 2 blank, 1 sliver (1 page retake opened), flagged for review by the capture rules: 4 whole-page");
});

test("the measurement is repeated at other thresholds, and reads a review run's own files", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "rule-flags-"));
  await writeFile(resolve(dir, "blocks.json"), JSON.stringify([
    { id: "s50", viewport: "desktop", h: 50, text: "", images: 0, videos: 0, host: "a.test", pageUrl: "https://a.test/", typeHint: "spacer" },
    { id: "t5", viewport: "mobile", h: 4100, text: "A long grid", images: 40, videos: 0 },
    { id: "not-a-block" },
  ]));
  await writeFile(resolve(dir, "blocks-after-round2.json"), JSON.stringify([{ id: "s50", viewport: "desktop", h: 50, text: "", images: 0, videos: 0 }, { id: "ok", viewport: "desktop", h: 500, text: "Fine", images: 1, videos: 0 }]));
  const blocks = (await blocksFromFiles(dir)).sort((x, y) => x.height - y.height);
  assert.deepEqual(blocks.map((b) => [b.id, b.height]), [["s50", 50], ["ok", 500], ["t5", 4100]], "every listing in the folder; a block listed twice is taken once");
  const facts = await factsOf(blocks);
  assert.deepEqual([...flagsAt(facts, RULE_LIMITS)], [["s50", "sliver"], ["t5", "whole-page"]]);
  const answers = new Map([["s50", { action: "hide", issue: "tiny-fragment" }], ["t5", { action: "keep", issue: "none" }], ["ok", { action: "keep", issue: "none" }]]);
  const sweep = sweepRules(answers, facts);
  const at = (setting: string) => sweep.find((r) => r.setting === setting)!;
  assert.equal(at("under 40px, no text, image or video").score.flagged, 0);
  assert.deepEqual([at("under 60px, no text, image or video").score.flagged, at("under 60px, no text, image or video").current], [1, true]);
  assert.deepEqual([at("over 5 screens").score.flagged, at("over 5 screens").score.keep, at("over 6 screens").score.flagged], [1, 1, 0]);
  assert.equal(sweep.filter((r) => r.current).length, 4, "where each limit stands is marked");
  assert.match(scoreReport(scoreRules(answers, flagsAt(facts, RULE_LIMITS)), { source: "a run", answers: 3, hides: 1, retakes: 0, keeps: 2, unread: 0, missing: 0, sweep }),
    /## At other thresholds[\s\S]*\| \*\*sliver: under 60px, no text, image or video\*\* \| 1 \| 1 \| 0 \| 0 \| 0\.0% \|/);
});

// ---------------------------------------------------------------- with a database

let local: LocalDb;
let client: postgres.Sql;
let db: ReturnType<typeof drizzle>;
let capture = "", page = "", site = "";
const ids: Record<string, string> = {};

const addBlock = async (to: string, name: string, index: number, over: { height?: number; text?: string; images?: number; hidden?: boolean } = {}) => {
  const [b] = await client`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, tag, top, height, width, text, text_length, buttons, images, videos, background, wall_hidden)
    VALUES (${to}, ${name}, ${index}, 'desktop', 'section', 'section', ${index * 1000}, ${over.height ?? 600}, 1440, ${over.text ?? ""}, ${(over.text ?? "").length}, 0, ${over.images ?? 0}, 0, '#ffffff', ${over.hidden ?? false})
    RETURNING id`;
  ids[name] = b.id;
  return b.id as string;
};
const reviewsOn = async (id: string) => client`SELECT id, status, action, issue, comment, reviewer_kind, reviewer_label, scope, capture_key, resolved_by, resolution_note, applied_blocks, parent_id
  FROM block_reviews WHERE block_id = ${id} ORDER BY created_at, action, id`;
const hiddenOf = async (id: string) => (await client`SELECT wall_hidden, wall_hidden_reason FROM blocks WHERE id = ${id}`)[0];
const NONE = { blank: 0, "whole-page": 0, sliver: 0 };

before(async () => {
  local = await startLocalDb();
  client = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  db = drizzle(client);
  [{ id: site }] = await client`INSERT INTO sites (host, origin) VALUES ('rules.test', 'https://rules.test') RETURNING id`;
  [{ id: page }] = await client`INSERT INTO pages (site_id, url, type, slug) VALUES (${site}, 'https://rules.test/', 'home', 'home') RETURNING id`;
  [{ id: capture }] = await client`INSERT INTO captures (page_id, captured_at) VALUES (${page}, now() - interval '2 days') RETURNING id`;
  await addBlock(capture, "blank", 0);
  await addBlock(capture, "tall", 1, { height: 4000, text: "A whole page of words" });
  await addBlock(capture, "sliver", 2, { height: 20 });
  await addBlock(capture, "fine", 3, { text: "An ordinary block with words in it" });
  await addBlock(capture, "kept", 4, { height: 5000, text: "Tall, and a person kept it" });
  await addBlock(capture, "hidden", 5, { height: 6000, text: "Tall, and already hidden", hidden: true });
  await client`INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, status, resolved_by, resolved_at, resolution_note)
    VALUES (${ids.kept}, '{}'::jsonb, 'person', 'ana@blimp.test', 'keep', 'applied', 'ana@blimp.test', now(), 'Kept on the wall.')`;
});
after(async () => { await client?.end({ timeout: 5 }); await local?.stop(); });

test("a new capture's suspects become flags in the review queue, and nothing is hidden", async () => {
  const blankShot = await flat(1440, 600).jpeg().toBuffer();
  const made = await db.transaction((tx) => flagCapture(tx, capture, async (_viewport, index) => (index === 0 ? blankShot : null)));
  assert.deepEqual(made, { flagged: { blank: 1, "whole-page": 1, sliver: 1 }, hidden: NONE, retakes: 0 });

  const [flag, ...more] = await reviewsOn(ids.tall);
  assert.equal(more.length, 0);
  assert.deepEqual([flag.status, flag.action, flag.issue, flag.reviewer_kind, flag.reviewer_label, flag.scope], ["open", "hide", "whole-page", "agent", RULES_REVIEWER, "block"]);
  assert.match(flag.comment, /^4,000px tall, 4\.4 screens \(rule: over 3\)\.$/);
  assert.deepEqual(flag.capture_key, { host: "rules.test", url: "https://rules.test/", viewport: "desktop", index: 1, top: 1000, height: 4000, type: "section" });
  assert.equal((await reviewsOn(ids.blank))[0].issue, "blank");
  assert.equal((await reviewsOn(ids.sliver))[0].issue, "sliver");
  assert.equal((await reviewsOn(ids.fine)).length, 0);
  assert.deepEqual((await reviewsOn(ids.kept)).map((r) => r.action), ["keep"], "a block a person kept is not asked about again");
  assert.equal((await reviewsOn(ids.hidden)).length, 0, "a hidden block needs no flag");

  const [{ hidden, retakes }] = await client`SELECT (SELECT count(*)::int FROM blocks WHERE wall_hidden) AS hidden, (SELECT count(*)::int FROM block_reviews WHERE action = 'retake') AS retakes`;
  assert.equal(hidden, 1, "flag-only: the rules hid nothing");
  assert.equal(retakes, 0, "and opened no page retake");
});

test("the rules flag a block once, however often they run", async () => {
  const again = await db.transaction((tx) => flagCapture(tx, capture, async () => null));
  assert.deepEqual(again, NOTHING_DONE());
  assert.deepEqual(await flagSuspects(db, [{ id: ids.tall, issue: "whole-page", why: "again" }, { id: ids.hidden, issue: "whole-page", why: "hidden" }]), NOTHING_DONE());
  // Asked to hide, they still leave alone a block that already has a flag waiting: a person has it.
  assert.deepEqual(await flagSuspects(db, [{ id: ids.blank, issue: "blank", why: "again" }], { hide: true }), NOTHING_DONE());
  assert.equal((await reviewsOn(ids.tall)).length, 1);
  assert.equal((await hiddenOf(ids.blank)).wall_hidden, false);
});

test("when the page is captured again the waiting rule flags go, and the rules look at the new capture", async () => {
  // A person decided one of them first: that decision is theirs and stays.
  await client`UPDATE block_reviews SET status = 'rejected', resolved_by = 'ana@blimp.test', resolved_at = now(), resolution_note = 'Kept on the wall.' WHERE block_id = ${ids.sliver}`;
  assert.equal(await client.begin((tx) => withdrawRuleFlags(tx, capture, "2026-12-01")), 2);
  const [tall] = await reviewsOn(ids.tall);
  assert.deepEqual([tall.status, tall.resolved_by], ["rejected", "import"]);
  assert.equal(tall.resolution_note, "Withdrawn: this page was captured again on 2026-12-01, and the rules looked at the new capture.");
  assert.equal((await reviewsOn(ids.sliver))[0].resolved_by, "ana@blimp.test");

  // The new capture: the tall block is cut properly now, the blank one is still blank, and the withdrawn flag came along with its block.
  const [{ id: next }] = await client`INSERT INTO captures (page_id, captured_at) VALUES (${page}, now() - interval '1 day') RETURNING id`;
  const blank2 = await addBlock(next, "blank2", 0);
  const tall2 = await addBlock(next, "tall2", 1, { height: 700, text: "A whole page of words" });
  await addBlock(next, "fine2", 3, { text: "An ordinary block with words in it" });
  await client`UPDATE block_reviews SET block_id = ${blank2} WHERE block_id = ${ids.blank}`;
  const blank = await flat(1440, 600).jpeg().toBuffer(), photo = await withPatch(0.2);
  const made = await db.transaction(async (tx) => flagCapture(tx, next, async (_viewport, index) => (index === 0 ? blank : photo)));
  assert.deepEqual(made.flagged, { blank: 1, "whole-page": 0, sliver: 0 });
  assert.deepEqual((await reviewsOn(blank2)).map((r) => r.status), ["rejected", "open"], "a withdrawn rule flag does not count as a review: the rule flags the new block");
  assert.equal((await reviewsOn(tall2)).length, 0);
  capture = next;
});

test("asked to, blank and sliver hide what they find: off the wall, on the record, with a retake for a blank page; whole-page only flags", async () => {
  const [{ id: next }] = await client`INSERT INTO captures (page_id, captured_at) VALUES (${page}, now()) RETURNING id`;
  await client.begin((tx) => withdrawRuleFlags(tx, capture, "2026-12-02"));
  await addBlock(next, "h-blank", 0, { text: "Shop New arrivals Sale Cart" });
  await addBlock(next, "h-blank-too", 1);
  await addBlock(next, "h-sliver", 2, { height: 30 });
  await addBlock(next, "h-tall", 3, { height: 4000, text: "A long grid of products" });
  await addBlock(next, "h-fine", 4, { text: "An ordinary block with words in it" });
  const blank = await flat(1440, 600).jpeg().toBuffer(), photo = await withPatch(0.2);
  const made = await db.transaction((tx) => flagCapture(tx, next, async (_viewport, index) => (index <= 1 ? blank : photo), { hide: true }));
  assert.deepEqual(made, { flagged: { blank: 0, "whole-page": 1, sliver: 0 }, hidden: { blank: 2, "whole-page": 0, sliver: 1 }, retakes: 1 });

  const state = await hiddenOf(ids["h-blank"]);
  assert.equal(state.wall_hidden, true);
  assert.match(state.wall_hidden_reason, /^review: blank: The screenshot is one flat colour: 0% of it differs/);
  const [hide, retake, ...rest] = await reviewsOn(ids["h-blank"]);
  assert.equal(rest.length, 0);
  assert.deepEqual([hide.action, hide.status, hide.issue, hide.reviewer_kind, hide.reviewer_label, hide.resolved_by], ["hide", "applied", "blank", "agent", RULES_REVIEWER, RULES_REVIEWER]);
  assert.deepEqual(hide.applied_blocks, [ids["h-blank"]], "bringing it back in the queue finds exactly this block");
  assert.match(hide.resolution_note, /^Hidden from the wall by the rule\. It is still on its page/);
  assert.deepEqual([retake.action, retake.status, retake.scope, retake.issue, retake.reviewer_label, retake.parent_id], ["retake", "open", "page", "blank", RULES_REVIEWER, hide.id]);
  assert.deepEqual((await reviewsOn(ids["h-blank-too"])).map((r) => r.action), ["hide"], "one retake for the page, not one per blank block");
  assert.equal((await hiddenOf(ids["h-sliver"])).wall_hidden, true);
  assert.deepEqual((await reviewsOn(ids["h-sliver"])).map((r) => [r.action, r.status]), [["hide", "applied"]], "a strip is not a page fault: no retake");
  assert.equal((await hiddenOf(ids["h-tall"])).wall_hidden, false, "whole-page never hides");
  assert.deepEqual((await reviewsOn(ids["h-tall"])).map((r) => [r.action, r.status]), [["hide", "open"]]);
  assert.equal((await hiddenOf(ids["h-fine"])).wall_hidden, false);
  const [{ gone }] = await client`SELECT count(*)::int AS gone FROM blocks WHERE capture_id = ${next}`;
  assert.equal(gone, 5, "hidden from the wall: no block is deleted or moved off its page");
  capture = next;
});

test("a rule does not hide a store's last blocks on the wall: it flags them, and says why", async () => {
  const [lone] = await client`INSERT INTO sites (host, origin) VALUES ('blocked.test', 'https://blocked.test') RETURNING id`;
  const [p] = await client`INSERT INTO pages (site_id, url, type, slug) VALUES (${lone.id}, 'https://blocked.test/', 'home', 'home') RETURNING id`;
  const [c] = await client`INSERT INTO captures (page_id, captured_at) VALUES (${p.id}, now()) RETURNING id`;
  const a = await addBlock(c.id, "wall-a", 0), b = await addBlock(c.id, "wall-b", 1);
  const blank = await flat(1440, 600).jpeg().toBuffer();
  const made = await db.transaction((tx) => flagCapture(tx, c.id, async () => blank, { hide: true }));
  assert.deepEqual(made, { flagged: { blank: 2, "whole-page": 0, sliver: 0 }, hidden: NONE, retakes: 0 }, "a bot wall: every block of the store is blank");
  assert.equal((await hiddenOf(a)).wall_hidden, false);
  assert.equal((await hiddenOf(b)).wall_hidden, false);
  assert.match((await reviewsOn(a))[0].comment, /Not hidden by the rule: it would leave the store with no blocks on the wall\.$/);
});

test("a rule's own hide is taken back when the page is captured again; one a person decided is theirs", async () => {
  // A person hid the tall block the rule had flagged: from then on it is a person's hide.
  await client`UPDATE block_reviews SET status = 'applied', resolved_by = 'ana@blimp.test', resolved_at = now(), applied_blocks = ARRAY[${ids["h-tall"]}::uuid] WHERE block_id = ${ids["h-tall"]}`;
  await client`UPDATE blocks SET wall_hidden = true WHERE id = ${ids["h-tall"]}`;
  assert.equal(await client.begin((tx) => withdrawRuleFlags(tx, capture, "2026-12-03")), 3, "the two blank hides and the sliver hide");
  for (const name of ["h-blank", "h-blank-too", "h-sliver"]) {
    assert.equal((await hiddenOf(ids[name])).wall_hidden, false, name);
    const [hide] = await reviewsOn(ids[name]);
    assert.deepEqual([hide.status, hide.resolved_by, hide.applied_blocks], ["rejected", "import", []], name);
    assert.match(hide.resolution_note, /^Withdrawn: this page was captured again on 2026-12-03/);
  }
  assert.equal((await hiddenOf(ids["h-tall"])).wall_hidden, true, "a person's hide stays, to be carried when the new capture is approved");
  assert.equal((await reviewsOn(ids["h-tall"]))[0].status, "applied");
});
