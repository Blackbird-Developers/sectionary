// For tests: proof that a run left the library alone. Every row of every table, before and after, and what differs.
//
//   const before = await librarySnapshot(sql);
//   await theRun();
//   assertLibraryUntouched(before, await librarySnapshot(sql), { except: ["watch_checks"] });
//
// It reads every table in the public schema rather than a list of them, so a table added later is covered without
// anyone remembering to add it: live captures, captures waiting in Incoming, reviews, retakes, boards, follows. What
// a run is allowed to write is named by the test, table by table (or with a pattern: /^watch_/). The counter that
// tells the web servers to drop their cached answers (content_changes, migration 0041) is compared too.
//
// It holds the whole database in memory, so it is for test databases only. Views are not read: they only show rows
// that are compared here already. It sees what was committed when it ran, so take the second one after the run ended.

import assert from "node:assert/strict";
import type postgres from "postgres";

type Row = Record<string, unknown>;
export type LibrarySnapshot = Map<string, Map<string, Row>>;
export type LibraryChange = { table: string; key: string; change: "added" | "removed" | "changed"; columns: string[]; before?: Row; after?: Row };

const COUNTER = "content_changes";

export async function librarySnapshot(sql: postgres.Sql): Promise<LibrarySnapshot> {
  // One moment for all tables: a read that spans a write would report a change nobody made.
  return await sql.begin("isolation level repeatable read read only", async (tx) => {
    const tables = await tx`SELECT c.relname AS name, coalesce((
        SELECT array_agg(a.attname::text ORDER BY a.attnum) FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
        WHERE i.indrelid = c.oid AND i.indisprimary), '{}') AS key
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY c.relname`;
    const out: LibrarySnapshot = new Map();
    for (const t of tables) {
      const rows = new Map<string, Row>();
      for (const { row } of await tx`SELECT to_jsonb(t) AS row FROM ${tx(t.name as string)} t`) {
        const cols = t.key as string[];
        const base = cols.length ? cols.map((c) => String((row as Row)[c])).join(" / ") : JSON.stringify(row);
        // A table without a primary key may hold the same row twice.
        let key = base;
        for (let n = 2; rows.has(key); n += 1) key = `${base} #${n}`;
        rows.set(key, row as Row);
      }
      out.set(t.name as string, rows);
    }
    const [{ has }] = await tx`SELECT to_regclass(${`public.${COUNTER}`}) IS NOT NULL AS has`;
    if (has) {
      const [c] = await tx`SELECT last_value::text AS value, is_called FROM ${tx(COUNTER)}`;
      out.set(COUNTER, new Map([["counter", { value: c.value, is_called: c.is_called }]]));
    }
    return out;
  }) as LibrarySnapshot;
}

/** Every difference between two snapshots, leaving out the tables a run may write. */
export function libraryChanges(before: LibrarySnapshot, after: LibrarySnapshot, opts: { except?: (string | RegExp)[] } = {}): LibraryChange[] {
  const skip = (table: string) => (opts.except ?? []).some((e) => (typeof e === "string" ? e === table : e.test(table)));
  const out: LibraryChange[] = [];
  for (const table of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    if (skip(table)) continue;
    const was = before.get(table) ?? new Map<string, Row>();
    const is = after.get(table) ?? new Map<string, Row>();
    for (const [key, row] of was) {
      const now = is.get(key);
      if (!now) { out.push({ table, key, change: "removed", columns: [], before: row }); continue; }
      const columns = [...new Set([...Object.keys(row), ...Object.keys(now)])].filter((c) => JSON.stringify(row[c]) !== JSON.stringify(now[c]));
      if (columns.length) out.push({ table, key, change: "changed", columns, before: row, after: now });
    }
    for (const [key, row] of is) if (!was.has(key)) out.push({ table, key, change: "added", columns: [], after: row });
  }
  return out;
}

/** Fails naming each row that differs. The values stay out of the message: it may end up in a public build log. */
export function assertLibraryUntouched(before: LibrarySnapshot, after: LibrarySnapshot, opts: { except?: (string | RegExp)[] } = {}): void {
  const lines = libraryChanges(before, after, opts).map((c) => `${c.table} ${c.key.slice(0, 80)}: ${c.change}${c.columns.length ? ` (${c.columns.join(", ")})` : ""}`);
  assert.equal(lines.length, 0, `the run changed the library:\n  ${lines.slice(0, 20).join("\n  ")}${lines.length > 20 ? `\n  and ${lines.length - 20} more` : ""}`);
}
