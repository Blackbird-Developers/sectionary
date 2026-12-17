// Blimp's own model, version by version (docs/AI.md): what a version's scores are and how they read, and how its
// versions are numbered and named. npm run ai writes them into the model's own database in AWS (platform/ai-db/,
// platform/src/ai-bench.ts and ai-models.ts), and the staff page of versions (/review/model) reads them. Kept here, beside
// the app, so the page and the commands say the same thing: the platform imports it. No imports, no database.

/** A share, or null when there is nothing to divide by. */
export type Ratio = number | null;
/**
 * How a version does at finding problems, or one fault: support is the items people said were it,
 * predicted the items the version said were it, found the items both did.
 */
export type Finding = { support: number; predicted: number; found: number; precision: Ratio; recall: Ratio; f1: Ratio };
/** A version's scores on one snapshot's test items. */
export type Scores = {
  /** The test items; how many the version said something about; how many it got right; right out of all. */
  items: number;
  answered: number;
  right: number;
  agreement: Ratio;
  /** Problems of any kind. */
  problems: Finding;
  /** Each fault, by the people's name for it. */
  issues: Record<string, Finding>;
  /** Screenshots the version could not read, when it reads them (version 0's blank rule). */
  unread?: number;
};

/**
 * Where a version stands. candidate: registered. shadow: it passed the gate, and looks at new captures beside the live
 * version and decides nothing. live: its decisions count, one live version per model. retired: was live. rejected: it
 * did not pass, or a person turned it down.
 */
export type Status = "candidate" | "shadow" | "live" | "retired" | "rejected";
export const STATUS_LABEL: Record<Status, string> = { candidate: "Candidate", shadow: "In shadow", live: "Live", retired: "Retired", rejected: "Turned down" };

/** What can happen to a version (ai_model_events), as the page says it. */
export const EVENT_LABEL: Record<string, string> = {
  registered: "Registered", benchmarked: "Scored", shadow: "Into shadow", live: "Live", "rolled-back": "Rolled back", retired: "Retired", rejected: "Turned down",
};

/** Versions in order: 1.10 comes after 1.9. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** "Blimp 1.0". */
export const titleOf = (m: { name: string; version: string }) => `${m.name.charAt(0).toUpperCase()}${m.name.slice(1)} ${m.version}`;

/** A share as a percentage, "n/a" when there is none. */
export const pct = (r: Ratio | undefined) => (r == null ? "n/a" : `${(r * 100).toFixed(1)}%`);

/** A version's scores in a line. */
export const scoreLine = (s: Scores) =>
  `agrees with people on ${pct(s.agreement)} of ${s.items} items; finds ${pct(s.problems.recall)} of the problems, and ${pct(s.problems.precision)} of what it calls a problem is one`;

/** The columns of faultRows. */
export const FAULT_COLUMNS = ["Fault", "People found", "It said", "Both", "Found (recall)", "Right when it says so (precision)", "F1"] as const;

/** The scores per fault, a row each: problems of any kind, then each fault by its name. */
export function faultRows(s: Scores): string[][] {
  const row = (fault: string, f: Finding) => [fault, String(f.support), String(f.predicted), String(f.found), pct(f.recall), pct(f.precision), pct(f.f1)];
  // In the order of their names: scores read back from the database keep jsonb's order, shortest key first.
  return [row("any problem", s.problems), ...Object.entries(s.issues).sort(([a], [b]) => a.localeCompare(b)).map(([issue, f]) => row(issue, f))];
}
