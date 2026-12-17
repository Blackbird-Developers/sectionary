// npm test: the retake recipes' pure half, lib/recipes.ts (no database, no crawler). What a try at a page
// asks the crawler to do differently, how a recipe is checked and stacked, when a page goes to a person
// and when a store waits.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanRecipe, cooldownDays, escalationNote, hidePoints, learned, MAX_ATTEMPTS, mergeRecipes, nextStep, planRetakes, recipeFor, recipeLine,
  type PageToPlan, type StoreFailures,
} from "../lib/recipes.ts";
import { retakeOpened } from "../lib/review-rules.ts";

test("a recipe keeps the contract's fields within their limits, and a selector that could be more than a selector is left out", () => {
  assert.deepEqual(cleanRecipe({
    settleMs: 90_000, scroll: "slow", imageWaitMs: 2500.4, recheckOverlays: true,
    hide: [" .promo ", ".promo", "a{} body{display:none}", "#chat /* x */", "div > .modal", 42],
    hideAt: [{ viewport: "mobile", x: 1.4, y: 812.6 }, { viewport: "mobile", x: 0.98, y: 815 }, { viewport: "tablet", x: 0.5, y: 10 }],
    cut: "semantic", minHeight: 5000, extra: 1,
  }), {
    settleMs: 20_000, scroll: "slow", imageWaitMs: 2500, recheckOverlays: true, hide: [".promo", "div > .modal"],
    // Two marks on one popup are one place.
    hideAt: [{ viewport: "mobile", x: 1, y: 813 }], cut: "semantic", minHeight: 400,
  });
  for (const nothing of [null, "slow", [], { scroll: "fast", cut: "grid", settleMs: -1, recheckOverlays: "yes", minHeight: Number.NaN }]) assert.deepEqual(cleanRecipe(nothing), {});
});

test("recipes stack: the longer wait, every selector, the thicker smallest block, and the later cut", () => {
  assert.deepEqual(
    mergeRecipes({ settleMs: 4000, hide: ["#a"], cut: "semantic", minHeight: 160 }, null, { settleMs: 2000, imageWaitMs: 10_000, hide: ["#b", "#a"], cut: "flow", minHeight: 120, recheckOverlays: true }),
    { settleMs: 4000, hide: ["#a", "#b"], cut: "flow", minHeight: 160, imageWaitMs: 10_000, recheckOverlays: true },
  );
  assert.deepEqual(mergeRecipes(), {});
});

test("a recipe in words", () => {
  assert.equal(
    recipeLine({ settleMs: 4000, scroll: "slow", imageWaitMs: 10_000, recheckOverlays: true, hideAt: [{ viewport: "desktop", x: 0.5, y: 100 }], hide: ["#chat"], cut: "flow", minHeight: 160 }),
    "waits 4 s longer before scrolling, scrolls slowly, twice, waits up to 10 s for each block's pictures, looks for popups again before every block, " +
      "hides what floats where people marked a popup or banner, hides #chat, cuts the page by the page's own rows, leaves out strips under 160px",
  );
  assert.equal(recipeLine({ hideAt: [{ viewport: "desktop", x: 0.5, y: 100 }, { viewport: "desktop", x: 0.1, y: 900 }] }), "hides what floats where people marked 2 popups or banners");
  assert.equal(recipeLine({}), "nothing different");
  assert.equal(recipeLine(null), "nothing different");
});

test("each issue has its ladder, and past it everything that waits or looks again", () => {
  assert.deepEqual(nextStep("blank", 0, [], null), { scroll: "slow", settleMs: 4000, imageWaitMs: 10_000 });
  assert.deepEqual(nextStep("blank", 1, [], null), { scroll: "slow", settleMs: 10_000, imageWaitMs: 20_000, recheckOverlays: true });
  assert.deepEqual(nextStep("blank", 2, [], null), { scroll: "slow", settleMs: 12_000, imageWaitMs: 20_000, recheckOverlays: true });
  assert.deepEqual(nextStep("overlay", 0, [], null), { recheckOverlays: true });
  assert.deepEqual(nextStep("overlay", 1, [], null), { recheckOverlays: true, settleMs: 8000 });
  assert.deepEqual(nextStep("sliver", 0, [], null), { minHeight: 160 });
  assert.deepEqual(nextStep("sliver", 1, [], null), { minHeight: 240 });
  assert.deepEqual(nextStep("sliver", 2, [], null), { minHeight: 240, scroll: "slow", settleMs: 12_000, imageWaitMs: 20_000, recheckOverlays: true });
  assert.deepEqual(nextStep("other", 0, [], null), { scroll: "slow", settleMs: 4000, recheckOverlays: true });
  assert.deepEqual(nextStep(null, 1, [], null), { scroll: "slow", settleMs: 10_000, imageWaitMs: 10_000, recheckOverlays: true });
});

