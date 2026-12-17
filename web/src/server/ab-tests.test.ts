// npm test (web): A/B tests seen from a block (lib/ab-tests.ts), no database. Sisterly's headline test is
// the one the tests pass read on 2026-12-04 (fixtures/ab-tests/observations.jsonl).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockState, changesBlock, changesShown, daysSeen, libraryList, libraryQuery, libraryRow, libraryTestShown, MAX_LIBRARY_TESTS, MAX_TESTS, outcomeOf, pageKindsOf,
  pageMatch, pagesShown, quarterOf, shownTest, storeBlock, storeSummary, testsForBlock, testsForSite, titleOf, versionShot, versionShown, versionsIn, whereFor,
  wordDiff, plainText, type BlockFacts, type LibraryQuery, type ShownTest,
} from "../lib/ab-tests.ts";
import { cleanDescribed, DESCRIBED_LIMITS, hexColor, plainWords } from "../lib/ab-described.ts";
import type { SiteTestShown } from "../contracts/api.ts";

const SUPPLEMENT = "Doctor Formulated Supplement for Women";
const MULTIVITAMIN = "Doctor Formulated Multivitamin for Women";
const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "6f1d1f43-0000-4000-8000-000000000001",
  tool: "intelligems",
  type: "content",
  status: "live",
  pages: [{ on: "path", match: "equals", value: "/" }],
  audience: { countries: ["IE", "GB"], excludedCountries: [], devices: [], rules: [] },
  first_live_at: new Date("2026-12-04T08:00:01Z"),
  last_seen_at: new Date("2026-12-09T08:00:00Z"),
  ended_at: null,
  variations: [
    { name: "Control: Supplement", control: true, share: 50, changes: [] },
    { name: "Multivitamin", control: false, share: 50, changes: [{ kind: "class", on: "html", className: "ig-h1-b" }, { kind: "text", from: [SUPPLEMENT], to: [MULTIVITAMIN] }] },
  ],
  ...over,
});
const sisterly = shownTest(row())!;
const home = (text: string): BlockFacts => ({ pageUrl: "https://sisterlylab.com/", pageType: "home", headline: text, text: `${text} Shop now Free shipping over €40` });
const now = new Date("2026-12-09T12:00:00Z");

test("a row of the view is read with care; one that breaks a display rule is dropped", () => {
  assert.equal(sisterly.type, "content");
  assert.deepEqual(sisterly.audience.countries, ["IE", "GB"]);
  assert.equal(shownTest(row({ type: "price" })), null);
  assert.equal(shownTest(row({ type: "shipping" })), null);
  assert.equal(shownTest(row({ type: "unknown" })), null);
  assert.equal(shownTest(row({ status: "preview" })), null);
  assert.equal(shownTest(row({ first_live_at: null })), null, "never live for shoppers");
  const priced = row();
  (priced.variations as { changes: unknown[] }[])[1].changes.push({ kind: "offer" });
  assert.equal(shownTest(priced), null, "a variation that changes an offer is held back, whatever the test is called");
  const odd = shownTest(row({ pages: "not a list", audience: null, variations: [{ name: 7, share: "50", changes: [null, { kind: "text", from: "x", to: [MULTIVITAMIN] }] }] }))!;
  assert.deepEqual(odd.pages, []);
  assert.deepEqual(odd.audience, { countries: [], excludedCountries: [], devices: [], rules: [] });
  assert.deepEqual([odd.variations[0].name, odd.variations[0].share, odd.variations[0].changes.length], ["", null, 1]);
});

test("where a test runs, from the page's address", () => {
  const path = (match: string, value: string) => [{ on: "path" as const, match, value }];
  assert.equal(pageMatch([], "https://x.test/anything", "page"), true, "no rule: every page");
  assert.equal(pageMatch(path("equals", "/"), "https://sisterlylab.com/", "home"), true);
  assert.equal(pageMatch(path("equals", "/"), "https://sisterlylab.com/products/multi", "product"), false);
  assert.equal(pageMatch(path("equals", "/Products/Multi/"), "https://x.test/products/multi", "product"), true, "case and the trailing slash do not matter");
  assert.equal(pageMatch(path("starts-with", "/products/"), "https://x.test/products/multi", "product"), true);
  assert.equal(pageMatch(path("contains", "bundle"), "https://x.test/collections/bundles", "collection"), true);
  assert.equal(pageMatch([...path("contains", "products"), ...path("not-contains", "gift")], "https://x.test/products/gift-card", "product"), false, "a not rule leaves its pages out");
  assert.equal(pageMatch([...path("equals", "/"), ...path("equals", "/pages/about")], "https://x.test/pages/about", "page"), true, "any one rule is enough");
  assert.equal(pageMatch(path("not-starts-with", "/a/"), "https://x.test/", "home"), true, "every page but those under /a/ (Gruns)");
  assert.equal(pageMatch(path("not-starts-with", "/a/"), "https://x.test/a/account", "page"), false);
  assert.equal(pageMatch(path("not-ends-with", "-bundle"), "https://x.test/products/tea-bundle", "product"), false);
  assert.deepEqual(pagesShown(path("not-starts-with", "/a/")), ["Every page but those under /a/"]);
  assert.equal(pageMatch([{ on: "url", match: "equals", value: "https://www.x.test/pages/about?ref=nav" }], "https://x.test/pages/about/", "page"), true);
  assert.equal(pageMatch([{ on: "product", match: "equals", value: "chosen products" }], "https://x.test/products/a", "product"), null, "which products, the configuration does not say");
  assert.equal(pageMatch([{ on: "product", match: "equals", value: "chosen products" }], "https://x.test/", "home"), false);
  assert.equal(pageMatch([{ on: "query", match: "equals", value: "utm_source=ads" }], "https://x.test/", "home"), null);
  assert.equal(pageMatch(path("matches", "^/(a+)+$"), "https://x.test/aaaa", "page"), null, "a store's pattern is never run");
  assert.equal(pageMatch(path("equals", "/"), "not an address", "home"), null);
});

test("which version our capture shows, by the changed text the block holds", () => {
  assert.deepEqual(versionShown(sisterly, plainText(home(SUPPLEMENT).text!)), { found: true, index: 0 }, "the text the variation replaces is the control's");
  assert.deepEqual(versionShown(sisterly, plainText(home(MULTIVITAMIN).text!)), { found: true, index: 1 });
  assert.deepEqual(versionShown(sisterly, plainText("Shop the bestsellers")), { found: false, index: null });
  // A variation's text inside the original's: the longer match wins.
  const overlap = shownTest(row({ variations: [
    { name: "A", control: true, share: 50, changes: [] },
    { name: "B", control: false, share: 50, changes: [{ kind: "text", from: ["Free shipping over €40"], to: ["Free shipping"] }] },
  ] }))!;
  assert.deepEqual(versionShown(overlap, plainText("Free shipping over €40 on every order")), { found: true, index: 0 });
  assert.deepEqual(versionShown(overlap, plainText("Free shipping on every order")), { found: true, index: 1 });
  // The original matched, but nothing is marked control: found, version unknown.
  const noControl = shownTest(row({ variations: [{ name: "B", control: false, share: 100, changes: [{ kind: "text", from: [SUPPLEMENT], to: [MULTIVITAMIN] }] }] }))!;
  assert.deepEqual(versionShown(noControl, plainText(SUPPLEMENT)), { found: true, index: null });
  assert.deepEqual(versionShown(sisterly, plainText("“Doctor   Formulated SUPPLEMENT for women”")), { found: true, index: 0 }, "quotes, spaces and case do not matter");
});

