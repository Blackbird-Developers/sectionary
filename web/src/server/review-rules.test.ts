// npm test (web): what a hide may do and what a review must say (lib/review-rules.ts), with no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanReview, hiddenReason, hideChecks, ISSUES, placeAfterRecapture, sameBlock, sameContent, type HideFacts, type Placed } from "../lib/review-rules.ts";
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

// A page captured again (brief section 6): a hide or a hand-set type follows its block, or a person is asked.
const TEXT = "Free shipping on every order over fifty pounds, returns within thirty days";
const at = (id: string, top: number, height: number, more: Partial<Placed> = {}): Placed => ({ id, viewport: "desktop", top, height, typeHint: "banner", text: TEXT, ...more });

test("after a recapture a block is itself when it is about where and what it was", () => {
  const was = at("old", 2000, 400);
  assert.ok(sameBlock(was, at("new", 2000, 400)), "nothing moved");
  assert.ok(sameBlock(was, at("new", 2380, 440)), "a banner was added above and it grew a little");
  assert.ok(sameBlock(at("old", 2000, 400, { typeHint: "banner-part" }), at("new", 2000, 400)), "a slice of a section is that section");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { viewport: "mobile" })), "the other viewport");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { typeHint: "footer" })), "another section");
  assert.ok(!sameBlock(was, at("new", 2000, 700)), "nearly twice as tall");
  assert.ok(!sameBlock(was, at("new", 3200, 400)), "far down the page from where it was");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { text: "Meet the team behind the brand and read how we started in a garage" })), "other words in the same place");
  assert.ok(sameBlock(at("old", 9000, 300), at("new", 10200, 300)), "deep in a long page, more room to move");
  assert.ok(sameBlock(at("old", 100, 30, { text: "" }), at("new", 100, 50, { text: "" })), "a short strip may change by 24px");
});

test("a blank block that now has content is not the block that was hidden", () => {
  assert.ok(sameContent("", " "), "both empty");
  assert.ok(sameContent("Sale", "New in"), "a label is not enough text to tell two blocks apart");
  assert.ok(!sameContent("", TEXT), "empty then, loaded now");
  assert.ok(sameContent(TEXT, TEXT.toUpperCase() + " today"), "the same words");
  assert.ok(!sameBlock(at("old", 800, 600, { text: "" }), at("new", 800, 600)), "the capture worked this time: a person decides");
});

test("each old block gets at most one new one, the nearest first, and the rest a block to look at", () => {
  const was = [at("a", 1000, 400), at("b", 1500, 400), at("gone", 5000, 2000, { text: "" })];
  const now = [at("x", 1010, 400), at("y", 1490, 400), at("z", 5200, 600, { text: "Shop the look" }), at("m", 1000, 400, { viewport: "mobile" })];
  const placed = placeAfterRecapture(was, now);
  assert.equal(placed.get("a")?.same?.id, "x");
  assert.equal(placed.get("b")?.same?.id, "y", "the second of two alike keeps its own place");
  assert.equal(placed.get("gone")?.same, null, "a whole-page block cut properly this time matches nothing");
  assert.equal(placed.get("gone")?.near?.id, "z", "the block now covering its place is the one to look at");
  assert.deepEqual(placeAfterRecapture([at("a", 0, 100)], []).get("a"), { same: null, near: null }, "an empty capture");
  // Two old blocks cannot both become one new block.
  const two = placeAfterRecapture([at("a", 1000, 400), at("b", 1100, 400)], [at("x", 1090, 400)]);
  assert.deepEqual([two.get("a")?.same?.id, two.get("b")?.same?.id], [undefined, "x"]);
  assert.equal(two.get("a")?.near?.id, "x");
});
