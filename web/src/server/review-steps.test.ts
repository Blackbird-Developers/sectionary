// npm test (web): the Review area as a process (lib/review-steps.ts): what each step's card says, with no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AREA_ORDER, AREAS, blocksTile, daysSince, designTile, fixCard, incomingCard, incomingTile, learnedCard, mineTile, oldTabHref, retakesCard, sitesTile, STEP_ORDER, STEPS,
} from "../lib/review-steps.ts";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

test("the steps are numbered 1 to 4 in the order they are worked, and each says where its decisions go", () => {
  assert.deepEqual(STEP_ORDER.map((s) => STEPS[s].num), [1, 2, 3, 4]);
  for (const s of STEP_ORDER) assert.ok(STEPS[s].flows.length > 0 && STEPS[s].about.length > 0, s);
  // A retake from Incoming or Fix blocks goes to Retakes, and a done retake back to Incoming.
  assert.ok(STEPS.incoming.flows.some((f) => f.what === "Retake" && f.goes === "Retakes"));
  assert.ok(STEPS.blocks.flows.some((f) => f.what === "Retake block" && f.goes === "Retakes"));
  assert.ok(STEPS.retakes.flows.some((f) => f.goes.startsWith("Incoming")));
  assert.deepEqual(AREA_ORDER, ["incoming", "sites", "retakes", "ab", "design", "mine"]);
  assert.equal(AREAS.incoming.href, STEPS.incoming.href);
  assert.equal(AREAS.blocks.href, STEPS.incoming.href);
  assert.equal(AREAS.retakes.href, STEPS.retakes.href);
});

test("no em dash in anything the Review screens say", () => {
  const words = JSON.stringify({ AREAS, STEPS });
  assert.ok(!words.includes("—"), "an em dash slipped in");
});

test("Incoming asks for the pages back from a retake first, then problems, then a spot-check", () => {
  assert.equal(incomingCard(null).loading, true);
  const back = incomingCard({ waiting: 12, problems: 3, retaken: 2, oldest: daysAgo(4) }, NOW);
  assert.deepEqual(back, { count: 12, sub: "pages wait · oldest 4 days", next: "Next: check 2 pages back from a retake", act: true });
  assert.equal(incomingCard({ waiting: 12, problems: 3, retaken: 1, oldest: null }, NOW).next, "Next: check 1 page back from a retake");
  assert.equal(incomingCard({ waiting: 12, problems: 3, retaken: 0, oldest: daysAgo(1) }, NOW).next, "Next: 3 in Problems found");
  assert.equal(incomingCard({ waiting: 5, problems: 0, retaken: 0, oldest: daysAgo(0) }, NOW).sub, "pages wait · oldest today");
  assert.equal(incomingCard({ waiting: 5, problems: 0, retaken: 0, oldest: null }, NOW).next, "Next: spot-check, approve the clean ones");
  assert.deepEqual(incomingCard({ waiting: 0, problems: 0, retaken: 0, oldest: null }, NOW), { count: 0, sub: "nothing waits", next: "All clear", act: false });
});

test("Fix blocks counts flags and AI unsure, flags first", () => {
  assert.deepEqual(fixCard({ open: 4, unsure: 9 }), { count: 13, sub: "live blocks to decide", next: "Next: decide 4 flagged", act: true });
  assert.equal(fixCard({ open: 0, unsure: 1234 }).next, "Next: 1,234 the AI was unsure of");
  assert.deepEqual(fixCard({ open: 0, unsure: 0 }), { count: 0, sub: "nothing to decide", next: "All clear", act: false });
});

