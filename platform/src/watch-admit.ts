// Admits stores to Competitor Watch's weekly check, pauses one and resumes it (migration 65). For staff, from this
// folder. It visits nothing: it decides whether the weekly job may.
//
//   npm run watch-admit -- --file stores.json --cap 10
//       A dry run, and the default: what admitting the list would do. Nothing is written.
//   WATCH_ADMIT=on npm run watch-admit -- --file stores.json --cap 10 --by you@blimp.example --apply
//       Admits them. Run again with the same list, it admits nothing more and makes no second profile.
//   npm run watch-admit -- --status
//       Every profile: whether it is checked, its last attempt, its last approved check and when it is next due.
//   WATCH_ADMIT=on npm run watch-admit -- --pause <profile id> --reason "Why" --by you@blimp.example
//   WATCH_ADMIT=on npm run watch-admit -- --resume <profile id> --cap 10 --reason "Why" --by you@blimp.example
//
// stores.json is a list. `store` is the address, `market` two letters; `page` (another page than the home page, on the
// same host), `viewport` ("desktop", the default, or "mobile") and `settingsVersion` are optional:
//
//   [{ "store": "beanpost.example", "market": "IE" }, { "store": "https://www.suds.example/", "market": "IE", "viewport": "mobile" }]
//
// --cap is the most stores checked a week, in all: profiles that are paid for and not paused. Without it, WATCH_CAPACITY
// is read; without both it is 0, which admits none. A store is refused when it is on the block list
// (config/blocklist.txt, config/own-sites.txt), when its removal was approved, when the library hides it, and when every
// place is taken. Everything that writes needs WATCH_ADMIT=on and --by, the address of a staff account, and leaves a
// row in watch_admissions. It also copies the block list files into the database (watch_blocked_hosts, migration 67),
// where the web app reads them: a store added to the files is refused on the site from the next run that writes.
//
// For a test only: WATCH_ADMIT_LOCAL=on also lets in a page served by this computer, such as http://127.0.0.1:4192/,
// which the command otherwise refuses like every address that is not a public store's. It works only on a database
// on this computer, and is refused on any other. The profile is made by the same decisions as any store's.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { hostListed, parseHostList } from "../../src/host-list.ts";
import { weekOf } from "../../web/src/lib/watch.ts";
import { admissionStatus, admitStores, pauseProfile, resumeProfile, staffId, syncBlockedHosts, type AdmitInput, type AdmitRun, type ProfileStatus } from "../../web/src/server/watch-admit.ts";

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** --cap, then WATCH_CAPACITY, then 0. Null when what was given is not a whole number from 0. */
export function capacityOf(arg: string | undefined, env: string | undefined): number | null {
  const v = arg ?? env;
  if (v === undefined || v === "") return 0;
  return /^\d+$/.test(v) ? Number(v) : null;
}

/** Whether the database is on this computer: the only kind a test page may be admitted to. */
export function databaseIsHere(url: string | undefined): boolean {
  try { return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url ?? "").hostname); } catch { return false; }
}

export type Asked = { file?: string; apply: boolean; status: boolean; pause?: string; resume?: string; cap?: string; by?: string; reason?: string };
/** Why the command may not run as asked, or null. */
export function refusal(env: { WATCH_ADMIT?: string; WATCH_ADMIT_LOCAL?: string; WATCH_CAPACITY?: string; DATABASE_URL?: string }, a: Asked): string | null {
  if (!env.DATABASE_URL) return "DATABASE_URL is not set. Nothing was done.";
  if (env.WATCH_ADMIT_LOCAL === "on" && !databaseIsHere(env.DATABASE_URL)) return "WATCH_ADMIT_LOCAL lets in test pages served by this computer, so it only runs on a database on this computer. Nothing was done.";
  const what = [a.file !== undefined, a.status, a.pause !== undefined, a.resume !== undefined].filter(Boolean).length;
  if (what !== 1) return "Give one of --file FILE, --status, --pause PROFILE or --resume PROFILE. Nothing was done.";
  if (capacityOf(a.cap, env.WATCH_CAPACITY) === null) return "--cap takes a whole number from 0. Nothing was done.";
  const writes = a.apply || a.pause !== undefined || a.resume !== undefined;
  if (!writes) return null;
  if (a.apply && a.file === undefined) return "--apply goes with --file. Nothing was done.";
  if (env.WATCH_ADMIT !== "on") return "Admitting, pausing and resuming are off (WATCH_ADMIT is not \"on\"). Nothing was done.";
  if (!a.by) return "--by takes the address of the staff account doing this. Nothing was done.";
  const id = a.pause ?? a.resume;
  if (id !== undefined && !UUID.test(id)) return "--pause and --resume take a profile's id, as --status prints it. Nothing was done.";
  if (id !== undefined && (a.reason ?? "").trim().length < 3) return "--reason says why, in 3 to 1,000 characters. Nothing was done.";
  return null;
}

