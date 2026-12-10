import type { database } from "./db.ts";
import { setContentVersion } from "./response-cache.ts";
import { rebuildWallNow } from "./wall.ts";

// When what visitors see changes, every server drops the answers it cached
// before (server/response-cache.ts). The database counts the changes in
// content_changes (migration 0041): refresh_wall_shown() adds one when it
// rebuilds the wall's set, and contentChanged() below when a decision changes
// a page's live capture or hides a block. Each server reads the count every
// EVERY_MS, so a change shows on every server within seconds, whichever one
// made it.

const EVERY_MS = 5_000;
/** A database that cannot be read logs at most this often, not every few seconds. */
const LOG_EVERY_MS = 60_000;

type Sql = ReturnType<typeof database>;

declare global {
  // On globalThis, like the response cache: one watch per server, however often Next.js loads this module.
  var sectionaryContentWatch: { timer: ReturnType<typeof setInterval> | null; loggedAt: number } | undefined;
}

/** Read the count and pass it to the response cache. true when it moved. Never throws. */
export async function checkContent(sql: Sql): Promise<boolean> {
  try {
    const [row] = await sql`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM content_changes`;
    return setContentVersion(Number(row.n));
  } catch (error) {
    const watch = globalThis.sectionaryContentWatch;
    if ((error as { code?: string }).code === "42P01") {
      // No counter: migration 0041 is not applied. Answers age out on their own, as they did before it.
      if (watch?.timer) clearInterval(watch.timer);
      if (watch) watch.timer = null;
      return false;
    }
    if (!watch || Date.now() - watch.loggedAt > LOG_EVERY_MS) {
      console.error("[content] could not read content_changes", error);
      if (watch) watch.loggedAt = Date.now();
    }
    return false;
  }
}

/** Start reading the count every few seconds, once per server. database() calls it when it opens the pool. */
export function watchContent(sql: Sql): void {
  if (globalThis.sectionaryContentWatch) return;
  const timer = setInterval(() => void checkContent(sql), EVERY_MS);
  // Never what keeps a process alive: scripts that open the pool still end.
  timer.unref?.();
  globalThis.sectionaryContentWatch = { timer, loggedAt: 0 };
  void checkContent(sql);
}

/**
 * A decision changed what visitors see: a capture approved or taken down, a block hidden or brought back.
 * Counts it, so every server drops its cached answers (this one at once), and has the wall's set rebuilt
 * now rather than at the next ten-minute refresh. Call it after the decision's transaction commits.
 * Never waits and never throws.
 */
export function contentChanged(sql: Sql): void {
  void sql`SELECT nextval('content_changes')`
    .then(() => checkContent(sql))
    .catch((error: unknown) => {
      if ((error as { code?: string }).code !== "42P01") console.error("[content] could not count a change", error);
    });
  rebuildWallNow(sql);
}
