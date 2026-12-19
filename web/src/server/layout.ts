// A block's layout (migration 0059, lib/layouts.ts): how it is arranged, next to its type. Kept in blocks.layout,
// set only by a person correcting a block (server/reviews.ts).
//
// Off unless BLOCK_LAYOUT is exactly "on". While off, nothing here names the new columns, so this code is safe to
// deploy before the migration is applied.
//
// No "@/" import here: platform/src/approve.ts loads this file through server/recapture.ts, where that alias does not resolve.

import type postgres from "postgres";
import { NO_LAYOUT } from "../lib/layouts.ts";

type Sql = postgres.Sql | postgres.TransactionSql;

export const layoutOn = () => process.env.BLOCK_LAYOUT === "on";

/** A block's layout as a column. NULL while the switch is off. `block` is the blocks row in the query around it, "b" or "blocks". */
export const LAYOUT = (sql: Sql, block: "b" | "blocks" = "b") => (layoutOn() ? sql`${sql(block)}.layout` : sql`NULL::text`);

/** What a review record keeps for the layout a retag set: null when it left the layout alone, "none" when it cleared it. */
export const recorded = (changed: boolean, layout: string | null) => (changed ? layout ?? NO_LAYOUT : null);
/** The layout a review record proposes, as a retag takes it: undefined when it says nothing, null when it clears. */
export const proposed = (value: unknown): string | null | undefined => (typeof value !== "string" ? undefined : value === NO_LAYOUT ? null : value);

/** The layout columns of a review, or nothing while the switch is off: the columns may not exist yet. */
export const layoutColumns = (sql: Sql, proposedLayout: string | null, previous: string | null | undefined) => (layoutOn()
  ? { names: sql`, proposed_layout, previous_layout`, values: sql`, ${proposedLayout}, ${previous ?? null}`, set: sql`, proposed_layout=${proposedLayout}, previous_layout=${previous ?? null}` }
  : { names: sql``, values: sql``, set: sql`` });