/** The stores in a list file, or why it cannot be read as one. */
export function listOf(text: string): AdmitInput[] | string {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return "The file is not JSON."; }
  if (!Array.isArray(parsed) || !parsed.length) return "The file holds no list of stores.";
  if (parsed.some((s) => typeof s !== "object" || s === null || typeof (s as AdmitInput).store !== "string")) return "Every store in the list needs \"store\", its address.";
  return parsed as AdmitInput[];
}

/** Whether a host is on the block list: config/blocklist.txt and config/own-sites.txt, as the crawler reads them. */
export async function blockList(): Promise<(host: string) => boolean> {
  const config = (name: string) => readFile(resolve(import.meta.dirname, "../../config", name), "utf8").catch(() => "");
  const blocked = new Set([...parseHostList(await config("blocklist.txt")), ...parseHostList(await config("own-sites.txt"))]);
  return (host: string) => hostListed(blocked, host);
}

/**
 * Every host on the block list, for the database's copy (watch_blocked_hosts, migration 67), or null when either file
 * cannot be read. Null is not an empty list: copying an empty list would take every host off the copy the web app
 * reads, so a caller that gets null leaves the copy as it is.
 */
export async function blockedHosts(dir = resolve(import.meta.dirname, "../../config")): Promise<string[] | null> {
  try {
    const [blocked, own] = await Promise.all([readFile(resolve(dir, "blocklist.txt"), "utf8"), readFile(resolve(dir, "own-sites.txt"), "utf8")]);
    return [...new Set([...parseHostList(blocked), ...parseHostList(own)])];
  } catch { return null; }
}

/** Copies the block list to the database, and says what it did in one line. Called by everything here that writes. */
export async function copyBlockList(sql: postgres.Sql, hosts: string[] | null): Promise<string> {
  if (!hosts) return "The block list files could not be read: the database's copy of the block list was left as it is.";
  const r = await syncBlockedHosts(sql, hosts);
  return r.added || r.removed ? `Block list copied to the database: ${count(r.listed, "host")}, ${r.added} added, ${r.removed} taken off.` : "";
}

/**
 * For each line of a run, the line above it (from 0) that is the same storefront written another way, or null. The
 * second way of writing a store is decided like any other line, so in a dry run it reads "already in" though nothing
 * is in: the report says which line it repeats instead.
 */
export function repeats(rows: AdmitRun["rows"]): (number | null)[] {
  const first = new Map<string, number>();
  return rows.map((x, i) => {
    if (!x.pageUrl) return null;
    const key = `${x.pageUrl} ${x.market} ${x.viewport}`;
    const seen = first.get(key);
    if (seen === undefined) first.set(key, i);
    return seen ?? null;
  });
}

const WORD: Record<string, string> = { admitted: "admit", already: "already in", paused: "paused", full: "no place", excluded: "excluded", invalid: "not read" };
export function report(r: AdmitRun, file = "FILE"): string {
  const again = repeats(r.rows);
  // A line that repeats one above is counted once, with the line it repeats.
  const of = (o: string) => r.rows.filter((x, i) => x.outcome === o && again[i] === null).length;
  const twice = again.filter((a) => a !== null).length;
  const lines = [!r.applied ? "Dry run: nothing was written." : of("admitted") ? "Admitted. Each decision is in watch_admissions." : "Nothing new was admitted."];
  r.rows.forEach((x, i) => {
    const view = x.pageUrl ? `${x.pageUrl}  ${x.market} ${x.viewport}` : JSON.stringify(x.store);
    if (again[i] !== null) { lines.push(`  ${"same store".padEnd(10)}  ${view}  (the store on line ${again[i]! + 1}, written another way)`); return; }
    lines.push(`  ${(r.applied && x.outcome === "admitted" ? "admitted" : WORD[x.outcome]).padEnd(10)}  ${view}${x.why ? `  (${x.why})` : ""}`);
  });
  lines.push(`${count(of("admitted"), "store")} ${r.applied ? "admitted" : "to admit"}, ${of("already")} already in, ${of("paused")} paused, ${of("full")} without a place, ${of("excluded")} excluded, ${of("invalid")} not read.`);
  if (twice) lines.push(`${count(twice, "line repeats", "lines repeat")} a store above, written another way.`);
  lines.push(`Places taken: ${r.before} of ${r.cap} before, ${r.after} of ${r.cap} ${r.applied ? "now" : "after"}.`);
  if (!r.applied && of("admitted")) lines.push(`To admit them: WATCH_ADMIT=on npm run watch-admit -- --file ${file} --cap ${r.cap} --by <your staff address> --apply`);
  return lines.join("\n");
}

