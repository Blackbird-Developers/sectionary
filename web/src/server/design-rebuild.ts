// Design profiles and benchmarks, rebuilt by themselves after an approval (migration 0027).
//
// Both are built from the captures users see. An approval in /review/incoming changes that, and so
// does a takedown; the database lists the stores it touched in design_stale (the trigger that moves a
// page's live capture writes the row, so nothing here has to remember to). This rebuilds from that
// list: the design profile of each listed store, then the benchmarks, then the rows it covered go.
//
// When: a couple of minutes after the last approval, not once per click. A reviewer approves pages in
// a run of key presses and a benchmarks rebuild reads every live page, so the work waits until the
// approvals stop, and never longer than ten minutes after the first. If the server restarts before
// the timer fires the list is still in the database, and the next look at /review/incoming starts
// the rebuild again (server/incoming.ts).
//
// One at a time: rebuildBenchmarks gives way when another server (or `npm run approve`) is already
// rebuilding. The one that gave way leaves the list alone and tries again later.
//
// Shared with the platform's scripts and tests (they hand in their own connection), so no "@/..."
// imports here.

import type postgres from "postgres";
import { rebuildBenchmarks } from "./benchmarks-build.ts";
import { database } from "./db.ts";
import { profileSites } from "./profile-sites.ts";

export type DesignRebuild = {
  /** Stores that were listed as stale, profiles written (only stores with page styles have one), benchmark rows written. */
  stores: number; profiles: number; benchmarks: number;
  /** Stores still listed: touched while this ran, or all of them when another rebuild was in progress (`busy`). */
  left: number; busy: boolean;
};

/**
 * Rebuild what the stale list asks for. Null when the list is empty and `all` is not set: nothing to
 * do. `all` re-profiles every store, as `npm run approve` does after a run of approvals.
 */
export async function rebuildDesign(sql: postgres.Sql, o: { all?: boolean } = {}): Promise<DesignRebuild | null> {
  // The database's clock, kept as text: a store touched after this moment stays listed for the next run.
  const [{ started }] = await sql`SELECT now()::text AS started`;
  const stale = await sql`SELECT s.host FROM design_stale d JOIN sites s ON s.id = d.site_id WHERE d.since <= ${started as string}::timestamptz ORDER BY s.host`;
  if (!stale.length && !o.all) return null;
  let profiles = 0;
  if (o.all) profiles = await profileSites(sql);
  else for (const s of stale) profiles += await profileSites(sql, { host: s.host as string });
  const benchmarks = await rebuildBenchmarks(sql);
  const busy = benchmarks < 0;
  if (!busy) await sql`DELETE FROM design_stale WHERE since <= ${started as string}::timestamptz`;
  const [{ left }] = await sql`SELECT count(*)::int AS left FROM design_stale`;
  return { stores: stale.length, profiles, benchmarks: Math.max(benchmarks, 0), left: left as number, busy };
}

/** How long after the last approval the rebuild starts, and the longest it waits after the first. */
const DELAY_MS = Number(process.env.DESIGN_REBUILD_DELAY_MS) || 2 * 60_000;
const MAX_WAIT_MS = 10 * 60_000;

declare global {
  // On globalThis: one timer for every copy of this module Next.js loads.
  var sectionaryDesignRebuild: { timer: ReturnType<typeof setTimeout> | null; first: number; running: boolean } | undefined;
}

/**
 * Ask for a rebuild soon. Never waits and never throws: an approval answers at once, and the design
 * data follows. Cheap to call on every decision: with nothing listed the run does one small query.
 */
export function rebuildDesignSoon(): void {
  if (!process.env.DATABASE_URL) return;
  const state = (globalThis.sectionaryDesignRebuild ??= { timer: null, first: 0, running: false });
  const now = Date.now();
  if (state.timer) clearTimeout(state.timer);
  else state.first = now;
  const wait = Math.max(0, Math.min(DELAY_MS, state.first + MAX_WAIT_MS - now));
  state.timer = setTimeout(() => {
    state.timer = null;
    void run();
  }, wait);
  // A rebuild that is only waiting must not keep a script or a stopping server alive.
  state.timer.unref?.();
}

async function run(): Promise<void> {
  const state = globalThis.sectionaryDesignRebuild!;
  // Approvals kept coming while one ran: after it.
  if (state.running) return rebuildDesignSoon();
  state.running = true;
  try {
    const done = await rebuildDesign(database());
    if (done) console.log(`design rebuild: ${done.stores} store(s) listed, ${done.profiles} profile(s) and ${done.benchmarks} benchmark row(s) written${done.busy ? " (another rebuild was running: will try again)" : ""}, ${done.left} left`);
    if (done?.left) rebuildDesignSoon();
  } catch (error) {
    // The list is untouched, so the next approval or the next look at /review/incoming tries again.
    console.error("design rebuild failed", error);
  } finally {
    state.running = false;
  }
}
