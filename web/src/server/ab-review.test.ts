// npm test (web): the A/B tests review at /review/ab (lib/ab-review.ts), no database. The tests are made up, shaped
// like the live ones of 10 Dec 2026 (a redirect, a theme, a text the store fills in, a test with no changes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { AbReviewError, audienceOf, cleanAnswer, cleanPart, countsOf, isLater, isOnItsWay, jobOf, missedWords, pictureType, runWords, statusOf, deviceNote, fitsTemplate, ideaOf, inPile, linksOf, linksOn, lookOf, templateOf, namesPage, pageChoices, pageOf, pointsAtProducts, reviewList, reviewTest, waitWords, whereOf, type AbJob, type AbRun } from "../lib/ab-review.ts";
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

test("links: a redirect's own pages, a theme's preview, a template's on the tool's preview; none for a price test", () => {
  const redirect = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "redirect", from: "/pages/og-fb-7d", to: "/pages/og-fb-7m" }])] });
  assert.deepEqual(redirect, { page: "https://www.shop.test/pages/og-fb-7d", links: ["https://www.shop.test/pages/og-fb-7d", "https://www.shop.test/pages/og-fb-7m"], note: null });
  const theme = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [{ kind: "theme", theme: "1" }], true), v("b", [{ kind: "theme", theme: "194407956523" }])] });
  assert.deepEqual(theme.links, [home, `${home}?preview_theme_id=194407956523`]);
  const template = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "template", template: "index", view: "video_index" }])] });
  // Intelligems' preview link: its script undoes a plain ?view= link (cocofloss, 14 Dec 2026).
  assert.deepEqual(template.links, [`${home}?ig-preview=t&igTg=a`, `${home}?ig-preview=t&igTg=b`]);
  const product = linksOf({ tool: "intelligems", toolId: "t", rules: [], home, versions: [v("a", [], true), v("b", [{ kind: "template", template: "product", view: "x" }])] });
  assert.deepEqual(product.links, [null, null]);
  assert.match(product.note ?? "", /pages that use it/);
  // Cocofloss: a product template on chosen products, whose pages the tests pass found.
  const rules = [{ on: "path" as const, match: "equals", value: "/products/cherry-dental-floss" }, { on: "path" as const, match: "equals", value: "/products/mint-floss" }];
  const coco = linksOf({ tool: "intelligems", toolId: "t", rules, home, versions: [v("a", [{ kind: "template", template: "product", view: null }], true), v("b", [{ kind: "template", template: "product", view: "floss-refresh" }])] });
  assert.deepEqual(coco, { page: `${home}products/cherry-dental-floss`, links: [`${home}products/cherry-dental-floss?ig-preview=t&igTg=a`, `${home}products/cherry-dental-floss?ig-preview=t&igTg=b`], note: null });
  assert.equal(lookOf({ versions: [v("a", [{ kind: "template", template: "product", view: null }], true), v("b", [{ kind: "template", template: "product", view: "floss-refresh" }])], links: coco.links, page: coco.page, home }).look, "pages");
  // Another tool: Shopify's ?view= on that page.
  const other = linksOf({ tool: "other", toolId: "t", rules, home, versions: [v("a", [], true), v("b", [{ kind: "template", template: "product", view: "floss-refresh" }])] });
  assert.deepEqual(other.links, [`${home}products/cherry-dental-floss`, `${home}products/cherry-dental-floss?view=floss-refresh`]);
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
  const eleven = Array.from({ length: 11 }, (_, k) => ({ on: "path" as const, match: "equals", value: `/products/p${k}` }));
  assert.equal(whereOf(eleven), "/products/p0; /products/p1; /products/p2; /products/p3; /products/p4; and 6 more");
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
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "can", pageUrl: " https://shop.test/pages/beef ", note: " buy box " }), { testId: id, verdict: "can", reason: null, pageUrl: "https://shop.test/pages/beef", note: "buy box", partId: null, pictures: [], when: "later" });
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "cannot", reason: "no-change", pageUrl: "https://x.test/" }), { testId: id, verdict: "cannot", reason: "no-change", pageUrl: null, note: null, partId: null, pictures: [], when: "later" });
  assert.deepEqual(cleanAnswer({ testId: id, verdict: "later", reason: "login" }), { testId: id, verdict: "later", reason: null, pageUrl: null, note: null, partId: null, pictures: [], when: "later" });
  const bad = (input: Record<string, unknown>, why: RegExp) => assert.throws(() => cleanAnswer(input), (e: unknown) => e instanceof AbReviewError && why.test(e.message));
  bad({ testId: "nope", verdict: "can" }, /testId/);
  bad({ testId: id, verdict: "maybe" }, /verdict/);
  bad({ testId: id, verdict: "can", pageUrl: "javascript:alert(1)" }, /web address/);
  bad({ testId: id, verdict: "can" }, /web address/);
  bad({ testId: id, verdict: "cannot", reason: "bored" }, /Say why/);
  bad({ testId: id, verdict: "later", note: "x".repeat(1001) }, /longer than 1000/);
});

