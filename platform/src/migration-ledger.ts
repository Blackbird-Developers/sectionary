// The migration ledger: which files in drizzle/ a database has run, and which it has not.
//
//   npm run db:ledger                          this checkout's files against the database in DATABASE_URL
//   npm run db:ledger -- --ref <git ref> ...   add the files another branch brings (a draft, a branch not merged yet)
//   npm run db:ledger -- --files-only          no database: only what the files say, for a machine without one
//
// It reads and writes nothing: one SELECT in a read-only transaction. Exit code 1 when it finds a problem.
//
// Why: migrate.ts runs every file once, in name order, and a file's name is its only identity. So before a branch
// that was cut weeks ago merges, three things have to be known. A file a database already ran may never be renamed
// (the new name would run it a second time). A file not yet run that sorts before one already run is applied out of
// the order it was written and tested in. And two branches may have taken the same number for different files.
// Renumber only what the ledger says has run nowhere.

import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";

export interface Ledger {
  /** Files the database has run, in name order. */
  applied: string[];
  /** Files it has not, in the order migrate.ts will run them. */
  unapplied: string[];
  /** Names the database has run that no file here has: a branch not merged, or a file renamed after it ran. */
  unknown: string[];
  /** Files not yet run that sort before the last file already run. They still run, but later than their number says. */
  late: string[];
  /** A number more than one file has. Old pairs on main are history; a new pair is two branches colliding. */
  shared: { number: string; files: string[] }[];
  /** Numbers nobody has, between the first and the last. */
  gaps: string[];
}

const numberOf = (name: string): string => /^(\d+)_/.exec(name)?.[1] ?? "";

/** Compare the migration files with the names a database has recorded. Both are plain file names such as 0053_page_names_policy.sql. */
export function compareLedger(files: string[], recorded: string[]): Ledger {
  const all = [...new Set(files)].sort();
  const ran = new Set(recorded);
  const applied = all.filter((f) => ran.has(f));
  const unapplied = all.filter((f) => !ran.has(f));
  const unknown = [...ran].filter((name) => !all.includes(name)).sort();
  const last = [...ran].sort().at(-1);
  const late = last ? unapplied.filter((f) => f < last) : [];

  const byNumber = new Map<string, string[]>();
  for (const name of new Set([...all, ...ran])) byNumber.set(numberOf(name), [...(byNumber.get(numberOf(name)) ?? []), name]);
  const shared = [...byNumber].filter(([number, names]) => number && names.length > 1)
    .map(([number, names]) => ({ number, files: names.sort() })).sort((a, b) => a.number.localeCompare(b.number));

  const numbers = [...byNumber.keys()].filter(Boolean).map(Number).sort((a, b) => a - b);
  const width = Math.max(4, ...[...byNumber.keys()].map((n) => n.length));
  const gaps: string[] = [];
  for (let n = (numbers[0] ?? 0) + 1; n < (numbers.at(-1) ?? 0); n += 1) if (!numbers.includes(n)) gaps.push(String(n).padStart(width, "0"));
  return { applied, unapplied, unknown, late, shared, gaps };
}

/** Pairs on main that share a number and ran everywhere long ago. A checkout with no database to ask uses this list. */
export const KNOWN_SHARED = new Set(["0002", "0045"]);

/** What a person has to act on, in words. Empty when the ledger is clean. */
export function problems(ledger: Ledger): string[] {
  const out: string[] = [];
  for (const f of ledger.late) out.push(`${f} has not run but sorts before a file that has: it will run out of order. Renumber it past the last one, if it has run nowhere.`);
  for (const name of ledger.unknown) out.push(`${name} has run in this database and is in none of the files given: find its branch (--ref) before taking its number, and never rename it.`);
  for (const s of ledger.shared) {
    // A pair that both ran is history: neither may be renamed, and nothing is left to do.
    const waiting = s.files.filter((f) => ledger.unapplied.includes(f));
    if (waiting.length) out.push(`${s.number} is taken by ${s.files.length} files: ${s.files.join(", ")}. Renumber ${waiting.join(", ")}, if it has run nowhere.`);
  }
  return out;
}

/** The migration files a git ref has, without checking it out. */
function filesAtRef(ref: string): string[] {
  const root = resolve(import.meta.dirname, "../..");
  const out = execFileSync("git", ["ls-tree", "--name-only", `${ref}:platform/drizzle`], { cwd: root, encoding: "utf8" });
  return out.split(/\r?\n/).filter((f) => f.endsWith(".sql"));
}

async function main(argv: string[]): Promise<number> {
  const refs: string[] = [];
  for (let i = 0; i < argv.length; i += 1) if (argv[i] === "--ref" && argv[i + 1]) refs.push(argv[++i]);
  const filesOnly = argv.includes("--files-only");

  const here = (await readdir(resolve(import.meta.dirname, "../drizzle"))).filter((f) => f.endsWith(".sql"));
  const from = new Map<string, string>(here.map((f) => [f, "here"]));
  for (const ref of refs) for (const f of filesAtRef(ref)) if (!from.has(f)) from.set(f, ref);

  let recorded: { name: string; applied_at: Date }[] = [];
  if (!filesOnly) {
    try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env), or pass --files-only");
    const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    try {
      await sql.begin("read only", async (tx) => {
        const [{ exists }] = await tx`SELECT to_regclass('public.sectionary_migrations') IS NOT NULL AS exists`;
        if (exists) recorded = [...await tx<{ name: string; applied_at: Date }[]>`SELECT name, applied_at FROM sectionary_migrations ORDER BY name`];
      });
    } finally { await sql.end(); }
  }

  // With no database, every file counts as run: only the numbering is checked.
  const ledger = compareLedger([...from.keys()], filesOnly ? [...from.keys()] : recorded.map((r) => r.name));
  const when = new Map(recorded.map((r) => [r.name, r.applied_at.toISOString().slice(0, 10)]));
  console.log(filesOnly ? `${from.size} migration files (no database read)` : `${ledger.applied.length} run, ${ledger.unapplied.length} not run, ${ledger.unknown.length} run without a file here`);
  for (const f of [...from.keys(), ...ledger.unknown].sort()) {
    const state = filesOnly ? "" : when.has(f) ? `run ${when.get(f)}` : "NOT RUN";
    const source = from.get(f) ?? "no file";
    console.log(`  ${f.padEnd(44)} ${state.padEnd(15)} ${source === "here" ? "" : `(${source})`}`.trimEnd());
  }
  for (const s of ledger.shared) if (!s.files.some((f) => ledger.unapplied.includes(f))) console.log(`${s.number} has ${s.files.length} files and all have run: keep every name as it is.`);
  if (ledger.gaps.length) console.log(`Free numbers before the last: ${ledger.gaps.join(", ")}`);
  const found = problems(ledger);
  for (const p of found) console.log(`PROBLEM: ${p}`);
  if (!found.length) console.log("No problem found.");
  return found.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) process.exitCode = await main(process.argv.slice(2));
