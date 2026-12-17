// npm test (web): cached answers are built once, kept, and go out as plain JSON for the Next.js server to compress. No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedJson, setContentVersion } from "./response-cache.ts";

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

// Content changes (migration 0041, server/content-version.ts). In order: the count starts unread.
test("the first reading of the content count keeps what was built before it", async () => {
  let builds = 0;
  const make = async () => ({ body: { builds: (builds += 1) } });
  await cachedJson("test:warm", HEADERS, make);
  assert.equal(setContentVersion(7), false, "a first reading is not a change");
  const again = await cachedJson("test:warm", HEADERS, make);
  assert.equal(again.headers.get("x-cache"), "hit");
  assert.equal(builds, 1);
  assert.equal(setContentVersion(7), false, "the same count again is no change");
});

test("when the content count moves, a cached answer is built again before it goes out: an approval shows at once", async () => {
  let shown = "old capture";
  const make = async () => ({ body: { review: shown } });
  assert.deepEqual(await (await cachedJson("test:approve", HEADERS, make)).json(), { review: "old capture" });
  shown = "new capture";
  // Still the old answer until the count moves: nothing told this server.
  assert.equal((await cachedJson("test:approve", HEADERS, make)).headers.get("x-cache"), "hit");
  assert.equal(setContentVersion(8), true);
  const after = await cachedJson("test:approve", HEADERS, make);
  assert.equal(after.headers.get("x-cache"), "miss");
  assert.deepEqual(await after.json(), { review: "new capture" });
  const next = await cachedJson("test:approve", HEADERS, make);
  assert.equal(next.headers.get("x-cache"), "hit", "and kept again");
});

test("if that rebuild fails, the older answer goes out, marked stale, not an error", async () => {
  let fail = false;
  const make = async () => {
    if (fail) throw new Error("pool busy");
    return { body: { review: "old capture" } };
  };
  await cachedJson("test:fallback", HEADERS, make);
  fail = true;
  setContentVersion(9);
  const quiet = console.error;
  console.error = () => {};
  try {
    const response = await cachedJson("test:fallback", HEADERS, make);
    assert.equal(response.headers.get("x-cache"), "stale");
    assert.deepEqual(await response.json(), { review: "old capture" });
  } finally {
    console.error = quiet;
  }
  fail = false;
  const fixed = await cachedJson("test:fallback", HEADERS, make);
  assert.equal(fixed.headers.get("x-cache"), "miss", "the next request tries again");
});

test("a build started before the count moved is not handed to a request made after it", async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  let shown = "old capture";
  const slow = async () => {
    const seen = shown;
    await gate;
    return { body: { review: seen } };
  };
  const before = cachedJson("test:inflight", HEADERS, slow);
  shown = "new capture";
  setContentVersion(10);
  const after = cachedJson("test:inflight", HEADERS, slow);
  release();
  assert.deepEqual(await (await before).json(), { review: "old capture" });
  assert.deepEqual(await (await after).json(), { review: "new capture" });
  assert.equal((await cachedJson("test:inflight", HEADERS, slow)).headers.get("x-cache"), "hit");
});
