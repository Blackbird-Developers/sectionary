// npm test (web): the design rating's rules (lib/design-rating.ts) and the two promises the brief
// makes about who sees what: only staff reach the rating routes, and no tier below 3 leaves the
// server for a customer or a non-staff key. No database; the routes are checked by reading them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  agreement, cleanRating, designFields, praiseMark, publicTier, reviewerAgreement, SEARCH_LIFT, searchLift, storeTier, tierOrder,
  type CountedRating, type DesignTier, type ReviewerRating,
} from "../lib/design-rating.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 4, 9, minute)).toISOString();
const rating = (reviewer: string, tier: DesignTier, minute: number, more: Partial<CountedRating> = {}): CountedRating =>
  ({ reviewer, tier, strengths: [], settles: false, at: at(minute), ...more });

// ---------------------------------------------------------------- rating checks

test("a rating needs a tier from 1 to 4", () => {
  assert.deepEqual(cleanRating({ tier: 5 }), { error: "tier must be 1, 2, 3 or 4." });
  assert.deepEqual(cleanRating({ tier: 0 }), { error: "tier must be 1, 2, 3 or 4." });
  assert.deepEqual(cleanRating({}), { error: "tier must be 1, 2, 3 or 4." });
  assert.deepEqual(cleanRating({ tier: "3" }), { tier: 3, strengths: [], weaknesses: [], note: null }, "a key press arrives as text");
});

test("a line saying why is optional for every tier (Dec 2026: it was needed for a 4 or a 1)", () => {
  assert.deepEqual(cleanRating({ tier: 4 }), { tier: 4, strengths: [], weaknesses: [], note: null });
  assert.deepEqual(cleanRating({ tier: 1, note: "   " }), { tier: 1, strengths: [], weaknesses: [], note: null });
  assert.deepEqual(cleanRating({ tier: 4, note: "  A reference,\n every page " }), { tier: 4, strengths: [], weaknesses: [], note: "A reference, every page" });
  assert.deepEqual(cleanRating({ tier: 2 }), { tier: 2, strengths: [], weaknesses: [], note: null });
});

test("strengths come from the list, once each, in list order", () => {
  assert.deepEqual(cleanRating({ tier: 3, strengths: ["mobile", "typography", "mobile"] }), { tier: 3, strengths: ["typography", "mobile"], weaknesses: [], note: null });
  assert.ok("error" in cleanRating({ tier: 3, strengths: ["vibes"] }));
  assert.ok("error" in cleanRating({ tier: 3, strengths: "typography" }));
});

test("weak points come from the same list, once each, in list order, and an area is never both", () => {
  assert.deepEqual(cleanRating({ tier: 2, strengths: ["imagery"], weaknesses: ["mobile", "cart", "mobile"] }), { tier: 2, strengths: ["imagery"], weaknesses: ["cart", "mobile"], note: null });
  assert.ok("error" in cleanRating({ tier: 2, weaknesses: ["vibes"] }));
  assert.ok("error" in cleanRating({ tier: 2, weaknesses: "mobile" }));
  assert.deepEqual(cleanRating({ tier: 3, strengths: ["mobile"], weaknesses: ["mobile"] }), { error: "Mobile cannot be both a strength and a weak point." });
});

// ---------------------------------------------------------------- a store's tier from its ratings

test("no ratings: no tier", () => {
  assert.deepEqual(storeTier([]), { tier: null, strengths: [], raters: 0, settle: false, ratedAt: null });
});

test("each person's latest rating counts once", () => {
  const t = storeTier([rating("ana", 2, 1), rating("ana", 3, 5)]);
  assert.equal(t.tier, 3);
  assert.equal(t.raters, 1);
  assert.equal(t.ratedAt, at(5));
});

test("the tier is the middle value, the lower middle for two", () => {
  assert.equal(storeTier([rating("ana", 3, 1), rating("ben", 4, 2)]).tier, 3, "praise is shown, so the cautious one");
  assert.equal(storeTier([rating("ana", 2, 1), rating("ben", 4, 2), rating("cy", 3, 3)]).tier, 3);
});

