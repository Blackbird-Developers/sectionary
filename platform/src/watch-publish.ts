// Publishes Competitor Watch's weekly issues (migration 63): freezes the week's list of stores for every account in
// the pilot, then gives each account its private issue. Off unless WATCH_PUBLISH is exactly "on".
//
//   WATCH_PUBLISH=on npm run watch-publish                         the week that ended last (the Monday before this one, UTC)
//   WATCH_PUBLISH=on npm run watch-publish -- --week 2026-12-14    that week: a cutoff that was missed, or a run to finish
//   WATCH_PUBLISH=on npm run watch-publish -- --week 2026-12-14 --limit 1    at most one issue in this run
//
// A week is named by its Monday. Its cutoff is the Monday after it, 00:00 UTC: the week of 14 December (14 to 20
// December) is frozen at 21 December 00:00 UTC. The list is what each account watched when the cutoff came, read from
// the history of what was watched, so a run on Wednesday, or three weeks late, freezes the same list a run at 00:01 on
// Monday would have. A store added, swapped or stopped at the cutoff or after it counts from the next week's issue.
//
// Safe to run again, and twice at once: the list is frozen once, and an account that already has its issue is left
// alone. A run that died part of the way, or was stopped by --limit, is finished by running the same command. An
// account taken out of the pilot after the list was frozen gets no issue, on this run or a later one. It sends nothing
// and visits nothing. A week whose cutoff has not come is refused. What it prints:
//
//   Week of 2026-12-14: list frozen now (2 accounts, 2 stores). 2 issues made, 2 in all.
//   Week of 2026-12-14: list was frozen before (2 accounts, 2 stores). 0 issues made, 2 in all.
//   Week of 2026-12-14: list frozen now (2 accounts, 2 stores). 1 issue made, 1 in all. 1 account still to do: run it again.
//   Week of 2026-12-14: list was frozen before (2 accounts, 2 stores). 0 issues made, 1 in all. 1 account skipped: no longer in the pilot.
//
// "made" is what this run added. The week is complete when no account is "still to do".

import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { isWeek, weekOf } from "../../web/src/lib/watch.ts";
import { cutoffOf, publishWeek, type Published } from "../../web/src/server/watch-issues.ts";

/** The week the command takes when none is given: the newest one whose cutoff has come, which is the week before the one `now` is in. */
export const lastEndedWeek = (now = new Date()) => weekOf(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));

/** `--limit` as a number, undefined when not given, or null when it is not a whole number from 1. */
export function limitOf(v: string | undefined): number | undefined | null {
  if (v === undefined) return undefined;
  return /^[1-9]\d*$/.test(v) ? Number(v) : null;
}

/** Why the command may not run, or null. */
export function refusal(env: { WATCH_PUBLISH?: string; DATABASE_URL?: string }, week: string, now = new Date(), limit?: string): string | null {
  if (env.WATCH_PUBLISH !== "on") return "Publishing Watch issues is off (WATCH_PUBLISH is not \"on\"). Nothing was done.";
  if (!env.DATABASE_URL) return "DATABASE_URL is not set. Nothing was done.";
  if (!isWeek(week)) return `--week takes a Monday written as a date, like ${lastEndedWeek(now)}. Nothing was done.`;
  if (limitOf(limit) === null) return "--limit takes a whole number from 1. Nothing was done.";
  if (now.getTime() < cutoffOf(week).getTime()) return `The week of ${week} ends at ${cutoffOf(week).toISOString()}: its list cannot be frozen before then. Nothing was done.`;
  return null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const report = (r: Published) =>
  `Week of ${r.week}: list ${r.frozen ? "frozen now" : "was frozen before"} (${count(r.accounts, "account")}, ${count(r.stores, "store")}). ` +
  `${count(r.made, "issue")} made, ${r.issues} in all.` +
  (r.left ? ` ${count(r.left, "account")} still to do: run it again.` : "") +
  (r.skipped ? ` ${count(r.skipped, "account")} skipped: no longer in the pilot.` : "");

async function main() {
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const now = new Date();
  const week = arg("week") ?? lastEndedWeek(now);
  const no = refusal(process.env, week, now, arg("limit"));
  if (no) { console.log(no); return; }
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
  try {
    console.log(report(await publishWeek(sql, week, now, { limit: limitOf(arg("limit")) ?? undefined })));
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