test("seen from a block: on the block, on its page, or elsewhere on the store", () => {
  assert.deepEqual(whereFor(sisterly, home(SUPPLEMENT)), { where: "block", captured: 0, headline: true });
  assert.deepEqual(whereFor(sisterly, { ...home("Our bestsellers"), text: "Our bestsellers Shop all" }), { where: "page", captured: null, headline: false });
  assert.deepEqual(whereFor(sisterly, { ...home(SUPPLEMENT), pageUrl: "https://sisterlylab.com/products/multi", pageType: "product" }), { where: "store", captured: null, headline: false },
    "the same headline on another page is not in the test");
  const queried = shownTest(row({ pages: [{ on: "query", match: "equals", value: "utm_source=ads" }] }))!;
  assert.equal(whereFor(queried, home(SUPPLEMENT)).where, "block", "a page the rules cannot place, but the block holds the changed text");
  assert.equal(whereFor(queried, home("Our bestsellers")).where, "store");
});

test("what a variation changes, as it may be shown: text and our own sentences, never class names, selectors, addresses or code", () => {
  const shown = changesShown([
    { kind: "class", on: "html", className: "ig-h1-b" },
    { kind: "text", from: [SUPPLEMENT], to: [MULTIVITAMIN] },
    { kind: "image", from: "https://cdn.shopify.com/a.jpg", to: "https://cdn.shopify.com/b.jpg" },
    { kind: "hide", selector: ".hero .badge" },
    { kind: "hide", selector: "#promo" },
    { kind: "redirect", from: "https://x.test/", to: "https://x.test/pages/landing-b" },
    { kind: "script" },
    { kind: "other", note: "anything a reader wrote" },
    { kind: "price" },
  ]);
  assert.deepEqual(shown, [
    { kind: "text", from: [SUPPLEMENT], to: [MULTIVITAMIN] },
    { kind: "note", text: "Swaps an image" },
    { kind: "note", text: "Hides part of the page" },
    { kind: "note", text: "Sends visitors to a different page" },
    { kind: "note", text: "Changes the page with its own code" },
    { kind: "note", text: "Changes part of the page" },
  ]);
  const long = changesShown([{ kind: "text", from: [], to: ["word ".repeat(100)] }]);
  assert.ok(long[0].kind === "text" && long[0].to[0].length <= 240 && long[0].to[0].endsWith("…"));
});

test("what a version does, in plain words: checked again here, never code, a selector or an address", () => {
  assert.equal(hexColor("#ABC"), "#aabbcc");
  assert.equal(hexColor(" #1A5E3A "), "#1a5e3a");
  for (const bad of ["red", "#12345", "#1a5e3a80", "url(x)", 7]) assert.equal(hexColor(bad), null, String(bad));
  assert.deepEqual(cleanDescribed({
    summary: "The add to cart button stays on screen (#1A5E3A).",
    items: [
      { part: "Add to cart button", change: "turns dark green #1a5e3a, with white text", colors: ["#fff", "javascript:alert(1)"] },
      { part: "The .hero__title heading", change: "grows", colors: [] },
      { part: "Banner", change: "links to https://x.test/sale", colors: [] },
      { part: "Banner", change: "runs document.querySelector('x')", colors: [] },
      { part: "Footer", change: "is hidden on <div> pages", colors: [] },
      { part: "Hero", change: "shows hero-b.webp instead", colors: [] },
      { part: "Hero", change: "is hidden by [data-ig=b]", colors: [] },
      { part: "", change: "no part", colors: [] },
      "not an item",
    ],
    pricing: false, hash: "a hash", model: "a model",
  }), {
    summary: "The add to cart button stays on screen.",
    items: [{ part: "Add to cart button", change: "turns dark green, with white text", colors: ["#ffffff", "#1a5e3a"] }],
  }, "a colour code leaves the words for the colours; an item with code, a selector, markup, a file or an address is dropped, not mended");
  assert.deepEqual(cleanDescribed({ summary: "Adds .is-sticky to the form", items: [{ part: "Add to cart button", change: "stays on screen", colors: [] }] }),
    { summary: "", items: [{ part: "Add to cart button", change: "stays on screen", colors: [] }] }, "a summary that reads as code is left empty");
  for (const nothing of [null, "words", [], { summary: "", items: [] }, { summary: "#main .hero", items: [] }]) assert.equal(cleanDescribed(nothing), null, JSON.stringify(nothing));
  const many = cleanDescribed({ summary: "word ".repeat(100), items: Array.from({ length: 20 }, (_, i) => ({ part: `Part ${i}`, change: "changes", colors: [] })) })!;
  assert.ok(many.summary.length <= DESCRIBED_LIMITS.summary && many.summary.endsWith("…"));
  assert.equal(many.items.length, DESCRIBED_LIMITS.items);
  for (const fine of ["The add-to-cart button reads \"Open 24/7\", e.g. on phones", "The #1 seller badge is hidden", "Text grows to 18px"]) {
    assert.equal(plainWords(fine, 300)?.text, fine, fine);
  }
});

test("a version described in plain words: the words stand in for the notes they say more than; text and another theme stay", () => {
  const described = {
    summary: "The add to cart button stays on screen as shoppers scroll.",
    items: [{ part: "Add to cart button", change: "sticks to the bottom of the screen", colors: ["#1a5e3a"] }],
  };
  const styled = shownTest(row({ variations: [
    { name: "Control", control: true, share: 50, changes: [], described: null },
    {
      name: "Sticky", control: false, share: 25,
      changes: [{ kind: "script" }, { kind: "style" }, { kind: "theme", theme: "1" }, { kind: "text", from: ["Buy"], to: ["Add to bag"] }],
      described: { ...described, pricing: false, hash: "a hash", model: "a model", at: "2026-12-08T10:00:00.000Z" },
    },
    { name: "Odd", control: false, share: 25, changes: [{ kind: "style" }], described: { summary: "Adds .sticky to the form", items: [] } },
  ] }))!;
  assert.deepEqual(styled.variations[1].described, described, "the words only: no hash, model or date");
  const [shown] = testsForBlock([styled], home("Our bestsellers"), now).tests;
  assert.deepEqual(shown.variations.map((v) => [v.name, v.described ?? null, v.changes]), [
    ["Control", null, []],
    ["Sticky", described, [{ kind: "note", text: "Shows a different theme" }, { kind: "text", from: ["Buy"], to: ["Add to bag"] }]],
    ["Odd", null, [{ kind: "note", text: "Restyles part of the page" }]],
  ]);
});