test("the piles: to answer, waiting, missed, pictured, can't picture; a price test in All live only; a finished test in Finished only", () => {
  const run = (outcome: "pictured" | "not-pictured") => ({ at: "2026-12-14T09:00:00.000Z", outcome, pictures: 0, reason: null, checked: null });
  const answer = (verdict: "can" | "cannot" | "later", r: ReturnType<typeof run> | null = null) => ({ id: "a", verdict, reason: null, pageUrl: null, note: null, part: null, pictures: [], run: r, laterAt: null, job: null, by: "ben", at: "" });
  const tests = [
    { never: null, answer: null, live: true },
    { never: null, answer: answer("later"), live: true },
    { never: null, answer: answer("can"), live: true },
    { never: null, answer: answer("can", run("not-pictured")), live: true },
    { never: null, answer: answer("can", run("pictured")), live: true },
    { never: null, answer: null, live: true, versions: [{ pictured: true }, { pictured: true }] },
    { never: null, answer: answer("cannot"), live: true },
    { never: "never", answer: null, live: true },
    { never: null, answer: answer("cannot"), live: false },
    { never: null, answer: null, live: false },
  ];
  assert.deepEqual(tests.map((t) => statusOf(t)), ["open", "open", "waiting", "missed", "pictured", "pictured", "cannot", "never", "cannot", "open"]);
  assert.deepEqual(countsOf(tests), { open: 2, waiting: 1, missed: 1, pictured: 2, cannot: 1, all: 8, archive: 2 });
  assert.equal(inPile(tests[7], "open"), false);
  assert.equal(inPile(tests[7], "all"), true);
  assert.deepEqual(["open", "waiting", "cannot", "all"].map((pile) => inPile(tests[8], pile as "open")), [false, false, false, false], "a finished test is in no live pile");
  assert.equal(inPile(tests[9], "archive"), true);
});

const ID = "6b7c6fb9-0000-4000-8000-000000000001";
const job = (state: AbJob["state"], more: Partial<AbJob> = {}): AbJob => ({ id: ID, state, note: null, requestedAt: "2026-12-15T10:00:00.000Z", etaAt: null, finishedAt: null, ...more });

test("Can picture, now or later: waiting while it is left for later or on its way; missed when its run broke", () => {
  const run = { at: "2026-12-14T09:00:00.000Z", outcome: "not-pictured" as const, pictures: 0, reason: null, checked: null };
  const t = (a: { laterAt?: string; job?: AbJob; run?: AbRun }) => ({ never: null, live: true, answer: { id: "a", verdict: "can" as const, reason: null, pageUrl: null, note: null, part: null, pictures: [], run: null, laterAt: null, job: null, by: "ben", at: "", ...a } });
  const ended = { finishedAt: "2026-12-15T10:09:00.000Z" };
  const cases: [string, ReturnType<typeof t>, string, boolean, boolean][] = [
    ["left for later", t({ laterAt: "2026-12-15T09:00:00.000Z" }), "waiting", true, false],
    ["missed once, and left for later again", t({ laterAt: "2026-12-15T09:00:00.000Z", run }), "waiting", true, false],
    ["tried by hand since it was left for later", t({ laterAt: "2026-12-13T09:00:00.000Z", run }), "missed", false, false],
    ["on its way", t({ job: job("capturing"), run }), "waiting", false, true],
    ["its run broke", t({ job: job("failed", ended) }), "missed", false, false],
    ["pictured, but the pictures never reached Blimp", t({ job: job("failed", ended), run: { ...run, at: "2026-12-15T10:05:00.000Z", outcome: "pictured" } }), "missed", false, false],
    ["its run broke, and a later one pictured it", t({ job: job("failed", ended), run: { ...run, at: "2026-12-15T11:00:00.000Z", outcome: "pictured" } }), "pictured", false, false],
  ];
  for (const [what, test, status, later, going] of cases) assert.deepEqual([statusOf(test), isLater(test), isOnItsWay(test)], [status, later, going], what);
  assert.equal(isLater({ ...cases[0][1], live: false }), false, "a finished test is not started");
});

