// npm test: what npm run retakes hands the crawler (no database; the plan itself is in retake-plan.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { byStore, crawlCommand, markedLines, planCommand, planWords, toCsv, type Retake } from "./retakes.js";

const retake = (host: string, path: string, more: Partial<Retake> = {}): Retake => ({ host, url: `https://${host}${path}`, issue: "blank", comment: null, askedBy: "ana@blimp.test", askedAt: "2026-11-30T10:00:00.000Z", marked: [], ...more });

test("stores come out with the most pages waiting first, then by name", () => {
  const stores = byStore([retake("b.test", "/"), retake("a.test", "/"), retake("b.test", "/products/x"), retake("c.test", "/")]);
  assert.deepEqual(stores.map((s) => [s.host, s.pages.length]), [["b.test", 2], ["a.test", 1], ["c.test", 1]]);
});

test("the crawl command recaptures exactly those stores", () => {
  assert.equal(crawlCommand(["b.test", "a.test"]), "npm run crawl -- --hosts b.test,a.test --recapture");
});

test("the CSV has one line per page, and quotes what a comment may hold", () => {
  const csv = toCsv([retake("a.test", "/", { issue: "whole-page", comment: 'cut as one block, "again"\nsecond line' }), retake("b.test", "/cart", { issue: null })]);
  assert.equal(csv, [
    "host,url,issue,comment,asked_by,asked_at,learner_note,marked,plan,recipe",
    'a.test,https://a.test/,whole-page,"cut as one block, ""again""\nsecond line",ana@blimp.test,2026-11-30T10:00:00.000Z,,,,',
    "b.test,https://b.test/cart,,,ana@blimp.test,2026-11-30T10:00:00.000Z,,,,",
    "",
  ].join("\n"));
});

test("the CSV carries what the learner knows about a store", () => {
  const csv = toCsv([retake("a.test", "/"), retake("b.test", "/")], (host) => (host === "a.test" ? "Wait for the hero video, then hide #promo-popup" : null));
  const [, a, b] = csv.split("\n");
  assert.equal(a, 'a.test,https://a.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,"Wait for the hero video, then hide #promo-popup",,,');
  assert.equal(b, "b.test,https://b.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,,,,");
});

test("the parts a reviewer marked come with the page, placed in pixels down the page", () => {
  // A block 600px tall that starts 1,800px down the desktop page; the button sits in its bottom fifth.
  const key = { host: "a.test", url: "https://a.test/", viewport: "desktop", index: 4, top: 1800, height: 600, type: "hero" };
  const marked = markedLines([
    { x: 0.12, y: 0.8, w: 0.28, h: 0.15, element: "button", issue: "cut-off", note: "Ends mid-word" },
    { x: 0, y: 0, w: 1, h: 0.1, element: "badge", issue: null, note: null },
  ], key);
  assert.deepEqual(marked, [
    "Button, cut off: desktop, 2,280 to 2,370px down the page, 12% to 40% across. Ends mid-word",
    "Badge: desktop, 1,800 to 1,860px down the page, 0% to 100% across",
  ]);
  assert.deepEqual(markedLines(null, key), [], "a database before the column exists");
  assert.deepEqual(markedLines([{ x: 0.1 }], key), [], "a part with no box says nothing");
  const [, line] = toCsv([retake("a.test", "/", { marked })]).split("\n");
  assert.equal(line, 'a.test,https://a.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,,"Button, cut off: desktop, 2,280 to 2,370px down the page, 12% to 40% across. Ends mid-word | Badge: desktop, 1,800 to 1,860px down the page, 0% to 100% across",,');
});

test("the crawl for a plan takes its file, quoted when the path has a space", () => {
  assert.equal(planCommand("C:/runs/retakes.json"), "npm run crawl -- --retakes C:/runs/retakes.json");
  assert.equal(planCommand("C:/Users/Ana Lee/retakes.json"), 'npm run crawl -- --retakes "C:/Users/Ana Lee/retakes.json"');
});

test("the CSV says what the plan does with each page: the try and its recipe, or a person", () => {
  const words = planWords({
    pages: [{ host: "a.test", url: "https://a.test/", pageType: "home", platform: null, attempt: 2, why: "Blank, try 2", recipe: { scroll: "slow", settleMs: 4000 }, retakes: ["r1"] }],
    people: [{ host: "b.test", url: "https://b.test/cart", failed: 2, retakes: ["r2"] }],
    cooling: [],
  });
  const csv = toCsv([retake("a.test", "/", words.get("a.test\nhttps://a.test/")), retake("b.test", "/cart", words.get("b.test\nhttps://b.test/cart"))]);
  const [, a, b] = csv.split("\n");
  assert.equal(a, 'a.test,https://a.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,,,try 2,"waits 4 s longer before scrolling, scrolls slowly, twice"');
  assert.equal(b, "b.test,https://b.test/cart,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,,,person,");
});
