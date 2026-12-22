import assert from "node:assert/strict";
import { test } from "node:test";
import { labelFor, TYPE_ALSO_CALLED } from "../lib/blocks.ts";
import { BLOCK_TYPES } from "./mcp/taxonomy.ts";

test("types named after one industry read as the job the section does", () => {
  assert.equal(labelFor("ingredients-nutrition"), "Specs and composition");
  assert.equal(labelFor("size-guide"), "Size and fit guide");
  assert.equal(labelFor("product-tabs"), "Product details");
  assert.equal(labelFor("size-guide-part"), "Size and fit guide");
});

test("every other type keeps the label made from its key", () => {
  assert.equal(labelFor("featured-collection"), "Featured collection");
  assert.equal(labelFor("unknown"), "Section");
});

test("a renamed type is still found by its old name, and only real types have other names", () => {
  for (const key of Object.keys(TYPE_ALSO_CALLED)) assert.ok((BLOCK_TYPES as string[]).includes(key), key);
  assert.ok(TYPE_ALSO_CALLED["ingredients-nutrition"].includes("ingredients"));
  assert.ok(TYPE_ALSO_CALLED["ingredients-nutrition"].includes("tech specs"));
  assert.ok(TYPE_ALSO_CALLED["size-guide"].includes("size guide"));
  assert.ok(TYPE_ALSO_CALLED["product-tabs"].includes("product tabs"));
});
