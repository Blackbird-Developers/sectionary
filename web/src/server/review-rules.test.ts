// npm test (web): what a hide may do and what a review must say (lib/review-rules.ts), with no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_MAY_HIDE, agentMayHide, cleanRegions, cleanReview, MAX_ALSO_TYPES, cleanSiteReview, differingShare, ELEMENT_ISSUES, ELEMENTS, FLOW_PAGES, hasWords, hiddenReason, hideChecks, isMachineReviewer,
  isModelReviewer, ISSUES, MAX_REGIONS, modelReviewer, placeAfterRecapture, regionBox,
  regionLine, RULE_LIMITS, ruleFlag, RULES_MAY_HIDE, sameBlock, sameContent, SCREEN_HEIGHT, SITE_ISSUES, type HideFacts, type Placed, type RuleFacts,
} from "../lib/review-rules.ts";
import { FLOW_STEPS } from "../lib/flows.ts";
import { BLOCK_TYPES, STYLE_TAGS } from "./mcp/taxonomy.ts";

const LISTS = { types: BLOCK_TYPES as readonly string[], tags: STYLE_TAGS as readonly string[] };

const facts = (over: Partial<HideFacts> = {}): HideFacts => ({ host: "store.test", issue: "low-value", blockHeight: 400, pageHeight: 6000, storeKeepsOthers: true, ...over });

test("an ordinary hide raises nothing", () => {
  assert.deepEqual(hideChecks(facts()), []);
});

test("a blank, whole-page or cut-mid-section block is a page problem: hidden for now, and a page retake is opened", () => {
  for (const issue of ["blank", "whole-page", "cut-mid-section"]) {
    const [check, ...rest] = hideChecks(facts({ issue }));
    assert.equal(check.code, "page-fault");
    assert.equal(check.opensRetake, true);
    assert.equal(check.confirm, false, "the reviewer is not asked: the retake is opened for them");
    assert.equal(rest.length, 0);
  }
  for (const issue of ["sliver", "overlay", "low-value", "wrong-type", "duplicate", "other"]) assert.deepEqual(hideChecks(facts({ issue })), []);
});

test("a block over half its page is a page problem too, whatever it was flagged as", () => {
  assert.equal(hideChecks(facts({ blockHeight: 3001 }))[0]?.code, "covers-page");
  assert.equal(hideChecks(facts({ blockHeight: 3001 }))[0]?.opensRetake, true);
  assert.deepEqual(hideChecks(facts({ blockHeight: 3000 })), [], "exactly half is not over half");
  assert.deepEqual(hideChecks(facts({ blockHeight: 9000, pageHeight: null })), [], "no page height recorded: nothing to compare");
  assert.deepEqual(hideChecks(facts({ issue: "blank", blockHeight: 5000 })).map((c) => c.code), ["page-fault"], "one retake, not two");
});

test("hiding a store's last block on the wall needs the reviewer's confirmation", () => {
  const [check] = hideChecks(facts({ storeKeepsOthers: false }));
  assert.equal(check.code, "empties-store");
  assert.equal(check.confirm, true);
  assert.match(check.message, /store\.test/);
  assert.deepEqual(hideChecks(facts({ issue: "blank", storeKeepsOthers: false })).map((c) => c.code), ["page-fault", "empties-store"]);
});

test("a review says what is wrong: an issue from the list, and a comment with Other", () => {
  assert.deepEqual(cleanReview({ action: "hide", issue: "sliver", comment: "  a  strip\n " }), { action: "hide", issue: "sliver", comment: "a strip", scope: "block", type: null, tags: null, also: null, regions: [] });
  assert.ok("error" in cleanReview({ action: "hide" }), "a hide with no issue");
  assert.ok("error" in cleanReview({ action: "retake" }), "a retake with no issue");
  assert.ok("error" in cleanReview({ action: "hide", issue: "ugly" }), "an issue not on the list");
  assert.ok("error" in cleanReview({ action: "hide", issue: "other" }), "Other with no comment");
  assert.ok(!("error" in cleanReview({ action: "hide", issue: "other", comment: "wrong brand" })));
  assert.deepEqual(cleanReview({ action: "keep" }), { action: "keep", issue: null, comment: null, scope: "block", type: null, tags: null, also: null, regions: [] });
});