test("a waiting card says its step and the time left, or when it starts by itself; a missed one why", () => {
  const now = Date.parse("2026-12-15T10:00:00.000Z");
  const words = (a: { laterAt?: string | null; job?: AbJob | null }) => waitWords({ laterAt: null, job: null, ...a }, now);
  assert.match(words({ job: job("capturing", { etaAt: "2026-12-15T10:05:00.000Z" }) })!.title, /^Picturing it now/);
  assert.match(words({ job: job("capturing", { etaAt: "2026-12-15T10:05:00.000Z" }) })!.line, /5 min/);
  assert.match(words({ job: job("queued", { note: "Could not start the crawler: AccessDenied. Trying again." }) })!.line, /AccessDenied/);
  assert.match(words({ laterAt: "2026-12-15T09:00:00.000Z" })!.line, /^Starts by itself at 02:00 UTC \(\d\d:\d\d your time\), or with Start all/);
  assert.match(words({ laterAt: "2026-12-15T09:00:00.000Z", job: job("done", { note: "Blimp has used its visits to this store for the day.", finishedAt: "2026-12-15T09:00:00.000Z" }) })!.line, /^Blimp has used its visits/);
  assert.equal(words({}), null);
  const run = { at: "2026-12-14T09:00:00.000Z", outcome: "not-pictured" as const, pictures: 0, reason: "desktop A/B pinned versions: no block that changes holds what the test changes", checked: null };
  assert.match(missedWords({ run, job: null, part: null })!.fix ?? "", /Click the part/);
  assert.deepEqual(missedWords({ run, job: job("failed", { note: "The capture ended with exit code 1.", finishedAt: "2026-12-15T10:09:00.000Z" }), part: null }), { at: "2026-12-15T10:09:00.000Z", line: "The capture ended with exit code 1.", fix: null });
});

test("Can picture says when: later unless it says now; a job is read leniently", () => {
  const can = { testId: ID, verdict: "can", pageUrl: "https://shop.test/" };
  assert.equal(cleanAnswer(can).when, "later", "a page open since before the choice starts nothing in AWS");
  assert.equal(cleanAnswer({ ...can, when: "now" }).when, "now");
  assert.throws(() => cleanAnswer({ ...can, when: "soon" }), /now or later/);
  assert.equal(jobOf({ id: ID, state: "sleeping" }), null);
  assert.equal(jobOf(null), null);
  assert.deepEqual(jobOf({ id: ID, state: "queued", note: null, requested_at: "2026-12-15T10:00:00.000Z", eta_at: null, finished_at: null }), job("queued"));
});

