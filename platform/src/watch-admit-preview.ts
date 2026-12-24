// Which stores would get a weekly check: the admission preview on made-up stores, as one command (BLIMP-89).
//
//   npm run watch-admit-preview            from platform/
//
// It starts a throwaway database on this machine (PGlite, every migration) and runs the real dry run,
// `npm run watch-admit -- --file ... --cap N`, as its own process, the way staff would: twice with places free and
// once with none. It prints each command with what the command printed, then what was expected beside what happened.
// Nothing is kept: the database is gone when it ends. It visits nothing, admits nothing and touches no other database.
//
// The list (fixtures/watch/admit/preview.json) is four lines:
//   1 and 2. One store's address written two ways, for Ireland: one profile is proposed, and line 2 says it repeats line 1.
//   3. The same store for another market: a profile of its own, never compared with Ireland's.
//   4. A store whose removal was approved: skipped, with the reason.
// The database already has one store that is checked weekly, with its check for this week queued, so "nothing changed"
// is said of a database and a queue that have something in them.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.ts";
import { blockList, listOf, repeats, report } from "./watch-admit.ts";
import { queueWeek } from "./watch-run.ts";
import { weekOf } from "../../web/src/lib/watch.ts";
import { admitStores, type AdmitRun } from "../../web/src/server/watch-admit.ts";

const run = promisify(execFile);
const PLATFORM = resolve(import.meta.dirname, "..");
/** The list, as the command is given it from platform/. */
export const LIST = "../fixtures/watch/admit/preview.json";
export const CAP = 10;