test("our words for where a test runs, and its name", () => {
  assert.deepEqual(pagesShown([]), ["Every page"]);
  assert.deepEqual(pagesShown([{ on: "path", match: "equals", value: "/" }]), ["Home page"]);
  assert.deepEqual(pagesShown([{ on: "url", match: "equals", value: "https://x.test/pages/about/" }, { on: "path", match: "starts-with", value: "/products/" }]), ["/pages/about", "Product pages"]);
  assert.deepEqual(pagesShown([{ on: "path", match: "starts-with", value: "/pages/faq-" }]), ["Pages under /pages/faq-"]);
  assert.equal(titleOf(shownTest(row({ pages: [{ on: "path", match: "starts-with", value: "/collections" }] }))!, false), "Copy test on collection pages");
  assert.deepEqual(pagesShown([{ on: "query", match: "equals", value: "utm_campaign=vip-friends" }]), ["Pages opened from certain links"], "a link's own words are not shown");
  assert.equal(titleOf(sisterly, true), "Headline test on the home page");
  assert.equal(titleOf(sisterly, false), "Copy test on the home page");
  assert.equal(titleOf(shownTest(row({ type: "theme", pages: [] }))!, false), "Theme test across the store");
  assert.equal(titleOf(shownTest(row({ type: "redirect", pages: [{ on: "path", match: "equals", value: "/products/multi" }] }))!, false), "Page test on /products/multi");
});

test("days seen live count the first and the last", () => {
  assert.equal(daysSeen(new Date("2026-12-04T08:00:00Z"), new Date("2026-12-04T23:00:00Z")), 1);
  assert.equal(daysSeen(new Date("2026-12-04T08:00:00Z"), new Date("2026-12-09T07:00:00Z")), 6);
});

test("the badge and the list: a live test anywhere on the store, or an ended one on this block or its page", () => {
  const onBlock = testsForBlock([sisterly], home(SUPPLEMENT), now);
  assert.deepEqual(onBlock.badge, { state: "live", where: "block" });
  assert.equal(onBlock.count, 1);
  const [t] = onBlock.tests;
  assert.deepEqual([t.title, t.tool, t.status, t.days, t.captured, t.pages], ["Headline test on the home page", "Intelligems", "live", 6, 0, ["Home page"]]);
  assert.deepEqual(t.audience, { countries: ["IE", "GB"], excludedCountries: [], devices: [], otherRules: 0 });
  assert.deepEqual(t.variations.map((v) => [v.name, v.control, v.share]), [["Control: Supplement", true, 50], ["Multivitamin", false, 50]]);
  const text = JSON.stringify(onBlock);
  assert.ok(!text.includes("ig-h1-b") && !text.includes("className"), "no class name leaves the server");

  const product = { ...home("Multi"), pageUrl: "https://sisterlylab.com/products/multi", pageType: "product" };
  assert.deepEqual(testsForBlock([sisterly], product, now).badge, { state: "live", where: "store" }, "a store testing elsewhere still gets the badge");
  const ended = shownTest(row({ status: "ended", ended_at: new Date("2026-12-12T08:00:00Z") }))!;
  assert.deepEqual(testsForBlock([ended], product, now), { badge: null, count: 0, tests: [] }, "an ended test elsewhere: no badge, nothing listed");
  const endedHere = testsForBlock([ended], home(MULTIVITAMIN), now);
  assert.deepEqual([endedHere.badge, endedHere.tests[0].days, endedHere.tests[0].captured], [{ state: "ended", where: "block" }, 6, 1], "an ended test ran from first seen live to last seen");

  // This block's test first, then the page's, then the rest; live before ended.
  const elsewhere = shownTest(row({ id: "b", pages: [{ on: "path", match: "starts-with", value: "/products/" }] }))!;
  const pageWide = shownTest(row({ id: "c", type: "theme", pages: [], variations: [{ name: "Old", control: true, share: 50, changes: [] }, { name: "New", control: false, share: 50, changes: [{ kind: "theme", theme: "Dawn 15" }] }] }))!;
  const many = testsForBlock([elsewhere, pageWide, { ...ended, id: "d" }, sisterly], home(SUPPLEMENT), now);
  assert.deepEqual(many.tests.map((x) => [x.id, x.where, x.status]), [[sisterly.id, "block", "live"], ["d", "block", "ended"], ["c", "page", "live"], ["b", "store", "live"]]);
  assert.ok(!JSON.stringify(many).includes("Dawn 15"), "a theme's name is not shown");
  const lots = Array.from({ length: MAX_TESTS + 3 }, (_, i) => ({ ...sisterly, id: `t${i}` }) as ShownTest);
  assert.equal(testsForBlock(lots, home(SUPPLEMENT), now).count, MAX_TESTS);
});