test("a part is kept by its place, and a picture is what its bytes say", () => {
  const p = cleanPart({ blockId: null, pageUrl: "https://shop.test/products/tee", viewport: "mobile", elementId: " shopify-section-x ", type: "product", index: 2, top: 300, height: 400, text: " Add\n to   cart " });
  assert.deepEqual(p, { blockId: null, pageUrl: "https://shop.test/products/tee", viewport: "mobile", elementId: "shopify-section-x", type: "product", index: 2, top: 300, height: 400, text: "Add to cart" });
  assert.throws(() => cleanPart({ ...p, viewport: "tablet" }), /viewport/);
  assert.throws(() => cleanPart({ ...p, index: -1 }), /whole numbers/);
  assert.throws(() => cleanPart({ ...p, pageUrl: "javascript:x" }), /web address/);
  const id = "6b7c6fb9-0000-4000-8000-000000000001";
  assert.equal(cleanAnswer({ testId: id, verdict: "can", pageUrl: "https://shop.test/products/tee", partId: id, pictures: [id, id] }).pictures.length, 1, "each picture once");
  assert.throws(() => cleanAnswer({ testId: id, verdict: "can", pageUrl: "https://shop.test/", partId: "the buy box" }), /partId/);
  assert.throws(() => cleanAnswer({ testId: id, verdict: "can", pageUrl: "https://shop.test/", pictures: ["x"] }), /ids of your pictures/);
  assert.throws(() => cleanAnswer({ testId: id, verdict: "later", partId: id }), /Can picture only/);
  assert.equal(pictureType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "image/png");
  assert.equal(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(pictureType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), "image/webp");
  assert.equal(pictureType(new TextEncoder().encode("<svg onload=alert(1)>")), null, "never an SVG");
});

test("a run's outcome in plain words, with what to do next", () => {
  const run = (outcome: "pictured" | "not-pictured" | "skipped", reason: string | null, checked: "match" | "no-match" | null = null) => ({ at: "2026-12-14T09:00:00.000Z", outcome, pictures: 4, reason, checked });
  assert.equal(runWords(run("pictured", null)).fix, null);
  assert.match(runWords(run("not-pictured", "desktop A/B pinned versions: no block that changes holds what the test changes")).fix ?? "", /Click the part/);
  // Alyahealth, 14 Dec 2026: both versions read alike, so the card says so and asks for the part, not just "could not picture it".
  const alike = runWords(run("not-pictured", "desktop A/B versions: a test that needs the tool to show its versions left alone; desktop A/B pinned versions: a test that changes no block of this page; on screen no block looks different"));
  assert.match(alike.line, /looked the same/);
  assert.match(alike.fix ?? "", /Click the part/);
  assert.match(runWords(run("not-pictured", "desktop A/B pinned versions: a test that changes no block of this page"), true).fix ?? "", /click the part/i);
  assert.match(runWords(run("not-pictured", "desktop A/B pinned versions: the part of the page the test changes is not on it: not visited")).fix ?? "", /another page/);
  assert.match(runWords(run("not-pictured", "desktop A/B pinned versions: no block that changes holds what the test changes"), true).line, /the part you clicked/);
  assert.match(runWords(run("skipped", "audience: visitors from IE only")).line, /only for some shoppers/);
  assert.match(runWords(run("not-pictured", "anything", "no-match")).line, /did not match yours/);
  // The first run on real stores, 16 Dec 2026, as its reasons were written down: these three fell to "could not picture it".
  const gruns = "desktop A/B versions: a test that needs the tool to show its versions left alone; desktop A/B pinned versions: a test that does not run on this page";
  assert.deepEqual(runWords(run("not-pictured", gruns)), { line: "The test does not run on that page.", fix: "Pick a page it runs on." });
  const sentOn = (n: number) => `desktop A/B page versions: ${n} page(s) of 2 versions (redirect), 2 visits; version 1: the page opened another address (/products/variety-pack)`;
  assert.match(runWords(run("not-pictured", sentOn(0))).line, /sent Blimp to another page each time/);
  assert.match(runWords({ ...run("not-pictured", sentOn(1)), outcome: "partly" }).line, /^Only some versions were pictured: .* another page\.$/);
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
  assert.deepEqual(t.answer, { id: "x", verdict: "can", reason: null, pageUrl: "https://www.b.test/", note: "hero", part: null, pictures: [], run: null, laterAt: null, job: null, by: "ben", at: "2026-12-10T09:00:00.000Z" });
  assert.deepEqual(t.versions.map((x) => x.pictured), [false, true]);
  assert.equal(t.where, "Every page");
  assert.equal(list.stores[1].home, "https://www.b.test/");
  assert.deepEqual(list.counts, { open: 2, waiting: 1, missed: 0, pictured: 0, cannot: 0, all: 3, archive: 0 });
  assert.equal(reviewTest(row("4", "c.test", "2026-12-01", { origin: null })).page?.startsWith("https://c.test/"), true, "no site row: the host's home page");
});

