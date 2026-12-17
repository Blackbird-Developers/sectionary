// npm test: the review learner's pure half, lib/learner.ts (no database, no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEARN_SCHEMA, LEARN_SYSTEM, chunk, describe, emptyLessons, isAnswer, isProblem, meaning, mergeAnswer, noteFor, ref, refOf, renderMarkdown, settingsLine, summarize, unread,
  type Answer, type Decision, type Lessons,
} from "../lib/learner.ts";

let n = 0;
const decision = (more: Partial<Decision> = {}): Decision => {
  n++;
  const hex = n.toString(16).padStart(8, "0");
  return {
    id: `${hex}-0000-4000-8000-000000000000`, at: `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`, by: "leke", kind: "own",
    action: "hide", status: "applied", issue: "blank", comment: null, note: null, scope: "block",
    host: "a.test", url: "https://a.test/products/x", pageType: "product", viewport: "desktop", blockType: "hero",
    top: 0, height: 900, pageHeight: 6000, strategy: "shopify-sections", capturedAt: "2026-11-24T08:00:00.000Z",
    previousType: null, proposedType: null, blockId: "b1", imageKey: "https://cdn.test/a.webp", thumbKey: "https://cdn.test/a_thumb.webp",
    ...more,
  };
};
const answer = (more: Partial<Answer> = {}): Answer => ({ summary: "s", causes: [], store_notes: [], team_rules: [], tagger_fixes: [], questions: [], ...more });
const cause = (id: string, more: Partial<Answer["causes"][number]> = {}): Answer["causes"][number] => ({
  id, title: id, issue: "blank", what_goes_wrong: "w", likely_cause: "c", fix_where: "harvester", fix_change: "f", stores: ["a.test"], examples: [], new_cases: 1, confidence: "low", ...more,
});
const NOW = "2026-12-01T12:00:00.000Z";

test("a decision reads the way a person would say it", () => {
  assert.equal(meaning(decision()), "hid this block from the wall");
  assert.equal(meaning(decision({ status: "rejected", note: "Hidden from the wall. Brought back by Ben." })), "hid this block, then it was brought back");
  assert.equal(meaning(decision({ action: "retake", status: "open" })), "asked for a retake of this block (the crawler captures its page again) (waiting)");
  assert.equal(meaning(decision({ action: "retag", previousType: "usp-bar", proposedType: "video" })), "corrected the type usp-bar to video");
  assert.equal(meaning(decision({ kind: "on-ai", status: "rejected", note: "Hidden. Brought back by Ben." })), "overturned an AI hide of this block (brought it back)");
  assert.equal(meaning(decision({ action: "hide", scope: "section" })), "hid every copy of this section in the store from the wall");
});

test("a retake says whether it worked, and a page or store decision says what it was", () => {
  assert.equal(meaning(decision({ action: "retake", outcome: "worked" })), "asked for a retake of this block (the crawler captures its page again), and it worked: the new capture was approved");
  assert.equal(meaning(decision({ action: "retake", outcome: "failed" })), "asked for a retake of this block (the crawler captures its page again), and it did not work: the new capture was turned down");
  assert.equal(meaning(decision({ action: "retake" })), "asked for a retake of this block (the crawler captures its page again)", "the crawler answered, nobody has decided the new capture yet");
  assert.equal(meaning(decision({ kind: "on-ai", action: "retake", outcome: "worked" })), "confirmed an AI retake of this block, and it worked: the new capture was approved");
  assert.equal(meaning(decision({ source: "capture", action: "reject" })), "rejected the page's new capture in Incoming (it is never shown)");
  assert.equal(meaning(decision({ source: "site", action: "verdict", verdict: "valuable" })), "judged the store valuable (worth having in the library)");
  assert.equal(meaning(decision({ source: "site", action: "verdict", verdict: "not-valuable", status: "rejected" })), "judged the store not valuable (nothing a user would learn from), then took that back");
  assert.equal(meaning(decision({ source: "site", action: "flag", status: "open", scope: "page" })), "flagged a page of the store");
  assert.equal(meaning(decision({ source: "site", action: "flag", kind: "on-ai", status: "rejected" })), "dismissed an AI's flag of the store");
});