test("there is no way to ask for a block to be removed from its page", () => {
  for (const action of ["delete", "remove", "takedown", "", undefined, 3]) assert.ok("error" in cleanReview({ action, issue: "blank" }), String(action));
  assert.ok("error" in cleanReview({ action: "retake", issue: "blank", scope: "section" }), "only a hide covers a section");
  assert.equal((cleanReview({ action: "hide", issue: "overlay", scope: "section" }) as { scope: string }).scope, "section");
});

test("the issue list is the nine in the brief, in the order the number keys pick them", () => {
  assert.deepEqual(ISSUES.map((i) => i.key), ["blank", "whole-page", "cut-mid-section", "sliver", "overlay", "low-value", "wrong-type", "duplicate", "other"]);
});

test("a hidden block's reason reads back as hide-blocks --status expects", () => {
  assert.equal(hiddenReason("low-value", "bare\nline", 2), "review: low-value (2/5): bare line");
  assert.equal(hiddenReason("blank"), "review: blank");
  assert.equal(hiddenReason(null), "review: hide");
  assert.equal(hiddenReason("other", "x".repeat(500)).length, 300);
});

test("a type correction may add up to two also types, from the same list, never the main type", () => {
  const also = (v: unknown) => cleanReview({ action: "retag", type: "hero", also: v }, LISTS);
  assert.deepEqual((also(["footer", "hero", "footer"]) as { also: string[] }).also, ["footer"]);
  assert.deepEqual((also([]) as { also: string[] }).also, []);
  assert.equal((also(undefined) as { also: null }).also, null);
  assert.ok("error" in also(["my-own-type"]));
  assert.ok("error" in also("footer"));
  assert.equal(MAX_ALSO_TYPES, 2);
  const three = LISTS.types.filter((t) => t !== "hero").slice(0, 3);
  assert.ok(three.length < 3 || "error" in also(three));
});

test("a type correction picks from the tagger's own lists, and nothing else", () => {
  assert.deepEqual(cleanReview({ action: "retag", type: "hero" }, LISTS), { action: "retag", issue: "wrong-type", comment: null, scope: "block", type: "hero", tags: null, also: null, regions: [] });
  assert.deepEqual((cleanReview({ action: "retag", type: "footer", tags: ["dark", "minimal", "dark"], issue: "other", comment: "was a banner" }, LISTS) as { tags: string[]; issue: string }),
    { action: "retag", issue: "other", comment: "was a banner", scope: "block", type: "footer", tags: ["dark", "minimal"], also: null, regions: [] });
  // The layout (migration 0059): its own field, only in the answer when the reviewer said something about it.
  const LAID = { ...LISTS, layouts: ["grid", "steps"] };
  assert.equal("layout" in cleanReview({ action: "retag", type: "hero" }, LAID), false, "left out: the block keeps its layout");
  assert.equal((cleanReview({ action: "retag", type: "hero", layout: "grid" }, LAID) as { layout?: string | null }).layout, "grid");
  assert.equal((cleanReview({ action: "retag", type: "hero", layout: null }, LAID) as { layout?: string | null }).layout, null, "null clears it");
  assert.equal((cleanReview({ action: "retag", type: "hero", layout: "" }, LAID) as { layout?: string | null }).layout, null, "so does an empty string");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", layout: "zigzag" }, LAID), "a layout outside the list");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", layout: "hero" }, LAID), "a type is not a layout");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", layout: "grid" }, LISTS), "without the list of layouts none is accepted");
  assert.ok("error" in cleanReview({ action: "retag" }, LISTS), "no type");
  assert.ok("error" in cleanReview({ action: "retag", type: "my-own-type" }, LISTS), "a type outside the taxonomy");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", tags: ["shiny"] }, LISTS), "a style tag outside the taxonomy");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", tags: "dark" }, LISTS), "tags not a list");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero", scope: "section" }, LISTS), "one block at a time");
  assert.ok("error" in cleanReview({ action: "retag", type: "hero" }), "without the lists there is nothing to check against, so nothing is accepted");
});

