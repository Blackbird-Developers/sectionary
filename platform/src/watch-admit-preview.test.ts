// npm test: the admission preview (npm run watch-admit-preview) passes every one of its checks. The preview runs the
// real dry run as its own process, so this also tests the command line: no switch, --file and --cap, what it prints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { repeats, report } from "./watch-admit.ts";
import { preview } from "./watch-admit-preview.ts";
import type { AdmitRun } from "../../web/src/server/watch-admit.ts";

test("the admission preview: one profile for one store written two ways, another market apart, an excluded store skipped, none at zero capacity, nothing written", async () => {
  const p = await preview();
  assert.deepEqual(p.checks.filter((c) => !c.ok).map((c) => `${c.name}: expected ${c.expected}, actual ${c.actual}`), []);
  assert.equal(p.checks.length, 10);
  const text = p.lines.join("\n");
  assert.ok(text.includes("same store") && text.includes("(the store on line 1, written another way)"), text);
  assert.ok(text.includes("2 stores to admit, 0 already in, 0 paused, 0 without a place, 1 excluded, 0 not read.") && text.includes("1 line repeats a store above, written another way."), text);
  assert.ok(text.includes("0 stores to admit, 0 already in, 0 paused, 2 without a place, 1 excluded, 0 not read."), text);
  assert.ok(!/admitted\./i.test(text.replace(/Nothing is visited and nothing is admitted\./, "")), "no run says it admitted");
});

test("a line that repeats a store above is told as the same store and counted once, whatever was decided", () => {
  const row = (store: string, outcome: AdmitRun["rows"][number]["outcome"], pageUrl: string | null, market = "IE"): AdmitRun["rows"][number] =>
    ({ store, outcome, why: outcome === "full" ? "every place is taken, 0 of 0" : null, pageUrl, market: pageUrl ? market : null, viewport: pageUrl ? "desktop" : null, profileId: null });
  const rows = [row("a.example", "full", "https://a.example/"), row("www.a.example", "full", "https://a.example/"), row("a.example", "full", "https://a.example/", "US"), row("10.0.0.8", "invalid", null), row("10.0.0.8", "invalid", null)];
  assert.deepEqual(repeats(rows), [null, 0, null, null, null], "another market is another store, and what was not read repeats nothing");
  const text = report({ applied: false, cap: 0, before: 0, after: 0, rows });
  assert.ok(text.includes("0 stores to admit, 0 already in, 0 paused, 2 without a place, 0 excluded, 2 not read.") && text.includes("1 line repeats a store above"), text);
  assert.equal(text.split("\n").filter((l) => l.includes("same store")).length, 1);
});
