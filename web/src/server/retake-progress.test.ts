// npm test (web): how far a page's retake has got and how long it has left, in words (lib/retake-progress.ts),
// no database. The jobs themselves are tested in platform/src/retake-jobs.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aboutNewPages, captureSeconds, ESTIMATE, etaOf, fractionDone, isActive, newPagesOf, pageKey, progressLine, secondsLeft, shortPage, siteRetakes, timeLeft, waitingLine, wholeSeconds,
  type RetakeJob,
} from "../lib/retake-progress.ts";

const T0 = Date.parse("2026-12-07T20:00:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const job = (change: Partial<RetakeJob> = {}): RetakeJob => ({
  id: "j1", host: "sisterlylab.com", url: "https://sisterlylab.com/products/multi", state: "queued", attempt: null, recipe: null, note: null,
  captureId: null, requestedAt: at(0), startedAt: null, etaAt: null, finishedAt: null, updatedAt: at(0), ...change,
});

test("a retake's length: the estimate until enough have been done, then the typical one, kept between 1 and 30 minutes", () => {
  assert.equal(captureSeconds([1]), ESTIMATE.pageSeconds + ESTIMATE.finishSeconds + ESTIMATE.importSeconds);
  assert.equal(captureSeconds([2, 5, 1]), ESTIMATE.pageSeconds * 5 + ESTIMATE.finishSeconds + ESTIMATE.importSeconds, "the store with the most pages decides");
  assert.equal(captureSeconds([]), ESTIMATE.pageSeconds + ESTIMATE.finishSeconds + ESTIMATE.importSeconds);
  assert.equal(wholeSeconds(null), ESTIMATE.startSeconds + ESTIMATE.pageSeconds + ESTIMATE.finishSeconds + ESTIMATE.importSeconds);
  assert.equal(wholeSeconds(10), wholeSeconds(null), "too short to be a real retake");
  assert.equal(wholeSeconds(45), 60);
  assert.equal(wholeSeconds(200), 200);
  assert.equal(wholeSeconds(9999), 1800);
});

test("the time left: the run's own estimate first, else the request plus a typical retake", () => {
  assert.equal(etaOf(job(), 200), T0 + 200_000);
  assert.equal(etaOf(job({ etaAt: at(90) }), 200), T0 + 90_000);
  assert.equal(secondsLeft(job(), 200, T0 + 50_000), 150);
  assert.equal(secondsLeft(job(), 200, T0 + 500_000), 0, "never below 0");
  assert.equal(timeLeft(0), "almost done");
  assert.equal(timeLeft(45), "under a minute left");
  assert.equal(timeLeft(150), "about 3 min left");
});

test("the bar: under 95% until the retake has really ended", () => {
  assert.equal(fractionDone(job(), 200, T0 + 100_000), 0.5);
  assert.equal(fractionDone(job(), 200, T0), 0.03, "a sliver at once, so it reads as started");
  assert.equal(fractionDone(job(), 200, T0 + 900_000), 0.95, "late, it waits short of the end");
  assert.equal(fractionDone(job({ state: "done" }), 200, T0), 1);
  assert.equal(fractionDone(job({ state: "failed" }), 200, T0), 1);
});

test("the line a page shows, at each step", () => {
  assert.equal(progressLine(job(), null, T0), "Starting the retake… about 7 min left");
  assert.equal(progressLine(job({ state: "capturing", etaAt: at(100) }), null, T0 + 70_000), "Capturing the page… under a minute left");
  assert.equal(progressLine(job({ state: "importing", etaAt: at(100) }), null, T0 + 120_000), "Sending it to Incoming… almost done");
  assert.equal(progressLine(job({ state: "done" }), null, T0), "Retake done: the new capture waits in Incoming.");
  assert.equal(progressLine(job({ state: "failed", note: "The page did not load." }), null, T0), "Retake failed: The page did not load.");
  assert.equal(progressLine(job({ state: "failed" }), null, T0), "Retake failed.");
  assert.equal(isActive("uploading"), true);
  assert.equal(isActive("done"), false);
});