test("pictures Blimp made of each version: on the block they show, or the page's first, with the version the capture saw", () => {
  // As ab_version_shots_shown gives them: our ids only. The view's variations carry our id for each version.
  const ids = { control: "a0000000-0000-4000-8000-00000000000a", variation: "b0000000-0000-4000-8000-00000000000b" };
  const pictured = shownTest(row({ variations: (row().variations as Record<string, unknown>[]).map((v, i) => ({ ...v, id: i ? ids.variation : ids.control })) }))!;
  assert.deepEqual(pictured.variations.map((v) => v.id), [ids.control, ids.variation]);
  assert.equal(sisterly.variations[0].id, null, "a row without ids reads as before");
  const shot = (blockId: string, blockIndex: number, variationId: string, captured: boolean, n: number, headline: string | null = null) => versionShot({
    block_id: blockId, block_index: blockIndex, block_headline: headline, test_id: pictured.id, variation_id: variationId, captured,
    image_key: `/sisterlylab.com/home/versions/d-0${blockIndex}-6606d517-${n}.webp`, thumbnail_key: `/sisterlylab.com/home/versions/d-0${blockIndex}-6606d517-${n}_thumb.webp`, image_width: 2880, image_height: 874,
  })!;
  assert.equal(versionShot({ block_id: "x", test_id: pictured.id, variation_id: ids.control, image_key: "" }), null, "no picture, no shot");
  assert.equal(versionShot({ block_id: 7, test_id: pictured.id, variation_id: ids.control, image_key: "/a.webp" }), null);
  const hero = [shot("hero", 1, ids.control, false, 1, SUPPLEMENT), shot("hero", 1, ids.variation, true, 2, SUPPLEMENT)];
  const other = [shot("banner", 4, ids.control, false, 1), shot("banner", 4, ids.variation, true, 2)];

  // The hero, whose text reads as the control (Supplement), but the capture recorded that it showed the variation.
  const facts = { ...home(SUPPLEMENT), blockId: "hero", shots: [...other, ...hero] };
  const [t] = testsForBlock([pictured], facts, now).tests;
  assert.equal(t.where, "block");
  assert.equal(t.captured, 1, "the capture's own record beats the block's text");
  assert.deepEqual(t.variations.map((v) => v.picture), [
    { src: "/sisterlylab.com/home/versions/d-01-6606d517-1.webp", thumb: "/sisterlylab.com/home/versions/d-01-6606d517-1_thumb.webp", width: 2880, height: 874 },
    { src: "/sisterlylab.com/home/versions/d-01-6606d517-2.webp", thumb: "/sisterlylab.com/home/versions/d-01-6606d517-2_thumb.webp", width: 2880, height: 874 },
  ], "the block's own pictures");

  // Another block of the page: the test is on the page, and its pictures are those of the first block it changes.
  const footer = { ...home("Join our newsletter"), blockId: "footer", shots: [...other, ...hero] };
  const [p] = testsForBlock([pictured], footer, now).tests;
  assert.equal(p.where, "page");
  assert.equal(p.captured, 1);
  assert.match(p.variations[1].picture!.src, /d-01-/);
  assert.equal(p.title, t.title, "one name on every block of the page: from the headline the pictures show");
  assert.equal(t.title, "Headline test on the home page");
  const [q] = testsForBlock([pictured], { ...footer, shots: other }, now).tests;
  assert.equal(q.title, "Copy test on the home page", "pictures of a block whose headline the test leaves alone: named as before");
  // A picture proves the test changes the block, even when no text of it was read.
  const silent = shownTest(row({ variations: [{ id: ids.control, name: "A", control: true, share: 50, changes: [] }, { id: ids.variation, name: "B", control: false, share: 50, changes: [{ kind: "class", on: "html", className: "ig-x" }] }] }))!;
  const [s] = testsForBlock([silent], { ...home("A lifestyle photo"), blockId: "banner", shots: other }, now).tests;
  assert.deepEqual([s.where, s.captured, s.variations.every((v) => v.picture !== null)], ["block", 1, true]);
  // Pictures of another test, or none: nothing changes.
  const [n] = testsForBlock([pictured], { ...home(SUPPLEMENT), blockId: "hero", shots: hero.map((h) => ({ ...h, testId: "another" })) }, now).tests;
  assert.deepEqual([n.captured, n.variations.map((v) => v.picture)], [0, [null, null]]);
  assert.ok(!JSON.stringify(t).includes("ig-h1-b"), "still no class name");
});

test("pictures from an earlier capture of the page stay: after the page is captured again, and after the test is over", () => {
  const ids = { control: "a0000000-0000-4000-8000-00000000000a", variation: "b0000000-0000-4000-8000-00000000000b" };
  const variations = (row().variations as Record<string, unknown>[]).map((v, i) => ({ ...v, id: i ? ids.variation : ids.control }));
  const ended = shownTest(row({ status: "ended", ended_at: new Date("2026-12-12T08:00:00Z"), variations }))!;
  // As the block panel's query gives them: each with the capture it was made in.
  const shot = (capture: string, capturedAt: string, blockId: string, variationId: string, captured: boolean) => versionShot({
    block_id: blockId, block_index: blockId.startsWith("hero") ? 1 : 5, block_headline: SUPPLEMENT, capture_id: capture, captured_at: new Date(capturedAt),
    test_id: ended.id, variation_id: variationId, captured, image_key: `/sisterlylab.com/home/versions/${capture}-${variationId.slice(0, 1)}.webp`, thumbnail_key: null, image_width: 2880, image_height: 874,
  })!;
  const older = [shot("c1", "2026-12-04T09:00:00Z", "hero-c1", ids.control, true), shot("c1", "2026-12-04T09:00:00Z", "hero-c1", ids.variation, false)];
  // The newest capture that pictured it recorded that the hero showed the control.
  const newer = [shot("c2", "2026-12-08T09:00:00Z", "hero-c2", ids.control, true), shot("c2", "2026-12-08T09:00:00Z", "hero-c2", ids.variation, false)];
  // The hero of a capture made after the test ended, which shows the multivitamin and has no picture of its own.
  const hero: BlockFacts = {
    ...home(MULTIVITAMIN), blockId: "hero-c3", captureId: "c3", capturedAt: "2026-12-20T09:00:00.000Z", shots: [...older, ...newer],
    counterparts: new Map([["c1", "hero-c1"], ["c2", "hero-c2"]]),
  };
  const shown = testsForBlock([ended], hero, now);
  const [t] = shown.tests;
  assert.equal(t.where, "block", "the block standing for this one in that capture was pictured");
  assert.equal(t.picturedAt, "2026-12-08T09:00:00.000Z", "the newest capture that pictured it");
  assert.deepEqual(t.variations.map((v) => v.picture?.src), ["/sisterlylab.com/home/versions/c2-a.webp", "/sisterlylab.com/home/versions/c2-b.webp"]);
  assert.equal(t.captured, 1, "what that capture saw says nothing of this block's screenshot: its text does");
  assert.equal(shown.badge?.where, "block");

  // Another block of the page: the test is on its page, with the same pictures and date.
  const [p] = testsForBlock([ended], { ...hero, ...home("Join our newsletter"), blockId: "footer-c3", counterparts: new Map([["c2", "footer-c2"]]) }, now).tests;
  assert.deepEqual([p.where, p.picturedAt, p.variations[1].picture?.src], ["page", "2026-12-08T09:00:00.000Z", "/sisterlylab.com/home/versions/c2-b.webp"]);

  // The block's own capture pictured it too: its own pictures and its own record, and no date.
  const own = [shot("c3", "2026-12-20T09:00:00Z", "hero-c3", ids.control, false), shot("c3", "2026-12-20T09:00:00Z", "hero-c3", ids.variation, true)];
  const [o] = testsForBlock([ended], { ...hero, ...home(SUPPLEMENT), shots: [...newer, ...own] }, now).tests;
  assert.deepEqual([o.where, o.picturedAt, o.captured, o.variations[0].picture?.src], ["block", undefined, 1, "/sisterlylab.com/home/versions/c3-a.webp"]);

  // Without its capture's id (the wall's index), every picture is taken as the block's own capture's, as before.
  const wall = testsForBlock([ended], { ...home(SUPPLEMENT), blockId: "hero-c2", shots: newer }, now).tests[0];
  assert.deepEqual([wall.where, wall.picturedAt, wall.captured], ["block", undefined, 0]);
});

