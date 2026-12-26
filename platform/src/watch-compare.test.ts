// npm test: what a weekly check counts as a change (watch-compare.ts). No database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareChecks, type Observation, type SeenSection } from "../../web/src/server/watch-compare.ts";

const s = (type: string, headline: string | null, text: string, button: string | null = null): SeenSection => ({ type, headline, text: [headline, text, button].filter(Boolean).join(" "), button });
const HEADER = s("header", null, "Shop Subscriptions About Basket (0) £0.00");
const HERO = s("hero", "Good coffee, every week", "Roasted in small batches and sent to your door on the day you choose.", "Start your plan");
const HOW = s("unknown", "How it works", "Pick a roast, pick a day, change or cancel whenever you like from your account.");
const GRID = s("featured-collection", "Bestsellers", "House blend £9.00 Dark roast £9.50 Decaf £10.00 Single origin £12.00");
const REVIEWS = s("unknown", "Loved by 4,000 homes", "Parents, students and night workers tell us what they like about the weekly bag.");
const FAQ = s("unknown", "Questions people ask", "Can I pause? Can I swap the roast? What happens when I am away for a week?");
const FOOTER = s("footer", null, "Contact Delivery Terms Privacy");
const PAGE = [HEADER, HERO, HOW, GRID, REVIEWS, FAQ, FOOTER];
const seen = (sections: SeenSection[], over: Partial<Observation> = {}): Observation =>
  ({ url: "https://beans.example/", market: "IE", viewport: "desktop", settingsVersion: 1, observedAt: "2026-12-07T09:00:00Z", sections, ...over });
const swap = (from: SeenSection, to: SeenSection) => PAGE.map((x) => (x === from ? to : x));
const kinds = (c: ReturnType<typeof compareChecks>) => c.findings.map((f) => f.kind);

test("the first check is a baseline, with no change made up", () => {
  assert.deepEqual(compareChecks(null, seen(PAGE)), { outcome: "baseline", findings: [] });
});

test("the same page again is unchanged", () => {
  assert.equal(compareChecks(seen(PAGE), seen(PAGE)).outcome, "unchanged");
});

test("one banner put at the top is one change, whatever moves down under it", () => {
  const banner = s("unknown", "Meet the winter roast", "A darker blend for cold mornings, here until the end of February only.", "Try it");
  const c = compareChecks(seen(PAGE), seen([HEADER, banner, ...PAGE.slice(1)]));
  assert.deepEqual(kinds(c), ["section-added"]);
  assert.equal(c.findings[0].fact, "A new section appeared: “Meet the winter roast”.");
});

test("sections in another order are no change", () => {
  assert.equal(compareChecks(seen(PAGE), seen([HEADER, HERO, FAQ, REVIEWS, GRID, HOW, FOOTER])).outcome, "unchanged");
});

test("a cookie notice, a basket count and a countdown are no change", () => {
  const notice = s("unknown", "Your privacy", "We use cookies to make the site work. Accept all cookies or manage consent.");
  const basket = { ...HEADER, text: "Shop Subscriptions About Basket (2) £18.00" };
  const timed = (t: string) => ({ ...HOW, text: `${HOW.text} Order in the next ${t}` });
  assert.equal(compareChecks(seen(PAGE), seen([notice, ...PAGE])).outcome, "unchanged");
  assert.equal(compareChecks(seen(PAGE), seen(swap(HEADER, basket))).outcome, "unchanged");
  assert.equal(compareChecks(seen(swap(HOW, timed("2 hours 14 minutes"))), seen(swap(HOW, timed("05:33:10")))).outcome, "unchanged");
});

test("other products in a grid, and recommendations, are no change", () => {
  const other = s("featured-collection", "Bestsellers", "Espresso £11.00 Filter pack £14.00 Cold brew £8.00 Travel cup £19.00");
  const forYou = s("unknown", "Recommended for you", "House blend Dark roast Decaf and more picked from what you looked at");
  assert.equal(compareChecks(seen(PAGE), seen([...swap(GRID, other), forYou])).outcome, "unchanged");
});

test("a rotating banner on another slide is no change", () => {
  const slides = "Good coffee, every week Start your plan Give a month of coffee Send a gift";
  const one = { type: "slideshow", headline: "Good coffee, every week", text: slides, button: "Start your plan" };
  const two = { type: "slideshow", headline: "Give a month of coffee", text: slides, button: "Send a gift" };
  assert.equal(compareChecks(seen(swap(HERO, one)), seen(swap(HERO, two))).outcome, "unchanged");
});

test("a new headline and button are told from the same banner", () => {
  const c = compareChecks(seen(PAGE), seen(swap(HERO, s("hero", "Coffee that skips the queue", "Roasted in small batches and sent to your door on the day you choose.", "Take the quiz"))));
  assert.deepEqual(kinds(c), ["headline", "button"]);
  assert.equal(c.findings[0].fact, "The main headline changed from “Good coffee, every week” to “Coffee that skips the queue”.");
});

test("a banner swapped whole is a new headline, not a section gone and another come", () => {
  const c = compareChecks(seen(PAGE), seen(swap(HERO, s("hero", "Gifts they will finish", "Three months of beans, wrapped, with a card in your own words.", null))));
  assert.deepEqual(kinds(c), ["headline"]);
});

test("offer wording: another percentage counts, delivery terms do not", () => {
  const strip = (t: string) => [s("announcement-bar", null, t), ...PAGE];
  const c = compareChecks(seen(strip("20% off your first bag")), seen(strip("30% off your first bag")));
  assert.deepEqual(kinds(c), ["offer"]);
  assert.equal(c.findings[0].after, "30% off your first bag");
  assert.equal(compareChecks(seen(strip("Free delivery over £30")), seen(strip("Free delivery over £40"))).outcome, "unchanged");
});