// A page captured again (brief section 6): a hide or a hand-set type follows its block, or a person is asked.
const TEXT = "Free shipping on every order over fifty pounds, returns within thirty days";
const at = (id: string, top: number, height: number, more: Partial<Placed> = {}): Placed => ({ id, viewport: "desktop", top, height, typeHint: "banner", text: TEXT, ...more });

test("after a recapture a block is itself when it is about where and what it was", () => {
  const was = at("old", 2000, 400);
  assert.ok(sameBlock(was, at("new", 2000, 400)), "nothing moved");
  assert.ok(sameBlock(was, at("new", 2380, 440)), "a banner was added above and it grew a little");
  assert.ok(sameBlock(at("old", 2000, 400, { typeHint: "banner-part" }), at("new", 2000, 400)), "a slice of a section is that section");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { viewport: "mobile" })), "the other viewport");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { typeHint: "footer" })), "another section");
  assert.ok(!sameBlock(was, at("new", 2000, 700)), "nearly twice as tall");
  assert.ok(!sameBlock(was, at("new", 3200, 400)), "far down the page from where it was");
  assert.ok(!sameBlock(was, at("new", 2000, 400, { text: "Meet the team behind the brand and read how we started in a garage" })), "other words in the same place");
  assert.ok(sameBlock(at("old", 9000, 300), at("new", 10200, 300)), "deep in a long page, more room to move");
  assert.ok(sameBlock(at("old", 100, 30, { text: "" }), at("new", 100, 50, { text: "" })), "a short strip may change by 24px");
});

test("a blank block that now has content is not the block that was hidden", () => {
  assert.ok(sameContent("", " "), "both empty");
  assert.ok(sameContent("Sale", "New in"), "a label is not enough text to tell two blocks apart");
  assert.ok(!sameContent("", TEXT), "empty then, loaded now");
  assert.ok(sameContent(TEXT, TEXT.toUpperCase() + " today"), "the same words");
  assert.ok(!sameBlock(at("old", 800, 600, { text: "" }), at("new", 800, 600)), "the capture worked this time: a person decides");
});

test("each old block gets at most one new one, the nearest first, and the rest a block to look at", () => {
  const was = [at("a", 1000, 400), at("b", 1500, 400), at("gone", 5000, 2000, { text: "" })];
  const now = [at("x", 1010, 400), at("y", 1490, 400), at("z", 5200, 600, { text: "Shop the look" }), at("m", 1000, 400, { viewport: "mobile" })];
  const placed = placeAfterRecapture(was, now);
  assert.equal(placed.get("a")?.same?.id, "x");
  assert.equal(placed.get("b")?.same?.id, "y", "the second of two alike keeps its own place");
  assert.equal(placed.get("gone")?.same, null, "a whole-page block cut properly this time matches nothing");
  assert.equal(placed.get("gone")?.near?.id, "z", "the block now covering its place is the one to look at");
  assert.deepEqual(placeAfterRecapture([at("a", 0, 100)], []).get("a"), { same: null, near: null }, "an empty capture");
  // Two old blocks cannot both become one new block.
  const two = placeAfterRecapture([at("a", 1000, 400), at("b", 1100, 400)], [at("x", 1090, 400)]);
  assert.deepEqual([two.get("a")?.same?.id, two.get("b")?.same?.id], [undefined, "x"]);
  assert.equal(two.get("a")?.near?.id, "x");
});

test("an agent may hide a failed capture or an empty strip by itself, and nothing else (owner question 3)", () => {
  assert.deepEqual([...AGENT_MAY_HIDE], ["blank", "sliver"]);
  assert.ok(AGENT_MAY_HIDE.every((issue) => ISSUES.some((i) => i.key === issue)), "each is an issue a person can pick");
  assert.ok(!AGENT_MAY_HIDE.includes("low-value"), "whether a block is worth showing stays a person's call");
});