test("the store page's tab: every test over time, pictured from the newest capture, else found by the text it changes", () => {
  const ids = { control: "a0000000-0000-4000-8000-00000000000a", variation: "b0000000-0000-4000-8000-00000000000b" };
  const pictured = shownTest(row({ variations: (row().variations as Record<string, unknown>[]).map((v, i) => ({ ...v, id: i ? ids.variation : ids.control })) }))!;
  // As the store's query gives them: where each picture was made, as well as what it is.
  const at = (capture: string, capturedAt: string, viewport: string, blockId: string, variationId: string, captured: boolean) => versionShot({
    block_id: blockId, block_index: 2, block_headline: SUPPLEMENT, viewport, capture_id: capture, captured_at: new Date(capturedAt),
    page_url: "https://sisterlylab.com/", page_type: "home", test_id: pictured.id, variation_id: variationId, captured,
    image_key: `/${capture}/${viewport}/${variationId === ids.control ? "a" : "b"}.webp`, thumbnail_key: null, image_width: 2880, image_height: 1322,
  })!;
  const older = [at("c1", "2026-12-01T10:00:00Z", "desktop", "old-hero", ids.control, true), at("c1", "2026-12-01T10:00:00Z", "desktop", "old-hero", ids.variation, false)];
  const newer = [
    at("c2", "2026-12-04T10:00:00Z", "mobile", "m-hero", ids.control, false), at("c2", "2026-12-04T10:00:00Z", "mobile", "m-hero", ids.variation, true),
    at("c2", "2026-12-04T10:00:00Z", "desktop", "d-hero", ids.control, false), at("c2", "2026-12-04T10:00:00Z", "desktop", "d-hero", ids.variation, true),
  ];
  const site = testsForSite("sisterlylab.com", [pictured], [...older, ...newer], [], now);
  assert.deepEqual([site.host, site.count, site.live], ["sisterlylab.com", 1, 1]);
  const [t] = site.tests;
  assert.deepEqual(t.block, { blockId: "d-hero", pageUrl: "https://sisterlylab.com/", pageType: "home", viewport: "desktop", capturedAt: "2026-12-04T10:00:00.000Z" }, "the newest capture, at desktop width");
  assert.deepEqual(t.variations.map((v) => v.picture?.src), ["/c2/desktop/a.webp", "/c2/desktop/b.webp"]);
  assert.equal(t.captured, 1, "the version that capture recorded, not an older one's");
  assert.equal(t.title, "Headline test on the home page", "named from the pictured block's headline, as the block panel names it");
  assert.ok(!("where" in t), "seen from the store, a test is nowhere in particular");
  const phone = testsForSite("sisterlylab.com", [pictured], newer.filter((s) => s.viewport === "mobile"), [], now).tests[0];
  assert.equal(phone.block?.viewport, "mobile", "a test pictured on phones only shows the phone pictures");

  // No picture: the first live block, desktop first, on a page the test runs on, that holds a text it changes.
  const blocks = [
    storeBlock({ id: "about", block_index: 1, viewport: "desktop", page_url: "https://sisterlylab.com/pages/about", page_type: "page", headline: SUPPLEMENT, text: null, captured_at: "2026-12-04T10:00:00Z" })!,
    storeBlock({ id: "hero", block_index: 2, viewport: "desktop", page_url: "https://sisterlylab.com/", page_type: "home", headline: MULTIVITAMIN, text: "Shop now", captured_at: new Date("2026-12-04T10:00:00Z") })!,
  ];
  assert.equal(storeBlock({ id: "x", block_index: 1, viewport: "tablet", page_url: "/", page_type: "home", captured_at: "2026-12-04T10:00:00Z" }), null);
  const [u] = testsForSite("sisterlylab.com", [sisterly], [], blocks, now).tests;
  assert.equal(u.block?.blockId, "hero", "the about page is not one the test runs on");
  assert.equal(u.captured, 1, "the block reads as the variation");
  assert.equal(u.title, "Headline test on the home page");
  assert.ok(u.variations.every((v) => v.picture === null));
  const [n] = testsForSite("sisterlylab.com", [sisterly], [], [], now).tests;
  assert.deepEqual([n.block, n.captured, n.title], [null, null, "Copy test on the home page"], "nothing to go on: the test is still listed");

  // Live ones first, the newest first; then ended ones, the most recently seen first.
  const ended = (id: string, first: string, last: string) =>
    shownTest(row({ id, status: "ended", first_live_at: new Date(first), last_seen_at: new Date(last), ended_at: new Date(last) }))!;
  const all = testsForSite("sisterlylab.com", [ended("e1", "2026-11-01T00:00:00Z", "2026-11-17T00:00:00Z"), shownTest(row({ id: "l1", first_live_at: new Date("2026-10-01T00:00:00Z") }))!,
    ended("e2", "2026-11-10T00:00:00Z", "2026-11-27T00:00:00Z"), sisterly], [], [], now);
  assert.deepEqual(all.tests.map((x) => x.id), [sisterly.id, "l1", "e2", "e1"]);
  assert.deepEqual([all.count, all.live], [4, 2]);
  assert.deepEqual(all.tests.map((x) => x.days), [6, 70, 18, 17]);
  assert.ok(!JSON.stringify(all).includes("ig-h1-b") && !JSON.stringify(site).includes("ig-h1-b"), "never a class name");
});

