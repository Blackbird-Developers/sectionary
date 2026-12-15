import type { database } from "@/server/db";
import { nameOf, type StoredName } from "@/lib/page-names";

// What a page is called (lib/page-names.ts, migration 0052), read beside every page and block the app sends.
// Setting a name is server/page-names.ts.

type Sql = ReturnType<typeof database>;

/** The name kept for page `p`, with whose it is, in one column: "person landing". Null when none is kept. */
export const NAMED = (sql: Sql) => sql`(SELECT pn.source || ' ' || pn.name FROM page_names pn WHERE pn.site_id=p.site_id AND pn.match_key=p.match_key)`;

/** NAMED as a query returns it. */
export function storedName(value: unknown): StoredName {
  if (typeof value !== "string") return null;
  const [source, name] = value.split(" ");
  return name ? { source, name } : null;
}

/** The page's name from a row with its address, type, title and NAMED; null when nobody knows more than its type. */
export const rowName = (r: { url: unknown; type: unknown; title: unknown; named: unknown }) =>
  nameOf({ url: String(r.url ?? ""), type: String(r.type ?? ""), title: (r.title as string | null) ?? null }, storedName(r.named));
