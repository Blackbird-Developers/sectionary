import assert from "node:assert/strict";
import { test } from "node:test";
import { sameAsLast, type LastFix } from "../lib/review-same.ts";

const last: LastFix = { pageUrl: "https://shop.test/collections/all", viewport: "desktop", type: "product-card", layout: "grid", also: ["badge"] };
const block = { pageUrl: last.pageUrl, viewport: "desktop", blockType: "collection-grid" as string | null, layout: null as string | null, alsoTypes: [] as string[] };

test("the last correction is offered on the next block of the same page and viewport", () => {
  assert.deepEqual(sameAsLast(last, block), { type: "product-card", layout: "grid", also: ["badge"] });
});

test("nothing is offered before a correction, on another page, or on the other viewport", () => {
  assert.equal(sameAsLast(null, block), null);
  assert.equal(sameAsLast(last, { ...block, pageUrl: "https://shop.test/" }), null);
  assert.equal(sameAsLast(last, { ...block, viewport: "mobile" }), null);
});

test("a block that is already the same is not offered it", () => {
  assert.equal(sameAsLast(last, { ...block, blockType: "product-card", layout: "grid", alsoTypes: ["badge"] }), null);
  assert.deepEqual(sameAsLast(last, { ...block, blockType: "product-card", layout: "list", alsoTypes: ["badge"] }), { type: "product-card", layout: "grid", also: ["badge"] });
});

test("layout and also types are carried only where the block has those fields", () => {
  assert.deepEqual(sameAsLast(last, { pageUrl: last.pageUrl, viewport: "desktop", blockType: null }), { type: "product-card" });
  assert.equal(sameAsLast(last, { pageUrl: last.pageUrl, viewport: "desktop", blockType: "product-card" }), null);
});

test("the main type is never also an also type", () => {
  assert.deepEqual(sameAsLast({ ...last, also: ["product-card", "badge"] }, block)?.also, ["badge"]);
});