test("a flag may come with nothing (one press on the wall); a hide that is applied still has to say what is wrong", () => {
  const flag = cleanReview({ action: "hide", apply: false });
  assert.ok(!("error" in flag), "a bare flag is taken");
  assert.deepEqual(flag, { action: "hide", issue: null, comment: null, scope: "block", type: null, tags: null, also: null, regions: [] });
  assert.ok("error" in cleanReview({ action: "hide" }), "a hide done at once needs an issue");
  assert.ok("error" in cleanReview({ action: "hide", apply: true }));
  assert.ok("error" in cleanReview({ action: "retake", apply: false }), "a retake always says why");
  assert.ok("error" in cleanReview({ action: "hide", apply: false, issue: "other" }), "Other still needs its comment on a flag");
});

test("marked parts are boxes inside the block, in fractions; each says what it is, and what is wrong only when something is", () => {
  const part = (over: Record<string, unknown> = {}) => ({ x: 0.1, y: 0.25, w: 0.5, h: 0.5, element: "badge", ...over });
  assert.deepEqual(cleanRegions(undefined), []);
  assert.deepEqual(cleanRegions(null), []);
  assert.deepEqual(cleanRegions([part()]), [{ x: 0.1, y: 0.25, w: 0.5, h: 0.5, element: "badge", issue: null, note: null }], "named and nothing wrong: a label for the part, no more");
  assert.deepEqual(cleanRegions([part({ issue: "blank", note: "  the sale   badge did not load " })]),
    [{ x: 0.1, y: 0.25, w: 0.5, h: 0.5, element: "badge", issue: "blank", note: "the sale badge did not load" }]);
  assert.deepEqual(cleanRegions([part({ issue: "" })])[0 as never]["issue"], null, "an empty issue is none");
  // A box that runs past the edge is cut back to the block; one that starts before it starts at the edge.
  assert.deepEqual(cleanRegions([part({ x: 0.8, y: -0.2, w: 0.5, h: 0.4 })]), [{ x: 0.8, y: 0, w: 0.2, h: 0.4, element: "badge", issue: null, note: null }]);
  assert.deepEqual(cleanRegions([part({ x: 0.123456, y: 0, w: 0.333333, h: 1 })]), [{ x: 0.1235, y: 0, w: 0.3333, h: 1, element: "badge", issue: null, note: null }], "rounded to a ten-thousandth");
  for (const bad of ["a box", [part({ w: 0.001 })], [part({ x: 1 })], [part({ x: "0" })], [part({ w: NaN })], [null],
    [{ x: 0, y: 0, w: 0.5, h: 0.5 }], [part({ element: "widget" })], [part({ element: null })], [part({ issue: "ugly" })],
    [part({ element: "other" })], [part({ issue: "other" })], [part({ issue: "other", note: "   " })],
    Array.from({ length: MAX_REGIONS + 1 }, () => part())]) {
    assert.ok("error" in (cleanRegions(bad) as object), JSON.stringify(bad));
  }
  assert.ok(!("error" in cleanRegions([part({ element: "other", note: "a size chart" }), part({ issue: "other", note: "wrong colour" })])), "Other with its comment");
  assert.ok(ELEMENTS.some((e) => e.key === "button") && ELEMENTS.some((e) => e.key === "badge") && ELEMENTS.some((e) => e.key === "label"));
  assert.equal(new Set(ELEMENTS.map((e) => e.key)).size, ELEMENTS.length);
  assert.equal(new Set(ELEMENT_ISSUES.map((i) => i.key)).size, ELEMENT_ISSUES.length);
  assert.ok(ELEMENT_ISSUES.some((i) => i.key === "blank"), "a part can be blank, like a block");
  const withMarks = cleanReview({ action: "hide", issue: "overlay", regions: [part({ x: 0, y: 0.9, w: 1, h: 0.1, element: "popup", issue: "overlay", note: "cookie banner" })] });
  assert.ok(!("error" in withMarks) && withMarks.regions.length === 1 && withMarks.regions[0].element === "popup", "a review carries its marks");
  assert.ok("error" in cleanReview({ action: "hide", issue: "overlay", regions: [part({ x: 2 })] }), "a bad mark refuses the review");
  assert.ok("error" in cleanReview({ action: "keep", regions: [{ x: 0, y: 0, w: 1, h: 1 }] }), "so does a part that does not say what it is");
});