test("the library's page: every store's tests by kind of page, industry and type, the newest first", () => {
  // Kinds of page, read from the rules as a block's page is.
  const rule = (match: string, value: string, on = "path") => ({ on: on as "path", match, value });
  assert.deepEqual(pageKindsOf([]), ["every"], "no rule: every page");
  assert.deepEqual(pageKindsOf([rule("equals", "/")]), ["home"]);
  assert.deepEqual(pageKindsOf([rule("starts-with", "/products/")]), ["product"]);
  assert.deepEqual(pageKindsOf([rule("starts-with", "/collections")]), ["collection"]);
  assert.deepEqual(pageKindsOf([rule("equals", "/"), rule("starts-with", "/products/")]), ["home", "product"]);
  assert.deepEqual(pageKindsOf([rule("equals", "https://www.x.test/cart", "url")]), ["cart"]);
  assert.deepEqual(pageKindsOf([rule("equals", "/pages/about")]), ["other"]);
  assert.deepEqual(pageKindsOf([rule("not-equals", "/cart")]), ["home", "collection", "product"], "every page but the cart");
  assert.deepEqual(pageKindsOf([rule("contains", "/")]), ["every"], "a rule every page meets");
  assert.deepEqual(pageKindsOf([rule("equals", "chosen products", "product")]), ["product"], "chosen products are product pages");
  assert.deepEqual(pageKindsOf([rule("contains", "utm_source=news", "query")]), ["other"]);

  // The query, from the page's address: anything unknown is left out, a price test is never a filter.
  const none0 = { status: "live", industry: null, platform: null, page: null, block: null, type: null, offset: 0 };
  assert.deepEqual(libraryQuery(new URLSearchParams("")), none0);
  assert.deepEqual(libraryQuery(new URLSearchParams("status=ended&industry=health&platform=shopify&page=product&block=hero&type=redirect&offset=24")),
    { status: "ended", industry: "health", platform: "shopify", page: "product", block: "hero", type: "redirect", offset: 24 });
  assert.deepEqual(libraryQuery(new URLSearchParams("status=all&page=checkout&type=price&offset=-5&platform=%20%20")), none0);
  assert.equal(libraryQuery(new URLSearchParams("offset=99999")).offset, MAX_LIBRARY_TESTS);
  assert.equal(libraryQuery(new URLSearchParams(`block=${"x".repeat(80)}`)).block, "x".repeat(60), "a block type is cut short, not trusted");

  // Rows as the query gives them: the test, and its store's row.
  const store = (id: string, host: string, industry: string | null, brand: string | null = null, platform: string | null = null) => ({ site_id: id, site_host: host, brand, industry, platform });
  const at = (iso: string) => new Date(iso);
  const lib = (over: Record<string, unknown>, s: Record<string, unknown>) => libraryRow({ ...row(over), ...s })!;
  const a = lib({}, store("s1", "sisterlylab.com", "health", "Sisterly", "shopify"));
  const b = lib({ id: "b", pages: [rule("starts-with", "/products/")], first_live_at: at("2026-11-28T08:00:00Z") }, store("s2", "www.myzoobox.com", "toys", null, "bigcommerce"));
  const c = lib({ id: "c", type: "redirect", pages: [], first_live_at: at("2026-12-01T08:00:00Z") }, store("s3", "brand.test", "apparel", "Brand"));
  const d = lib({ id: "d", status: "ended", first_live_at: at("2026-11-01T08:00:00Z"), last_seen_at: at("2026-11-20T08:00:00Z"), ended_at: at("2026-11-23T08:00:00Z") }, store("s1", "sisterlylab.com", "health", "Sisterly", "shopify"));
  const e = lib({ id: "e", type: "theme", status: "ended", pages: [], first_live_at: at("2026-11-10T08:00:00Z"), last_seen_at: at("2026-11-25T08:00:00Z"), ended_at: at("2026-11-28T08:00:00Z") }, store("s2", "www.myzoobox.com", "toys", null, "bigcommerce"));
  assert.deepEqual(b.store, { siteId: "s2", host: "www.myzoobox.com", brand: "www.myzoobox.com", industry: "toys", platform: "bigcommerce" }, "the store's own host, for its page; no brand, its host");
  assert.equal(c.store.platform, null, "no platform recorded: none");
  assert.equal(libraryRow({ ...row({ type: "price" }), ...store("s1", "sisterlylab.com", "health") }), null, "a price test is never listed");
  assert.equal(libraryRow(row()), null, "a test without its store is not listed");
  const rows = [e, b, d, a, c];
  const ask = (over: Partial<LibraryQuery> = {}) => libraryList(rows, { status: "live", industry: null, page: null, type: null, offset: 0, ...over });

  const live = ask();
  assert.deepEqual(live.matched.map((r) => r.test.id), [a.test.id, "c", "b"], "live: the newest started first");
  assert.deepEqual([live.totals, live.count], [{ live: 3, ended: 2 }, 3]);
  assert.deepEqual(live.facets, {
    industry: [{ value: "apparel", count: 1 }, { value: "health", count: 1 }, { value: "toys", count: 1 }],
    platform: [{ value: "bigcommerce", count: 1 }, { value: "shopify", count: 1 }],
    page: [{ value: "home", count: 1 }, { value: "product", count: 1 }, { value: "every", count: 1 }],
    block: [],
    type: [{ value: "content", count: 2 }, { value: "redirect", count: 1 }],
  });
  assert.deepEqual(ask({ platform: "shopify" }).matched.map((r) => r.test.id), [a.test.id], "the store's platform");
  assert.deepEqual(ask({ platform: "shopify" }).facets.platform.length, 2, "its own values counted without it");

  // The block a test changes, by the type the wall gives it (server/ab-tests.ts, abIndex): a test with none on the
  // wall (here the redirect test) is in no block's count, and passes no block filter.
  const types = new Map([[a.test.id, "hero"], ["b", "product-info"], ["d", "hero"]]);
  const byBlock = (over: Partial<LibraryQuery> = {}) => libraryList(rows, { status: "live", industry: null, page: null, type: null, offset: 0, ...over }, types);
  assert.deepEqual(byBlock().facets.block, [{ value: "hero", count: 1 }, { value: "product-info", count: 1 }]);
  const heroes = byBlock({ block: "hero" });
  assert.deepEqual([heroes.matched.map((r) => r.test.id), heroes.totals], [[a.test.id], { live: 1, ended: 1 }]);
  assert.deepEqual(heroes.facets.page, [{ value: "home", count: 1 }], "the other filters count with it");
  assert.deepEqual(byBlock({ block: "hero", industry: "toys" }).facets.block, [{ value: "product-info", count: 1 }, { value: "hero", count: 0 }],
    "the block chosen stays in its list, with none left");
  assert.equal(ask({ block: "hero" }).count, 0, "without the wall's blocks, no test passes a block filter");
  const health = ask({ industry: "health" });
  assert.deepEqual(health.matched.map((r) => r.test.id), [a.test.id]);
  assert.equal(health.facets.industry.length, 3, "a filter's own values are counted without it, so another can be chosen");
  assert.deepEqual(health.facets.page, [{ value: "home", count: 1 }], "the others' values are counted with it");
  assert.deepEqual(health.totals, { live: 1, ended: 1 }, "the switch counts with the filters too");
  assert.deepEqual(ask({ page: "product" }).matched.map((r) => r.test.id), ["b"]);
  assert.deepEqual(ask({ page: "every" }).matched.map((r) => r.test.id), ["c"]);
  assert.deepEqual(ask({ type: "redirect" }).matched.map((r) => r.test.id), ["c"]);
  const none = ask({ industry: "beauty", page: "cart" });
  assert.deepEqual([none.count, none.totals], [0, { live: 0, ended: 0 }]);
  assert.deepEqual([none.facets.industry.find((f) => f.value === "beauty"), none.facets.page.at(-1)], [{ value: "beauty", count: 0 }, { value: "cart", count: 0 }],
    "a value chosen stays in its list, with none left, so the filter still shows it");
  assert.deepEqual(ask({ status: "ended" }).matched.map((r) => r.test.id), ["e", "d"], "ended: the most recently seen first");
  // One store's tests (the MCP server's `store`): its host as typed, with or without www., and the switch counts only its own.
  const zoo = ask({ host: " MyZooBox.com " });
  assert.deepEqual([zoo.matched.map((r) => r.test.id), zoo.totals], [["b"], { live: 1, ended: 1 }]);
  assert.deepEqual(ask({ host: "www.sisterlylab.com", status: "ended" }).matched.map((r) => r.test.id), ["d"]);
  assert.equal(ask({ host: "wwwsisterlylab.com" }).count, 0, "only a leading 'www.' is dropped");
  assert.equal(ask({ host: "lab.com" }).count, 0, "the whole host, not a part of it");

  // Shown as the store page's tab shows the test, with its store and never its site id or a class name.
  const hero = storeBlock({ id: "hero", block_index: 2, viewport: "desktop", page_url: "https://sisterlylab.com/", page_type: "home", headline: MULTIVITAMIN, text: "Shop now", captured_at: "2026-12-04T10:00:00Z" })!;
  const shown = libraryTestShown(a, [], [hero], now);
  assert.deepEqual(shown.store, { host: "sisterlylab.com", brand: "Sisterly", industry: "health" });
  assert.deepEqual([shown.title, shown.block?.blockId, shown.captured, shown.days], ["Headline test on the home page", "hero", 1, 6]);
  assert.ok(!JSON.stringify(shown).includes("s1") && !JSON.stringify(shown).includes("ig-h1-b"));
});