export type PreviewCheck = { name: string; expected: string; actual: string; ok: boolean };
export type Preview = { lines: string[]; checks: PreviewCheck[] };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function preview(now = new Date()): Promise<Preview> {
  const lines: string[] = [], checks: PreviewCheck[] = [];
  const say = (line = "") => lines.push(line);
  const check = (name: string, expected: string, actual: string) => checks.push({ name, expected, actual, ok: expected === actual });

  const list = listOf(await readFile(resolve(PLATFORM, LIST), "utf8"));
  if (typeof list === "string") throw new Error(list);
  const listed = await blockList();
  const week = weekOf(now);

  const local: LocalDb = await startLocalDb();
  const sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    // What is there before: one store checked weekly with this week's check queued, and one approved removal.
    await admitStores(sql, [{ store: "leafclub.example", market: "IE" }], { cap: CAP, apply: true, by: null });
    const queued = await queueWeek(sql, week, CAP);
    await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@gone.example', 'gone.example', 'Please take our store out', 'approved')`;

    /** Every table of the app, as a row count and a sum of its rows: two that are equal hold the same rows. */
    const state = async () => {
      const sums: Record<string, string> = {};
      for (const { tablename } of await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`) {
        const [r] = await sql.unsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS sum FROM "${tablename}" x`);
        sums[tablename as string] = `${r.n}:${r.sum}`;
      }
      return sums;
    };
    const rows = (s: Record<string, string>, table: string) => Number(s[table].split(":")[0]);
    const same = (a: Record<string, string>, b: Record<string, string>) => JSON.stringify(a) === JSON.stringify(b);

    /** The real command, as its own process, with no switch on. Answers what it printed. */
    const command = async (args: string[]) => {
      const out = (await run(process.execPath, ["--import", "tsx", "src/watch-admit.ts", ...args],
        { cwd: PLATFORM, env: { ...process.env, WATCH_ADMIT: "", WATCH_CAPACITY: "", DATABASE_URL: local.url } })).stdout.replace(/\r\n/g, "\n").trim();
      say(`  $ npm run watch-admit -- ${args.join(" ")}`);
      for (const line of out.split("\n")) say(`  ${line}`);
      say();
      return out;
    };
    /** One dry run: what the command printed, and the same decisions asked of the function the command calls. */
    const dry = async (cap: number) => {
      const out = await command(["--file", LIST, "--cap", String(cap)]);
      const decided: AdmitRun = await admitStores(sql, list, { cap, apply: false, listed });
      return { out, decided, after: await state() };
    };

    say("Watch admission preview: made-up stores and a throwaway database. Nothing is visited and nothing is admitted.");
    say(`In the database before: ${count(1, "store")} checked weekly (leafclub.example, IE) with ${count(queued, "check")} queued for the week of ${week}, and one approved removal (gone.example).`);
    say();
    say(`The list (${LIST.replaceAll("../", "")})`);
    list.forEach((s, i) => say(`  ${i + 1}  ${s.store.padEnd(42)}  ${s.market ?? ""}`));
    say();

    const before = await state();
    say(`Capacity ${CAP}, first run`);
    const first = await dry(CAP);
    say(`Capacity ${CAP}, second run`);
    const second = await dry(CAP);
    say("Capacity 0");
    const none = await dry(0);
    say("Asked to write, with the switch off");
    const refused = await command(["--file", LIST, "--cap", String(CAP), "--by", "staff@blimp.example", "--apply"]);
    const afterRefusal = await state();

    const r = first.decided.rows, again = repeats(r);
    const proposed = r.filter((x) => x.outcome === "admitted");
    check("the two ways of writing one address are one proposed profile",
      "1 profile for lines 1 and 2; line 2 repeats line 1",
      `${count(new Set([r[0].profileId, r[1].profileId]).size, "profile")} for lines 1 and 2; line 2 ${again[1] === 0 ? "repeats line 1" : "repeats nothing"}`);
    check("the same store in another market is a profile of its own",
      "2 profiles proposed: IE, US",
      `${count(new Set(proposed.map((x) => x.profileId)).size, "profile")} proposed: ${proposed.map((x) => x.market).join(", ")}`);
    const skipped = r.filter((x) => x.outcome === "excluded");
    check("the excluded store is skipped, and the reason is given",
      "1 skipped: gone.example, its removal was approved",
      `${skipped.length} skipped: ${skipped.map((x) => `${x.store}, ${x.why}`).join("; ")}`);
    check(`places taken, of ${CAP}`, "1 before, 3 after", `${first.decided.before} before, ${first.decided.after} after`);
    check("the second run decides what the first did", "the same output", second.out === first.out ? "the same output" : "another output");
    const z = none.decided.rows, zAgain = repeats(z);
    check("with zero capacity no profile is proposed",
      "0 proposed; 2 stores without a place, 1 line repeating one; 1 skipped",
      `${z.filter((x) => x.outcome === "admitted").length} proposed; ${count(z.filter((x, i) => x.outcome === "full" && zAgain[i] === null).length, "store")} without a place, ${count(zAgain.filter((a) => a !== null).length, "line")} repeating one; ${z.filter((x) => x.outcome === "excluded").length} skipped`);
    check("the command printed what the function decided",
      "3 of 3 runs",
      `${[first, second, none].filter((x) => x.out === report(x.decided, LIST)).length} of 3 runs`);
    const tables = Object.keys(before).length;
    const after = [first.after, second.after, none.after];
    const held = (s: Record<string, string>) => `${rows(s, "sites")} store, ${rows(s, "watch_profiles")} profile, ${rows(s, "watch_admissions")} admission record`;
    check("the database is the same after every run",
      `${held(before)}; ${tables} of ${tables} tables as before, 3 of 3 times`,
      `${held(none.after)}; ${Object.keys(before).filter((t) => after.every((s) => s[t] === before[t])).length} of ${tables} tables as before, ${after.filter((s) => same(s, before)).length} of 3 times`);
    check("the queue is the same after every run",
      `${count(rows(before, "watch_checks"), "check")} queued, the same rows 3 of 3 times`,
      `${count(rows(none.after, "watch_checks"), "check")} queued, the same rows ${after.filter((s) => s.watch_checks === before.watch_checks).length} of 3 times`);
    check("asked to write with the switch off, the command refuses and nothing changes",
      "refused; the database as before",
      `${/are off \(WATCH_ADMIT is not "on"\)\. Nothing was done\.$/.test(refused) ? "refused" : "not refused"}; the database ${same(afterRefusal, before) ? "as before" : "changed"}`);
  } finally {
    await sql.end();
    await local.stop();
  }
  return { lines, checks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const p = await preview();
  for (const line of p.lines) console.log(line);
  console.log("Expected and actual");
  for (const c of p.checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}\n        expected  ${c.expected}\n        actual    ${c.actual}`);
  const failed = p.checks.filter((c) => !c.ok).length;
  console.log(failed ? `\n${failed} of ${p.checks.length} checks failed` : `\nAll ${p.checks.length} checks passed`);
  process.exitCode = failed ? 1 : 0;
}