test("a badly cut page is cut another way: the first not tried, Shopify sections only on a Shopify store", () => {
  assert.deepEqual(nextStep("whole-page", 0, ["shopify-sections"], "shopify"), { cut: "semantic" });
  assert.deepEqual(nextStep("whole-page", 0, ["semantic"], null), { cut: "flow" });
  assert.deepEqual(nextStep("whole-page", 0, ["semantic"], "shopify"), { cut: "shopify-sections" });
  // Every way tried: it waits and looks again like any other issue.
  assert.deepEqual(nextStep("cut-mid-section", 1, ["semantic", "flow"], null), { scroll: "slow", settleMs: 10_000, imageWaitMs: 10_000, recheckOverlays: true });
});

const marked = [
  { x: 0.25, y: 0.5, w: 0.5, h: 0.2, element: "popup", issue: null, note: null },
  { x: 0, y: 0, w: 1, h: 0.1, element: "banner", issue: null, note: null },
  { x: 0.1, y: 0.1, w: 0.1, h: 0.1, element: "button", issue: "cut-off", note: null },
  { x: 0.6, y: 0.6, w: 0.2, h: 0.2, element: "popup", issue: null, note: null, earlier: true },
  { x: 0.7, y: 0.7, w: 0.1, h: 0.1, element: "badge", issue: "overlay", note: null },
];
const key = { viewport: "desktop", top: 1000, height: 800 };

test("what people marked as covering the shot becomes places on the page to hide what floats there", () => {
  assert.deepEqual(hidePoints(marked, key, "overlay"), [
    { viewport: "desktop", x: 0.5, y: 1480 },
    { viewport: "desktop", x: 0.5, y: 1040 },
    { viewport: "desktop", x: 0.75, y: 1600 },
  ]);
  // A banner marked only to name it covers nothing unless the retake is for an overlay; a part from an earlier capture may have moved.
  assert.deepEqual(hidePoints(marked, key, "blank"), [{ viewport: "desktop", x: 0.5, y: 1480 }, { viewport: "desktop", x: 0.75, y: 1600 }]);
  assert.deepEqual(hidePoints(marked, { ...key, viewport: "mobile" }, "blank")[0], { viewport: "mobile", x: 0.5, y: 1480 });
  assert.deepEqual(hidePoints(marked, null, "overlay"), []);
  assert.deepEqual(hidePoints("nothing", key, "overlay"), []);
});

test("a retake that worked teaches its store all of its recipe but the places on that one page", () => {
  assert.deepEqual(learned({ settleMs: 4000, hideAt: [{ viewport: "desktop", x: 0.5, y: 10 }] }), { settleMs: 4000 });
  assert.equal(learned({ hideAt: [{ viewport: "desktop", x: 0.5, y: 10 }] }), null);
  assert.equal(learned(null), null);
  const rows = [{ pageType: null, recipe: { settleMs: 4000, hide: ["#chat"] } }, { pageType: "product", recipe: { settleMs: 2000, scroll: "slow", cut: "flow" } }];
  assert.deepEqual(recipeFor(rows, "product"), { settleMs: 4000, hide: ["#chat"], scroll: "slow", cut: "flow" });
  assert.deepEqual(recipeFor(rows, "home"), { settleMs: 4000, hide: ["#chat"] });
  assert.equal(recipeFor([], "home"), null);
});

test("a store whose retakes keep failing waits a week per failure from the second, at most four", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(cooldownDays), [0, 0, 7, 14, 21, 28, 28]);
  assert.match(escalationNote(2), /^2 retakes of this page did not fix it, so this one waits for a person: send it back/);
  assert.equal(retakeOpened({ status: "open" }), "A retake of the full page was opened.");
  assert.match(retakeOpened({ status: "needs_person" }), /waits for a person/);
});

const NOW = new Date("2026-12-02T12:00:00.000Z");
const page = (more: Partial<PageToPlan> = {}): PageToPlan => ({
  host: "a.test", url: "https://a.test/", pageType: "home", platform: null,
  retakes: [{ id: "r1", issue: "blank", attempt: null, regions: [], key: { viewport: "desktop", top: 0, height: 900 } }],
  failed: [], strategies: [], store: null, ...more,
});
const none = new Map<string, StoreFailures>();