test("Retakes asks for a person only when tries ran out; otherwise it runs by itself", () => {
  assert.deepEqual(retakesCard({ running: 2, waiting: 3, needs: 1 }), { count: 3, sub: "2 running in AWS · 1 needs you", next: "Next: 1 needs you", act: true });
  assert.equal(retakesCard({ running: 0, waiting: 2, needs: 2 }).next, "Next: 2 need you");
  // Three that failed (Gap, Farfetch, YesStyle, Dec 2026) are not "running by itself": the frame counts them as needing you.
  assert.deepEqual(retakesCard({ running: 0, waiting: 3, needs: 3 }), { count: 3, sub: "0 running in AWS · 3 need you", next: "Next: 3 need you", act: true });
  // A retake waiting for the crawler and its running job are the same page: counted once.
  assert.deepEqual(retakesCard({ running: 1, waiting: 1, needs: 0 }), { count: 1, sub: "1 running in AWS · 0 need you", next: "Nothing to do: it runs by itself", act: false });
  assert.deepEqual(retakesCard({ running: 0, waiting: 0, needs: 0 }), { count: 0, sub: "0 running in AWS · 0 need you", next: "Nothing running", act: false });
  // Left for later: they wait for Start all, so the card asks for it. One that needs a person still comes first.
  assert.deepEqual(retakesCard({ running: 0, waiting: 4, needs: 0, later: 3 }), { count: 4, sub: "0 running in AWS · 0 need you", next: "Next: start 3 pages", act: true });
  assert.equal(retakesCard({ running: 0, waiting: 4, needs: 1, later: 3 }).next, "Next: 1 needs you");
  assert.equal(retakesCard(null).loading, true);
  assert.equal(learnedCard().count, null);
});

test("the Review home tiles: Blocks says the first step that needs you", () => {
  const cards = [
    incomingCard({ waiting: 0, problems: 0, retaken: 0, oldest: null }, NOW),
    fixCard({ open: 2, unsure: 0 }),
    retakesCard({ running: 0, waiting: 1, needs: 1 }),
    learnedCard(),
  ];
  assert.deepEqual(blocksTile(cards), { count: 3, sub: "", next: "Next: decide 2 flagged", act: true });
  assert.equal(blocksTile([incomingCard(null), ...cards.slice(1)]).loading, true);
  assert.equal(blocksTile([cards[0], fixCard({ open: 0, unsure: 0 }), retakesCard({ running: 1, waiting: 1, needs: 0 }), cards[3]]).next, "All clear");
  assert.equal(sitesTile({ open: 1, blocks: 4 }).next, "Next: 1 flagged store");
  assert.equal(sitesTile({ open: 0, blocks: 4 }).next, "Next: 4 blocks to fix");
  assert.equal(designTile({ rate: 0, second: 2, settle: 1 }).next, "Next: 3 to settle or second");
  assert.equal(designTile({ rate: 7, second: 2, settle: 1 }).count, 10);
  assert.equal(mineTile(null).loading, true);
  assert.equal(mineTile(42).count, 42);
});

test("the Incoming tile on the Review home says what the Incoming step says, with no second line", () => {
  assert.equal(incomingTile(incomingCard(null)).loading, true);
  assert.deepEqual(incomingTile(incomingCard({ waiting: 5, problems: 2, retaken: 0, oldest: null }, NOW)), { count: 5, sub: "", next: "Next: 2 in Problems found", act: true });
  assert.deepEqual(incomingTile(incomingCard({ waiting: 0, problems: 0, retaken: 0, oldest: null }, NOW)), { count: 0, sub: "", next: "All clear", act: false });
});

test("the old /review?tab= links land where each lives now", () => {
  assert.equal(oldTabHref("sites"), "/review/sites");
  assert.equal(oldTabHref("design"), "/review/design");
  assert.equal(oldTabHref("mine"), "/review/mine");
  assert.equal(oldTabHref("queue"), "/review/blocks");
  assert.equal(oldTabHref(undefined), null);
  assert.equal(oldTabHref("nonsense"), null);
});

test("days are said the way a person says them", () => {
  assert.equal(daysSince(daysAgo(0.5), NOW), "today");
  assert.equal(daysSince(daysAgo(1.2), NOW), "1 day");
  assert.equal(daysSince(daysAgo(1500), NOW), "1,500 days");
});
