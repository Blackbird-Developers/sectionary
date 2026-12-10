// npm test (web): the A/B tests review at /review/ab (lib/ab-review.ts), no database. The tests are made up, shaped
// like the live ones of 10 Dec 2026 (a redirect, a theme, a text the store fills in, a test with no changes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AbReviewError, audienceOf, cleanAnswer, countsOf, deviceNote, ideaOf, inPile, linksOf, pageOf, reviewList, reviewTest, whereOf } from "../lib/ab-review.ts";
import { abTile, AREA_ORDER, AREAS } from "../lib/review-steps.ts";
import type { AbChange } from "../contracts/ab-tests.ts";

const home = "https://www.shop.test/";
const v = (id: string, changes: AbChange[], control = false, summary: string | null = null) => ({ id, name: id, control, share: 50, changes, summary });

test("the page to open: the page a rule names, else the home page; product rules say to open a product", () => {
  assert.deepEqual(pageOf([{ on: "path", match: "equals", value: "/pages/itch-lp" }], home), { url: "https://www.shop.test/pages/itch-lp", note: null });
  assert.deepEqual(pageOf([{ on: "path", match: "equals", value: "https://shop.test/pages/foundation-shade-finder" }], home).url, "https://shop.test/pages/foundation-shade-finder");
  assert.deepEqual(pageOf([{ on: "path", match: "contains", value: "/pages/science" }], home).url, "https://www.shop.test/pages/science");
  assert.deepEqual(pageOf([{ on: "path", match: "doesNotStartWith", value: "/a/" }], home), { url: home, note: null }, "a rule that leaves pages out names none");
  assert.match(pageOf([{ on: "product", match: "equals", value: "123" }], home).note ?? "", /product pages/);
  assert.deepEqual(pageOf([], home), { url: home, note: null });
  assert.deepEqual(pageOf([{ on: "path", match: "contains", value: "products/thick-full-hair-system" }], home), { url: `${home}products/thick-full-hair-system`, note: null }, "a product path with no slash in front is that page");
  assert.deepEqual(pageOf([{ on: "path", match: "contains", value: "hydro" }], home), { url: home, note: "It runs on pages with “hydro” in the address: open one of them." });
  assert.deepEqual(pageOf([{ on: "path", match: "starts-with", value: "/products/" }], home), { url: home, note: "It runs on pages under /products/: open one of them." }, "a section is no page");
});

test("links: the preview link of each version, on the test's page", () => {
  const out = linksOf({ tool: "intelligems", toolId: "t1", versions: [v("a", [], true), v("b", [{ kind: "style" }])], rules: [{ on: "path", match: "equals", value: "/pages/beef" }], home });
  assert.equal(out.page, "https://www.shop.test/pages/beef");
  assert.deepEqual(out.links, ["https://www.shop.test/pages/beef?ig-preview=t1&igTg=a", "https://www.shop.test/pages/beef?ig-preview=t1&igTg=b"]);
});

test("links: a redirect's own pages, a theme's preview, the home page's template; none for a price test", () => {
  const redirect = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "redirect", from: "/pages/og-fb-7d", to: "/pages/og-fb-7m" }])] });
  assert.deepEqual(redirect, { page: "https://www.shop.test/pages/og-fb-7d", links: ["https://www.shop.test/pages/og-fb-7d", "https://www.shop.test/pages/og-fb-7m"], note: null });
  const theme = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [{ kind: "theme", theme: "1" }], true), v("b", [{ kind: "theme", theme: "194407956523" }])] });
  assert.deepEqual(theme.links, [home, `${home}?preview_theme_id=194407956523`]);
  const template = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "template", template: "index", view: "video_index" }])] });
  assert.deepEqual(template.links, [home, `${home}?view=video_index`]);
  const product = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "template", template: "product", view: "x" }])] });
  assert.deepEqual(product.links, [null, null]);
  assert.match(product.note ?? "", /pages that use it/);
  const price = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [{ kind: "price" }], true), v("b", [{ kind: "price" }])] });
  assert.deepEqual(price.links, [null, null]);
});

