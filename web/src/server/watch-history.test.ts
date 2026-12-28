// npm test (web): a store's weeks (lib/watch-history.ts) and the made-up samples (lib/watch-samples.ts), no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { WatchFinding } from "../contracts/api.ts";
import { historyNote, historyStatus, historyWeeks, lastGoodOf, lastGoodWeek, missedRun, missedSplit, openingWeek, retryWeek, type HistoryCheck, type WatchHistory } from "../lib/watch-history.ts";
import { SAMPLE_HISTORY, sampleIdea, sampleIdeas, watchSamplesOn } from "../lib/watch-samples.ts";

const finding = (id: string): WatchFinding => ({
  id, kind: "offer", before: "20% off your first bag", after: "30% off your first bag", fact: "The offer changed.", interpretation: null,
  source: "https://beanpost.example/", beforeAt: "2026-12-01T09:00:00.000Z", afterAt: "2026-12-08T09:00:00.000Z", corrected: false,
});
const check = (week: string, over: Partial<HistoryCheck> = {}): HistoryCheck => ({
  week, allowed: true, profile: "active", state: "approved", outcome: "unchanged", problem: null,
  // The Tuesday after the week's Monday.
  checkedAt: new Date(Date.parse(`${week}T09:00:00Z`) + 86_400_000).toISOString(), findings: [], withdrawn: 0, ...over,
});

test("three weeks of one store: first check, a change, then quiet, the newest first", () => {
  const weeks = historyWeeks([
    check("2026-12-14"),
    check("2026-11-30", { outcome: "baseline" }),
    check("2026-12-07", { outcome: "changed", findings: [finding("f1")] }),
  ], "2026-12-14");
  assert.deepEqual(weeks.map((w) => [w.week, w.state]), [["2026-12-14", "quiet"], ["2026-12-07", "changed"], ["2026-11-30", "baseline"]]);
  assert.equal(weeks[1].findings[0].after, "30% off your first bag");
  assert.equal(weeks[0].lastGood, "2026-12-08T09:00:00.000Z", "each week names the last check that worked before it");
  assert.equal(weeks[2].lastGood, null);
});

test("a week with no check is a gap that reads as missed, never as quiet", () => {
  const weeks = historyWeeks([check("2026-11-02", { outcome: "baseline" }), check("2026-11-16")], "2026-11-16");
  const gap = weeks.find((w) => w.week === "2026-11-09")!;
  assert.equal(gap.state, "missed");
  assert.equal(gap.gap, true);
  assert.match(gap.note, /^No check was run this week\. The last check that worked was on 3 Nov 2026\.$/);
  assert.doesNotMatch(gap.note, /did not work/, "a week no check was run in never says a check did not work");
});

test("this week before its check is not checked yet, not missed", () => {
  const [now] = historyWeeks([check("2026-12-07", { outcome: "baseline" })], "2026-12-14");
  assert.equal(now.state, "waiting");
  assert.equal(retryWeek([now]), "2026-12-14");
});

test("a failed check, one in review and one we can't compare each say so, and none shows what it saw", () => {
  const weeks = historyWeeks([
    check("2026-11-30", { outcome: "baseline" }),
    check("2026-12-07", { state: "missed", outcome: null, problem: "blocked", checkedAt: null }),
    check("2026-12-14", { state: "in-review", outcome: "changed", findings: [finding("draft")] }),
  ], "2026-12-14");
  assert.deepEqual(weeks.map((w) => w.state), ["pending", "missed", "baseline"]);
  assert.deepEqual(weeks[0].findings, [], "nothing unreviewed is shown");
  assert.match(weeks[1].note, /The store did not let us open the page/);
  const unsure = [check("2026-12-07", { outcome: "baseline" }), check("2026-12-14", { outcome: "not-comparable", problem: "empty-page" })];
  const [w] = historyWeeks(unsure, "2026-12-14");
  assert.equal(w.state, "unsure");
  assert.equal(w.restart, false);
  assert.match(w.note, /We could not read enough of the page\. The last good check stays on 8 Dec 2026\./);
  assert.equal(lastGoodOf(unsure), "2026-12-08T09:00:00.000Z", "an empty page is never a check to rely on");
});

