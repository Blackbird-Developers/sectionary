// The A/B tests importer (A/B test tracking brief, AB-04): the tests pass's lines into the database
// (migration 0033), and what they mean for each experiment.
//
//   npm run ab-import                          every .jsonl file under ../data/ab-tests
//   npm run ab-import -- <file or folder>      those lines
//
// Each store's passes are taken in time order:
//   * the pass becomes an ab_observations row; its configuration is kept only when it differs from the
//     last one kept for the store
//   * an experiment live (or in preview) in the configuration: first seen the first time, last seen now,
//     misses back to 0, and its variations with it
//   * an experiment the configuration only names (an exclusion group's leftovers): recorded once as
//     'paused-or-unknown', with the group's name
//   * an experiment that was live and is missing from this pass: one more miss, and after ENDED_AFTER
//     misses in a row it is 'ended'. One miss proves nothing: configurations are cached. Only a pass
//     that could tell counts: one that read the tool's configuration, or one that read the page and
//     found no trace of the tool at all. A refused or failed pass says nothing.
// Importing the same lines again changes nothing. A pass older than the store's latest imported one is
// kept as a row but moves no experiment.
//
// Before anything is imported, every row of a store on the block list (blocked_hosts and config/blocklist.txt) or with a
// take-down request that was not rejected is deleted, and the lines of such stores are skipped (brief:
// such a store "has no test data recorded or shown").
// Environment: DATABASE_URL (platform/.env).

import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import postgres from "postgres";
import type { AbExperiment, AbObservation, AbToolName } from "../../web/src/contracts/ab-tests.ts";
import { hostListed, parseHostList } from "../../src/host-list.ts";
import { databaseBlocked } from "./blocked-hosts.ts";

/** Passes in a row, each able to tell, that must miss a live experiment before it is called ended. */
export const ENDED_AFTER = 3;

type Sql = postgres.Sql | postgres.TransactionSql;
type Line = { run: string; obs: AbObservation };
export type ImportCounts = { passes: number; replayed: number; late: number; skipped: number; malformed: number; failed: number; started: number; ended: number };

const pgArray = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

/** The lines of a .jsonl file, or of every .jsonl file under a folder, in file order. A line that is not JSON is counted, not fatal. */
export async function readLines(input: string): Promise<{ lines: Line[]; malformed: number }> {
  const files: string[] = [];
  const walk = async (path: string) => {
    if ((await stat(path)).isFile()) { files.push(path); return; }
    for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory()) await walk(join(path, entry.name));
      else if (entry.name.endsWith(".jsonl")) files.push(join(path, entry.name));
    }
  };
  await walk(input);
  const lines: Line[] = [];
  let malformed = 0;
  for (const file of files) {
    const run = basename(file).replace(/\.jsonl$/, "");
    for (const text of (await readFile(file, "utf8")).split("\n")) {
      if (!text.trim()) continue;
      try {
        const obs = JSON.parse(text) as AbObservation;
        if (typeof obs.host === "string" && typeof obs.observedAt === "string" && !Number.isNaN(Date.parse(obs.observedAt)) && typeof obs.status === "string") lines.push({ run, obs });
        else malformed++;
      } catch {
        malformed++; // a line cut short when a pass was stopped
      }
    }
  }
  return { lines, malformed };
}

/**
 * Who may hold no test data: the block list (blocked_hosts and the file, subdomains included) and stores with a
 * take-down request that was not rejected, an opt-out from A/B tracking alone (scope 'ab') included.
 */
export async function excludedHosts(sql: Sql, blocklistText: string): Promise<(host: string) => boolean> {
  const blocked = new Set(parseHostList([blocklistText, ...await databaseBlocked(sql)].join("\n")));
  const takedowns = await sql`SELECT DISTINCT host FROM takedown_requests WHERE status IS DISTINCT FROM 'rejected'`;
  const takenDown = new Set(parseHostList(takedowns.map((t) => String(t.host)).join("\n")));
  return (host) => hostListed(blocked, host) || hostListed(takenDown, host);
}

/** Deletes every test row of the stores that may hold none. Returns those stores. */
export async function purgeExcluded(sql: Sql, excluded: (host: string) => boolean): Promise<string[]> {
  const held = await sql`SELECT host FROM ab_observations UNION SELECT host FROM ab_experiments`;
  const hosts = held.map((r) => String(r.host)).filter(excluded);
  if (!hosts.length) return [];
  await sql`DELETE FROM ab_experiments WHERE host = ANY(${pgArray(hosts)}::text[])`; // their variations go with them
  await sql`DELETE FROM ab_observations WHERE host = ANY(${pgArray(hosts)}::text[])`;
  return hosts;
}

/**
 * Whether a pass can say if `tool`'s experiments are running: it read that tool's configuration, or it
 * read the page and the tool is not on it at all. A refused or failed pass, or a configuration that
 * could not be read, says nothing.
 */