test("two tiers apart goes to the Settle pile, and a rating there decides it", () => {
  const apart = storeTier([rating("ana", 2, 1), rating("ben", 4, 2)]);
  assert.equal(apart.settle, true);
  assert.equal(storeTier([rating("ana", 3, 1), rating("ben", 4, 2)]).settle, false, "one apart is agreement enough");
  const settled = storeTier([rating("ana", 2, 1), rating("ben", 4, 2), rating("cy", 4, 3, { settles: true })]);
  assert.deepEqual([settled.tier, settled.settle], [4, false]);
  const settledLow = storeTier([rating("ana", 1, 1), rating("ben", 4, 2), rating("cy", 2, 3, { settles: true })]);
  assert.deepEqual([settledLow.tier, settledLow.settle], [2, false], "the settling rating stands over the middle");
});

test("a strength counts when at least half the raters ticked it", () => {
  const t = storeTier([
    rating("ana", 3, 1, { strengths: ["typography", "mobile"] }),
    rating("ben", 3, 2, { strengths: ["typography"] }),
    rating("cy", 3, 3, { strengths: ["cart"] }),
  ]);
  assert.deepEqual(t.strengths, ["typography"]);
});

// ---------------------------------------------------------------- praise, never blame

test("only tiers 3 and 4 are ever public", () => {
  assert.deepEqual([4, 3, 2, 1, null, undefined, 0, 5].map(publicTier), [4, 3, null, null, null, null, null, null]);
  assert.deepEqual([4, 3, 2, 1, null].map(praiseMark), [true, false, false, false, false], "the mark is for tier 4 alone");
});

test("the MCP's design fields hide tiers 1 and 2, and their strengths", () => {
  assert.deepEqual(designFields({ design_tier: 4, design_strengths: ["typography", "cart"] }), { design_tier: 4, design_strengths: ["typography", "cart"] });
  assert.deepEqual(designFields({ design_tier: 3, design_strengths: ["typography", "made-up"] }), { design_tier: 3, design_strengths: ["typography"] });
  for (const tier of [2, 1, null]) {
    assert.deepEqual(designFields({ design_tier: tier, design_strengths: ["typography"] }), { design_tier: null, design_strengths: [] }, `tier ${tier}`);
  }
});

// ---------------------------------------------------------------- order and search

test("order: 4, 3, not rated yet, 2, 1", () => {
  const tiers = [1, null, 4, 2, 3];
  assert.deepEqual([...tiers].sort((a, b) => tierOrder(a) - tierOrder(b)), [4, 3, null, 2, 1]);
});

test("the search lift is small and capped", () => {
  assert.equal(searchLift(2, false), 0);
  assert.equal(searchLift(null, false), 0);
  assert.equal(searchLift(3, false), SEARCH_LIFT.tier3);
  assert.equal(searchLift(4, true), SEARCH_LIFT.cap, "tier 4 and a pick together stop at the cap");
  assert.ok(SEARCH_LIFT.cap <= 0.1);
});

test("an exact match beats a looser one from a higher tier", () => {
  // search.ts orders by query words matched first, then weight × (1 + lift): the lift only splits ties in coverage.
  const exactStandard = { coverage: 3, weight: 0.4, lift: searchLift(2, false) };
  const looserExceptional = { coverage: 2, weight: 0.9, lift: searchLift(4, true) };
  const order = [looserExceptional, exactStandard].sort((a, b) => b.coverage - a.coverage || b.weight * (1 + b.lift) - a.weight * (1 + a.lift));
  assert.equal(order[0], exactStandard);
  const source = readFileSync(new URL("./search.ts", import.meta.url), "utf8");
  assert.match(source, /ORDER BY coverage DESC, weight \* \(1 \+ /, "search.ts still puts coverage before the lift");
});

test("calibration agreement counts exact, within one, and apart", () => {
  assert.deepEqual(agreement([[3, 3], [2, 3], [1, 4], [4, 2]]), { stores: 4, exact: 1, withinOne: 2, apart: 2 });
});

test("each reviewer is compared with every colleague who rated the same store", () => {
  const r = (store: string, reviewer: string, tier: DesignTier): ReviewerRating => ({ store, reviewer, label: `${reviewer}@blimp.test`, tier });
  const out = reviewerAgreement([
    r("a.com", "ana", 4), r("a.com", "ben", 3), r("a.com", "cy", 4),
    r("b.com", "ana", 3), r("b.com", "ben", 1),
    r("c.com", "ana", 2),
  ]);
  const ana = out.find((p) => p.reviewer === "ana")!;
  // a.com: vs ben +1, vs cy 0; b.com: vs ben +2. c.com has nobody else.
  assert.deepEqual(ana, { reviewer: "ana", label: "ana@blimp.test", rated: 3, compared: 3, exact: 1, withinOne: 2, lean: 1 });
  const ben = out.find((p) => p.reviewer === "ben")!;
  assert.deepEqual([ben.rated, ben.compared, ben.exact, ben.withinOne, ben.lean], [2, 3, 0, 2, -1.33], "ben rates lower than the team");
  const cy = out.find((p) => p.reviewer === "cy")!;
  assert.deepEqual([cy.compared, cy.exact, cy.lean], [2, 1, 0.5]);
  assert.equal(out[0].reviewer, "ana", "busiest first");
});

test("a reviewer nobody overlaps with has nothing to compare", () => {
  assert.deepEqual(reviewerAgreement([{ store: "a.com", reviewer: "ana", label: "ana", tier: 3 }]),
    [{ reviewer: "ana", label: "ana", rated: 1, compared: 0, exact: 0, withinOne: 0, lean: null }]);
  assert.deepEqual(reviewerAgreement([]), []);
});

// ---------------------------------------------------------------- staff only

/** Every route file under a folder. */
function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routes(path) : name === "route.ts" ? [path] : [];
  });
}