test("a page's first try, and its second on top of the first and of the store's own recipe", () => {
  assert.deepEqual(planRetakes([page()], none, NOW), {
    pages: [{
      host: "a.test", url: "https://a.test/", pageType: "home", platform: null, attempt: 1, retakes: ["r1"],
      why: "Blank, try 1: waits 4 s longer before scrolling, scrolls slowly, twice, waits up to 10 s for each block's pictures.",
      recipe: { scroll: "slow", settleMs: 4000, imageWaitMs: 10_000 },
    }],
    people: [], cooling: [],
  });
  const second = planRetakes([page({ failed: [{ recipe: { scroll: "slow", settleMs: 4000, imageWaitMs: 10_000, hide: [".promo"] } }], store: { hide: ["#chat"] } })], none, NOW).pages[0];
  assert.equal(second.attempt, 2);
  assert.equal(second.why, "Blank, try 2 (one before did not work): waits 10 s longer before scrolling, scrolls slowly, twice, waits up to 20 s for each block's pictures, looks for popups again before every block.");
  assert.deepEqual(second.recipe, { hide: ["#chat", ".promo"], scroll: "slow", settleMs: 10_000, imageWaitMs: 20_000, recheckOverlays: true });
});

test("the newest retake that says what is wrong speaks for the page, and its marked popups are hidden", () => {
  const two = page({
    retakes: [
      { id: "r1", issue: "blank", attempt: null, regions: [], key: null },
      { id: "r2", issue: "overlay", attempt: null, regions: marked.slice(0, 1), key },
      { id: "r3", issue: null, attempt: null, regions: [], key: null },
    ],
  });
  const [p] = planRetakes([two], none, NOW).pages;
  assert.deepEqual(p.retakes, ["r1", "r2", "r3"]);
  assert.equal(p.why, "Overlay, try 1: looks for popups again before every block, hides what floats where people marked a popup or banner.");
  assert.deepEqual(p.recipe, { recheckOverlays: true, hideAt: [{ viewport: "desktop", x: 0.5, y: 1480 }] });
});

test("a whole-page retake cuts another way than the capture complained about, then the way left", () => {
  const first = page({ platform: "shopify", strategies: ["shopify-sections+refine"], retakes: [{ id: "r1", issue: "whole-page", attempt: null, regions: [], key: null }] });
  assert.deepEqual(planRetakes([first], none, NOW).pages[0].recipe, { cut: "semantic" });
  assert.equal(planRetakes([first], none, NOW).pages[0].why, "Whole page, try 1: cuts the page by its sections and page tags.");
  const second = { ...first, failed: [{ recipe: { cut: "semantic" as const } }] };
  assert.deepEqual(planRetakes([second], none, NOW).pages[0].recipe, { cut: "flow" });
});

test(`after ${MAX_ATTEMPTS} tries that did not work a page waits for a person, who can send it back once more`, () => {
  const spent = page({ failed: [{ recipe: null }, { recipe: null }] });
  assert.deepEqual(planRetakes([spent], none, NOW), { pages: [], people: [{ host: "a.test", url: "https://a.test/", failed: 2, retakes: ["r1"] }], cooling: [] });
  const back = page({ failed: spent.failed, retakes: [{ ...spent.retakes[0], attempt: 3 }] });
  const [p] = planRetakes([back], none, NOW).pages;
  assert.equal(p.attempt, 3);
  assert.equal(p.why, "Blank, try 3 (2 before did not work): waits 12 s longer before scrolling, scrolls slowly, twice, waits up to 20 s for each block's pictures, looks for popups again before every block.");
  assert.deepEqual(p.recipe, { scroll: "slow", settleMs: 12_000, imageWaitMs: 20_000, recheckOverlays: true });
  // A try planned before the last one failed is no longer past the failed ones: a person again.
  assert.equal(planRetakes([page({ failed: spent.failed, retakes: [{ ...spent.retakes[0], attempt: 2 }] })], none, NOW).people.length, 1);
});

test("a store whose retakes keep failing waits, except for a page a person sent back", () => {
  const stores = new Map<string, StoreFailures>([["a.test", { failed: 2, last: new Date("2026-12-01T12:00:00.000Z") }], ["b.test", { failed: 1, last: NOW }]]);
  const fresh = page();
  const other = page({ host: "b.test", url: "https://b.test/" });
  const sentBack = page({ url: "https://a.test/mug", failed: [{ recipe: null }, { recipe: null }], retakes: [{ id: "r9", issue: "blank", attempt: 3, regions: [], key: null }] });
  const plan = planRetakes([fresh, other, sentBack], stores, NOW);
  assert.deepEqual(plan.cooling, [{ host: "a.test", failed: 2, until: "2026-12-08T12:00:00.000Z", pages: 1 }]);
  assert.deepEqual(plan.pages.map((p) => p.url), ["https://b.test/", "https://a.test/mug"]);
  assert.deepEqual(planRetakes([fresh], stores, NOW, { ignoreCooling: true }).pages.map((p) => p.url), ["https://a.test/"]);
  assert.deepEqual(planRetakes([fresh], stores, new Date("2026-12-08T12:00:01.000Z")).pages.map((p) => p.url), ["https://a.test/"]);
});
