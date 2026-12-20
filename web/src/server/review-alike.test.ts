// npm test (web): which blocks of a page may share one Keep (lib/review-alike.ts). No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALIKE_MAX, alikeRun, type AlikeBlock } from "../lib/review-alike.ts";

const b = (id: string, section = "product-card", height = 300, free = true): AlikeBlock => ({ id, section, height, free });

test("the run of the same section around the block, without the block itself", () => {
  const page = [b("hero", "hero"), b("a"), b("b"), b("c"), b("footer", "footer")];
  assert.deepEqual(alikeRun(page, "b"), ["a", "c"]);
  assert.deepEqual(alikeRun(page, "a"), ["b", "c"], "from its first block");
  assert.deepEqual(alikeRun(page, "hero"), [], "a block with no neighbour of its type has none");
});

test("a block of another type ends the run, even with more of the same after it", () => {
  const page = [b("a"), b("b"), b("banner", "promo-banner"), b("c"), b("d")];
  assert.deepEqual(alikeRun(page, "a"), ["b"]);
  assert.deepEqual(alikeRun(page, "d"), ["c"]);
});

test("a block much taller or shorter is left out and does not end the run", () => {
  const page = [b("a"), b("tall", "product-card", 900), b("b", "product-card", 360), b("short", "product-card", 200), b("c", "product-card", 226)];
  assert.deepEqual(alikeRun(page, "a"), ["b", "c"], "within a quarter of its height either way");
});

test("a block that is not free is left out and does not end the run", () => {
  const page = [b("a"), b("flagged", "product-card", 300, false), b("b")];
  assert.deepEqual(alikeRun(page, "a"), ["b"]);
  assert.deepEqual(alikeRun(page, "flagged"), ["a", "b"], "whether the reviewed block is free is not this rule's to say");
});

test("an unknown block, or one with no height, has none; a long run stops at the limit", () => {
  assert.deepEqual(alikeRun([b("a"), b("b")], "z"), []);
  assert.deepEqual(alikeRun([b("a", "product-card", 0), b("b", "product-card", 0)], "a"), []);
  const long = Array.from({ length: ALIKE_MAX + 50 }, (_, i) => b(`n${i}`));
  assert.equal(alikeRun(long, "n0").length, ALIKE_MAX);
});