export function passTells(obs: AbObservation, tool: string): boolean {
  if (obs.status === "ok") return obs.reading?.tool === tool;
  if (obs.status === "no-tool" || obs.status === "unreadable") return !obs.toolsSeen.includes(tool as AbToolName);
  return false;
}

/** What one pass, newer than any before it for the store, does to the store's experiments. */
async function applyPass(tx: Sql, obs: AbObservation, siteId: string | null): Promise<{ started: number; ended: number }> {
  let started = 0;
  const at = new Date(obs.observedAt);
  const reading = obs.status === "ok" ? obs.reading : undefined;
  const running = new Set<string>();
  if (reading) {
    for (const e of reading.experiments) {
      running.add(e.id);
      const status = e.preview ? "preview" : "live";
      const [row] = await tx`INSERT INTO ab_experiments (site_id, host, tool, tool_id, name, type, tool_type, pages, audience, status,
          first_seen_at, last_seen_at, first_live_at, first_noted_at, last_noted_at, misses)
        VALUES (${siteId}, ${obs.host}, ${reading.tool}, ${e.id}, ${e.name}, ${e.type}, ${e.toolType}, ${tx.json(e.pages as never)}, ${tx.json(e.audience as never)}, ${status},
          ${at}, ${at}, ${status === "live" ? at : null}, ${at}, ${at}, 0)
        ON CONFLICT (host, tool, tool_id) DO UPDATE SET site_id = coalesce(EXCLUDED.site_id, ab_experiments.site_id),
          name = EXCLUDED.name, type = EXCLUDED.type, tool_type = EXCLUDED.tool_type, pages = EXCLUDED.pages, audience = EXCLUDED.audience,
          status = EXCLUDED.status, first_seen_at = coalesce(ab_experiments.first_seen_at, EXCLUDED.first_seen_at), last_seen_at = EXCLUDED.last_seen_at,
          first_live_at = coalesce(ab_experiments.first_live_at, EXCLUDED.first_live_at),
          last_noted_at = EXCLUDED.last_noted_at, misses = 0, ended_at = NULL, updated_at = now()
        RETURNING id, first_seen_at = ${at} AS first_time`;
      if (row.first_time) started++;
      for (const v of e.variations) {
        await tx`INSERT INTO ab_variations (experiment_id, tool_id, name, control, share, changes, first_seen_at, last_seen_at)
          VALUES (${row.id}, ${v.id}, ${v.name}, ${v.control}, ${v.share}, ${tx.json(v.changes as never)}, ${at}, ${at})
          ON CONFLICT (experiment_id, tool_id) DO UPDATE SET name = EXCLUDED.name, control = EXCLUDED.control, share = EXCLUDED.share,
            changes = EXCLUDED.changes, last_seen_at = EXCLUDED.last_seen_at, updated_at = now()`;
      }
    }
    for (const t of reading.traces) {
      if (running.has(t.id)) continue;
      await tx`INSERT INTO ab_experiments (site_id, host, tool, tool_id, exclusion_group, status, first_noted_at, last_noted_at)
        VALUES (${siteId}, ${obs.host}, ${reading.tool}, ${t.id}, ${t.group}, 'paused-or-unknown', ${at}, ${at})
        ON CONFLICT (host, tool, tool_id) DO UPDATE SET last_noted_at = EXCLUDED.last_noted_at,
          exclusion_group = coalesce(EXCLUDED.exclusion_group, ab_experiments.exclusion_group), updated_at = now()`;
    }
  }
  // Experiments live before and not in this pass: a miss each, from a pass that can tell.
  const before = await tx`SELECT id, tool, tool_id, misses FROM ab_experiments WHERE host = ${obs.host} AND status IN ('live', 'preview')`;
  let ended = 0;
  for (const e of before) {
    if (running.has(String(e.tool_id)) || !passTells(obs, String(e.tool))) continue;
    const misses = Number(e.misses) + 1;
    if (misses >= ENDED_AFTER) ended++;
    if (misses >= ENDED_AFTER) await tx`UPDATE ab_experiments SET misses = ${misses}, status = 'ended', ended_at = ${at}, updated_at = now() WHERE id = ${e.id}`;
    else await tx`UPDATE ab_experiments SET misses = ${misses}, updated_at = now() WHERE id = ${e.id}`;
  }
  return { started, ended };
}

