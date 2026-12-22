import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WALL_KEYS } from "../lib/wall-keys.ts";

// Read as text: lib/filters.ts imports by alias, which a plain test cannot follow.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every filter the wall reads from its address sends an old home link to /blocks", () => {
  const filters = read("../lib/filters.ts");
  const keys = [...filters.matchAll(/^\s*\{?\s*key: "([a-z]+)"/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 10, `read ${keys.length} filter keys`);
  for (const key of keys) assert.ok((WALL_KEYS as readonly string[]).includes(key), `filter "${key}" is missing from lib/wall-keys.ts`);
  assert.match(filters, /SEARCH_KEY = "q"/);
  const wall = read("../components/wall.tsx");
  assert.match(wall, /BLOCK_KEY = "open"/);
  assert.match(wall, /INFO_KEY = "info"/);
});

test("tracking tags are not the wall's", () => {
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "gclid", "fbclid", "ref"]) assert.ok(!(WALL_KEYS as readonly string[]).includes(key), key);
});