// Agreed 22 Dec (Ben on BLIMP-63, Buna's rule from BLIMP-62).
test("an approved can't-compare week because the store changed is the new starting point; an empty page never is", () => {
  const checks = [
    check("2026-11-30", { outcome: "baseline" }),
    check("2026-12-07", { outcome: "not-comparable", problem: "other-address" }),
    check("2026-12-14", { outcome: "not-comparable", problem: "empty-page" }),
    check("2026-12-21"),
  ];
  const weeks = historyWeeks(checks, "2026-12-21");
  const [w21, w14, w07] = weeks;
  assert.equal(w07.state, "unsure");
  assert.equal(w07.restart, true, "shown as a new starting point, not skipped");
  assert.equal(w07.checkedAt, "2026-12-08T09:00:00.000Z", "with its date");
  assert.match(w07.note, /new starting point\. The address now leads to another page\. Later weeks are compared with this one\./);
  assert.equal(w14.restart, false);
  assert.equal(w14.lastGood, "2026-12-08T09:00:00.000Z", "the week after compares with the new starting point");
  assert.equal(w21.lastGood, "2026-12-08T09:00:00.000Z", "the empty page did not move it");
  assert.equal(lastGoodOf(checks), "2026-12-22T09:00:00.000Z");
  assert.equal(lastGoodOf(checks.slice(0, 3)), "2026-12-08T09:00:00.000Z", "the last good check moves to the new starting point, not to the empty page");
  for (const problem of ["other-view", "too-different"]) {
    assert.equal(historyWeeks([check("2026-12-07", { outcome: "not-comparable", problem })], "2026-12-07")[0].restart, true, problem);
  }
  for (const problem of [null, "timeout", "empty-page"]) {
    assert.equal(historyWeeks([check("2026-12-07", { outcome: "not-comparable", problem })], "2026-12-07")[0].restart, false, String(problem));
  }
  const inReview = [check("2026-12-07", { state: "in-review", outcome: "not-comparable", problem: "other-view" })];
  assert.equal(historyWeeks(inReview, "2026-12-07")[0].restart, false, "only once a person approved it");
  assert.equal(lastGoodOf(inReview), null);
});

test("a change withdrawn after it was shown leaves a quiet week that says so", () => {
  const [w] = historyWeeks([check("2026-12-07", { outcome: "changed", findings: [], withdrawn: 1 })], "2026-12-07");
  assert.equal(w.state, "quiet");
  assert.match(w.note, /withdrawn after review/);
});

test("the history leads with missed weeks in a row, counting past this week's wait", () => {
  assert.equal(missedRun([{ state: "waiting" }, { state: "missed" }, { state: "missed" }, { state: "quiet" }]), 2);
  assert.equal(missedRun([{ state: "quiet" }, { state: "missed" }]), 0);
  assert.equal(lastGoodOf([check("2026-11-30"), check("2026-12-07", { state: "missed", checkedAt: null })]), "2026-12-01T09:00:00.000Z");
});

test("no made-up sample in a production build, whatever the switch says", () => {
  assert.equal(watchSamplesOn({ WATCH_SAMPLES: "on", NODE_ENV: "production" }), false);
  assert.equal(watchSamplesOn({ WATCH_SAMPLES: "yes", NODE_ENV: "development" }), false);
  assert.equal(watchSamplesOn({ WATCH_SAMPLES: "on", NODE_ENV: "development" }), true);
});

test("every sample is made up, dated, and offers a test or a reason to pass", () => {
  for (const kind of ["headline", "button", "offer", "section-changed", "section-added", "section-removed"] as const) {
    const idea = sampleIdea(kind);
    assert.ok(idea.experiment || idea.pass, kind);
    if (idea.example) {
      assert.match(new URL(idea.example.source).hostname, /\.example$/);
      assert.ok(!Number.isNaN(Date.parse(idea.example.seenAt)));
    }
  }
  assert.match(SAMPLE_HISTORY.host, /\.example$/);
  const states = new Set(SAMPLE_HISTORY.weeks.map((w) => w.state));
  for (const s of ["baseline", "changed", "quiet", "pending", "missed", "unsure"] as const) assert.ok(states.has(s), s);
  const unsure = SAMPLE_HISTORY.weeks.filter((w) => w.state === "unsure");
  assert.deepEqual(unsure.map((w) => w.restart), [false, true], "a can't-compare week and a new starting point");
  assert.equal(SAMPLE_HISTORY.lastGood, unsure[1].checkedAt, "the last good check is the new starting point");
  const problems: Record<string, string | null> = { "2026-12-21": "empty-page", "2026-12-07": "other-view", "2026-11-30": "blocked" };
  for (const w of SAMPLE_HISTORY.weeks) assert.equal(w.note, historyNote(w, problems[w.week] ?? null), `the ${w.week} note is the one the history writes`);
  assert.ok(SAMPLE_HISTORY.weeks.some((w) => w.gap) && SAMPLE_HISTORY.weeks.some((w) => w.withdrawn > 0));
  assert.deepEqual(Object.keys(sampleIdeas([{ id: "a", kind: "offer" }, { id: "b", kind: "section-added" }])), ["a", "b"]);
});

test("the demo's offer idea is Art's sample: Pawplan on 8 Dec, a taste test with the discount kept, both stores made up", () => {
  const { example, experiment } = sampleIdea("offer");
  assert.equal(example?.brand, "Pawplan (made up)");
  assert.equal(example?.after, "Dinner, sorted by breed");
  assert.equal(example?.before, null);
  assert.equal(example?.seenAt.slice(0, 10), "2026-12-08");
  assert.match(experiment?.title ?? "", /Coffee matched to your taste/);
  assert.match(experiment?.keep ?? "", /discount/);
  assert.equal(experiment?.metric, "Paid subscriptions per 100 visitors.");
  assert.match(experiment?.skipIf ?? "", /match coffee to taste/);
});

// What the page leads with and the week it opens on (the layout of 26 Dec 2026).
const historyOf = (checks: HistoryCheck[], current: string, status: WatchHistory["status"] = "checked-weekly") =>
  ({ status, lastGood: lastGoodOf(checks), weeks: historyWeeks(checks, current, status === "paused" ? "paused" : "active") });