/** Brings the lines in, store by store and oldest first. Lines of excluded stores are skipped. */
export async function importLines(sql: postgres.Sql, lines: Line[], excluded: (host: string) => boolean): Promise<ImportCounts> {
  const counts: ImportCounts = { passes: 0, replayed: 0, late: 0, skipped: 0, malformed: 0, failed: 0, started: 0, ended: 0 };
  const ordered = lines
    .map(({ run, obs }) => ({ run, obs: { ...obs, host: obs.host.trim().toLowerCase().replace(/^www\./, ""), toolsSeen: Array.isArray(obs.toolsSeen) ? obs.toolsSeen : [] } }))
    .sort((a, b) => a.obs.host.localeCompare(b.obs.host) || Date.parse(a.obs.observedAt) - Date.parse(b.obs.observedAt));
  // What is in already, read once: every day's file is read again on each import, and a line imported
  // before then costs no round trip. (The check inside the transaction stays, for two imports at once.)
  const key = (host: string, at: Date) => `${host} ${at.toISOString()}`;
  const imported = new Set((await sql`SELECT host, observed_at FROM ab_observations`).map((r) => key(String(r.host), r.observed_at as Date)));
  for (const { run, obs } of ordered) {
    if (excluded(obs.host)) { counts.skipped++; continue; }
    const observedAt = new Date(obs.observedAt);
    if (imported.has(key(obs.host, observedAt))) { counts.replayed++; continue; }
    // Each pass is its own transaction, so one bad line does not stop the others.
    try { await sql.begin(async (tx) => {
      const [known] = await tx`SELECT 1 FROM ab_observations WHERE host = ${obs.host} AND observed_at = ${observedAt}`;
      if (known) { counts.replayed++; return; }
      const [{ latest }] = await tx`SELECT max(observed_at) AS latest FROM ab_observations WHERE host = ${obs.host}`;
      const late = latest !== null && new Date(latest as Date) >= observedAt;
      const [site] = await tx`SELECT id FROM sites WHERE host IN (${obs.host}, ${`www.${obs.host}`}) ORDER BY host = ${obs.host} DESC LIMIT 1`;
      const siteId = (site?.id as string | undefined) ?? null;
      const reading = obs.status === "ok" ? obs.reading : undefined;
      let config: unknown = null;
      if (reading) {
        const [kept] = await tx`SELECT config_hash FROM ab_observations WHERE host = ${obs.host} AND tool = ${reading.tool} AND config IS NOT NULL
          ORDER BY observed_at DESC LIMIT 1`;
        if (kept?.config_hash !== reading.configHash) config = reading.config;
      }
      const live = reading?.experiments.filter((e: AbExperiment) => !e.preview).length ?? 0;
      await tx`INSERT INTO ab_observations (site_id, host, observed_at, run, status, reason, page_url, tools_seen, tool, build, config_hash, config, live_count)
        VALUES (${siteId}, ${obs.host}, ${observedAt}, ${run}, ${obs.status}, ${obs.reason ?? null}, ${obs.pageUrl ?? null}, ${pgArray(obs.toolsSeen)}::text[],
          ${reading?.tool ?? null}, ${reading?.build ?? null}, ${reading?.configHash ?? null}, ${config === null ? null : tx.json(config as never)}, ${live})`;
      if (late) { counts.late++; return; }
      const moved = await applyPass(tx, obs, siteId);
      counts.passes++;
      counts.started += moved.started;
      counts.ended += moved.ended;
    }); imported.add(key(obs.host, observedAt)); } catch (e) {
      counts.failed++;
      console.error(`FAILED ${obs.host} ${obs.observedAt}: ${(e as Error).message}`);
    }
  }
  return counts;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const input = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? resolve(import.meta.dirname, "../../data/ab-tests"));
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const [{ ready }] = await sql`SELECT to_regclass('public.ab_observations') IS NOT NULL AS ready`;
    if (!ready) throw new Error("Migration 0033 (A/B tests) is not applied to this database: run `npm run db:migrate` first.");
    const blocklist = await readFile(resolve(import.meta.dirname, "../../config/blocklist.txt"), "utf8").catch(() => "");
    const excluded = await excludedHosts(sql, blocklist);
    const purged = await purgeExcluded(sql, excluded);
    if (purged.length) console.log(`Deleted the test data of ${purged.length} store(s) now blocked or taken down: ${purged.join(", ")}`);
    const found = await readLines(input).catch((e: { code?: string }) => {
      if (e.code === "ENOENT") throw new Error(`Nothing to import at ${input}: run the tests pass first (npm run ab-pass, in the repository root).`);
      throw e;
    });
    const counts = await importLines(sql, found.lines, excluded);
    counts.malformed = found.malformed;
    console.log(`Imported ${counts.passes} pass(es) from ${input}: ${counts.started} experiment(s) seen live for the first time, ${counts.ended} ended`
      + `${counts.replayed ? `; ${counts.replayed} already imported` : ""}${counts.late ? `; ${counts.late} older than what was there (kept, changed nothing)` : ""}`
      + `${counts.skipped ? `; ${counts.skipped} of blocked or taken-down stores skipped` : ""}${counts.malformed ? `; ${counts.malformed} unreadable line(s)` : ""}`
      + `${counts.failed ? `; ${counts.failed} FAILED` : ""}.`);
    if (counts.failed) process.exitCode = 1;
    const [now] = await sql`SELECT count(*) FILTER (WHERE status = 'live')::int AS live, count(DISTINCT host) FILTER (WHERE status = 'live')::int AS stores FROM ab_experiments`;
    console.log(`Live now: ${now.live} experiment(s) on ${now.stores} store(s). npm run ab-report for the rest.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