test("the Review home has an A/B tests tile that counts the tests to decide", () => {
  assert.ok(AREA_ORDER.includes("ab"));
  assert.equal(AREAS.ab.href, "/review/ab");
  assert.deepEqual(abTile({ open: 59, all: 74 }), { count: 59, sub: "", next: "Next: 59 to decide", act: true });
  assert.equal(abTile({ open: 0, all: 74 }).next, "All answered");
});

// ---- What a test is to the reviewer (Ben, 14 Dec 2026) ----

test("the label: a redirect and a theme are whole pages, a code-only test that looks the same is nothing visible, the rest a page change", () => {
  const bundle = [v("a", [], true), v("b", [{ kind: "redirect", from: "pages/bundle", to: "https://www.shop.test/products/four-pack" }])];
  const links = linksOf({ tool: "intelligems", toolId: "t", versions: bundle, rules: [], home });
  const redirect = lookOf({ versions: bundle, links: links.links, page: links.page, home });
  assert.equal(redirect.look, "redirect");
  assert.equal(redirect.note, "Two different pages: some shoppers who open /pages/bundle are sent to /products/four-pack instead.");
  const themes = [v("a", [{ kind: "theme", theme: "1" }], true), v("b", [{ kind: "theme", theme: "2" }])];
  assert.equal(lookOf({ versions: themes, links: linksOf({ tool: "intelligems", toolId: "t", versions: themes, rules: [], home }).links, page: home, home }).look, "pages");
  // Cheershealth, 13 Dec 2026: the Amazon link goes elsewhere, and nothing a shopper sees changes.
  const amazon = [v("a", [], true), v("b", [{ kind: "script" }], false, "The \u201cShop on Amazon\u201d links look the same but send shoppers to a different Amazon destination.")];
  assert.equal(lookOf({ versions: amazon, links: [home, home], page: home, home }).look, "hidden");
  // Code that changes what shows, or a description that does not say it looks the same: a page change.
  assert.equal(lookOf({ versions: [v("a", [], true), v("b", [{ kind: "script" }, { kind: "style" }], false, "Looks the same")], links: [home, home], page: home, home }).look, "change");
  assert.equal(lookOf({ versions: [v("a", [], true), v("b", [{ kind: "script" }], false, "Adds a video to the gallery")], links: [home, home], page: home, home }).look, "change");
  assert.equal(lookOf({ versions: [v("a", [], true), v("b", [{ kind: "script" }])], links: [home, home], page: home, home }).look, "change", "no description: never guessed");
});

test("a redirect with no rules runs only on its page; the card fills in a page only when the test names one", () => {
  const row = (extra: Record<string, unknown>) => ({ id: "r", host: "shop.test", origin: "https://www.shop.test", tool: "intelligems", tool_id: "t-r", name: null, type: "content", pages: [], audience: {}, live: true, ...extra });
  const redirect = reviewTest(row({ type: "redirect", variations: [{ id: "a", name: "Bundle LP", control: true, changes: [] }, { id: "b", name: "BMSM-4 Direct", control: false, changes: [{ kind: "redirect", from: "pages/bundle", to: "/products/four-pack" }] }] }));
  assert.equal(redirect.look, "redirect");
  assert.equal(redirect.where, "Only on /pages/bundle", "never Every page");
  assert.equal(redirect.pageGiven, true);
  const everywhere = reviewTest(row({ variations: [{ id: "a", name: "A", control: true, changes: [] }, { id: "b", name: "B", control: false, changes: [{ kind: "style" }], summary: "The Add to cart button on product pages turns black." }] }));
  assert.equal(everywhere.look, "change");
  assert.equal(everywhere.where, "Every page");
  assert.equal(everywhere.pageGiven, false, "the home page only stands in for every page");
  assert.equal(everywhere.productFirst, true);
  assert.equal(everywhere.page, home, "the preview links still open somewhere");
  assert.equal(namesPage([{ on: "path", match: "equals", value: "/" }], home), true, "a rule naming the home page");
  assert.equal(namesPage([{ on: "path", match: "contains", value: "/pages/science" }], home), true);
  assert.equal(namesPage([{ on: "product", match: "equals", value: "chosen products" }], home), false);
  assert.equal(pointsAtProducts([{ on: "path", match: "contains", value: "/products/apple-stem-cell-serum" }], [], null), true);
  assert.equal(pointsAtProducts([{ on: "path", match: "not-contains", value: "/products/" }], [], null), false);
  assert.equal(pointsAtProducts([], [v("b", [], false, "Hides the doctor badges")], null), false);
});

