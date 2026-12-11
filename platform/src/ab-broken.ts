// Tests that cannot show, on /review/ab (Ben, 11 Dec 2026). With --pin, the crawler looks for the part of the page each
// test changes on the page it has just captured (src/ab-targets.ts): a test whose every part is missing at every width
// changes nothing, because the store changed its page after the test was made. Each finding is a ledger line
// (<out>/ab-captures.jsonl, its `target`). The crawler knows nothing of Postgres (src/queue.ts), so this is the bridge,
// as ab-asked is the other way: it reads the newest finding of each test and keeps Blimp's own answer about it
// (ab_test_reviews, migration 0043), so a person is not sent looking for a change that is not there.
//
//   npm run ab-broken                                                     Blimp's answers, kept (the ledger: ../data/ab-captures.jsonl)
//   npm run ab-broken -- --ledger ../data/ab-captures.jsonl              the same, from the ledger given
//   npm run ab-broken -- --ledger ../data/ab-captures.jsonl --dry-run    only what it would do
//
// For a live test whose newest finding is "missing", Blimp answers "Can't picture" (reason no-change, signed "Blimp",
// no user), saying it could not find the part, unless that is the test's newest answer already, or a person's newest
// answer is "Can picture": Blimp never goes over that. For one whose newest finding is "there", Blimp takes back its
// own answer if that is the test's newest, and the answer before it, if any, is the test's again. Nothing else changes.
// Environment: DATABASE_URL (platform/.env).

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";

/** The capture's ledger, from platform/, where the crawler's commands keep it (docs/CRAWLER-AWS.md). */
export const DEFAULT_LEDGER = "../data/ab-captures.jsonl";

/** How Blimp signs its answers. No person has this label (theirs are email addresses), and its answers have no user. */
export const BLIMP = "Blimp";

/** The newest finding of one test, from a ledger line's `target` (src/ab-capture-plan.ts CaptureTry). */
export type Finding = { host: string; experimentId: string; url: string; day: string; at: string; key: string; gone: boolean };

const plainHost = (h: string) => h.trim().toLowerCase().replace(/^www\./, "");

/** The newest finding of each test in the ledger's lines, read leniently: a line without a finding is left out. */
export function findingsOf(ledger: string): Finding[] {
  const newest = new Map<string, Finding>();
  for (const raw of ledger.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let l: Record<string, unknown>;
    try {
      l = JSON.parse(raw);
    } catch {
      continue;
    }
    const t = l?.target as Record<string, unknown> | undefined;
    if (!t || typeof t.key !== "string" || typeof t.gone !== "boolean") continue;
    if (typeof l.host !== "string" || typeof l.experimentId !== "string" || typeof l.at !== "string" || typeof l.day !== "string") continue;
    const f: Finding = { host: plainHost(l.host), experimentId: l.experimentId, url: typeof l.url === "string" ? l.url : "", day: l.day, at: l.at, key: t.key, gone: t.gone };
    const id = `${f.host} ${f.experimentId}`;
    const before = newest.get(id);
    if (!before || before.at <= f.at) newest.set(id, f);
  }
  return [...newest.values()].sort((a, b) => a.at.localeCompare(b.at));
}

const dayWords = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** What Blimp says on the card. */
export const brokenNote = (f: Pick<Finding, "day">) =>
  `Blimp looked on ${dayWords(f.day)} and could not find the part of the page this test changes, at phone or desktop size. Most likely the store changed the page after the test was made, so every shopper sees the same page. If you can see the change, press Change.`;

/** What came of one finding. */
export type BrokenAct = { host: string; experimentId: string; did: "answered" | "took back" | "left"; why: string };

/** Keeps (or, with dryRun, only says) Blimp's answer for each finding. */
export async function brokenIn(sql: postgres.Sql, findings: Finding[], dryRun = false): Promise<BrokenAct[]> {
  const acts: BrokenAct[] = [];
  for (const f of findings) {
    const act = (did: BrokenAct["did"], why: string) => acts.push({ host: f.host, experimentId: f.experimentId, did, why });
    const [e] = await sql`SELECT id, host, tool, tool_id FROM ab_experiments
      WHERE regexp_replace(lower(host), '^www\\.', '') = ${f.host} AND tool_id = ${f.experimentId} AND status = 'live' AND misses = 0
      ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`;
    if (!e) {
      act("left", "not live");
      continue;
    }
    const [a] = await sql`SELECT id, verdict, reviewer_id, reviewer_label FROM ab_test_reviews
      WHERE experiment_id = ${e.id} AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`;
    const blimps = !!a && a.reviewer_id === null && a.reviewer_label === BLIMP;
    if (f.gone) {
      if (blimps) act("left", "Blimp's answer already");
      else if (a?.verdict === "can") act("left", 'a person answered "Can picture"');
      else {
        if (!dryRun) {
          await sql`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, reason, page_url, note, reviewer_id, reviewer_label)
            VALUES (${e.id}, ${e.host}, ${e.tool}, ${e.tool_id}, 'cannot', 'no-change', NULL, ${brokenNote(f)}, NULL, ${BLIMP})`;
        }
        act("answered", `the part of the page it changes was not found on ${f.day}`);
      }
    } else if (blimps) {
      if (!dryRun) await sql`UPDATE ab_test_reviews SET undone_at = now() WHERE id = ${a.id} AND undone_at IS NULL`;
      act("took back", `the part of the page it changes was found on ${f.day}`);
    } else {
      act("left", "found, and no answer of Blimp's to take back");
    }
  }
  return acts;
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
  const findings = findingsOf(ledger);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const acts = await brokenIn(sql, findings, dryRun);
    console.log(`Tests the crawler looked for the part of the page they change: ${findings.length} (missing: ${findings.filter((f) => f.gone).length}).${dryRun ? " Dry run: nothing kept." : ""}`);
    for (const a of acts) console.log(`  ${a.host} · ${a.experimentId} · ${a.did}: ${a.why}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
