// npm test (web): what blimp_list_ab_tests tells an agent (server/mcp/ab-tests.ts), no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { LibraryTestShown } from "@/contracts/api";
import { abTestLine, MAX_CHANGE_TEXT, mcpAbTest, mcpAbTests } from "./mcp/ab-tests.ts";

const origin = "https://blimp.test";
const asset = (src: string) => `https://cdn.blimp.test/${src}`;

const ended: LibraryTestShown = {
  id: "t-ended",
  tool: "Intelligems",
  type: "content",
  status: "ended",
  title: "Headline test on the home page",
  pages: ["Home page"],
  audience: { countries: ["IE", "GB"], excludedCountries: ["US"], devices: ["mobile"], otherRules: 1 },
  firstLiveAt: "2026-10-01T08:00:00.000Z",
  lastSeenAt: "2026-10-20T08:00:00.000Z",
  endedAt: "2026-10-21T08:00:00.000Z",
  days: 20,
  variations: [
    { name: "Control", control: true, share: 50, changes: [], picture: { src: "ab/t-ended/a.png", thumb: "ab/t-ended/a.thumb.png", width: 1200, height: 400 } },
    {
      name: "Bold promise",
      control: false,
      share: 50,
      changes: [{ kind: "text", from: ["Shop the sale"], to: ["Glow in 7 days"] }, { kind: "note", text: "Changes the page's styling too" }],
      picture: null,
    },
  ],
  captured: 1,
  outcome: { kind: "shipped", variation: 1, block: { blockId: "b-after", pageUrl: "https://store.test/", pageType: "home", viewport: "desktop", capturedAt: "2026-11-02T09:30:00.000Z" } },
  block: { blockId: "b-during", pageUrl: "https://store.test/", pageType: "home", viewport: "mobile", capturedAt: "2026-10-05T09:30:00.000Z" },
  store: { host: "store.test", brand: "Store", industry: "beauty" },
};

test("a test as an agent gets it: versions by letter, its pictures' addresses, the block it changes and what the store kept", () => {
  assert.deepEqual(mcpAbTest(ended, origin, asset), {
    id: "t-ended",
    store: "store.test",
    brand: "Store",
    industry: "beauty",
    tool: "Intelligems",
    type: "content",
    status: "ended",
    title: "Headline test on the home page",
    pages: ["Home page"],
    audience: { countries: ["IE", "GB"], excluded_countries: ["US"], devices: ["mobile"], other_rules: 1 },
    first_live_at: "2026-10-01T08:00:00.000Z",
    last_seen_at: "2026-10-20T08:00:00.000Z",
    ended_at: "2026-10-21T08:00:00.000Z",
    days: 20,
    versions: [
      { letter: "A", name: "Control", control: true, share: 50, changes: [], picture_url: "https://cdn.blimp.test/ab/t-ended/a.png", described: null },
      {
        letter: "B",
        name: "Bold promise",
        control: false,
        share: 50,
        changes: [{ kind: "text", from: ["Shop the sale"], to: ["Glow in 7 days"] }, { kind: "note", text: "Changes the page's styling too" }],
        picture_url: null,
        described: null,
      },
    ],
    block: {
      id: "b-during",
      page_url: "https://store.test/",
      page_type: "home",
      viewport: "mobile",
      captured_at: "2026-10-05T09:30:00.000Z",
      shows_version: "B",
      blimp_url: "https://blimp.test/?open=b-during",
    },
    outcome: { kind: "shipped", version: "B", version_name: "Bold promise", block_id: "b-after", page_url: "https://store.test/", seen_at: "2026-11-02T09:30:00.000Z" },
    blimp_url: "https://blimp.test/sites/store.test?tab=tests",
  });
});

test("never a price, shipping or offer test, and nothing beyond the fields it names", () => {
  const priced = { ...ended, id: "t-price", type: "price" } as unknown as LibraryTestShown;
  const shipping = { ...ended, id: "t-shipping", type: "shipping" } as unknown as LibraryTestShown;
  assert.deepEqual(mcpAbTests([priced, ended, shipping], origin, asset).map((t) => t.id), ["t-ended"]);

  // Whatever else a test should ever carry (a tool's ids, its configuration), the agent is not given it.
  const carrying = { ...ended, toolId: "ig-123456", config: { selector: "#hero h1", className: "ig-h1-b" } } as unknown as LibraryTestShown;
  const said = JSON.stringify(mcpAbTests([carrying], origin, asset));
  for (const leak of ["ig-123456", "#hero h1", "ig-h1-b", "config", "selector"]) assert.ok(!said.includes(leak), leak);
});