test("what the store kept once a test ended: our first capture of its pages after the end, by the text it shows", () => {
  const later = new Date("2026-12-20T12:00:00Z");
  const ended = shownTest(row({ id: "e-shipped", status: "ended", last_seen_at: new Date("2026-12-07T08:00:00Z"), ended_at: new Date("2026-12-10T08:00:00Z") }))!;
  const after = (id: string, at: string, text: string, over: Record<string, unknown> = {}) => storeBlock({
    id, block_index: 2, viewport: "desktop", page_url: "https://sisterlylab.com/", page_type: "home", headline: SUPPLEMENT, text, captured_at: at, ...over,
  })!;

  // The versions a block's shown text holds.
  assert.deepEqual([...versionsIn(ended, plainText(`${MULTIVITAMIN} Shop now`))], [1]);
  assert.deepEqual([...versionsIn(ended, plainText(SUPPLEMENT))], [0]);
  assert.deepEqual([...versionsIn(ended, plainText(`${SUPPLEMENT} ${MULTIVITAMIN}`))].sort(), [0, 1]);
  assert.equal(versionsIn(ended, plainText("Shop now")).size, 0);
  const longer = shownTest(row({ variations: [{ name: "A", control: true, share: 50, changes: [] },
    { name: "B", control: false, share: 50, changes: [{ kind: "text", from: ["Free shipping"], to: ["Free shipping over €40"] }] }] }))!;
  assert.deepEqual([...versionsIn(longer, plainText("Free shipping over €40 on every order"))], [1], "a text inside a longer one is the longer one's");
  assert.deepEqual([...versionsIn(longer, plainText("Free shipping on every order"))], [0]);

  // Shipped: the first capture after the end shows the variation. Kept: it shows the original.
  assert.deepEqual(outcomeOf(ended, [after("hero", "2026-12-12T10:00:00Z", `${MULTIVITAMIN} Shop now`)]), {
    kind: "shipped", variation: 1,
    block: { blockId: "hero", pageUrl: "https://sisterlylab.com/", pageType: "home", viewport: "desktop", capturedAt: "2026-12-12T10:00:00.000Z" },
  });
  const kept = outcomeOf(ended, [after("hero", "2026-12-12T10:00:00Z", SUPPLEMENT)]);
  assert.deepEqual([kept?.kind, kept?.variation], ["kept", 0]);
  assert.equal(outcomeOf(ended, [after("later", "2027-01-20T10:00:00Z", MULTIVITAMIN), after("hero", "2026-12-12T10:00:00Z", SUPPLEMENT)])?.kind, "kept",
    "each page's first capture after the end: a later one may show what the store did next");
  const noControl = shownTest(row({ id: "e-nc", status: "ended", ended_at: new Date("2026-12-10T08:00:00Z"),
    variations: [{ name: "B", control: false, share: 100, changes: [{ kind: "text", from: [SUPPLEMENT], to: [MULTIVITAMIN] }] }] }))!;
  const original = outcomeOf(noControl, [after("hero", "2026-12-12T10:00:00Z", SUPPLEMENT)]);
  assert.deepEqual([original?.kind, original?.variation], ["kept", null], "the original, when no version is marked control");

  // Nothing to say.
  assert.equal(outcomeOf(ended, [after("hero", "2026-12-09T10:00:00Z", MULTIVITAMIN)]), null, "captured before the test was marked ended: it was dealt a version");
  assert.equal(outcomeOf(ended, [after("hero", "2027-03-15T10:00:00Z", MULTIVITAMIN)]), null, "more than OUTCOME_WITHIN_DAYS after");
  assert.equal(outcomeOf(ended, [after("about", "2026-12-12T10:00:00Z", MULTIVITAMIN, { page_url: "https://sisterlylab.com/pages/about", page_type: "page" })]), null,
    "a page the test did not run on");
  assert.equal(outcomeOf(ended, [after("hero", "2026-12-12T10:00:00Z", "Shop now", { headline: MULTIVITAMIN })]), null, "only shown text counts: a headline can hold a hidden version");
  assert.equal(outcomeOf(ended, [after("hero", "2026-12-12T10:00:00Z", `${SUPPLEMENT} or ${MULTIVITAMIN}`)]), null, "a block that shows both");
  assert.equal(outcomeOf(ended, [after("hero", "2026-12-12T10:00:00Z", MULTIVITAMIN), after("m-hero", "2026-12-12T10:00:00Z", SUPPLEMENT, { viewport: "mobile" })]), null,
    "blocks that disagree");
  assert.equal(outcomeOf(sisterly, [after("hero", "2026-12-12T10:00:00Z", MULTIVITAMIN)]), null, "a live test has kept nothing yet");

  // The block that came out of it says so on its badge, unless a live test changes the block itself.
  const afterBy = new Map([[ended.id, [after("hero", "2026-12-12T10:00:00Z", `${MULTIVITAMIN} Shop now`)]]]);
  const hero: BlockFacts = { pageUrl: "https://sisterlylab.com/", pageType: "home", headline: MULTIVITAMIN, text: `${MULTIVITAMIN} Shop now`, blockId: "hero", capturedAt: "2026-12-12T10:00:00.000Z" };
  const fromIt = testsForBlock([ended], hero, later, afterBy);
  assert.deepEqual([fromIt.badge, fromIt.tests[0].outcome?.kind], [{ state: "shipped", where: "block" }, "shipped"]);
  assert.deepEqual(testsForBlock([ended], { ...hero, capturedAt: "2026-12-05T10:00:00.000Z" }, later, afterBy).badge, { state: "ended", where: "block" },
    "captured while the test ran: that block was dealt the version");
  const elsewhere = shownTest(row({ id: "l-products", pages: [{ on: "path", match: "starts-with", value: "/products/" }] }))!;
  assert.deepEqual(testsForBlock([elsewhere, ended], hero, later, afterBy).badge, { state: "shipped", where: "block" }, "a live test on other pages does not hide it");
  assert.deepEqual(testsForBlock([sisterly, ended], hero, later, afterBy).badge, { state: "live", where: "block" }, "a live test of this very block comes first");

  // The store's tab and the library's page say it too; a test with nothing after it says nothing.
  const [onTab] = testsForSite("sisterlylab.com", [ended], [], [], later, afterBy).tests;
  assert.deepEqual([onTab.outcome?.kind, onTab.outcome?.block.blockId], ["shipped", "hero"]);
  assert.equal(testsForSite("sisterlylab.com", [ended], [], [], later).tests[0].outcome, null);
  const inLibrary = libraryTestShown({ test: ended, store: { siteId: "s1", host: "sisterlylab.com", brand: "Sisterly", industry: "health" } }, [], [], later, afterBy.get(ended.id));
  assert.equal(inLibrary.outcome?.variation, 1);
});

