// npm test (web): Competitor Watch's weeks and words (lib/watch.ts), no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { issueTitle, isWeek, nextWeek, problemNote, viewLabel, watchNote, watchState, weekOf, type CheckRow } from "../lib/watch.ts";
import type { WatchState } from "../contracts/api.ts";

const row = (over: Partial<CheckRow> = {}): CheckRow => ({
  allowed: true, profile: "active", state: "approved", outcome: "unchanged", problem: null,
  checkedAt: "2026-12-08T09:00:00.000Z", lastChecked: "2026-12-01T09:00:00.000Z", findings: 0, withdrawn: 0, ...over,
});

test("a week starts on Monday, in UTC", () => {
  assert.equal(weekOf(new Date("2026-12-13T23:59:59Z")), "2026-12-07");
  assert.equal(weekOf(new Date("2026-12-14T00:00:00Z")), "2026-12-14");
  assert.equal(nextWeek("2026-12-28"), "2027-01-04");
  assert.deepEqual(["2026-12-07", "2026-12-08", "2026-13-01", "7 Dec"].map(isWeek), [true, false, false, false]);
});

test("every state has its own words", () => {
  const rows: [string, CheckRow][] = [
    ["baseline", row({ outcome: "baseline", lastChecked: null })],
    ["changed", row({ outcome: "changed", findings: 1 })],
    ["quiet", row()],
    ["pending", row({ state: "in-review", outcome: "changed", findings: 2 })],
    ["waiting", row({ state: "queued", outcome: null })],
    ["missed", row({ state: "missed", outcome: null, problem: "timeout" })],
    ["unsure", row({ outcome: "not-comparable", problem: "too-different" })],
    ["paused", row({ state: null, profile: "paused", outcome: null })],
    ["unavailable", row({ allowed: false, outcome: "changed", findings: 1 })],
  ];
  const notes = rows.map(([state, r]) => {
    assert.equal(watchState(r), state);
    return watchNote(watchState(r), r, "2026-12-07");
  });
  assert.equal(new Set(notes).size, rows.length);
  const titles = rows.map(([, r]) => issueTitle([{ state: watchState(r), findings: r.findings && watchState(r) === "changed" ? [{} as never] : [] }]));
  assert.equal(new Set(titles.slice(0, 7)).size, 7, titles.join(" | "));
});

test("a change that was dismissed or withdrawn reads as quiet, and says so when withdrawn", () => {
  const r = row({ outcome: "changed", findings: 0, withdrawn: 1 });
  assert.equal(watchState(r), "quiet");
  assert.match(watchNote("quiet", r, "2026-12-07"), /withdrawn after review/);
  // The issue's headline does not call that a quiet week, which comes only from checks that found nothing.
  assert.deepEqual([false, true].map((withdrawn) => issueTitle([{ state: "quiet", findings: [] }], withdrawn)), ["A quiet week", "No changes to report"]);
});

test("a week in which a store was missed, paused or is unavailable is never headed as unchanged", () => {
  const title = (...states: WatchState[]) => issueTitle(states.map((state) => ({ state, findings: [] })));
  assert.deepEqual([title("paused"), title("unavailable"), title("paused", "paused"), title("unavailable", "unavailable"), title("missed", "paused", "unavailable")],
    ["Your store was not checked this week", "Your store is currently unavailable", "Your stores were not checked this week", "Your stores are currently unavailable", "No results for your stores this week"]);
  assert.deepEqual([title("quiet", "paused"), title("quiet", "unavailable", "unavailable"), title("quiet", "missed", "paused")], ["1 store was not checked", "2 stores are currently unavailable", "1 store could not be checked"]);
  // Every pair and every three of the states, with and without a withdrawn change.
  const states: WatchState[] = ["baseline", "changed", "quiet", "pending", "waiting", "missed", "unsure", "paused", "unavailable"];
  for (const a of states) for (const b of states) for (const c of [null, ...states]) for (const withdrawn of [false, true]) {
    const all = [a, b, ...(c ? [c] : [])];
    const said = issueTitle(all.map((state) => ({ state, findings: [] })), withdrawn);
    if (all.some((s) => s === "missed" || s === "paused" || s === "unavailable")) assert.doesNotMatch(said, /No changes|quiet|First check/, all.join(", "));
  }
});

test("a problem nobody wrote a sentence for is not shown as it was logged", () => {
  assert.equal(problemNote("econnreset-at-host"), "Something went wrong on our side.");
});

test("where the page was seen from is said plainly, never taken for the United States", () => {
  assert.equal(viewLabel({ market: "IE", viewport: "desktop" }), "Desktop, from Ireland");
  assert.equal(viewLabel({ market: "FR", viewport: "mobile" }), "Phone, from FR");
});
