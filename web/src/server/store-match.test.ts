import { test } from "node:test";
import assert from "node:assert/strict";
import { rankStores, storeMatchRank } from "../lib/store-match.ts";

// Most blocks first, as the facets arrive.
const stores = [
  { value: "blackbirdballard.com", count: 11 },
  { value: "store.duolingo.com", count: 9 },
  { value: "blackbird.marketing", count: 7 },
  { value: "www.nike.com", count: 5 },
  { value: "duolingo-shop.com", count: 3 },
];
const hosts = (typed: string) => rankStores(stores, typed, (s) => s.value).map((s) => s.value);

test("the store whose name was typed comes before a bigger store that only starts with it", () => {
  assert.deepEqual(hosts("blackbird"), ["blackbird.marketing", "blackbirdballard.com"]);
  assert.deepEqual(hosts("Blackbird.Marketing"), ["blackbird.marketing"]);
  assert.deepEqual(hosts("https://blackbird.marketing/about"), ["blackbird.marketing"]);
});

test("a name part counts, the ending does not, and www. is ignored", () => {
  assert.deepEqual(hosts("duolingo"), ["store.duolingo.com", "duolingo-shop.com"]);
  assert.deepEqual(hosts("nike"), ["www.nike.com"]);
  assert.deepEqual(hosts("nike.com"), ["www.nike.com"]);
  assert.equal(storeMatchRank("blackbird.marketing", "marketing"), 4);
});

test("prefixes beat matches inside the name; ties keep the most blocks first", () => {
  assert.deepEqual(hosts("blackbirdb"), ["blackbirdballard.com"]);
  assert.deepEqual(hosts("duo"), ["duolingo-shop.com", "store.duolingo.com"]);
  assert.deepEqual(hosts("o"), ["blackbirdballard.com", "store.duolingo.com", "www.nike.com", "duolingo-shop.com"]);
});

test("nothing typed keeps the list as given; no match is left out", () => {
  assert.deepEqual(hosts("  "), stores.map((s) => s.value));
  assert.deepEqual(hosts("zzz"), []);
});