test("the words two versions share, and the words that differ", () => {
  assert.deepEqual(wordDiff(SUPPLEMENT, MULTIVITAMIN), { head: "Doctor Formulated ", a: "Supplement", b: "Multivitamin", tail: " for Women" });
  assert.deepEqual(wordDiff("Shop now", "Shop now"), { head: "Shop now", a: "", b: "", tail: "" });
  assert.deepEqual(wordDiff("Free shipping over €40", "Free shipping"), { head: "Free shipping", a: " over €40", b: "", tail: "" });
});

test("how a store tests: how many went live each quarter, how long they ran, what it kept, what they change and where", () => {
  const at = (iso: string) => new Date(iso);
  const ended = (id: string, first: string, last: string, over: Record<string, unknown> = {}) =>
    shownTest(row({ id, status: "ended", first_live_at: at(first), last_seen_at: at(last), ended_at: at(last), ...over }))!;
  const tests = [
    sisterly,
    shownTest(row({ id: "l1", type: "redirect", pages: [], first_live_at: at("2026-10-01T00:00:00Z") }))!,
    ended("e1", "2026-07-01T00:00:00Z", "2026-07-10T00:00:00Z"),
    ended("e2", "2026-08-01T00:00:00Z", "2026-08-20T00:00:00Z", { pages: [{ on: "path", match: "starts-with", value: "/products/" }] }),
    ended("e3", "2024-12-01T00:00:00Z", "2024-12-31T00:00:00Z"),
  ];
  const site = testsForSite("sisterlylab.com", tests, [], [], now);
  assert.deepEqual(site.summary, {
    since: "2024-12-01T00:00:00.000Z",
    // The last eight quarters, this one last: the oldest test is older than that, so it is in none of them.
    quarters: [
      { quarter: "2025-Q1", started: 0 }, { quarter: "2025-Q2", started: 0 }, { quarter: "2025-Q3", started: 0 }, { quarter: "2025-Q4", started: 0 },
      { quarter: "2026-Q1", started: 0 }, { quarter: "2026-Q2", started: 0 }, { quarter: "2026-Q3", started: 2 }, { quarter: "2026-Q4", started: 2 },
    ],
    ended: { count: 3, medianDays: 20, shipped: 0, kept: 0 },
    kinds: [{ value: "copy", count: 4 }, { value: "page", count: 1 }],
    pages: [{ value: "home", count: 3 }, { value: "product", count: 1 }, { value: "every", count: 1 }],
  });
  assert.equal(testsForSite("sisterlylab.com", [], [], [], now).summary, null, "no test, no summary");

  // What the store kept, from each ended test's outcome; the middle of an even count is the mean of the two, rounded.
  const listed = (status: "live" | "ended", firstLiveAt: string, days: number, kept: "shipped" | "kept" | null = null) => ({
    shown: { status, firstLiveAt, days, outcome: kept && { kind: kept } } as unknown as SiteTestShown,
    kind: "image" as const,
    pages: ["product" as const, "cart" as const],
  });
  const s = storeSummary([listed("ended", "2026-11-01T00:00:00Z", 10, "shipped"), listed("ended", "2026-11-02T00:00:00Z", 21, "kept"), listed("live", "2026-11-03T00:00:00Z", 7)], now)!;
  assert.deepEqual(s.ended, { count: 2, medianDays: 16, shipped: 1, kept: 1 }, "a live test has no length yet");
  assert.deepEqual(s.quarters, [{ quarter: "2026-Q4", started: 3 }], "testing since this quarter: just this one");
  assert.deepEqual([s.kinds, s.pages], [[{ value: "image", count: 3 }], [{ value: "product", count: 3 }, { value: "cart", count: 3 }]]);
  assert.deepEqual(storeSummary([listed("live", "2026-11-03T00:00:00Z", 7)], now)!.ended, { count: 0, medianDays: null, shipped: 0, kept: 0 });
  assert.equal(storeSummary([], now), null);
  // Calendar quarters in UTC, across a year's end.
  assert.deepEqual([quarterOf(at("2026-03-31T23:59:59Z")), quarterOf(at("2026-04-01T00:00:00Z"))], ["2026-Q1", "2026-Q2"]);
  assert.deepEqual(storeSummary([listed("live", "2025-11-15T00:00:00Z", 1)], at("2026-02-01T00:00:00Z"))!.quarters.map((q) => q.quarter), ["2025-Q4", "2026-Q1"]);
});

test("the wall's A/B test filter: blocks a live test changes, else blocks an ended one changed", () => {
  const done = shownTest(row({ id: "done", status: "ended", last_seen_at: new Date("2026-12-06T08:00:00Z"), ended_at: new Date("2026-12-06T08:00:00Z") }))!;
  const hero = home(MULTIVITAMIN);
  const other = { ...home("Our bestsellers"), text: "Our bestsellers Shop all" };
  const elsewhere = { ...home(SUPPLEMENT), pageUrl: "https://sisterlylab.com/products/multi", pageType: "product" };
  assert.equal(changesBlock(sisterly, hero), true, "the block holds a version's text");
  assert.equal(changesBlock(sisterly, other), false, "on the test's page, but not a block it changes");
  assert.equal(changesBlock(sisterly, elsewhere), false, "the same text on a page the test does not run on");
  assert.deepEqual([blockState([sisterly], hero), blockState([done], hero), blockState([done, sisterly], hero)], ["live", "ended", "live"]);
  assert.deepEqual([blockState([sisterly, done], other), blockState([], hero)], [null, null]);
});