const day = (v: string | null) => (v ? v.slice(0, 10) : "never");
export function statusReport(rows: ProfileStatus[], week: string): string {
  if (!rows.length) return "No store has been admitted.";
  const taken = rows.filter((r) => r.availability === "new" || r.availability === "active").length;
  return [`Week of ${week}: ${count(rows.length, "profile")}, ${taken} checked weekly.`, ...rows.map((r) =>
    `  ${r.profileId}  ${r.pageUrl}  ${r.market} ${r.viewport} v${r.settingsVersion}  ${r.availability}` +
    `  last attempt ${day(r.lastAttempt)}  last approved ${r.lastApproved ? `${r.lastApproved.week} (${r.lastApproved.outcome})` : "none"}  next due ${r.nextDue ?? "not due"}`)].join("\n");
}

async function main() {
  const has = (name: string) => process.argv.includes(`--${name}`);
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const asked: Asked = { file: arg("file"), apply: has("apply"), status: has("status"), pause: arg("pause"), resume: arg("resume"), cap: arg("cap"), by: arg("by"), reason: arg("reason") };
  const no = refusal(process.env, asked);
  if (no) { console.log(no); return; }
  const cap = capacityOf(asked.cap, process.env.WATCH_CAPACITY)!;
  const listed = await blockList();
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
  try {
    if (asked.status) { const week = weekOf(new Date()); console.log(statusReport(await admissionStatus(sql, week), week)); return; }
    const by = asked.by ? await staffId(sql, asked.by) : null;
    if (asked.by && !by) { console.log(`${asked.by} is not a staff account. Nothing was done.`); return; }
    // Everything from here that writes first brings the database's copy of the block list up to date: the web app
    // refuses a blocked store by that copy. A dry run writes nothing, this included.
    if (asked.apply || asked.pause !== undefined || asked.resume !== undefined) { const copied = await copyBlockList(sql, await blockedHosts()); if (copied) console.log(copied); }
    if (asked.file !== undefined) {
      const list = listOf(await readFile(resolve(asked.file), "utf8"));
      if (typeof list === "string") { console.log(`${list} Nothing was done.`); return; }
      const local = process.env.WATCH_ADMIT_LOCAL === "on";
      if (local) console.log("WATCH_ADMIT_LOCAL is on: a test page served by this computer may be admitted.");
      console.log(report(await admitStores(sql, list, { cap, apply: asked.apply, by, listed, local }), asked.file));
    } else if (asked.pause !== undefined) {
      const said = await pauseProfile(sql, asked.pause, { by, reason: asked.reason! });
      console.log(said === "paused" ? "Paused. No check will be queued for it, one that waits will not be made, and its place is free. Resume it with --resume."
        : said === "already-paused" ? "It was paused already. Nothing was changed." : "No profile has that id. Nothing was done.");
    } else {
      const said = await resumeProfile(sql, asked.resume!, { cap, by, reason: asked.reason!, listed });
      console.log(said.outcome === "resumed" ? `Resumed. It is ${said.status === "active" ? "watchable, as before" : "still waiting for two comparable approved checks"}, and is checked from the next run.`
        : said.outcome === "not-paused" ? "It is not paused. Nothing was changed." : said.outcome === "not-found" ? "No profile has that id. Nothing was done."
        : `Not resumed: ${said.why}. It stays paused.`);
    }
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