test("a retake that found new pages says how many wait in Incoming, on its page and on its site", () => {
  const found = (note: string | null, change: Partial<RetakeJob> = {}) => job({ state: "done", note, ...change });
  const seven = "Also captured 7 of 7 new pages; they wait in Incoming.";
  assert.equal(newPagesOf(found(seven)), 7);
  assert.equal(newPagesOf(found("Also captured 1 of 1 new page; it waits in Incoming.")), 1);
  assert.equal(newPagesOf(found("Also captured 3 of 10 new pages; they wait in Incoming.")), 3, "what was captured, not what was found");
  for (const none of [null, "Also captured 0 of 4 new pages; they wait in Incoming."]) {
    assert.equal(newPagesOf(found(none)), 0, String(none));
    assert.equal(progressLine(found(none), null, T0), "Retake done: the new capture waits in Incoming.", String(none));
  }
  // A page captured at one width only says so after the line (lib/capture-failure.ts inPartNote), and adds no new page.
  assert.equal(newPagesOf(found("Captured in part.")), 0);
  assert.equal(progressLine(found("Captured in part."), null, T0), "Retake done: the new capture waits in Incoming. Captured in part.");
  // Few or none: the line says why (Ben, 15 Dec 2026: "I only see these two pages").
  const why = "Found no new page. Looked at 81 pages: 12 the site has already, 32 legal, help and other pages left out.";
  assert.equal(newPagesOf(found(why)), 0);
  assert.equal(progressLine(found(why), null, T0), `Retake done: the new capture waits in Incoming. ${why}`);
  const refused = "Found 6 new pages but captured none: the store refused the crawler (desktop: http-403).";
  assert.equal(progressLine(found(refused), null, T0), `Retake done: the new capture waits in Incoming. ${refused}`);
  const most = "Also captured 6 of 7 new pages; they wait in Incoming. 1 could not be captured: the page took too long (page-timeout).";
  assert.equal(newPagesOf(found(most)), 6);
  assert.equal(aboutNewPages(found(most)), "1 could not be captured: the page took too long (page-timeout).");
  assert.equal(aboutNewPages(found(seven)), null, "all of them captured: nothing to add");
  assert.equal(aboutNewPages(job({ state: "capturing", note: why })), null);
  assert.equal(newPagesOf(job({ state: "capturing", note: seven })), 0, "only once it is done");

  assert.equal(progressLine(found(seven), null, T0), "Retake done: the new capture and 7 new pages wait in Incoming.");
  assert.equal(progressLine(found("Also captured 1 of 2 new pages; it waits in Incoming."), null, T0), "Retake done: the new capture and 1 new page wait in Incoming.");
  assert.equal(waitingLine(1, 0), "the new capture waits in Incoming.");
  assert.equal(waitingLine(3, 0), "3 new captures wait in Incoming.");

  const site = (jobs: RetakeJob[]) => siteRetakes(jobs, "sisterlylab.com", null, T0)!.line;
  const product = (change: Partial<RetakeJob>) => job({ id: "j2", url: "https://sisterlylab.com/products/b", ...change });
  assert.equal(site([found(seven)]), "Retake done: the new capture and 7 new pages wait in Incoming.");
  assert.equal(site([found(seven), product({ state: "done" })]), "Retake done: 2 new captures and 7 new pages wait in Incoming.");
  assert.equal(site([found(seven), product({ state: "failed" })]), "1 of 2 pages retaken, 1 failed. 7 new pages wait in Incoming.");
});

test("a page is matched by host and URL, and named short in a toast", () => {
  assert.equal(pageKey("SisterlyLab.com", "https://sisterlylab.com/"), pageKey("sisterlylab.com", "https://sisterlylab.com/"));
  assert.notEqual(pageKey("sisterlylab.com", "https://sisterlylab.com/a"), pageKey("sisterlylab.com", "https://sisterlylab.com/b"));
  assert.equal(shortPage("sisterlylab.com", "https://sisterlylab.com/products/multi/"), "sisterlylab.com/products/multi");
  assert.equal(shortPage("sisterlylab.com", "https://sisterlylab.com/"), "sisterlylab.com");
  assert.equal(shortPage("sisterlylab.com", "not a url"), "sisterlylab.com");
});

test("a site's retakes together: on their way with the time the last has left, then done or what failed", () => {
  const page = (n: number, change: Partial<RetakeJob> = {}) => job({ id: `p${n}`, host: "hellomockingbird.com", url: `https://hellomockingbird.com/p${n}`, ...change });
  const other = job({ id: "x", host: "vollebak.com", url: "https://vollebak.com/", state: "capturing", etaAt: at(900) });
  assert.equal(siteRetakes([other], "hellomockingbird.com", null, T0), null, "another site's retake is not this one's");

  const going = siteRetakes([page(1, { state: "done" }), page(2, { state: "capturing", etaAt: at(300) }), page(3, { state: "capturing", etaAt: at(480) }), other], "www.HelloMockingbird.com", null, T0 + 60_000);
  assert.ok(going);
  assert.equal(going.total, 3);
  assert.equal(going.active, 2);
  assert.equal(going.secondsLeft, 420, "the last page on its way decides");
  assert.equal(going.line, "Retaking 3 pages… 1 done · about 7 min left");
  assert.ok(going.fraction > 1 / 3 && going.fraction < 0.95, `fraction ${going.fraction}`);

  assert.equal(siteRetakes([page(1, { state: "done" }), page(2, { state: "done" })], "hellomockingbird.com", null, T0)!.line, "Retake done: 2 new captures wait in Incoming.");
  assert.equal(siteRetakes([page(1, { state: "done" })], "hellomockingbird.com", null, T0)!.line, "Retake done: the new capture waits in Incoming.");
  const mixed = siteRetakes([page(1, { state: "done" }), page(2, { state: "failed", note: "The crawler made no capture of the page." })], "hellomockingbird.com", null, T0)!;
  assert.equal(mixed.line, "1 of 2 pages retaken, 1 failed.");
  assert.deepEqual(mixed.failed.map((j) => j.id), ["p2"]);
  assert.equal(mixed.fraction, 1);
  assert.equal(siteRetakes([page(1, { state: "failed" }), page(2, { state: "failed" })], "hellomockingbird.com", null, T0)!.line, "Retake failed for all 2 pages.");
});
