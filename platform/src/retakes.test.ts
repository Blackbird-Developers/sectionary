// npm test: what npm run retakes hands the crawler (no database).
import { test } from "node:test";
import assert from "node:assert/strict";
import { byStore, crawlCommand, toCsv, type Retake } from "./retakes.js";

const retake = (host: string, path: string, more: Partial<Retake> = {}): Retake => ({ host, url: `https://${host}${path}`, issue: "blank", comment: null, askedBy: "ana@blimp.test", askedAt: "2026-11-30T10:00:00.000Z", ...more });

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
    "host,url,issue,comment,asked_by,asked_at,learner_note",
    'a.test,https://a.test/,whole-page,"cut as one block, ""again""\nsecond line",ana@blimp.test,2026-11-30T10:00:00.000Z,',
    "b.test,https://b.test/cart,,,ana@blimp.test,2026-11-30T10:00:00.000Z,",
    "",
  ].join("\n"));
});

test("the CSV carries what the learner knows about a store", () => {
  const csv = toCsv([retake("a.test", "/"), retake("b.test", "/")], (host) => (host === "a.test" ? "Wait for the hero video, then hide #promo-popup" : null));
  const [, a, b] = csv.split("\n");
  assert.equal(a, 'a.test,https://a.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,"Wait for the hero video, then hide #promo-popup"');
  assert.equal(b, "b.test,https://b.test/,blank,,ana@blimp.test,2026-11-30T10:00:00.000Z,");
});