test("long texts are cut; a test not pictured, not placed or not yet seen after it ended says so with nulls", () => {
  const long = "Glow ".repeat(120).trim();
  const live: LibraryTestShown = {
    ...ended,
    id: "t-live",
    status: "live",
    endedAt: null,
    variations: [ended.variations[0], { ...ended.variations[1], changes: [{ kind: "text", from: ["Shop the sale"], to: [long] }] }],
    captured: null,
    outcome: null,
    block: null,
  };
  const t = mcpAbTest(live, origin, asset);
  const cut = t.versions[1].changes[0];
  assert.ok(cut.kind === "text" && cut.to[0].length <= MAX_CHANGE_TEXT + 1 && cut.to[0].endsWith("…"));
  assert.deepEqual([t.block, t.outcome, t.ended_at], [null, null, null]);
});

test("what the store kept: the original by its letter when it is marked, or without one; a version it cannot name is left out", () => {
  const kept = (variation: number | null, kind: "shipped" | "kept" = "kept") =>
    mcpAbTest({ ...ended, outcome: { ...ended.outcome!, kind, variation } }, origin, asset).outcome;
  assert.deepEqual(kept(0), { kind: "kept", version: "A", version_name: "Control", block_id: "b-after", page_url: "https://store.test/", seen_at: "2026-11-02T09:30:00.000Z" });
  assert.deepEqual(kept(null), { kind: "kept", version: null, version_name: null, block_id: "b-after", page_url: "https://store.test/", seen_at: "2026-11-02T09:30:00.000Z" });
  assert.equal(kept(5, "shipped"), null);
  assert.equal(kept(null, "shipped"), null);
});

test("the text answer: the test on one line, its versions and what the store kept on the next", () => {
  assert.equal(
    abTestLine(mcpAbTest(ended, origin, asset)),
    "- t-ended · store.test · Headline test on the home page · ended 2026-10-21 after 20 days · Intelligems · Home page\n" +
      '  A Control (50%): "Shop the sale"; B Bold promise (50%): "Glow in 7 days". Shipped B (on the page 2026-11-02).',
  );
  const live = mcpAbTest({ ...ended, status: "live", endedAt: null, days: 1, outcome: null, variations: ended.variations.map((v) => ({ ...v, share: null })) }, origin, asset);
  assert.equal(
    abTestLine(live),
    "- t-ended · store.test · Headline test on the home page · live 1 day, since 2026-10-01 · Intelligems · Home page\n" +
      '  A Control: "Shop the sale"; B Bold promise: "Glow in 7 days".',
  );
  const original = mcpAbTest({ ...ended, outcome: { ...ended.outcome!, kind: "kept", variation: 0 } }, origin, asset);
  assert.ok(abTestLine(original).endsWith("Kept the original (on the page 2026-11-02)."));
});

test("a version with code and styles: what it does, in plain words, part by part", () => {
  const described = {
    summary: "The add to cart button stays on screen as shoppers scroll, in dark green.",
    items: [{ part: "Add to cart button on product pages", change: "sticks to the bottom of the screen", colors: ["#1a5e3a"] }],
  };
  const sticky: LibraryTestShown = {
    ...ended,
    title: "Content test on product pages",
    variations: [{ ...ended.variations[0], changes: [] }, { name: "Sticky", control: false, share: 50, changes: [], picture: null, described }],
    captured: null,
    outcome: null,
  };
  const t = mcpAbTest(sticky, origin, asset);
  assert.deepEqual(t.versions[1].described, described);
  assert.equal(t.versions[0].described, null);
  assert.match(abTestLine(t), /B Sticky \(50%\): The add to cart button stays on screen as shoppers scroll, in dark green\.$/, "our words, not quoted as the store's");
});