test("what the model reads names the decision, the store, the place on the page and how it was cut", () => {
  const text = describe(decision({ comment: "popup over the hero", height: 3000 }));
  assert.match(text, /^r:[0-9a-f]{8} · leke hid this block from the wall · issue: blank/);
  assert.match(text, /comment: "popup over the hero"/);
  assert.match(text, /store a\.test, product page \/products\/x, desktop/);
  assert.match(text, /3000px tall \(50% of a 6000px page\)/);
  assert.match(text, /cut by: shopify-sections · captured 2026-11-24/);
  assert.match(describe(decision({ thumbKey: null })), /no screenshot/);

  const retake = describe(decision({
    action: "retake", issue: "overlay", outcome: "failed", outcomeNote: "Still behind the popup", settings: "crawler SectionaryBot/0.8 (1a2b3c4) with clips",
    marked: ["Popup: desktop, 0 to 600px down the page, 0% to 100% across. Covers the hero"],
  }));
  assert.match(retake, /leke asked for a retake of this block \(the crawler captures its page again\), and it did not work: the new capture was turned down · issue: overlay/);
  assert.match(retake, /^ {2}why the new capture was turned down: "Still behind the popup"$/m);
  assert.match(retake, /^ {2}marked: Popup: desktop, 0 to 600px down the page, 0% to 100% across\. Covers the hero$/m);
  assert.match(retake, /cut by: shopify-sections · captured 2026-11-24 · crawler SectionaryBot\/0\.8 \(1a2b3c4\) with clips$/m);
  assert.doesNotMatch(describe(decision({ action: "retake", outcome: "worked", outcomeNote: "x" })), /turned down: "x"/, "only a retake that did not work says why");
});

test("a decision says whether it is about one block, the full page or the whole site", () => {
  const retake = (about: "block" | "page" | "site") => decision({ action: "retake", scope: "page", about, issue: null, ...(about === "block" ? {} : { viewport: "", blockType: null, top: null, height: null, blockId: null, thumbKey: null }) });
  assert.match(describe(retake("block")), /^ {2}about: this one block · type hero, 0px from the top, 900px tall/m);
  const page = describe(retake("page"));
  assert.match(page, /leke asked for a retake of the full page$/m);
  assert.match(page, /^ {2}about: the full page, not any one block of it$/m);
  assert.doesNotMatch(page, /hero|no screenshot|from the top/, "the page's first block is only a stand-in");
  assert.match(describe(retake("site")), /asked for a retake of the whole site$/m);
  const hid = describe(decision({ about: "page", covers: 12, issue: "site-review", viewport: "", blockType: null, top: null, height: null, thumbKey: null }));
  assert.match(hid, /hid the full page from the wall/);
  assert.match(hid, /not any one block of it \(12 blocks\)$/m);
  assert.match(LEARN_SYSTEM, /About one block:/);
});

test("a flag is told apart from a hide, and how it ended is said", () => {
  assert.equal(meaning(decision({ status: "open" })), "flagged this block for someone to decide (not hidden)");
  assert.equal(meaning(decision({ status: "needs_person" })), "flagged this block, and it waits for a person (not hidden)");
  assert.match(meaning(decision({ status: "rejected", note: "Sent for a page retake instead. Blank" })), /^flagged this block, and it was sent for a retake/);
  assert.equal(meaning(decision({ status: "rejected", note: "Kept on the wall." })), "flagged this block, and whoever looked kept it on the wall");
  assert.equal(meaning(decision({ status: "rejected", note: "Undone by Ben." })), "hid or flagged this block, then took that back");
  assert.equal(meaning(decision({ kind: "on-ai", status: "rejected", note: "Kept on the wall." })), "turned down an AI's flag of this block (kept it on the wall)");
  assert.equal(meaning(decision({ kind: "on-ai", status: "rejected", note: "Sent for a page retake instead." })), "sent this block for a retake, on an AI's flag");
});

