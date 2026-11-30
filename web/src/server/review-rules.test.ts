// npm test (web): what a hide may do and what a review must say (lib/review-rules.ts), with no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanReview, hiddenReason, hideChecks, ISSUES, type HideFacts } from "../lib/review-rules.ts";
import { BLOCK_TYPES, STYLE_TAGS } from "./mcp/taxonomy.ts";

const LISTS = { types: BLOCK_TYPES as readonly string[], tags: STYLE_TAGS as readonly string[] };

const facts = (over: Partial<HideFacts> = {}): HideFacts => ({ host: "store.test", issue: "low-value", blockHeight: 400, pageHeight: 6000, storeKeepsOthers: true, ...over });

test("an ordinary hide raises nothing", () => {
  assert.deepEqual(hideChecks(facts()), []);
});

test("a blank, whole-page or cut-mid-section block is a page problem: hidden for now, and a page retake is opened", () => {
  for (const issue of ["blank", "whole-page", "cut-mid-section"]) {
    const [check, ...rest] = hideChecks(facts({ issue }));
    assert.equal(check.code, "page-fault");
    assert.equal(check.opensRetake, true);
    assert.equal(check.confirm, false, "the reviewer is not asked: the retake is opened for them");
    assert.equal(rest.length, 0);
  }
  for (const issue of ["sliver", "overlay", "low-value", "wrong-type", "duplicate", "other"]) assert.deepEqual(hideChecks(facts({ issue })), []);
});

test("a block over half its page is a page problem too, whatever it was flagged as", () => {
  assert.equal(hideChecks(facts({ blockHeight: 3001 }))[0]?.code, "covers-page");
  assert.equal(hideChecks(facts({ blockHeight: 3001 }))[0]?.opensRetake, true);
  assert.deepEqual(hideChecks(facts({ blockHeight: 3000 })), [], "exactly half is not over half");
  assert.deepEqual(hideChecks(facts({ blockHeight: 9000, pageHeight: null })), [], "no page height recorded: nothing to compare");
  assert.deepEqual(hideChecks(facts({ issue: "blank", blockHeight: 5000 })).map((c) => c.code), ["page-fault"], "one retake, not two");
});

test("hiding a store's last block on the wall needs the reviewer's confirmation", () => {
  const [check] = hideChecks(facts({ storeKeepsOthers: false }));
  assert.equal(check.code, "empties-store");
  assert.equal(check.confirm, true);
  assert.match(check.message, /store\.test/);
  assert.deepEqual(hideChecks(facts({ issue: "blank", storeKeepsOthers: false })).map((c) => c.code), ["page-fault", "empties-store"]);
});

test("a review says what is wrong: an issue from the list, and a comment with Other", () => {
  assert.deepEqual(cleanReview({ action: "hide", issue: "sliver", comment: "  a  strip\n " }), { action: "hide", issue: "sliver", comment: "a strip", scope: "block", type: null, tags: null });
  assert.ok("error" in cleanReview({ action: "hide" }), "a hide with no issue");
  assert.ok("error" in cleanReview({ action: "retake" }), "a retake with no issue");
  assert.ok("error" in cleanReview({ action: "hide", issue: "ugly" }), "an issue not on the list");
  assert.ok("error" in cleanReview({ action: "hide", issue: "other" }), "Other with no comment");
  assert.ok(!("error" in cleanReview({ action: "hide", issue: "other", comment: "wrong brand" })));
  assert.deepEqual(cleanReview({ action: "keep" }), { action: "keep", issue: null, comment: null, scope: "block", type: null, tags: null });
});

test("there is no way to ask for a block to be removed from its page", () => {
  for (const action of ["delete", "remove", "takedown", "", undefined, 3]) assert.ok("error" in cleanReview({ action, issue: "blank" }), String(action));
  assert.ok("error" in cleanReview({ action: "retake", issue: "blank", scope: "section" }), "only a hide covers a section");
  assert.equal((cleanReview({ action: "hide", issue: "overlay", scope: "section" }) as { scope: string }).scope, "section");
});

test("the issue list is the nine in the brief, in the order the number keys pick them", () => {
  assert.deepEqual(ISSUES.map((i) => i.key), ["blank", "whole-page", "cut-mid-section", "sliver", "overlay", "low-value", "wrong-type", "duplicate", "other"]);
});

test("a hidden block's reason reads back as hide-blocks --status expects", () => {
  assert.equal(hiddenReason("low-value", "bare\nline", 2), "review: low-value (2/5): bare line");
  assert.equal(hiddenReason("blank"), "review: blank");
  assert.equal(hiddenReason(null), "review: hide");
  assert.equal(hiddenReason("other", "x".repeat(500)).length, 300);
});

test("a type correction picks from the tagger's own lists, and nothing else", () => {
  assert.deepEqual(cleanReview({ action: "retag", type: "hero" }, LISTS), { action: "retag", issue: "wrong-type", comment: null, scope: "block", type: "hero", tags: null });
  assert.deepEqual((cleanReview({ action: "retag", type: "footer", tags: ["dark", "minimal", "dark"], issue: "other", comment: "was a banner" }, LISTS) as { tags: string[]; issue: string }),
    { action: "retag", issue: "other", comment: "was a banner", scope: "block", type: "footer", tags: ["dark", "minimal"] });
  assert.ok("error" in cleanReview({ action: "retag" }, LISTS), "no type");
  assert.ok("error" in cleanReview({ action: "retag", type: "my-own-type" }, LISTS), "a type outside the taxonomy");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", tags: ["shiny"] }, LISTS), "a style tag outside the taxonomy");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", tags: "dark" }, LISTS), "tags not a list");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", scope: "section" }, LISTS), "one block at a time");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero" }), "without the lists there is nothing to check against, so nothing is accepted");
});
