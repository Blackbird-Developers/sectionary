// Scoring a version of Blimp's model (docs/AI.md): what it said of a snapshot's test items against what
// people decided, and the gate a new version passes before it goes into shadow.
//
// A version is right about an item when it gives the people's verdict, and for a problem the people's
// fault. Every test item counts once, a clean block as much as a decision, and an item it said nothing
// about counts as wrong. Two versions are compared only on the same snapshot, so on the same items.
//
// The gate (GATE): against the live version, on a snapshot both were scored on, a new version must
//   - agree with people on more of the items;
//   - be no worse at finding problems (F1), give or take the slack;
//   - be no worse at any one fault people found at least minSupport times, give or take the slack.
// Version 0 is the capture rules (ruleFlag), scored here the way the importer runs them.

import { FAULT_COLUMNS, faultRows, pct, scoreLine, type Finding, type Ratio, type Scores } from "../../web/src/lib/model-versions.ts";
import { ruleFlag, RULE_LIMITS } from "../../web/src/lib/review-rules.ts";
import { sameIssue, type Example, type Verdict } from "./ai-data.js";
import { factsOf } from "./rule-flags.js";

// What the scores are and how they read is shared with the app's page of versions (web/src/lib/model-versions.ts).
export { pct, scoreLine };
export type { Finding, Ratio, Scores };

/** What a version said of one item: a problem (and which) or fine. confidence (0 to 1) is kept with it, not scored. */
export type Prediction = { id: string; verdict: Verdict; issue: string | null; confidence?: number };
/** A version's scores on a snapshot, and the ids of the items it got wrong. */
export type Benchmark = { scores: Scores; wrong: string[] };

const ratio = (n: number, of: number): Ratio => (of > 0 ? n / of : null);
function finding(t: { support: number; predicted: number; found: number }): Finding {
  // F1 is 2·found / (support + predicted): 0 when it found none, null when nobody said it of any item.
  return { ...t, precision: ratio(t.found, t.predicted), recall: ratio(t.found, t.support), f1: ratio(2 * t.found, t.support + t.predicted) };
}

/** Score what a version said (`predictions`, by item id) against the items. */
export function score(examples: readonly Example[], predictions: Iterable<Prediction>): Benchmark {
  const said = new Map<string, Prediction>();
  for (const p of predictions) said.set(p.id, p);
  const problems = { support: 0, predicted: 0, found: 0 };
  const issues = new Map<string, { support: number; predicted: number; found: number }>();
  const tally = (issue: string) => {
    let t = issues.get(issue);
    if (!t) issues.set(issue, (t = { support: 0, predicted: 0, found: 0 }));
    return t;
  };
  let answered = 0;
  let right = 0;
  const wrong: string[] = [];
  for (const e of examples) {
    const p = said.get(e.id);
    if (p) answered++;
    const issue = e.label.verdict === "problem" ? sameIssue(e.label.issue) : null;
    const says = p?.verdict === "problem" ? sameIssue(p.issue) : null;
    if (issue) { problems.support++; tally(issue).support++; }
    if (says) { problems.predicted++; tally(says).predicted++; }
    if (issue && says) { problems.found++; if (issue === says) tally(issue).found++; }
    if (p && p.verdict === e.label.verdict && issue === says) right++;
    else wrong.push(e.id);
  }
  return {
    scores: {
      items: examples.length, answered, right, agreement: ratio(right, examples.length), problems: finding(problems),
      issues: Object.fromEntries([...issues].sort(([a], [b]) => a.localeCompare(b)).map(([key, t]) => [key, finding(t)])),
    },
    wrong: wrong.sort(),
  };
}

export const GATE = {
  /** A fault is held to "no worse" only with at least this many test items people said were it: fewer cannot tell. */
  minSupport: 20,
  /** How far F1 may fall, at problems as a whole or at one such fault: what a few items either way move it by. */
  slack: 0.02,
  /** How much more often than the live version a new one must agree with people: more than this. */
  minGain: 0,
};

export type Comparison = {
  pass: boolean;
  /** Why it does not pass, a line each. */
  reasons: string[];
  agreement: { candidate: Ratio; live: Ratio };
  /** Faults it is better (worse) at than the live version, by more than the slack, however few their items. */
  better: string[];
  worse: string[];
  /** Items the live version got wrong and the new one gets right; items the live version got right and the new one gets wrong. */
  fixed: string[];
  broken: string[];
};