test("every design rating route answers non-staff (an API key included) with a 404 before any work", () => {
  // A path, not a URL's pathname: on Windows that is "/C:/...", which Node reads as C:\C:\...
  const dir = join(import.meta.dirname, "../app/api/reviews/design");
  const found = routes(dir);
  assert.ok(found.length >= 3, `found ${found.length} routes`);
  for (const path of found) {
    const source = readFileSync(path, "utf8");
    const handlers = [...source.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\(request: Request\) \{\n([\s\S]*?)\n\}/g)];
    assert.ok(handlers.length, `${path} has handlers`);
    for (const [, method, body] of handlers) {
      const [first = "", second = ""] = body.split("\n").filter((l) => l.trim() && !/^\s*try \{$/.test(l)).map((l) => l.trim());
      const inline = /^if \(!\(await staffFor\(request\)\)\) return notStaff\(\);$/.test(first);
      const named = first.match(/^const (\w+) = await staffFor\(request\);$/);
      assert.ok(inline || (named && new RegExp(`^if \\(!${named[1]}( \\|\\| fromAnotherSite\\(request\\))?\\) return notStaff\\(\\);$`).test(second)), `${path} ${method} checks staff first:\n${first}\n${second}`);
    }
  }
  // staffFor reads the session cookie only; an API key (Bearer) has no session, so it is not staff.
  const staff = readFileSync(new URL("./staff.ts", import.meta.url), "utf8");
  assert.match(staff, /userForRequest\(request\)/);
  assert.match(staff, /return user\?\.isStaff \? user : null;/);
});

test("the MCP's suggest tool is a staff tool, and agents only ever suggest", () => {
  const tools = readFileSync(new URL("./mcp/review-tools.ts", import.meta.url), "utf8");
  assert.match(tools, /export const REVIEW_TOOLS = \[[^\]]*"blimp_suggest_design_tier"/, "registered with the staff-only tools");
  const store = readFileSync(new URL("./design-store.ts", import.meta.url), "utf8");
  assert.match(store, /'suggestion', 'agent'/, "an agent's row is a suggestion");
});

// ---------------------------------------------------------------- no tier below 3 leaves the server

test("what customers and keys read carries the tier only through the praise filters", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  // Every place a row's tier is turned into a response field, by file. SQL (ordering, filters) is not a response.
  const sites = read("./sites.ts");
  for (const use of sites.split("\n").filter((l) => /\br\.design_tier\b/.test(l))) {
    assert.ok(/publicTier\(r\.design_tier/.test(use) || /tier: \(r\.design_tier as number \| null\) \?\? null,/.test(use), `sites.ts: ${use}`);
  }
  assert.match(sites, /tier: \(r\.design_tier[^\n]*\n[^\n]*shown:/, "the flow order keeps the tier to sort by; it sends ids only");
  const blocks = read("./blocks.ts");
  assert.deepEqual([...blocks.matchAll(/r\.design_tier[^\n]*/g)].map((m) => m[0].trim()), ["r.design_tier === 4 ? { exceptionalStore: true as const } : {}),"]);
  const data = read("./mcp/data.ts");
  for (const use of data.split("\n").filter((l) => /\br\.design_tier\b/.test(l))) {
    assert.match(use, /r\.design_tier === 4 \? 1\.5 : r\.design_tier === 3/, `mcp/data.ts reads a tier only to score similar blocks: ${use}`);
  }
  assert.doesNotMatch(data, /design_tier: r\.design_tier/, "never copied straight into a result");
});