test("the pages offered: the test's own first, then Blimp's, product pages first when it points there; never the cart", () => {
  const pages = [
    { url: "https://www.shop.test/", type: "home" },
    { url: "https://www.shop.test/collections/all", type: "collection" },
    { url: "https://www.shop.test/products/tee", type: "product" },
    { url: "https://www.shop.test/cart", type: "cart" },
    { url: "https://www.shop.test/products/gift-card", type: "product" },
  ];
  const urls = (c: { url: string }[]) => c.map((x) => x.url.replace("https://www.shop.test", ""));
  assert.deepEqual(urls(pageChoices(pages, { page: home, pageGiven: false, productFirst: true })), ["/products/tee", "/products/gift-card", "/", "/collections/all"]);
  assert.deepEqual(urls(pageChoices(pages, { page: home, pageGiven: false, productFirst: false })), ["/", "/products/tee", "/products/gift-card", "/collections/all"]);
  const given = pageChoices(pages, { page: "https://shop.test/products/tee/", pageGiven: true, productFirst: true });
  assert.deepEqual(urls(given), ["https://shop.test/products/tee/", "/products/gift-card", "/", "/collections/all"], "the test's page once, www or not");
  assert.equal(given[0].given, true);
  assert.equal(pageChoices(pages, { page: home, pageGiven: false, productFirst: false }, 2).length, 2);
  assert.deepEqual(pageChoices([], { page: home, pageGiven: false, productFirst: false }), []);
});

// ---- A template test that names no page (Art, 30 Dec 2026): ten open tests had no version links ----

