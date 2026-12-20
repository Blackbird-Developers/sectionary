// A block's "also" types (migration 0058): the extra kinds of section a reviewer says it is, next to its one main type
// (blocks.block_type). Kept in block_also_types, set only by a person correcting the type (server/reviews.ts).
//
// Off unless ALSO_TYPES is exactly "on". While off, nothing here reads or writes the table, so this code is safe to
// deploy before the migration is applied.

import type postgres from "postgres";

// No "@/" import here: platform/src/approve.ts loads this file through server/recapture.ts, where that alias does not resolve.
/** An array as a Postgres array literal, cast in SQL: the same as pgArray (server/db.ts), which says why not sql.array(). */
const pgArray = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

type Sql = postgres.Sql | postgres.TransactionSql;

export const alsoOn = () => process.env.ALSO_TYPES === "on";

/** A block's also types, in the reviewer's order, as a column. NULL while the switch is off. `id` is the block's id in the query around it. */
export const ALSO = (sql: Sql, id: postgres.Fragment) => (alsoOn()
  ? sql`coalesce((SELECT array_agg(a.type ORDER BY a.position, a.type) FROM block_also_types a WHERE a.block_id=${id}), '{}')`
  : sql`NULL::text[]`);

/** The blocks that have one of these as an also type, for the wall's type filter. Null while the switch is off. */
export const hasAlso = (sql: Sql, types: readonly string[]) => (alsoOn() ? sql`(SELECT a.block_id FROM block_also_types a WHERE a.type=ANY(${pgArray(types)}::text[]))` : null);

/** Replace a block's also types with these, in this order. */
export async function setAlso(tx: Sql, blockId: string, types: readonly string[]): Promise<void> {
  await tx`DELETE FROM block_also_types WHERE block_id=${blockId}`;
  if (types.length) await tx`INSERT INTO block_also_types (block_id, type, position) SELECT ${blockId}, t.type, t.n::smallint FROM unnest(${pgArray(types)}::text[]) WITH ORDINALITY AS t(type, n)`;
}

/** Copy one block's also types to another: a recapture's new row for the same block. */
export async function copyAlso(tx: Sql, from: string, to: string): Promise<void> {
  if (!alsoOn()) return;
  await tx`DELETE FROM block_also_types WHERE block_id=${to}`;
  await tx`INSERT INTO block_also_types (block_id, type, position) SELECT ${to}, type, position FROM block_also_types WHERE block_id=${from}`;
}

export const asList = (value: unknown): string[] | null => (Array.isArray(value) ? (value as string[]) : null);
