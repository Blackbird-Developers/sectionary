import assert from "node:assert/strict";
import { test } from "node:test";
import { groupTypes, TYPE_GROUPS, UNGROUPED } from "../lib/type-groups.ts";
import { PAGE_TYPE_LABEL } from "../lib/page-names.ts";
import { BLOCK_TYPES } from "./mcp/taxonomy.ts";

test("every block type is in exactly one group of the picker, and the groups name no type that is gone", () => {
  const grouped = TYPE_GROUPS.flatMap((g) => g.types);
  assert.deepEqual([...grouped].sort(), [...BLOCK_TYPES].sort());
  assert.equal(new Set(grouped).size, grouped.length);
});

test("a page type belongs to one group at most, and each is a page type the app knows", () => {
  const pages = TYPE_GROUPS.flatMap((g) => g.pages);
  assert.equal(new Set(pages).size, pages.length);
  for (const p of pages) assert.ok(p in PAGE_TYPE_LABEL, p);
});

test("the group of the block's page goes first, and every type is still offered once", () => {
  const product = groupTypes(BLOCK_TYPES, "product");
  assert.equal(product[0].name, "Product page");
  assert.equal(product[0].here, true);
  assert.deepEqual(product.flatMap((g) => g.keys).sort(), [...BLOCK_TYPES].sort());
  assert.equal(groupTypes(BLOCK_TYPES)[0].name, "On every page");
  assert.equal(groupTypes(BLOCK_TYPES, "no-such-page")[0].here, false);
});

test("a type no group names is still offered, last", () => {
  const groups = groupTypes([...BLOCK_TYPES, "brand-new-type"]);
  assert.deepEqual(groups.at(-1), { name: UNGROUPED, here: false, keys: ["brand-new-type"] });
});
