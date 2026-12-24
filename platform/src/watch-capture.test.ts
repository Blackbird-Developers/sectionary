// The platform's side of the Watch capture contract (web/src/contracts/watch-capture.ts): the same samples the crawler
// checks (src/watch-capture.test.ts), taken the way the weekly job would take them. Made-up stores, no database.
import assert from "node:assert/strict";
import { test } from "node:test";
import { WATCH_CAPTURE_PROBLEM, type WatchCaptureObservation } from "../../web/src/contracts/watch-capture.ts";
import { problemNote } from "../../web/src/lib/watch.ts";
import type { Observation } from "../../web/src/server/watch-compare.ts";
import { TRIES } from "./watch-run.ts";
import { sampleRows } from "./watch-samples.ts";

// The contract's observation and the comparison's must stay the same shape, both ways.
const toServer = (o: WatchCaptureObservation): Observation => o;
const toContract = (o: Observation): WatchCaptureObservation => o;
void toServer; void toContract;

const rows = () => Object.fromEntries(sampleRows().map((r) => [r.sample, r]));

test("every sample passes the contract", () => {
  for (const r of sampleRows()) assert.notEqual(r.outcome, "INVALID", `${r.sample}: ${r.verdict}`);
});

test("the complete page is compared and its headline and button change are found", () => {
  const r = rows().complete;
  assert.match(r.verdict, /^compare with 2026-12-14: changed, \d+ draft finding/);
  assert.match(r.verdict, /headline/);
  assert.equal(r.button, "Pick your roast");
  assert.equal(r.finalUrl, "https://beanpost.example/");
  assert.equal(r.screen, "desktop 1440x900");
  assert.equal(r.time, "2026-12-21T09:12:41.000Z");
});

test("the three others are skipped, and the account is told why in a word it has a sentence for", () => {
  const r = rows();
  const kept = "the store's last approved check stays the one to compare with";
  assert.deepEqual([r.blocked.verdict, r.blocked.told], [`skip (blocked); ${kept}`, "blocked"]);
  assert.deepEqual([r.partial.verdict, r.partial.told], [`skip (partial); ${kept}`, "empty-page"]);
  assert.deepEqual([r["other-market"].verdict, r["other-market"].told], [`skip (other-market); ${kept}`, "other-view"]);
  assert.equal(r["other-market"].finalUrl, "https://pawplan.example/en-us/");
  assert.match(r["other-market"].market, /asked IE, worker IE, served US \(address\)/);
});

test("only the half-loaded page is tried again this week, by the weekly job's own number of tries", () => {
  const r = rows();
  assert.equal(r.partial.retry, `yes, up to ${TRIES} tries this week in all, then the week is missed`);
  for (const s of ["blocked", "other-market"]) assert.match(r[s].retry, /^no, trying again will not help/, s);
  assert.match(r.complete.retry, /^no need/);
});

test("every word an account may be told has a sentence, or is the general one", () => {
  const general = problemNote(null);
  for (const [skip, word] of Object.entries(WATCH_CAPTURE_PROBLEM)) {
    const said = problemNote(word);
    if (word === "error") assert.equal(said, general, skip);
    else assert.notEqual(said, general, `${skip} is told as "${word}", which needs a sentence in web/src/lib/watch.ts`);
  }
  // We chose not to contact the store: not "The store did not let us open the page."
  assert.equal(problemNote(WATCH_CAPTURE_PROBLEM["refused-by-us"]), general);
  assert.equal(problemNote(WATCH_CAPTURE_PROBLEM["unverified-market"]), general);
});

test("every sample says it is simulated", () => {
  for (const r of sampleRows()) assert.equal(r.data, "simulated", r.sample);
});