test("a page rejected in Incoming and a verdict on a store read as what they are", () => {
  const page = describe(decision({ source: "capture", action: "reject", issue: null, comment: "A bot wall, not the store", viewport: "", blockType: null }));
  assert.match(page, /^c:[0-9a-f]{8} · leke rejected the page's new capture in Incoming \(it is never shown\)$/m);
  assert.match(page, /^ {2}why: "A bot wall, not the store"$/m);
  assert.match(page, /^ {2}store a\.test, product page \/products\/x$/m, "no viewport: the decision is on the whole page");
  assert.doesNotMatch(page, /block type/);

  const store = describe(decision({ source: "site", action: "verdict", verdict: "problem", issue: "overlay", url: "", comment: "Popups everywhere" }));
  assert.match(store, /^s:[0-9a-f]{8} · leke judged the store worth having, but with something wrong · issue: overlay$/m);
  assert.match(store, /^ {2}comment: "Popups everywhere"$/m);
  assert.match(store, /^ {2}store a\.test, the whole site$/m);
  assert.doesNotMatch(store, /cut by|block type/);
  assert.match(describe(decision({ source: "site", action: "flag", status: "open" })), /^ {2}store a\.test, page \/products\/x$/m);
});

test("how a page was captured reads in a few words, and not at all when the crawler did not say", () => {
  assert.equal(settingsLine(null), null);
  assert.equal(settingsLine("clips"), null);
  assert.equal(settingsLine({}), null);
  assert.equal(settingsLine({ crawler: "SectionaryBot/0.8", commit: null, options: { only: null, maxBlocks: 40, moments: [], styles: false } }), "crawler SectionaryBot/0.8");
  // The shape the crawler writes (captureSettings in src/capture-page.ts): numbers and options left off are not said.
  assert.equal(settingsLine({
    crawler: "SectionaryBot/0.8", commit: "1a2b3c4",
    options: { only: "mobile", maxBlocks: 40, minHeight: 80, quality: 88, viewportTimeoutMs: 150000, moments: ["first-visit-popup", "menu-open"], momentsCartScope: "own", styles: false, clips: true, sliders: true, product: false, play: false, interact: false },
  }), "crawler SectionaryBot/0.8 (1a2b3c4) with mobile only, moments first-visit-popup+menu-open, clips, sliders");
});

test("undone decisions are not problems, and a type set to itself is not a correction", () => {
  const all = [
    decision(), decision({ status: "rejected" }), decision({ action: "keep", issue: null }),
    decision({ action: "retag", issue: "wrong-type", previousType: "usp-bar", proposedType: "video" }),
    decision({ action: "retag", issue: "wrong-type", previousType: "usp-bar", proposedType: "video", host: "b.test" }),
    decision({ action: "retag", issue: "wrong-type", previousType: "usp-bar", proposedType: "usp-bar" }),
    decision({ action: "retake", status: "open", host: "b.test" }),
  ];
  assert.equal(all.filter(isProblem).length, 5);
  const s = summarize(all);
  assert.equal(s.decisions, 7);
  assert.equal(s.undone, 1);
  assert.deepEqual(s.byIssue, [["wrong-type", 3], ["blank", 2]]);
  assert.deepEqual(s.typeFixes, [["usp-bar", "video", 2]]);
  assert.deepEqual(s.retakesByStore, [["b.test", 1]]);
  assert.deepEqual(s.people, ["leke"]);
});

test("the numbers say what became of retakes, what people marked and how stores were judged", () => {
  const all = [
    decision({ action: "retake", issue: "blank", outcome: "worked" }),
    decision({ action: "retake", issue: "overlay", outcome: "failed", outcomeNote: "Still behind the popup" }),
    decision({ action: "retake", issue: "overlay", outcome: "failed" }),
    decision({ action: "retake", status: "open", issue: "blank" }),
    decision({ action: "retake", status: "rejected", issue: "blank" }),
    decision({ action: "retake", issue: "sliver" }),
    decision({ marked: ["Button, cut off: desktop, 400 to 480px down the page, 10% to 40% across", "Popup: desktop, 0 to 600px down the page, 0% to 100% across. Covers it: all of it"] }),
    decision({ status: "rejected", marked: ["Button, cut off: desktop, 1 to 2px down the page, 0% to 1% across"] }),
    decision({ source: "site", action: "verdict", verdict: "valuable", issue: null }),
    decision({ source: "site", action: "verdict", verdict: "not-valuable", issue: null }),
    decision({ source: "site", action: "flag", status: "open" }),
    decision({ source: "capture", action: "reject", issue: null, comment: "A bot wall" }),
  ];
  const s = summarize(all);
  assert.deepEqual(s.retakeOutcomes, [["did not work", 2], ["cancelled", 1], ["no outcome yet", 1], ["waiting for the crawler", 1], ["worked", 1]]);
  assert.deepEqual(s.failedRetakesByIssue, [["overlay", 2]]);
  assert.deepEqual(s.markedParts, [["Button, cut off", 1], ["Popup", 1]], "an undone decision's marks do not count");
  assert.deepEqual(s.siteVerdicts, [["not-valuable", 1], ["valuable", 1]]);
  // Problems: every standing retake, the hide, the store judged not valuable, the store flag and the rejected page; not a store judged valuable.
  assert.equal(all.filter(isProblem).length, 9);
  assert.ok(!isProblem(all[8]));
});

test("lessons cite page and store decisions by their own prefix, and nothing that is not an id", () => {
  const block = decision(), page = decision({ source: "capture", action: "reject" }), store = decision({ source: "site", action: "verdict", verdict: "problem" });
  assert.equal(refOf(block), ref(block.id));
  assert.equal(refOf(page), ref(page.id, "capture"));
  assert.match(refOf(page), /^c:[0-9a-f]{8}$/);
  assert.match(refOf(store), /^s:[0-9a-f]{8}$/);
  const l = mergeAnswer(emptyLessons(NOW), answer({ causes: [cause("bot-walls", { new_cases: 0, examples: [refOf(page), refOf(store), "x:12345678", "c:nothex!!"] })] }), [block, page, store], NOW);
  assert.deepEqual(l.causes[0].examples, [refOf(page), refOf(store)]);
});

test("only decisions changed after the last run are read again, oldest first", () => {
  const a = decision({ at: "2026-12-01T09:00:00.000Z" }), b = decision({ at: "2026-12-01T11:00:00.000Z" }), c = decision({ at: "2026-12-01T10:00:00.000Z" });
  assert.deepEqual(unread([a, b, c], null).map((d) => d.at), [a.at, c.at, b.at]);
  assert.deepEqual(unread([a, b, c], "2026-12-01T09:30:00.000Z").map((d) => d.at), [c.at, b.at]);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

test("decisions saved at the same moment are not lost when a run stops between them", () => {
  // A blank hide and the retake it opens share one updated_at. A run that stops after the first
  // (cap, group or per-run limit) must still read the second next time.
  const at = "2026-12-01T09:00:00.000Z";
  const hide = decision({ at, id: "aaaaaaaa-0000-4000-8000-000000000000" });
  const retake = decision({ at, id: "bbbbbbbb-0000-4000-8000-000000000000", action: "retake", status: "open" });
  const later = decision({ at: "2026-12-01T09:05:00.000Z" });
  const all = [later, retake, hide];

  const l = mergeAnswer(emptyLessons(NOW), answer(), [unread(all, null)[0]], NOW);
  assert.equal(l.learnedThrough, at);
  assert.equal(l.learnedThroughId, hide.id);
  assert.deepEqual(unread(all, l.learnedThrough, l.learnedThroughId ?? null).map((d) => d.id), [retake.id, later.id]);

  // Lessons saved before the id was kept start after the time alone, as they always did.
  assert.deepEqual(unread(all, at).map((d) => d.id), [later.id]);
});

test("a merge adds to what was learned and never drops what the model left out", () => {
  const batch1 = [decision(), decision()];
  let l = mergeAnswer(emptyLessons(NOW), answer({ causes: [cause("Popup over hero", { new_cases: 2, examples: [ref(batch1[0].id), "nonsense"] })] }), batch1, NOW);
  assert.equal(l.causes[0].id, "popup-over-hero");
  assert.equal(l.causes[0].seen, 2);
  assert.deepEqual(l.causes[0].examples, [ref(batch1[0].id)], "only real decision ids are cited");
  assert.equal(l.learnedFrom, 2);
  assert.equal(l.learnedThrough, batch1[1].at);

  const batch2 = [decision({ host: "b.test" })];
  l = mergeAnswer(l, answer({ causes: [cause("lazy-images", { new_cases: 99 })] }), batch2, "2026-12-02T12:00:00.000Z");
  assert.deepEqual(l.causes.map((c) => [c.id, c.seen]), [["popup-over-hero", 2], ["lazy-images", 1]], "the old cause is kept; new_cases is capped at the batch size");
  assert.equal(l.causes[0].firstSeen, NOW);

  l = mergeAnswer(l, answer({ causes: [cause("popup-over-hero", { stores: ["c.test"], new_cases: 1, confidence: "medium" })] }), [decision()], "2026-12-03T12:00:00.000Z");
  const popup = l.causes.find((c) => c.id === "popup-over-hero")!;
  assert.equal(popup.seen, 3);
  assert.equal(popup.confidence, "medium");
  assert.deepEqual(popup.stores, ["c.test", "a.test"]);
  assert.equal(popup.lastSeen, "2026-12-03T12:00:00.000Z");
});

test("store notes, rules and tagger fixes merge by their keys; questions are the model's current list", () => {
  const b = [decision()];
  let l = mergeAnswer(emptyLessons(NOW), answer({
    store_notes: [{ host: "www.A.test", note: "popup", for_retake: "hide #promo", examples: [] }],
    team_rules: [{ id: "keeps-empty-carts", rule: "Keeps empty carts.", examples: [], new_cases: 1 }],
    tagger_fixes: [{ from: "usp-bar", to: "video", suggestion: "A strip that plays is a video.", examples: [], new_cases: 1 }],
    questions: ["Should sold-out grids be kept?"],
  }), b, NOW);
  assert.equal(noteFor(l, "a.test"), "hide #promo");
  assert.equal(noteFor(l, "www.a.test"), "hide #promo");
  assert.equal(noteFor(l, "z.test"), null);
  assert.equal(noteFor(null, "a.test"), null);

  l = mergeAnswer(l, answer({
    team_rules: [{ id: "keeps-carts", rule: "Keeps empty carts.", examples: [], new_cases: 1 }],
    tagger_fixes: [{ from: "usp-bar", to: "video", suggestion: "Sharper.", examples: [], new_cases: 1 }],
    questions: [],
  }), [decision()], NOW);
  assert.deepEqual(l.teamRules.map((r) => [r.id, r.seen]), [["keeps-carts", 2]], "a renamed rule keeps its count");
  assert.deepEqual(l.taggerFixes.map((t) => [t.suggestion, t.seen]), [["Sharper.", 2]]);
  assert.deepEqual(l.questions, []);
});

test("the answer schema is one the API accepts: every object closed, every field required", () => {
  const walk = (s: Record<string, unknown>, at: string) => {
    if (s.type === "object") {
      assert.equal(s.additionalProperties, false, `${at} must be closed`);
      assert.deepEqual([...(s.required as string[])].sort(), Object.keys(s.properties as object).sort(), `${at} must require every field`);
      for (const [k, v] of Object.entries(s.properties as Record<string, Record<string, unknown>>)) walk(v, `${at}.${k}`);
    }
    if (s.type === "array") walk(s.items as Record<string, unknown>, `${at}[]`);
  };
  walk(LEARN_SCHEMA as unknown as Record<string, unknown>, "answer");
  assert.ok(isAnswer(answer()));
  assert.ok(!isAnswer({ summary: "s" }));
});

test("LESSONS.md has every section, cites decisions, and uses no em dashes", () => {
  const b = [decision({ comment: "popup" })];
  const l: Lessons = { ...mergeAnswer(emptyLessons(NOW), answer({ summary: "Popups cause most blank heroes.", causes: [cause("popup", { examples: [ref(b[0].id)] })] }), b, NOW), stats: summarize(b) };
  l.runs = [{ at: NOW, decisions: 1, model: "claude-sonnet-5-5", usd: 0.04 }];
  const md = renderMarkdown(l);
  for (const heading of ["# What the learner has learned", "## Latest", "## Why blocks come out bad", "## Store notes for retakes", "## How the team decides", "## Types people correct", "## Questions for the team", "## Numbers", "## Runs"]) {
    assert.ok(md.includes(heading), heading);
  }
  assert.ok(md.includes(ref(b[0].id)));
  assert.ok(md.includes("$0.04"));
  assert.ok(!md.includes(String.fromCharCode(0x2014)), "no em dashes");
  assert.ok(!/\n\n\n/.test(md));
});