test("a history opens on the last check that worked, not on a newer week that did not", () => {
  const h = historyOf([check("2026-11-30", { outcome: "baseline" }), check("2026-12-07", { outcome: "changed", findings: [finding("f1")] }), check("2026-12-14", { state: "missed", checkedAt: null })], "2026-12-21");
  assert.deepEqual(h.weeks.map((w) => w.state), ["waiting", "missed", "changed", "baseline"]);
  assert.equal(lastGoodWeek(h), "2026-12-07");
  assert.equal(openingWeek(h), "2026-12-07");
  const s = historyStatus(h)!;
  assert.equal(s.tone, "behind");
  assert.equal(s.lead, "You can rely on the check from 8 Dec 2026.");
  assert.match(s.rest, /^The newest check did not work, so we don't know what changed since\. We try again in the week of 21 Dec 2026\. A missed week is never a quiet one\.$/);
});

test("several missed weeks are counted, and a paused store is not promised another try", () => {
  const checks = [check("2026-11-30", { outcome: "baseline" }), check("2026-12-07", { state: "missed", checkedAt: null }), check("2026-12-14", { state: "missed", checkedAt: null })];
  assert.match(historyStatus(historyOf(checks, "2026-12-14"))!.rest, /^The last 2 checks did not work/);
  assert.doesNotMatch(historyStatus({ ...historyOf(checks, "2026-12-14"), status: "paused" })!.rest, /try again/);
});

// The weekly checks off (over the break): the job makes no check at all, so those weeks are gaps (Art, 28 Dec 2026).
test("weeks no check was run in say so, and never that a check did not work or when the next try is", () => {
  const h = historyOf([check("2026-11-30", { outcome: "baseline" }), check("2026-12-07")], "2026-12-28");
  assert.deepEqual(h.weeks.map((w) => [w.state, w.gap]), [["waiting", false], ["missed", true], ["missed", true], ["quiet", false], ["baseline", false]]);
  assert.deepEqual(missedSplit(h.weeks), { notRun: 2, failed: 0 });
  assert.deepEqual(historyStatus(h), {
    tone: "plain", lead: "You can rely on the check from 8 Dec 2026.",
    rest: "No check was run in the last 2 weeks, so we don't know what changed since. A week without a check is never a quiet one.",
  });
  const one = historyOf([check("2026-12-07", { outcome: "baseline" }), check("2026-12-14")], "2026-12-28");
  assert.equal(historyStatus(one)!.rest, "No check was run in the newest week, so we don't know what changed since. A week without a check is never a quiet one.");
  for (const w of h.weeks.filter((x) => x.gap)) assert.doesNotMatch(w.note, /did not work/);
});

test("weeks with no check run and checks that did not work are counted apart", () => {
  const h = historyOf([check("2026-11-30", { outcome: "baseline" }), check("2026-12-07", { state: "missed", checkedAt: null })], "2026-12-28");
  assert.deepEqual(missedSplit(h.weeks), { notRun: 2, failed: 1 });
  const s = historyStatus(h)!;
  assert.equal(s.tone, "behind");
  assert.equal(s.rest, "The last 3 weeks have no result: no check was run in 2 and one check did not work, so we don't know what changed since. A week without a result is never a quiet one.");
  assert.doesNotMatch(s.rest, /try again/);
});

test("a history whose newest week worked says it is up to date and opens there", () => {
  const h = historyOf([check("2026-12-07", { outcome: "baseline" }), check("2026-12-14")], "2026-12-14");
  assert.deepEqual(historyStatus(h), { tone: "current", lead: "Up to date. The newest check is from 15 Dec 2026.", rest: "" });
  assert.equal(openingWeek(h), "2026-12-14");
});

test("a week not checked yet is said plainly, and is never called missed", () => {
  const h = historyOf([check("2026-12-07", { outcome: "baseline" }), check("2026-12-14")], "2026-12-21");
  assert.deepEqual(historyStatus(h), { tone: "plain", lead: "You can rely on the check from 15 Dec 2026.", rest: "This week has not been checked yet." });
  assert.equal(openingWeek(h), "2026-12-14");
});

test("with no check that worked, nothing is offered to rely on and the history opens on its newest week", () => {
  const h = historyOf([check("2026-12-14", { state: "missed", checkedAt: null })], "2026-12-14");
  assert.equal(lastGoodWeek(h), null);
  assert.equal(openingWeek(h), "2026-12-14");
  assert.equal(historyStatus(h)!.lead, "No check of this store has worked yet, so there is nothing to rely on.");
  assert.equal(historyStatus({ status: "checked-weekly", lastGood: null, weeks: [] }), null);
  assert.equal(openingWeek({ lastGood: null, weeks: [] }), null);
});

test("the sample history leads with its last good check and opens on it", () => {
  assert.equal(openingWeek(SAMPLE_HISTORY), "2026-12-07");
  assert.equal(historyStatus(SAMPLE_HISTORY)!.rest, "The newest check could not be compared fairly with the one before.");
});
