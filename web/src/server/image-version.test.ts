// npm test (web): image addresses carry their capture (versioned in server/blocks.ts), no database.
// Captures from before per-capture folders share one file per block, cached for a day: zwift.com's
// approved retake (8 Dec 2026) kept showing the old hero until the address changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { versioned } from "../lib/image-version.ts";

const CAPTURE = "3f2a9c1e-7b4d-4e2a-9c1e-7b4d4e2a9c1e";

test("an address gets ?v= and the first eight characters of its capture", () => {
  assert.equal(versioned("https://cdn.test/zwift.com/home/blocks/d-02-hero.webp", CAPTURE), "https://cdn.test/zwift.com/home/blocks/d-02-hero.webp?v=3f2a9c1e");
  assert.equal(versioned("https://cdn.test/a.webp?w=600", CAPTURE), "https://cdn.test/a.webp?w=600&v=3f2a9c1e");
});

test("nothing to mark is left as it is", () => {
  assert.equal(versioned("", CAPTURE), "");
  assert.equal(versioned(null, CAPTURE), null);
  assert.equal(versioned("https://cdn.test/a.webp", null), "https://cdn.test/a.webp");
  assert.equal(versioned("data:image/png;base64,xx", CAPTURE), "data:image/png;base64,xx");
});
