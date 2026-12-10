// Who may not be captured, imported or shown (docs/STORE-REMOVAL.md): the block list in the database
// (blocked_hosts, migration 0043) and the file config/blocklist.txt, together. The file stays a fallback the
// importers honour too, so a store is never unblocked by a database fault or a database without migration 0043.
// A listed host covers its subdomains (src/host-list.ts).

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type postgres from "postgres";
import { hostListed, parseHostList } from "../../src/host-list.js";

type Sql = postgres.Sql | postgres.TransactionSql;

export const BLOCKLIST_FILE = resolve(import.meta.dirname, "../../config/blocklist.txt");

/** config/blocklist.txt as text, or "" when it is missing. */
export const readBlocklistFile = (path = BLOCKLIST_FILE): Promise<string> => readFile(path, "utf8").catch(() => "");

/** The hosts blocked_hosts blocks now (lifted rows left out). None before migration 0043. */
export async function databaseBlocked(sql: Sql): Promise<string[]> {
  const [{ has }] = await sql`SELECT to_regclass('public.blocked_hosts') IS NOT NULL AS has`;
  if (!has) return [];
  return (await sql`SELECT host FROM blocked_hosts WHERE lifted_at IS NULL`).map((r) => String(r.host));
}

/** A test for "is this host blocked", from the file's text and the database as they are now. */
export async function blockedHosts(sql: Sql, fileText: string): Promise<(host: string) => boolean> {
  const list = new Set([...parseHostList(fileText), ...parseHostList((await databaseBlocked(sql)).join("\n"))]);
  return (host) => hostListed(list, host);
}
