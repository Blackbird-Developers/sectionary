// The block list in the database (blocked_hosts, migration 0043; docs/STORE-REMOVAL.md, RM-04), read by the crawler
// at the start of every run, alongside config/blocklist.txt (src/polite.ts, Politeness.fromConfig).
//
// Which database: BLOCKLIST_DATABASE_URL, else DATABASE_URL, else DATABASE_URL in platform/.env. The crawler in AWS
// has DATABASE_URL in its secret, and the computer has it in platform/.env, for the importer (docs/CRAWLER-AWS.md),
// so nothing new is needed. The postgres package comes from platform/, as in src/retype-blocks.ts: the crawler's own
// package has no database client.
//
// Each good read is saved (BLOCKLIST_CACHE, default data/blocked-hosts.json). When the database cannot be read, the
// saved list is used and the run says so; with no saved list either, the run does not start: a store must never be
// crawled because the list was out of reach. With no database set at all (a computer that never imports), only the
// file and any saved list apply, and the run says so.
//
// Also read: the hosts with an open request to stop A/B tracking alone (takedown_requests of scope 'ab' that are not
// rejected). The A/B passes skip those as well as the blocked ones (Politeness.isAbBlocked); page captures don't.

import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

export type DatabaseLists = { blocked: string[]; abOnly: string[] };
export type LoadedLists = DatabaseLists & { source: 'database' | 'saved' | 'none'; note: string | null };
export type ReadLists = (url: string) => Promise<DatabaseLists>;

export class BlocklistUnavailable extends Error {}

export const DEFAULT_CACHE = path.join('data', 'blocked-hosts.json');

/** The database to read, or null when none is set. */
export function blocklistDatabaseUrl(env: NodeJS.ProcessEnv = process.env, platformEnv = path.resolve(import.meta.dirname, '../platform/.env')): string | null {
  const direct = env.BLOCKLIST_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (direct) return direct;
  try {
    const line = readFileSync(platformEnv, 'utf8').split(/\r?\n/).find((l) => /^\s*DATABASE_URL\s*=/.test(l));
    const value = line?.replace(/^\s*DATABASE_URL\s*=\s*/, '').trim().replace(/^["']|["']$/g, '');
    return value || null;
  } catch {
    return null;
  }
}

/** Reads both lists with the platform's postgres package. A database without migration 0043 has none. */
export const readFromDatabase: ReadLists = async (url) => {
  const require = createRequire(path.resolve(import.meta.dirname, '../platform/package.json'));
  const postgres = require('postgres') as (url: string, o: object) => {
    (s: TemplateStringsArray, ...v: unknown[]): Promise<Record<string, unknown>[]>;
    end(o?: object): Promise<void>;
  };
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 10, idle_timeout: 5, onnotice: () => {} });
  try {
    const [{ has }] = await sql`SELECT to_regclass('public.blocked_hosts') IS NOT NULL AS has`;
    if (!has) return { blocked: [], abOnly: [] };
    const blocked = await sql`SELECT host FROM blocked_hosts WHERE lifted_at IS NULL`;
    const abOnly = await sql`SELECT DISTINCT host_key(host) AS host FROM takedown_requests WHERE scope = 'ab' AND status IS DISTINCT FROM 'rejected'`;
    return { blocked: blocked.map((r) => String(r.host)), abOnly: abOnly.map((r) => String(r.host)).filter(Boolean) };
  } finally {
    await sql.end({ timeout: 5 }).catch(() => {});
  }
};

async function readSaved(file: string): Promise<(DatabaseLists & { at: string }) | null> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8')) as Partial<DatabaseLists & { at: string }>;
    if (!Array.isArray(saved.blocked)) return null;
    return { blocked: saved.blocked.map(String), abOnly: Array.isArray(saved.abOnly) ? saved.abOnly.map(String) : [], at: String(saved.at ?? '') };
  } catch {
    return null;
  }
}

/** The database's lists for this run, from the database or the saved copy. Throws BlocklistUnavailable when neither. */
export async function loadDatabaseLists(o: { url?: string | null; cacheFile?: string; read?: ReadLists; now?: () => Date } = {}): Promise<LoadedLists> {
  const url = o.url === undefined ? blocklistDatabaseUrl() : o.url;
  const cacheFile = o.cacheFile ?? (process.env.BLOCKLIST_CACHE?.trim() || DEFAULT_CACHE);
  const read = o.read ?? readFromDatabase;
  if (!url) {
    const saved = await readSaved(cacheFile);
    return saved
      ? { ...saved, source: 'saved', note: `No database is set: using config/blocklist.txt and the list saved ${saved.at || 'earlier'}.` }
      : { blocked: [], abOnly: [], source: 'none', note: 'No database is set: only config/blocklist.txt is honoured.' };
  }
  try {
    const lists = await read(url);
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify({ at: (o.now ?? (() => new Date()))().toISOString(), ...lists }, null, 1) + '\n');
    return { ...lists, source: 'database', note: null };
  } catch (error) {
    const why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    const saved = await readSaved(cacheFile);
    if (!saved) throw new BlocklistUnavailable(`Can't read the block list from the database (${why}), and there is no saved copy (${cacheFile}). Not starting: a blocked store must never be crawled.`);
    return { ...saved, source: 'saved', note: `Can't read the block list from the database (${why}): using the list saved ${saved.at || 'earlier'}.` };
  }
}
