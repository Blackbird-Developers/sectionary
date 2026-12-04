// npm test: the review learner's pure half, lib/learner.ts (no database, no model).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEARN_SCHEMA, chunk, describe, emptyLessons, isAnswer, isProblem, meaning, mergeAnswer, noteFor, ref, renderMarkdown, summarize, unread,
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
  assert.equal(meaning(decision()), "hid it from the wall");
  assert.equal(meaning(decision({ status: "rejected" })), "hid it, then brought it back");
  assert.equal(meaning(decision({ action: "retake", status: "open" })), "asked for a page retake (waiting)");
  assert.equal(meaning(decision({ action: "retag", previousType: "usp-bar", proposedType: "video" })), "corrected the type usp-bar to video");
  assert.equal(meaning(decision({ kind: "on-ai", status: "rejected" })), "overturned an AI hide (brought it back)");
  assert.equal(meaning(decision({ action: "hide", scope: "section" })), "hid every copy of this section in the store");
});

test("what the model reads names the decision, the store, the place on the page and how it was cut", () => {
  const text = describe(decision({ comment: "popup over the hero", height: 3000 }));
  assert.match(text, /^r:[0-9a-f]{8} · leke hid it from the wall · issue: blank/);
  assert.match(text, /comment: "popup over the hero"/);
  assert.match(text, /store a\.test, product page \/products\/x, desktop/);
  assert.match(text, /3000px tall \(50% of a 6000px page\)/);
  assert.match(text, /cut by: shopify-sections · captured 2026-11-24/);
  assert.match(describe(decision({ thumbKey: null })), /no screenshot/);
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
