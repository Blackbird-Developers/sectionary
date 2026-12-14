// How each crawler run went for a "Can picture" answer, on /review/ab (Ben, 14 Dec 2026). `ab-capture --asked` writes
// a ledger line for each answered test it tried (<out>/ab-captures.jsonl, src/ab-capture-plan.ts CaptureTry), naming
// the answer (`answer`) and, when Claude looked, whether the crawler's pictures match the reviewer's (`check`). The
// crawler knows nothing of Postgres (src/queue.ts), so this is the bridge, as ab-broken is: it keeps each such line
// as a row of ab_answer_runs (migration 0047), and the card shows the newest: pictured, or missed and why.
//
//   npm run ab-outcomes                                                  the runs, kept (the ledger: ../data/ab-captures.jsonl)
//   npm run ab-outcomes -- --ledger ../data/ab-captures.jsonl           the same, from the ledger given
//   npm run ab-outcomes -- --ledger ../data/ab-captures.jsonl --dry-run only what it would keep
//
// A line already kept (the same answer and time) is left as it is, so it may run after every asked run. A line about
// an answer that is not in the database (another database's, or a test since taken down) is left out.
// Environment: DATABASE_URL (platform/.env).

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { DEFAULT_LEDGER } from "./ab-broken.js";

const OUTCOMES = new Set(["pictured", "partly", "not-pictured", "skipped"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One run for one answer, from a ledger line. */
export type Outcome = {
  answerId: string;
  at: string;
  day: string;
  url: string | null;
  outcome: "pictured" | "partly" | "not-pictured" | "skipped";
  pictures: number;
  reason: string | null;
  checked: "match" | "no-match" | null;
};

/** The ledger's lines that name an answer, read leniently: anything else is left out. */
export function outcomesOf(ledger: string): Outcome[] {
  const out: Outcome[] = [];
  for (const raw of ledger.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let l: Record<string, unknown>;
    try {
      l = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!l || typeof l !== "object" || typeof l.answer !== "string" || !UUID.test(l.answer)) continue;
    if (typeof l.at !== "string" || Number.isNaN(Date.parse(l.at)) || typeof l.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(l.day)) continue;
    if (typeof l.outcome !== "string" || !OUTCOMES.has(l.outcome)) continue;
    out.push({
      answerId: l.answer.toLowerCase(),
      at: l.at,
      day: l.day,
      url: typeof l.url === "string" ? l.url.slice(0, 2000) : null,
      outcome: l.outcome as Outcome["outcome"],
      pictures: typeof l.pictures === "number" && l.pictures >= 0 ? Math.floor(l.pictures) : 0,
      reason: typeof l.reason === "string" && l.reason ? l.reason.slice(0, 2000) : null,
      checked: l.check === "match" || l.check === "no-match" ? l.check : null,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Keeps (or, with dryRun, only counts) the runs not kept yet. */
export async function outcomesIn(sql: postgres.Sql, outcomes: Outcome[], dryRun = false): Promise<{ kept: number; known: number; unknown: number }> {
  let kept = 0, known = 0, unknown = 0;
  for (const o of outcomes) {
    const [a] = await sql`SELECT id FROM ab_test_reviews WHERE id = ${o.answerId}`;
    if (!a) {
      unknown++;
      continue;
    }
    const [had] = await sql`SELECT 1 FROM ab_answer_runs WHERE review_id = ${o.answerId} AND at = ${o.at}`;
    if (had) {
      known++;
      continue;
    }
    if (!dryRun) {
      await sql`INSERT INTO ab_answer_runs (review_id, at, day, url, outcome, pictures, reason, checked)
        VALUES (${o.answerId}, ${o.at}, ${o.day}, ${o.url}, ${o.outcome}, ${o.pictures}, ${o.reason}, ${o.checked})
        ON CONFLICT (review_id, at) DO NOTHING`;
    }
    kept++;
  }
  return { kept, known, unknown };
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const i = args.indexOf("--ledger");
  const file = i >= 0 ? args[i + 1] : DEFAULT_LEDGER;
  if (!file) throw new Error(`--ledger needs the capture's ledger, such as --ledger ${DEFAULT_LEDGER}`);
  const dryRun = args.includes("--dry-run");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const ledger = await readFile(resolve(file), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return "";
    throw e;
  });
  const outcomes = outcomesOf(ledger);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const n = await outcomesIn(sql, outcomes, dryRun);
    console.log(`Runs for "Can picture" answers in the ledger: ${outcomes.length}. ${dryRun ? "Would keep" : "Kept"} ${n.kept}, already kept ${n.known}, about no answer here ${n.unknown}.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