test("a template test that names no page: its links are made on a page its template shows on", () => {
  const versions = [v("a", [{ kind: "template", template: "product", view: null }], true), v("b", [{ kind: "template", template: "product", view: "pdp-v2" }])];
  assert.deepEqual(templateOf({ toolId: "t", versions, rules: [], home }), { type: "product", toolId: "t", views: [null, "pdp-v2"] });
  assert.deepEqual(templateOf({ toolId: "t", versions, rules: [{ on: "path", match: "starts-with", value: "/products/" }], home })?.type, "product", "a section is no page");
  assert.equal(templateOf({ toolId: "t", versions, rules: [{ on: "path", match: "equals", value: "/products/serum" }], home }), null, "it names its page: the card links there already");
  assert.equal(templateOf({ toolId: "t", versions: [v("a", [], true), v("b", [{ kind: "template", template: "index", view: "x" }])], rules: [], home }), null, "the home page's template is on the home page");
  assert.equal(templateOf({ toolId: "t", versions: [v("a", [], true), v("b", [{ kind: "style" }])], rules: [], home }), null, "not a template test");
  assert.equal(templateOf({ toolId: "t", versions: [v("a", [{ kind: "price" }], true), v("b", [{ kind: "template", template: "product", view: "x" }])], rules: [], home }), null, "never a price test");
  assert.equal(templateOf({ toolId: "t", versions: [v("a", [{ kind: "template", template: "product", view: null }], true), v("b", [{ kind: "template", template: "page", view: "x" }])], rules: [], home }), null, "two kinds of template at once");

  assert.equal(fitsTemplate("product", `${home}products/serum`), true);
  for (const no of [home, `${home}products/`, `${home}products`, `${home}collections/all`, `${home}cart`, "not an address"]) assert.equal(fitsTemplate("product", no), false, no);
  assert.equal(fitsTemplate("collection", `${home}collections/all`), true);
  assert.equal(fitsTemplate("collection", `${home}collections/all/products/serum`), false, "a product reached through a collection");
  assert.equal(fitsTemplate("blog", `${home}blogs/news`), true);
  assert.equal(fitsTemplate("blog", `${home}blogs/news/hello`), false, "a post is not the blog");
  assert.equal(fitsTemplate("article", `${home}blogs/news/hello`), true);
  assert.equal(fitsTemplate("article", `${home}blogs/news`), false);
  for (const kind of ["gift_card", "404", "list-collections"]) assert.equal(fitsTemplate(kind, `${home}pages/x`), false, `${kind}: a kind with no page of its own fits none`);
  assert.equal(templateOf({ toolId: "t", versions: [v("a", [], true), v("b", [{ kind: "template", template: "gift_card", view: "x" }])], rules: [], home }), null, "no links for a kind that fits no page");

  const row = (tool: string, more: Record<string, unknown> = {}) => reviewTest({
    id: "1", host: "www.shop.test", origin: "https://www.shop.test", tool, tool_id: "t", name: "PDP layout", type: "theme", pages: [], live: true,
    variations: [{ id: "a", name: "Control", control: true, share: 50, changes: [{ kind: "template", template: "product", view: null }] }, { id: "b", name: "New", control: false, share: 50, changes: [{ kind: "template", template: "product", view: "pdp-v2" }] }],
    ...more,
  });
  const t = row("intelligems");
  assert.deepEqual(t.versions.map((x) => x.link), [null, null], "no link of its own");
  assert.equal(t.template?.type, "product");
  assert.equal(t.productFirst, true, "the card offers product pages first");
  assert.equal(t.linkNote, null, "the card says where the links open");
  assert.equal(t.look, "change", "the reviewer picks the page and says where");
  assert.deepEqual(linksOn(t, `${home}products/serum`), [`${home}products/serum?ig-preview=t&igTg=a`, `${home}products/serum?ig-preview=t&igTg=b`]);
  assert.equal(linksOn(t, home), null, "not on the home page");
  assert.equal(linksOn(t, "javascript:alert(1)"), null);
  // Another tool has no preview link: Shopify's ?view=.
  assert.deepEqual(linksOn(row("other"), `${home}products/serum`), [`${home}products/serum`, `${home}products/serum?view=pdp-v2`]);
  // A finished test never gets a link again.
  const done = row("intelligems", { live: false });
  assert.equal(done.template, null);
  assert.equal(linksOn(done, `${home}products/serum`), null);
});

test("a page change's preview links carry over to the page the reviewer picks", () => {
  const t = reviewTest({
    id: "2", host: "www.shop.test", origin: "https://www.shop.test", tool: "intelligems", tool_id: "t2", name: "Badge", type: "content", pages: [], live: true,
    variations: [{ id: "a", name: "Control", control: true, share: 50, changes: [] }, { id: "b", name: "Badge", control: false, share: 50, changes: [{ kind: "style" }] }],
  });
  assert.deepEqual(t.versions.map((x) => x.link), [`${home}?ig-preview=t2&igTg=a`, `${home}?ig-preview=t2&igTg=b`]);
  assert.equal(t.template, null);
  assert.deepEqual(linksOn(t, `${home}products/serum?variant=1`), [`${home}products/serum?variant=1&ig-preview=t2&igTg=a`, `${home}products/serum?variant=1&ig-preview=t2&igTg=b`]);
  assert.equal(linksOn(t, home), null, "the page its own links open on needs no second set");
  // A tool without a preview link has none to carry.
  const other = reviewTest({
    id: "3", host: "www.shop.test", origin: "https://www.shop.test", tool: "other", tool_id: "t3", name: "Badge", type: "content", pages: [], live: true,
    variations: [{ id: "a", name: "Control", control: true, share: 50, changes: [] }, { id: "b", name: "Badge", control: false, share: 50, changes: [{ kind: "style" }] }],
  });
  assert.equal(linksOn(other, `${home}products/serum`), null);
});
