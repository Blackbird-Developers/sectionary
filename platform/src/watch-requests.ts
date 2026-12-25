// The background run for stores that accounts asked Competitor Watch for (migration 66), and staff's decisions on
// them. From this folder. It visits nothing: a request is text until the storefront is admitted, and only the weekly
// job (npm run watch-run) visits what was admitted.
//
//   WATCH_REQUESTS=on npm run watch-requests -- --cap 10
//       One pass. Storefronts that wait, the longest first, go through the same door as staff's admissions
//       (npm run watch-admit): the block list, approved removals and the capacity, under one lock. Admitted, a
//       storefront gets one profile and its first check is queued for this week. Admitted storefronts whose store has
//       two comparable approved checks and is still paid for and allowed are published, and their requests told:
//       nobody approves a third time. A publication that does not go through is tried again on the next pass.
//       A storefront whose store was blocked, or removed by an admin, since it was asked for has its requests ended
//       without a word: the accounts read "This store is currently unavailable." The pass first copies the block
//       list files into the database, where the web app reads them (watch_blocked_hosts, migration 67).
//       Safe to run again, on a schedule, and twice at once.
//   npm run watch-requests -- --queue
//       What staff see: every storefront asked for, how many accounts wait (never who), what holds it, its checks.
//   WATCH_REQUESTS=on npm run watch-requests -- --decline <candidate id> --reason "Words for the customer" [--note "Staff's own"] --by you@blimp.example
//       The final decline. Every open request for the storefront shows "declined" with the reason, and may ask again.
//   WATCH_REQUESTS=on npm run watch-requests -- --retry <candidate id> --by you@blimp.example
//       Reopens a declined storefront, so the next pass looks at it again.
//
// --cap is the most stores checked a week, as for watch-admit; without it WATCH_CAPACITY, without both 0, which admits
// none. Everything an account is told while its request is open is "requested": a hold, a failed or rejected check and
// a publication that did not go through are staff's to see, here and in the queue.

import { pathToFileURL } from "node:url";
import postgres from "postgres";
import type { WatchRequestQueue } from "../../web/src/contracts/api.ts";
import { staffId } from "../../web/src/server/watch-admit.ts";
import { declineCandidate, requestQueue, retryCandidate, workRequests, type Worked } from "../../web/src/server/watch-requests.ts";
import { blockedHosts, blockList, capacityOf, copyBlockList } from "./watch-admit.ts";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type Asked = { queue: boolean; decline?: string; retry?: string; cap?: string; by?: string; reason?: string };
/** Why the command may not run as asked, or null. */
export function refusal(env: { WATCH_REQUESTS?: string; WATCH_CAPACITY?: string; DATABASE_URL?: string }, a: Asked): string | null {
  if (!env.DATABASE_URL) return "DATABASE_URL is not set. Nothing was done.";
  if ([a.queue, a.decline !== undefined, a.retry !== undefined].filter(Boolean).length > 1) return "Give at most one of --queue, --decline CANDIDATE or --retry CANDIDATE. Nothing was done.";
  if (a.queue) return null;
  if (env.WATCH_REQUESTS !== "on") return "Working on requests is off (WATCH_REQUESTS is not \"on\"). Nothing was done.";
  if (capacityOf(a.cap, env.WATCH_CAPACITY) === null) return "--cap takes a whole number from 0. Nothing was done.";
  const id = a.decline ?? a.retry;
  if (id === undefined) return null;
  if (!UUID.test(id)) return "--decline and --retry take a candidate's id, as --queue prints it. Nothing was done.";
  if (!a.by) return "--by takes the address of the staff account doing this. Nothing was done.";
  const reason = (a.reason ?? "").trim();
  if (a.decline !== undefined && (reason.length < 3 || reason.length > 500)) return "--reason is what the customer is told, in 3 to 500 characters. Nothing was done.";
  return null;
}

export const report = (r: Worked, cap: number) =>
  `Week of ${r.week}, capacity ${cap}: ${count(r.looked, "storefront")} looked at, ${r.admitted} admitted with a first check queued, ${r.held} still waiting.` +
  ` ${count(r.published, "store")} published, ${count(r.told, "request")} told.` +
  (r.ended ? ` ${count(r.ended, "request")} ended: ${r.ended === 1 ? "its store" : "their stores"} may no longer be checked.` : "") +
  (r.stuck ?` ${count(r.stuck, "admitted store")} cannot be published as ${r.stuck === 1 ? "it stands" : "they stand"}: see --queue.` : "");

export function queueReport(q: WatchRequestQueue): string {
  if (!q.items.length) return "No store has been asked for.";
  return q.items.map((c) =>
    `  ${c.id}  ${c.view.url}  ${c.view.market} ${c.view.viewport}  ${c.state}  ${count(c.waiting, "account")} waiting  first asked ${c.firstAsked.slice(0, 10)}` +
    `  checks approved ${c.approved}${c.lastCheck ? `, last ${c.lastCheck.week} ${c.lastCheck.state}${c.lastCheck.problem ? ` (${c.lastCheck.problem})` : ""}` : ""}` +
    (c.hold ? `  hold: ${c.hold}` : "") + (c.declined ? `  declined ${c.declined.at.slice(0, 10)}: "${c.declined.reason}"` : "")).join("\n");
}

async function main() {
  const has = (name: string) => process.argv.includes(`--${name}`);
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const asked: Asked = { queue: has("queue"), decline: arg("decline"), retry: arg("retry"), cap: arg("cap"), by: arg("by"), reason: arg("reason") };
  const no = refusal(process.env, asked);
  if (no) { console.log(no); return; }
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
  try {
    if (asked.queue) { console.log(queueReport(await requestQueue(sql))); return; }
    if (asked.decline !== undefined || asked.retry !== undefined) {
      const by = await staffId(sql, asked.by!);
      if (!by) { console.log(`${asked.by} is not a staff account. Nothing was done.`); return; }
      if (asked.decline !== undefined) {
        const said = await declineCandidate(sql, asked.decline, by, asked.reason!, arg("note") ?? null);
        console.log(said === "declined" ? "Declined. Every account that asked sees the reason and may ask again."
          : said === "published" ? "This store can already be watched: pause it with watch-admit instead. Nothing was done." : "No candidate has that id. Nothing was done.");
      } else {
        const said = await retryCandidate(sql, asked.retry!, by);
        console.log(said === "waiting" ? "Reopened. The next pass looks at it again." : said === "not-declined" ? "It is not declined. Nothing was changed." : "No candidate has that id. Nothing was done.");
      }
      return;
    }
    const cap = capacityOf(asked.cap, process.env.WATCH_CAPACITY)!;
    // First the database's copy of the block list, which the web app refuses a store by; then the pass, by the files.
    const copied = await copyBlockList(sql, await blockedHosts());
    if (copied) console.log(copied);
    console.log(report(await workRequests(sql, { cap, listed: await blockList() }), cap));
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
