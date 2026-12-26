// The Watch capture samples (fixtures/watch/capture/, contract watch-capture/2) as the weekly job would take them: each
// is checked against the contract, turned into an observation or skipped (and tried again this week or not, by the
// weekly job's own TRIES), and an observation is compared with the
// same store's last approved week by the real rules (web/src/server/watch-compare.ts). Made-up stores only: no
// database, no browser, no network.
//
//   npm run watch:samples              a table, one line a sample
//   npm run watch:samples -- --json    the same as JSON

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readWatchCapture, watchObservation, type WatchCapture } from "../../web/src/contracts/watch-capture.ts";
import { compareChecks, type Observation } from "../../web/src/server/watch-compare.ts";
import { TRIES } from "./watch-run.ts";

const FIXTURES = path.join(import.meta.dirname, "..", "..", "fixtures", "watch");
/** The week each sample is compared with: the last approved one in the made-up history. */
export const LAST_WEEK = "2026-12-14";

export type SampleRow = {
  sample: string;
  store: string;
  /** "simulated" for made-up data, "real" otherwise. */
  data: string;
  outcome: string;
  market: string;
  screen: string;
  time: string;
  finalUrl: string;
  button: string;
  verdict: string;
  /** Whether the weekly job tries this store again this week (watch-run.ts: LookError `final` is the opposite). */
  retry: string;
  told: string;
};

/** What the weekly job does next with a look it could not compare: the contract's own answer (watchObservation). */
function retryWord(retry: boolean): string {
  if (retry) return `yes, up to ${TRIES} tries this week in all, then the week is missed`;
  return "no, trying again will not help: the week is missed now";
}

/** The last approved check of a made-up store, seen the way its profile asks (fixtures carry no market or screen). */
function lastGood(capture: WatchCapture): Observation | null {
  const file = path.join(FIXTURES, LAST_WEEK, `${capture.host}.json`);
  let page: Partial<Observation> & { problem?: string };
  try { page = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  if (page.problem || !page.sections) return null;
  return { url: page.url ?? capture.requestedUrl, market: capture.market.requested, viewport: capture.viewport.name,
    settingsVersion: capture.settingsVersion, observedAt: page.observedAt ?? `${LAST_WEEK}T09:00:00.000Z`, sections: page.sections };
}

const heroButton = (c: WatchCapture) => {
  const sections = c.outcome === "complete" ? c.sections : c.seen ?? [];
  return sections.find((s) => s.headline && s.button)?.button ?? sections.find((s) => s.button)?.button ?? "-";
};

export function sampleRows(dir = path.join(FIXTURES, "capture")): SampleRow[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((file): SampleRow => {
    const sample = file.replace(/\.json$/, "");
    const read = readWatchCapture(JSON.parse(readFileSync(path.join(dir, file), "utf8")));
    if (!read.ok) return { sample, store: "-", data: "-", outcome: "INVALID", market: "-", screen: "-", time: "-", finalUrl: "-", button: "-", verdict: `rejected: ${read.errors.join("; ")}`, retry: "-", told: "-" };
    const c = read.capture;
    const m = c.market;
    const row = {
      sample, store: c.host, data: c.simulated ? "simulated" : "real", outcome: c.outcome === "complete" ? "complete" : `failed: ${c.failure}`,
      market: `asked ${m.requested}, worker ${m.worker ?? "?"}, served ${m.served ?? "?"}${m.served ? ` (${m.servedFrom})` : ""}`,
      screen: `${c.viewport.name} ${c.viewport.width}x${c.viewport.height}`, time: c.capturedAt, finalUrl: c.effectiveUrl ?? "-", button: heroButton(c),
    };
    const v = watchObservation(c);
    if (!v.compare) {
      return { ...row, verdict: `skip (${v.skip}); the store's last approved check stays the one to compare with`, retry: retryWord(v.retry), told: v.problem };
    }
    const result = compareChecks(lastGood(c), v.observation);
    const verdict = result.outcome === "changed"
      ? `compare with ${LAST_WEEK}: changed, ${result.findings.length} draft finding${result.findings.length === 1 ? "" : "s"} (${result.findings.map((f) => f.kind).join(", ")})`
      : result.outcome === "not-comparable" ? `compare with ${LAST_WEEK}: not comparable (${result.problem})` : `compare with ${LAST_WEEK}: ${result.outcome}`;
    return { ...row, verdict, retry: "no need: it worked, and a person reviews what it found", told: result.outcome === "not-comparable" ? result.problem : "-" };
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const rows = sampleRows();
  if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 2));
  else {
    console.log("Watch capture samples (made-up stores, contract watch-capture/2)\n");
    for (const r of rows) {
      console.log(`${r.sample}  ${r.store}  ${r.outcome}  [${r.data}]`);
      console.log(`  market   ${r.market}`);
      console.log(`  screen   ${r.screen}`);
      console.log(`  time     ${r.time}`);
      console.log(`  final    ${r.finalUrl}`);
      console.log(`  button   ${r.button}`);
      console.log(`  verdict  ${r.verdict}`);
      console.log(`  retry    ${r.retry}`);
      if (r.told !== "-") console.log(`  account  problem "${r.told}"`);
      console.log("");
    }
  }
  if (rows.some((r) => r.outcome === "INVALID")) process.exitCode = 1;
}
