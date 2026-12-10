import type { database } from "./db.ts";

// The wall's shown set (wall_shown, migration 0018) is rebuilt by the importer
// and taggers when they finish (platform/src/wall.ts). This is the safety net
// for a writer that does not: a crawler running older code, a fix made by
// hand in SQL. The database decides whether anything changed since the last
// rebuild and lets one caller at a time do it, so asking is cheap; a rebuild
// itself takes the database seconds, so it happens at most every ten minutes,
// the same staleness the wall's response cache already allows.

const MIN_AGE = "10 minutes";
/** How often this server asks at most. */
const EVERY_MS = 60_000;

declare global {
  var sectionaryWallAsked: number | undefined;
}

/**
 * Ask the database to rebuild wall_shown if it is stale. Never waits and never
 * throws: the wall answers from the set it has. Call it from wall requests.
 */
export function refreshWallSoon(sql: ReturnType<typeof database>): void {
  const now = Date.now();
  if (globalThis.sectionaryWallAsked && now - globalThis.sectionaryWallAsked < EVERY_MS) return;
  globalThis.sectionaryWallAsked = now;
  void sql`SELECT refresh_wall_shown(${MIN_AGE}::interval)`.catch((error: unknown) => {
    console.error("wall_shown refresh failed", error);
  });
}

/** After a decision, wait this long for the next one, so a reviewer's run of decisions costs one rebuild. */
const SETTLE_MS = 5_000;
/** But never longer than this after the first decision of a run. */
const MAX_WAIT_MS = 60_000;
/** When the rebuild found someone else rebuilding, ask once more this much later. */
const AGAIN_MS = 30_000;

type WallRebuild = { timer: ReturnType<typeof setTimeout> | null; first: number | null; running: boolean; again: boolean };

declare global {
  var sectionaryWallRebuild: WallRebuild | undefined;
}

/**
 * A decision changed what the wall should show (an approval, a takedown, a hide): rebuild wall_shown soon,
 * not at the next ten-minute refresh. Decisions close together share one rebuild (SETTLE_MS, at most
 * MAX_WAIT_MS after the first), since one takes the production database 7 to 26 s; it runs CONCURRENTLY,
 * so the wall keeps answering meanwhile. The rebuild counts a content change (migration 0041), so every
 * server drops its cached answers when it is done. Never waits and never throws.
 */
export function rebuildWallNow(sql: ReturnType<typeof database>): void {
  const w = (globalThis.sectionaryWallRebuild ??= { timer: null, first: null, running: false, again: false });
  const now = Date.now();
  w.first ??= now;
  if (w.timer) clearTimeout(w.timer);
  w.timer = setTimeout(() => void rebuild(sql, w, true), Math.max(0, Math.min(SETTLE_MS, w.first + MAX_WAIT_MS - now)));
  w.timer.unref?.();
}

async function rebuild(sql: ReturnType<typeof database>, w: WallRebuild, retry: boolean): Promise<void> {
  w.timer = null;
  w.first = null;
  if (w.running) {
    w.again = true;
    return;
  }
  w.running = true;
  try {
    const [{ rebuilt }] = await sql`SELECT refresh_wall_shown(interval '0') AS rebuilt`;
    // false: nothing changed, or another caller held the rebuild, which may have read the wall before this
    // decision committed. Asking again is cheap when nothing changed.
    if (!rebuilt && retry && !w.timer) {
      w.timer = setTimeout(() => void rebuild(sql, w, false), AGAIN_MS);
      w.timer.unref?.();
    }
  } catch (error) {
    console.error("wall_shown rebuild failed", error);
  } finally {
    w.running = false;
    if (w.again) {
      w.again = false;
      void rebuild(sql, w, true);
    }
  }
}
