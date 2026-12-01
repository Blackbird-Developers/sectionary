// npm test: which blocks npm run hide-blocks hides, from a review's answers (no database).
import { test } from "node:test";
import assert from "node:assert/strict";
import { flowLine, idsIn, nullableArray, opensRetake, parseAnswers, planHides, planReviews, reasonOf, textArray, uuidArray, waitedLine } from "./hide-blocks.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

test("answers: one JSON object a line; lines without a block id and an action are counted, not thrown", () => {
  const text = [
    JSON.stringify({ id: A, action: "hide", issue: "just-image", score: 2, reason: "lone photo" }),
    "",
    "not json",
    JSON.stringify({ id: "not-a-uuid", action: "hide" }),
    JSON.stringify({ id: B, score: 3 }),
    JSON.stringify({ id: C, action: "keep", score: 4 }),
  ].join("\n");
  const { answers, invalid } = parseAnswers(text);
  assert.deepEqual(answers.map((a) => a.id), [A, C]);
  assert.equal(invalid, 3);
});

test("only hide answers are hidden, the last answer for a block wins, and --except ids are left alone", () => {
  const answers = [
    { id: A, action: "hide", issue: "text-only", score: 2, reason: "bare line" },
    { id: B, action: "hide", issue: "logo-strip", score: 1, reason: "logo only" },
    { id: C, action: "hide", issue: "just-image", score: 2, reason: "photo" },
    { id: C, action: "keep", score: 3 },
    { id: A.toUpperCase(), action: "hide", issue: "tiny-fragment", score: 1, reason: "sliver" },
  ];
  const plan = planHides(answers, new Set([B]));
  assert.deepEqual(plan.hide.map((h) => h.id), [A]);
  assert.equal(plan.hide[0].reason, "review: tiny-fragment (1/5): sliver");
  assert.equal(plan.excepted, 1);
  assert.equal(plan.notHide, 1);
});

test("ids are read out of any text, such as the review sheet's copied ticks", () => {
  const ticks = `Blocks I think are wrong:\n${A} (hide, store.com)\n${B.toUpperCase()} (retake, other.com)\n${A} again`;
  assert.deepEqual([...idsIn(ticks)], [A, B]);
});

test("a reason is short, on one line and says it came from a review", () => {
  const r = reasonOf({ id: A, action: "hide", issue: "text-only", score: 2, reason: `two\nlines ${"x".repeat(400)}` });
  assert.ok(r.startsWith("review: text-only (2/5): two lines "));
  assert.equal(r.length, 300);
  assert.equal(reasonOf({ id: A, action: "hide" }), "review: hide");
});

test("array literals: uuids as they are, text quoted with quotes and backslashes escaped", () => {
  assert.equal(uuidArray([A, B]), `{${A},${B}}`);
  assert.equal(textArray(['say "hi"', "a\\b", "x,y"]), '{"say \\"hi\\"","a\\\\b","x,y"}');
});

test("every answer becomes a review row: a hide applied (or left alone by --except), a keep applied, a retake waiting", () => {
  const rows = planReviews([
    { id: A, action: "hide", issue: "text-only", score: 2, reason: "bare\nline" },
    { id: B, action: "hide", issue: "logo-strip", score: 9 },
    { id: C, action: "retake", issue: "blank" },
    { id: "44444444-4444-4444-8444-444444444444", action: "keep", score: 4 },
    { id: "55555555-5555-4555-8555-555555555555", action: "skip" },
  ], new Set([B]));
  assert.deepEqual(rows.map((r) => [r.action, r.status, r.note]), [
    ["hide", "applied", "Hidden from the wall."],
    ["hide", "rejected", "Left on the wall (--except)."],
    ["retake", "open", null],
    ["keep", "applied", "Kept on the wall."],
  ]);
  assert.equal(rows[0].reason, "bare line");
  assert.equal(rows[1].score, null, "a score outside 1 to 5 is dropped, not stored");
});

test("the app's rule decides which hides ask for a page retake", () => {
  assert.deepEqual(["blank", "whole-page", "cut-mid-section", "sliver", "low-value", "just-image", null].map(opensRetake), [true, true, true, false, false, false, false]);
});

test("array literals with NULLs: values quoted, NULL bare, numbers as they are", () => {
  assert.equal(nullableArray(["a", null, 'b "c"']), '{"a",NULL,"b \\"c\\""}');
  assert.equal(nullableArray([2, null, 5]), "{2,NULL,5}");
});

test("before hiding, the script says how many of the blocks are part of a store's flow", () => {
  assert.equal(flowLine([{ type: "product", n: 5 }, { type: "home", n: 12 }, { type: "about", n: 3 }]),
    "17 of them are on flow pages (home 12, product 5): they stay on those pages and in their stores' flows. A hide only takes a block off the wall.");
  assert.match(flowLine([{ type: "cart", n: 1 }]), /^1 of them is on flow pages \(cart 1\)/);
  assert.equal(flowLine([{ type: "about", n: 3 }]), "", "no flow page: nothing to say");
  assert.equal(flowLine([]), "");
});

test("--status says how long the oldest waiting review has waited", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(waitedLine("2026-11-22T09:00:00Z", 4, now), " (oldest 9 days, 4 over a week)");
  assert.equal(waitedLine(new Date("2026-11-30T09:00:00Z"), 0, now), " (oldest 1 day)");
  assert.equal(waitedLine("2026-12-01T09:00:00Z", 0, now), " (oldest under a day)");
  assert.equal(waitedLine(null, 0, now), "", "an empty pile has no age");
});