test("a section that goes is told once", () => {
  assert.deepEqual(kinds(compareChecks(seen(PAGE), seen(PAGE.filter((x) => x !== REVIEWS)))), ["section-removed"]);
});

test("a half-loaded page, another address or another view is not compared", () => {
  const problem = (c: ReturnType<typeof compareChecks>) => (c.outcome === "not-comparable" ? c.problem : c.outcome);
  assert.equal(problem(compareChecks(seen(PAGE), seen([HEADER, HERO, FOOTER]))), "too-different");
  assert.equal(problem(compareChecks(seen(PAGE), seen([HEADER, FOOTER]))), "empty-page");
  assert.equal(problem(compareChecks(seen(PAGE), seen(PAGE, { url: "https://beans.example/password" }))), "other-address");
  assert.equal(problem(compareChecks(seen(PAGE), seen(PAGE, { market: "US" }))), "other-view");
  assert.equal(problem(compareChecks(seen(PAGE), seen(PAGE, { viewport: "mobile" }))), "other-view");
});

test("the same change always has the same key, so a replay adds nothing", () => {
  const next = seen(swap(HERO, { ...HERO, headline: "Coffee on your terms", text: HERO.text.replace("Good coffee, every week", "Coffee on your terms") }));
  assert.deepEqual(compareChecks(seen(PAGE), next).findings.map((f) => f.key), compareChecks(seen(PAGE), next).findings.map((f) => f.key));
});

test("a headline or an offer that only got longer or shorter is told, both ways", () => {
  const priced = s("hero", "Good coffee, every week, from £9", "Roasted in small batches and sent to your door on the day you choose.", "See the plans");
  const longer = swap(HERO, priced);
  assert.deepEqual(kinds(compareChecks(seen(PAGE), seen(longer))), ["headline", "button"]);
  assert.deepEqual(kinds(compareChecks(seen(longer), seen(PAGE))), ["headline", "button"]);
  const strip = (t: string) => [HEADER, s("announcement", null, t), ...PAGE.slice(1)];
  assert.deepEqual(kinds(compareChecks(seen(strip("20% off")), seen(strip("20% off your first two bags")))), ["offer"]);
  assert.deepEqual(kinds(compareChecks(seen(strip("20% off your first two bags")), seen(strip("20% off")))), ["offer"]);
});

test("a heading reworded further down is told, as the section it is", () => {
  const c = compareChecks(seen(PAGE), seen(swap(HOW, { ...HOW, headline: "How your plan works", text: HOW.text.replace("How it works", "How your plan works") })));
  assert.deepEqual(kinds(c), ["section-changed"]);
  assert.equal(c.findings[0].fact, "The section “How it works” now says “How your plan works”.");
});

test("a page with no heading cannot be called unchanged", () => {
  const bare = PAGE.map((x) => ({ ...x, headline: null }));
  assert.equal(compareChecks(null, seen(bare)).outcome, "not-comparable");
  assert.equal(compareChecks(seen(bare), seen(bare)).outcome, "not-comparable");
});

test("each change says which section of each page it is about, counted in the page as it was read", () => {
  const at = (c: ReturnType<typeof compareChecks>) => c.findings.map((f) => [f.kind, f.beforeSection, f.afterSection]);
  // The cookie notice is left out of the comparison and still counts as a place on the page.
  const cookies = s("unknown", null, "We use cookies to make the site work. Accept all Reject");
  const hero = s("hero", "Coffee that fits your week", "Roasted in small batches and sent to your door on the day you choose.", "Build your plan");
  assert.deepEqual(at(compareChecks(seen(PAGE), seen([cookies, ...swap(HERO, hero)]))), [["headline", 1, 2], ["button", 1, 2]]);
  const banner = s("unknown", "Meet the winter roast", "A darker blend for cold mornings, here until the end of February only.", "Try it");
  assert.deepEqual(at(compareChecks(seen(PAGE), seen([HEADER, banner, ...PAGE.slice(1)]))), [["section-added", null, 1]]);
  assert.deepEqual(at(compareChecks(seen(PAGE), seen(PAGE.filter((x) => x !== REVIEWS)))), [["section-removed", 4, null]]);
  const how = s("unknown", "Three steps to better mornings", "Pick a roast, pick a day, change or cancel whenever you like from your account.");
  assert.deepEqual(at(compareChecks(seen(PAGE), seen(swap(HOW, how)))), [["section-changed", 2, 2]]);
  const strip = s("announcement", null, "20% off your first box");
  assert.deepEqual(at(compareChecks(seen(PAGE), seen([strip, ...PAGE]))), [["offer", null, 0]]);
  assert.deepEqual(at(compareChecks(seen([strip, ...PAGE]), seen(PAGE))), [["offer", 0, null]]);
});

test("where a section sits on the picture, and the picture itself, change nothing about what counts as a change", () => {
  const boxed = PAGE.map((x, i) => ({ ...x, box: { top: i * 700, height: 700 } }));
  const moved = PAGE.map((x, i) => ({ ...x, box: { top: i * 900 + 40, height: 900 } }));
  const a = seen(boxed, { shot: { key: "watch/p/2026-11-30/a-1.jpg", width: 2880, height: 4900 } });
  const b = seen(moved, { shot: { key: "watch/p/2026-12-07/b-1.jpg", width: 2880, height: 6340 } });
  assert.equal(compareChecks(a, b).outcome, "unchanged");
  assert.equal(compareChecks(seen(PAGE), b).outcome, "unchanged", "a week with a picture after one without");
});
