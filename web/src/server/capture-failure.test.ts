// node --test: why a capture has nothing at one width, in the words the review panel shows (lib/capture-failure.ts).
// The crawler's side (src/page-left.test.ts) and the retake run's (platform/src/retake-jobs.test.ts) use the same words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { byWidth, failureInWords, isPageLeft, pageLeftError, widthMissing } from "../lib/capture-failure.ts";

test("the panel says why a width is empty: a page that moved by itself, in Blimp's words or an older crawler's", () => {
  // www.nike.com/ie/retail, 21 Dec 2026: the web version as the crawler of that day left it.
  assert.equal(
    widthMissing("desktop", "page.evaluate: Execution context was destroyed, most likely because of a navigation"),
    "The web version did not capture: the page reloaded or moved while Blimp was reading it. A retake opens it again.",
  );
  assert.equal(
    widthMissing("desktop", `${pageLeftError("https://www.nike.com/ie/retail", "https://www.nike.com/ie/retail")}, on both tries`),
    "The web version did not capture: the page reloaded itself while Blimp was reading it, on both tries. A retake opens it again.",
  );
  assert.equal(widthMissing("mobile", "page-left: went to https://shop.test/elsewhere"), "The mobile version did not capture: the page moved to https://shop.test/elsewhere while Blimp was reading it. A retake opens it again.");
});

test("any other reason keeps the crawler's words, after what the store did; no error, nothing to say", () => {
  assert.equal(widthMissing("desktop", "http-403"), "The web version did not capture: the store refused the crawler (http-403).");
  assert.equal(widthMissing("mobile", "screenshot-failed"), "The mobile version did not capture: screenshot-failed.");
  assert.equal(widthMissing("desktop", ""), null);
  assert.equal(widthMissing("desktop", undefined), null);
  assert.equal(isPageLeft("page-timeout"), false);
  assert.equal(failureInWords("no block could be captured"), "no block could be captured");
});

test("a page's reason by width, each part whole even when it holds a semicolon of its own", () => {
  assert.deepEqual(byWidth("desktop: page-left: reloaded itself; mobile: wall:human-check: \"a; b\""), [
    { viewport: "desktop", error: "page-left: reloaded itself" },
    { viewport: "mobile", error: 'wall:human-check: "a; b"' },
  ]);
  assert.deepEqual(byWidth("no block could be captured"), []);
});