test("the idea: a description first, never ab-describe's could-not-tell, then the changes in our words, then the name", () => {
  assert.equal(ideaOf([v("a", [], true), v("b", [{ kind: "script" }], false, "Adds a swap card to the cart.")], "x", home), "Adds a swap card to the cart.");
  assert.equal(ideaOf([v("a", [], true), v("b", [{ kind: "text", from: [], to: ["Cashmere Under $100"] }], false, "(could not tell)")], "x", home), "Changes a text to “Cashmere Under $100”");
  assert.equal(ideaOf([v("a", [], true), v("b", [{ kind: "text", from: [], to: ["{{label}}"] }])], null, home), "Changes a text the store fills in ({{label}})");
  assert.equal(ideaOf([v("a", [], true), v("b", [{ kind: "redirect", from: "/a", to: "/pages/why" }])], null, home), "Sends visitors to /pages/why");
  assert.equal(ideaOf([v("a", [], true), v("b", [])], "New UI", home), "No change recorded: the test is called “New UI”");
});

test("where a test runs, in words", () => {
  assert.equal(whereOf([]), "Every page");
  assert.equal(whereOf([{ on: "path", match: "equals", value: "https://shop.test/pages/foundation-shade-finder" }]), "/pages/foundation-shade-finder");
  assert.equal(whereOf([{ on: "path", match: "equals", value: "/" }, { on: "other", match: "equals", value: "" }]), "Home page");
  assert.equal(whereOf([{ on: "path", match: "doesNotStartWith", value: "/a/" }]), "Pages not matching “/a/”");
});

test("a test for one kind of device says where to open it", () => {
  assert.match(deviceNote({ devices: ["mobile"] }) ?? "", /^Phones only/);
  assert.match(deviceNote({ devices: ["desktop"] }) ?? "", /^Computers only/);
  assert.equal(deviceNote({ devices: ["mobile", "desktop"] }), null);
  assert.equal(deviceNote({ devices: [] }), null);
  assert.equal(deviceNote(null), null);
});

test("who sees a test, in words", () => {
  assert.equal(audienceOf({ countries: ["IE", "GB"], excludedCountries: [], devices: [], rules: [] }), "visitors from IE, GB only");
  assert.equal(audienceOf({ countries: [], excludedCountries: [], devices: ["mobile"], rules: [] }), "mobile only");
  assert.equal(audienceOf({ countries: [], excludedCountries: [], devices: [], rules: [] }), null);
});

test("an answer: can needs a web page, cannot needs a reason, the note is trimmed and capped", () => {
  const id = "6b7c6fb9-0000-4000-8000-000000000001";
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "can", pageUrl: " https://shop.test/pages/beef ", note: " buy box " }), { testId: id, verdict: "can", reason: null, pageUrl: "https://shop.test/pages/beef", note: "buy box" });
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "cannot", reason: "no-change", pageUrl: "https://x.test/" }), { testId: id, verdict: "cannot", reason: "no-change", pageUrl: null, note: null });
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "later", reason: "login" }), { testId: id, verdict: "later", reason: null, pageUrl: null, note: null });
  const bad = (input: Record<string, unknown>, why: RegExp) => assert.throws(() => cleanAnswer(input), (e: unknown) => e instanceof AbReviewError && why.test(e.message));
  bad({ testId: "nope", verdict: "can" }, /testId/);
  bad({ testId: id, verdict: "maybe" }, /verdict/);
  bad({ testId: id, verdict: "can", pageUrl: "javascript:alert(1)" }, /web address/);
  bad({ testId: id, verdict: "can" }, /web address/);
  bad({ testId: id, verdict: "cannot", reason: "bored" }, /Say why/);
  bad({ testId: id, verdict: "later", note: "x".repeat(1001) }, /longer than 1000/);
});