test("a marked part in the block's own pixels, for cropping its screenshot", () => {
  assert.deepEqual(regionBox({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, { width: 1440, height: 800 }), { left: 360, top: 400, width: 720, height: 200 });
  assert.deepEqual(regionBox({ x: 0, y: 0, w: 0.0001, h: 0.0001 }, { width: 100, height: 100 }), { left: 0, top: 0, width: 1, height: 1 }, "never an empty crop");
});

test("a site review: a bare flag, or a verdict that says what the problem is", () => {
  assert.deepEqual(cleanSiteReview({}), { verdict: null, issue: null, comment: null }, "one press on a site is a flag with nothing more");
  assert.deepEqual(cleanSiteReview({ verdict: "valuable" }), { verdict: "valuable", issue: null, comment: null });
  assert.deepEqual(cleanSiteReview({ verdict: "not-valuable", comment: "  a parked   domain " }), { verdict: "not-valuable", issue: null, comment: "a parked domain" });
  assert.deepEqual(cleanSiteReview({ verdict: "problem", issue: "blocked" }), { verdict: "problem", issue: "blocked", comment: null });
  assert.ok("error" in cleanSiteReview({ verdict: "problem" }), "has problems must say which");
  assert.ok("error" in cleanSiteReview({ verdict: "remove-it" }), "only the three verdicts");
  assert.ok("error" in cleanSiteReview({ issue: "blank" }), "a block's issue is not a site's");
  assert.ok("error" in cleanSiteReview({ issue: "other" }), "Other needs a comment");
  assert.ok(!("error" in cleanSiteReview({ issue: "other", comment: "sells services, not goods" })));
  assert.equal(new Set(SITE_ISSUES.map((i) => i.key)).size, SITE_ISSUES.length);
});

// ---------------------------------------------------------------- a block that is part of a flow

test("a hide on a flow page says the block stays in the store's flow, and asks for nothing", () => {
  assert.deepEqual([...FLOW_PAGES], [...FLOW_STEPS], "the flow's own steps (lib/flows.ts)");
  for (const pageType of FLOW_STEPS) {
    const [check, ...rest] = hideChecks(facts({ pageType }));
    assert.equal(check.code, "flow-step");
    assert.equal(check.confirm, false, "a hide is always allowed: the page keeps the block");
    assert.equal(check.opensRetake, false);
    assert.match(check.message, new RegExp(`on the ${pageType} page, a step in store\\.test's flow, and stays there`));
    assert.match(check.message, /ask for a page retake/);
    assert.equal(rest.length, 0);
  }
  assert.deepEqual(hideChecks(facts({ pageType: "about" })), [], "not a step of the flow");
  assert.deepEqual(hideChecks(facts({ pageType: null })), []);
  // With a page fault the retake is already opened: the flow line does not ask for it again, and comes last.
  const both = hideChecks(facts({ issue: "blank", pageType: "product", storeKeepsOthers: false }));
  assert.deepEqual(both.map((c) => c.code), ["page-fault", "empties-store", "flow-step"]);
  assert.doesNotMatch(both[2].message, /ask for a page retake/);
});

// ---------------------------------------------------------------- marked parts, later

test("a part marked on an earlier capture keeps saying so, and a person's own marks never do", () => {
  const part = { x: 0.1, y: 0.2, w: 0.3, h: 0.4, element: "button", issue: null, note: null };
  assert.deepEqual(cleanRegions([{ ...part, earlier: true }]), [{ ...part, earlier: true }]);
  assert.deepEqual(cleanRegions([part, { ...part, earlier: false }, { ...part, earlier: "yes" }]), [part, part, part]);
});

test("a marked part is placed on the page in words, for whoever runs the retake", () => {
  const at = { viewport: "mobile", top: 1000, height: 400 };
  assert.equal(regionLine({ x: 0.25, y: 0.5, w: 0.5, h: 0.25, element: "price", issue: "blank", note: "No price shows" }, at),
    "Price, blank: mobile, 1,200 to 1,300px down the page, 25% to 75% across. No price shows");
  assert.equal(regionLine({ x: 0, y: 0, w: 1, h: 1, element: null, issue: null, note: null }, at), "Part: mobile, 1,000 to 1,400px down the page, 0% to 100% across");
});

// ---------------------------------------------------------------- the capture rules

const seen = (over: Partial<RuleFacts> = {}): RuleFacts => ({ viewport: "desktop", height: 600, text: "", images: 0, videos: 0, differing: null, ...over });

test("the rules stand where the measurement against the 26 Nov review put them", () => {
  assert.deepEqual(RULE_LIMITS, { blankShare: 0.01, flatShare: 0.001, tallScreens: 3, sliverHeight: 60 });
  assert.deepEqual(SCREEN_HEIGHT, { desktop: 900, mobile: 812 });
  assert.deepEqual([...RULES_MAY_HIDE], ["blank", "sliver"], "whole-page never hides: the review kept four in five of what it flags");
  assert.ok(RULES_MAY_HIDE.every((issue) => AGENT_MAY_HIDE.includes(issue)), "a rule hides nothing an agent may not");
});

test("an agent never hides a flag a capture rule made, whatever its issue: flag-only means a person hides", () => {
  assert.equal(agentMayHide({ issue: "blank", reviewer: "reviewer@blimp.test" }), true);
  assert.equal(agentMayHide({ issue: "sliver", reviewer: 'agent "queue helper" (ana@blimp.test)' }), true);
  assert.equal(agentMayHide({ issue: "low-value", reviewer: "reviewer@blimp.test" }), false);
  for (const issue of ["blank", "sliver", "whole-page"]) assert.equal(agentMayHide({ issue, reviewer: "capture rules" }), false, issue);
  assert.equal(agentMayHide({ issue: null, reviewer: "reviewer@blimp.test" }), false);
});

test("nor a flag Blimp's model made: a person decides those too, and an agent's name never passes for the model's", () => {
  for (const version of ["1.0", "1.12", "2"]) {
    assert.equal(isModelReviewer(modelReviewer(version)), true, version);
    for (const issue of ["blank", "sliver"]) assert.equal(agentMayHide({ issue, reviewer: modelReviewer(version) }), false, `${version} ${issue}`);
  }
  for (const name of ['agent "Blimp 1.0" (ana@blimp.test)', "Blimp 1.0 ", "Blimp", "Blimp 1.0b", "blimp 1.0", "reviewer@blimp.test", "capture rules", null, undefined]) {
    assert.equal(isModelReviewer(name), false, String(name));
  }
  assert.deepEqual([isMachineReviewer("capture rules"), isMachineReviewer("Blimp 1.0"), isMachineReviewer('agent "x" (ana@blimp.test)'), isMachineReviewer(null)], [true, true, false, false]);
});

test("sliver: under 60px with no text, image or video", () => {
  assert.equal(ruleFlag(seen({ height: 59 }))?.issue, "sliver");
  assert.equal(ruleFlag(seen({ height: 60 })), null, "60px is not under 60px");
  assert.equal(ruleFlag(seen({ height: 20, text: "Free shipping" })), null, "an announcement bar has words");
  assert.equal(ruleFlag(seen({ height: 20, images: 1 })), null, "a thin image strip");
  assert.equal(ruleFlag(seen({ height: 20, videos: 1 })), null);
  assert.equal(ruleFlag(seen({ height: 20, text: " \n · — " }))?.issue, "sliver", "punctuation and spaces are not words");
  assert.equal(ruleFlag(seen({ height: 20, differing: 0 }))?.issue, "sliver", "a strip is a sliver whatever its colour");
  assert.equal(ruleFlag(seen({ height: 59 }), { ...RULE_LIMITS, sliverHeight: 40 }), null, "the brief's 40px found one block in 25,153");
});

test("blank: a screenshot of one flat colour, whatever text the page has there", () => {
  const flat = ruleFlag(seen({ differing: 0, text: "Shop New arrivals Sale Account Cart (0)" }));
  assert.equal(flat?.issue, "blank", "a header whose text is in the page and not in the picture");
  assert.equal(flat?.why, "The screenshot is one flat colour: 0% of it differs (rule: under 0.1%), though the page has text there, so it did not render.");
  assert.equal(ruleFlag(seen({ differing: 0.0009 }))?.why, "The screenshot is one flat colour: 0.09% of it differs (rule: under 0.1%).");
  assert.equal(ruleFlag(seen({ differing: 0.001, text: "Your cart is empty" })), null, "0.1% is not under 0.1%");
  assert.equal(ruleFlag(seen({ differing: 0.0036, text: "Your cart is empty. Continue shopping" })), null, "a designed empty cart is a line of text on a flat page: kept");
});

test("blank: with no text at all, a screenshot that is nearly one flat colour", () => {
  const blank = ruleFlag(seen({ differing: 0.004 }));
  assert.equal(blank?.issue, "blank");
  assert.equal(blank?.why, "No text, and 0.4% of the screenshot differs from its main colour (rule: under 1%).");
  assert.equal(ruleFlag(seen({ differing: 0.01 })), null, "1% is not under 1%");
  assert.equal(ruleFlag(seen({ differing: 0.004, text: "One small line on a white band" })), null, "words on a flat band are content");
  assert.equal(ruleFlag(seen({ differing: null })), null, "the screenshot was not read: the rule does not guess");
  assert.equal(ruleFlag(seen({ differing: 0, height: 9000 }))?.issue, "blank", "blank, however tall");
});

test("whole-page: taller than three screens of its viewport", () => {
  assert.equal(ruleFlag(seen({ height: 2701, text: "Words" }))?.issue, "whole-page");
  assert.equal(ruleFlag(seen({ height: 2700, text: "Words" })), null, "three screens exactly is not over three");
  assert.equal(ruleFlag(seen({ viewport: "mobile", height: 2437, text: "Words" }))?.issue, "whole-page", "a mobile screen is 812px");
  assert.equal(ruleFlag(seen({ viewport: "mobile", height: 2436, text: "Words" })), null);
  assert.equal(ruleFlag(seen({ height: 5000, differing: 0.4 }))?.issue, "whole-page", "a tall block of pictures");
  assert.equal(ruleFlag(seen({ height: 2000, text: "Words" }), { ...RULE_LIMITS, tallScreens: 2 })?.issue, "whole-page", "the limits can be tuned");
});

test("words are letters or digits in any script", () => {
  for (const text of ["a", "7", "Ünïcode", "日本語", "شكرا"]) assert.equal(hasWords(text), true, text);
  for (const text of ["", "   ", "•—·", null, undefined]) assert.equal(hasWords(text), false, String(text));
});

test("the share of pixels that differ from the main colour", () => {
  const pixels = (count: number, colour: number[], other: number[], others: number) =>
    new Uint8Array(Array.from({ length: count }, (_, i) => (i < others ? other : colour)).flat());
  assert.equal(differingShare(pixels(1000, [250, 250, 250], [0, 0, 0], 0), 3), 0);
  assert.equal(differingShare(pixels(1000, [250, 250, 250], [20, 20, 20], 9), 3), 0.009);
  assert.equal(differingShare(pixels(1000, [250, 250, 250], [244, 251, 249], 300), 3), 0, "what compression does to a flat area is not a difference");
  assert.equal(differingShare(pixels(1000, [250, 250, 250], [230, 250, 250], 300), 3), 0.3, "a tint is");
  assert.equal(differingShare(new Uint8Array([10, 20, 30, 255, 10, 20, 30, 255, 200, 20, 30, 255, 10, 20, 30, 255]), 4), 0.25, "four channels: alpha is not a colour");
  assert.equal(differingShare(new Uint8Array(0), 3), 1, "no image is not a blank image");
});
