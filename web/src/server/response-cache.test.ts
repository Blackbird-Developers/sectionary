// npm test (web): cached answers are built once, kept, and go out as plain JSON for the Next.js server to compress. No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedJson } from "./response-cache.ts";

const HEADERS = { "Cache-Control": "public, max-age=120" };
/** A body the size of a real answer: repetitive JSON, as a page of sites is. */
const big = { items: Array.from({ length: 400 }, (_, n) => ({ host: `store-${n}.example`, pages: ["home", "collection", "product", "cart"] })) };

test("an answer goes out as plain JSON: compressing it is the Next.js server's job", async () => {
  const response = await cachedJson("test:plain", HEADERS, async () => ({ body: big }));
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), HEADERS["Cache-Control"]);
  assert.equal(response.headers.get("x-cache"), "miss");
  // Next.js drops a route handler's own Content-Encoding (16.4.5 on) and gzips its answer (16.4.6 on):
  // a body compressed here would reach the browser compressed twice.
  assert.equal(response.headers.get("content-encoding"), null);
  assert.deepEqual(await response.json(), big);
});

test("asked again, the answer comes from the cache: built once, the same JSON", async () => {
  let builds = 0;
  const make = async () => ({ body: (builds += 1) && big });
  const first = await cachedJson("test:again", HEADERS, make);
  const again = await cachedJson("test:again", HEADERS, make);
  assert.equal(again.headers.get("x-cache"), "hit");
  assert.equal(builds, 1);
  assert.equal(await again.text(), await first.text());
});

test("the status and headers an answer was built with are kept with it", async () => {
  const make = async () => ({ body: { error: "Site not found" }, status: 404, headers: { "x-reason": "unknown host" } });
  for (const state of ["miss", "hit"]) {
    const response = await cachedJson("test:status", HEADERS, make);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("x-cache"), state);
    assert.equal(response.headers.get("x-reason"), "unknown host");
    assert.deepEqual(await response.json(), { error: "Site not found" });
  }
});