test("the piles: To decide holds the unanswered and the skipped; a price test is in All live only; a finished test in Finished only", () => {
  const answer = (verdict: "can" | "cannot" | "later") => ({ id: "a", verdict, reason: null, pageUrl: null, note: null, by: "ben", at: "" });
  const tests = [
    { never: null, answer: null, live: true },
    { never: null, answer: answer("later"), live: true },
    { never: null, answer: answer("can"), live: true },
    { never: null, answer: answer("cannot"), live: true },
    { never: "never", answer: null, live: true },
    { never: null, answer: answer("cannot"), live: false },
    { never: null, answer: null, live: false },
  ];
  assert.deepEqual(countsOf(tests), { open: 2, can: 1, cannot: 1, all: 5, archive: 2 });
  assert.equal(inPile(tests[4], "open"), false);
  assert.equal(inPile(tests[4], "all"), true);
  assert.deepEqual(["open", "can", "cannot", "all"].map((pile) => inPile(tests[5], pile as "open")), [false, false, false, false], "a finished test is in no live pile");
  assert.equal(inPile(tests[6], "archive"), true);
});

test("a finished test keeps its answer and pictures, and has no links", () => {
  const t = reviewTest({ id: "e1", host: "shop.test", origin: "https://www.shop.test", tool: "intelligems", tool_id: "ig-1", type: "content", live: false, last_seen_at: "2026-12-07T16:28:00Z",
    pages: [{ on: "path", match: "equals", value: "/pages/beef" }], pictured: ["v2"],
    variations: [{ id: "v1", name: "Control", control: true, share: 50, changes: [] }, { id: "v2", name: "New", control: false, share: 50, changes: [{ kind: "text", from: [], to: ["Limit 5"] }] }] });
  assert.equal(t.live, false);
  assert.equal(t.page, null);
  assert.equal(t.linkNote, null);
  assert.deepEqual(t.versions.map((v) => [v.link, v.pictured]), [[null, false], [null, true]]);
  assert.equal(t.lastSeenAt, "2026-12-07T16:28:00Z");
});

test("the view's rows, store by store, each store's tests in the order they went live, with their answers", () => {
  const row = (id: string, host: string, live: string, extra: Record<string, unknown> = {}) => ({
    id, host, origin: `https://www.${host}`, tool: "intelligems", tool_id: `t-${id}`, name: null, type: "content", pages: [], audience: {}, first_live_at: new Date(live),
    variations: [{ id: "a", name: "A", control: true, changes: [] }, { id: "b", name: "B", control: false, changes: [{ kind: "style" }] }], pictured: ["b"], ...extra,
  });
  const list = reviewList([
    row("2", "b.test", "2026-12-05"),
    row("1", "b.test", "2026-12-01", { answer_id: "x", verdict: "can", page_url: "https://www.b.test/", note: "hero", reviewer_label: "ben@blimp.test", answered_at: new Date("2026-12-10T09:00:00Z") }),
    row("3", "a.test", "2026-12-02"),
  ]);
  assert.deepEqual(list.stores.map((s) => [s.host, s.tests.map((t) => t.id)]), [["a.test", ["3"]], ["b.test", ["1", "2"]]]);
  const t = list.stores[1].tests[0];
  assert.deepEqual(t.answer, { id: "x", verdict: "can", reason: null, pageUrl: "https://www.b.test/", note: "hero", by: "ben", at: "2026-12-10T09:00:00.000Z" });
  assert.deepEqual(t.versions.map((x) => x.pictured), [false, true]);
  assert.equal(t.where, "Every page");
  assert.equal(list.stores[1].home, "https://www.b.test/");
  assert.deepEqual(list.counts, { open: 2, can: 1, cannot: 0, all: 3, archive: 0 });
  assert.equal(reviewTest(row("4", "c.test", "2026-12-01", { origin: null })).page?.startsWith("https://c.test/"), true, "no site row: the host's home page");
});

test("the Review home has an A/B tests tile that counts the tests to decide", () => {
  assert.ok(AREA_ORDER.includes("ab"));
  assert.equal(AREAS.ab.href, "/review/ab");
  assert.deepEqual(abTile({ open: 59, all: 74 }), { count: 59, sub: "", next: "Next: 59 to decide", act: true });
  assert.equal(abTile({ open: 0, all: 74 }).next, "All answered");
});
