// npm test: the pilot replay of the publishing command (npm run watch-replay) passes every one of its checks. The replay
// runs the real command as its own process, so this is the one test of the command line itself: its switches, --week
// and --limit, and what it prints.
import { test } from "node:test";
import assert from "node:assert/strict";
import { replay } from "./watch-replay.ts";

test("the pilot replay: two issues after a stopped run, the cutoff kept, a missed week made up, an account taken out skipped, a goal changed after a missed cutoff kept out of that week", async () => {
  const r = await replay();
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.saw}`), []);
  assert.equal(r.checks.length, 21);
  assert.ok(r.lines.some((l) => l.includes("--limit 1")) && r.lines.some((l) => l.includes("skipped: no longer in the pilot")));
});