const f1 =(r: Ratio | undefined) => r ?? 0;

/** A new version against the live one, scored on the same snapshot. */
export function compare(candidate: Benchmark, live: Benchmark, gate = GATE): Comparison {
  const c = candidate.scores;
  const l = live.scores;
  const reasons: string[] = [];
  if (c.items !== l.items) reasons.push(`The two were scored on different items (${c.items} and ${l.items}): score both on the same snapshot.`);
  if ((c.agreement ?? 0) <= (l.agreement ?? 0) + gate.minGain) {
    reasons.push(`It agrees with people on ${pct(c.agreement)} of the items and the live version on ${pct(l.agreement)}: it has to do better.`);
  }
  if (f1(c.problems.f1) < f1(l.problems.f1) - gate.slack) {
    reasons.push(`It is worse at finding problems: F1 ${pct(c.problems.f1)}, the live version ${pct(l.problems.f1)}.`);
  }
  const better: string[] = [];
  const worse: string[] = [];
  for (const issue of [...new Set([...Object.keys(c.issues), ...Object.keys(l.issues)])].sort()) {
    const now = f1(c.issues[issue]?.f1);
    const was = f1(l.issues[issue]?.f1);
    if (now > was + gate.slack) better.push(issue);
    if (now < was - gate.slack) {
      worse.push(issue);
      const support = l.issues[issue]?.support ?? 0;
      if (support >= gate.minSupport) reasons.push(`It is worse at ${issue}: F1 ${pct(now)}, the live version ${pct(was)}, on ${support} items.`);
    }
  }
  const liveWrong = new Set(live.wrong);
  const newWrong = new Set(candidate.wrong);
  return {
    pass: reasons.length === 0, reasons, agreement: { candidate: c.agreement, live: l.agreement }, better, worse,
    fixed: live.wrong.filter((id) => !newWrong.has(id)), broken: candidate.wrong.filter((id) => !liveWrong.has(id)),
  };
}

/** Version 0's answers: the capture rules on each item, the blank rule reading its screenshot through `shot` (without it the blank rule sees nothing). */
export async function rulesPredictions(examples: readonly Example[], shot?: (e: Example) => Promise<Buffer | null>, limits = RULE_LIMITS): Promise<Prediction[]> {
  const facts = await factsOf(examples.map((e) => ({
    id: e.id, viewport: e.block.viewport, height: e.block.height, text: e.block.text, images: e.block.images, videos: e.block.videos,
    image: shot ? () => shot(e) : undefined,
  })), limits);
  return facts.map((f): Prediction => {
    const flag = ruleFlag(f, limits);
    return flag ? { id: f.id, verdict: "problem", issue: flag.issue } : { id: f.id, verdict: "fine", issue: null };
  });
}

/**
 * Predictions from a file, a JSON object per line: {"id": "r:…", "verdict": "problem" | "fine", "issue": "blank" | … | null,
 * "confidence": 0.93}. Lines that are not one are listed in `errors`.
 */
export function parsePredictions(text: string): { predictions: Prediction[]; errors: string[] } {
  const predictions: Prediction[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((line, n) => {
    if (!line.trim()) return;
    let p: Record<string, unknown>;
    try { p = JSON.parse(line); } catch { errors.push(`line ${n + 1}: not JSON`); return; }
    if (typeof p?.id !== "string" || (p.verdict !== "problem" && p.verdict !== "fine")) {
      errors.push(`line ${n + 1}: needs "id" and "verdict" ("problem" or "fine")`);
      return;
    }
    const issue = p.verdict === "problem" && typeof p.issue === "string" && p.issue ? p.issue : null;
    const confidence = typeof p.confidence === "number" && p.confidence >= 0 && p.confidence <= 1 ? p.confidence : undefined;
    predictions.push({ id: p.id, verdict: p.verdict, issue, ...(confidence === undefined ? {} : { confidence }) });
  });
  return { predictions, errors };
}

/** The scores per fault, as a markdown table: the rows the app's page of versions shows. */
export function issueTable(s: Scores): string {
  const line = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
  return [line(FAULT_COLUMNS), "|---|---:|---:|---:|---:|---:|---:|", ...faultRows(s).map(line)].join("\n");
}
