import { test } from "node:test";
import assert from "node:assert/strict";
import { captureSettings, crawlerCommit, DEFAULT_CAPTURE } from "./capture-page.js";
import { BOT_NAME, BOT_VERSION } from "./polite.js";
import type { MomentKind } from "../web/src/contracts/manifest.js";

// Read once a process, on first use: set before anything here asks for it.
process.env.CRAWLER_COMMIT = " 1a2b3c4 \n";

test("a capture records the crawler, its commit and the options that change it", () => {
  const settings = captureSettings({
    ...DEFAULT_CAPTURE, out: "C:/elsewhere/data", host: "brand.com", lane: "shopify", wantLinks: true, cartStates: {},
    only: "mobile", moments: ["first-visit-popup", "menu-open"], clips: true, sliders: true,
  });
  assert.equal(settings.crawler, `${BOT_NAME}/${BOT_VERSION}`);
  assert.equal(settings.commit, "1a2b3c4");
  assert.deepEqual(settings.options, {
    only: "mobile", maxBlocks: 40, minHeight: 80, quality: 88, viewportTimeoutMs: 150_000,
    moments: ["first-visit-popup", "menu-open"], momentsCartScope: "own",
    styles: false, clips: true, sliders: true, product: false, play: false, interact: false, abPin: false, blurPeople: true,
  });
  // Where files went, the robots lane, links and a cart's cookies change nothing about how the page looks.
  for (const key of ["out", "host", "lane", "wantLinks", "cartStates"]) assert.ok(!(key in settings.options), key);
});

test("options left out read as off, and the manifest gets its own copy of the moments", () => {
  const opts = { ...DEFAULT_CAPTURE, styles: undefined, interact: undefined, moments: ["add-to-cart"] as MomentKind[] };
  const settings = captureSettings(opts);
  assert.equal(settings.options.styles, false);
  assert.equal(settings.options.interact, false);
  opts.moments.push("cart-drawer");
  assert.deepEqual(settings.options.moments, ["add-to-cart"]);
});

test("pinned versions (ab-capture --pin) are recorded, off unless asked for", () => {
  assert.equal(DEFAULT_CAPTURE.abPin, false, "the crawl never pins");
  assert.equal(captureSettings({ ...DEFAULT_CAPTURE, abPin: true }).options.abPin, true);
  assert.equal(captureSettings({ ...DEFAULT_CAPTURE, abPin: undefined }).options.abPin, false);
});

test("a recipe is recorded beside the options, as its own copy, and only when there is one", () => {
  const recipe = { settleMs: 4000, hideAt: [{ viewport: "desktop" as const, x: 0.5, y: 1400 }] };
  const settings = captureSettings({ ...DEFAULT_CAPTURE, recipe });
  assert.deepEqual(settings.recipe, { settleMs: 4000, hideAt: [{ viewport: "desktop", x: 0.5, y: 1400 }] });
  recipe.hideAt.push({ viewport: "desktop", x: 0.1, y: 10 });
  assert.equal(settings.recipe?.hideAt?.length, 1);
  assert.ok(!("recipe" in settings.options));
  assert.ok(!("recipe" in captureSettings(DEFAULT_CAPTURE)), "a capture made as always says nothing new");
  assert.ok(!("recipe" in captureSettings({ ...DEFAULT_CAPTURE, recipe: {} })));
});

test("the commit is read once and comes from CRAWLER_COMMIT when it is set", () => {
  assert.equal(crawlerCommit(), "1a2b3c4");
  process.env.CRAWLER_COMMIT = "fedcba9";
  assert.equal(crawlerCommit(), "1a2b3c4");
});

test("picture repair (src/picture-repair.ts) is off unless a run asks for it, and the manifest is the same either way", () => {
  assert.equal(DEFAULT_CAPTURE.pictureRepair, false, "off until a real capture in AWS shows it right: crawl --picture-repair");
  assert.deepEqual(captureSettings({ ...DEFAULT_CAPTURE, pictureRepair: true }), captureSettings(DEFAULT_CAPTURE));
});
