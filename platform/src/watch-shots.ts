// The pictures Competitor Watch keeps of the pages it checks (migration 72): one JPEG a check, in storage only the
// weekly job and the app's own picture route may read. Never the library's public bucket, and never linked to directly.
//
// A picture's key is "watch/<profile>/<week>/<check>-<attempt>.jpg". The check's id and attempt make it one of a kind,
// so a key is written once: a file listed for deletion can never be a newer check's picture.
//
// Deleting is in two steps, because the database cannot delete a file. A check that lets go of its picture (it was
// deleted, or rejected, or sweepShots cleared it) leaves the key in watch_shot_removals, by a trigger. sweepShots then
// removes each file and, only once that worked, its row: a file that could not be removed is tried again next run.
//
// Today the only store is a folder on this computer (folderStore), as the weekly job itself only reads made-up pages.
// The private bucket comes with the first real look.

import { copyFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type postgres from "postgres";

type Sql = postgres.Sql;

/** Where pictures are kept. `put` takes a file on this computer; `remove` of a key that is not there is not an error. */
export type ShotStore = { put(key: string, file: string): Promise<void>; remove(key: string): Promise<void> };

/** The same rule as the contract (web/src/contracts/watch-capture.ts) and the column: folders by "/", no "..", .jpg. */
const KEY = /^[a-z0-9](?:[a-z0-9_-]|[./](?![./]))*\.jpg$/;

/** The key of a check's picture. Never reused: another attempt, or another check of the same week, has another. */
export function shotKey(check: { id: string; attempt: number; week: string; profileId: string }): string {
  const key = `watch/${check.profileId}/${check.week}/${check.id}-${check.attempt}.jpg`.toLowerCase();
  if (!KEY.test(key)) throw new Error(`not a picture key: ${key}`);
  return key;
}

/** Pictures in a folder on this computer, for the weekly job on made-up pages and for tests. */
export function folderStore(dir: string): ShotStore {
  const root = path.resolve(dir);
  const at = (key: string) => {
    if (!KEY.test(key) || key.length > 200) throw new Error(`not a picture key: ${key}`);
    const file = path.resolve(root, key);
    if (!file.startsWith(root + path.sep)) throw new Error(`outside the picture folder: ${key}`);
    return file;
  };
  return {
    async put(key, file) { const to = at(key); await mkdir(path.dirname(to), { recursive: true }); await copyFile(file, to); },
    async remove(key) { await rm(at(key), { force: true }); },
  };
}

/** How many weeks of pictures are kept: as many as the history shows (HISTORY_WEEKS, web/src/lib/watch-history.ts). */
export const KEEP_WEEKS = 26;

export type SweepResult = { cleared: number; removed: number; failed: number };

/**
 * Lets go of the pictures that may no longer be kept, then deletes from storage every picture let go of.
 *
 * Let go of here: a store whose removal was approved (nothing of it may be shown), and a check older than `keepWeeks`
 * before `week`. A profile's last approved check keeps its picture however old, and so does the check a kept one was
 * compared with: they are the "before" of a change still on show. A rejected or deleted check has already let go of its
 * own (the triggers of migration 72).
 */
export async function sweepShots(sql: Sql, store: ShotStore, opts: { week: string; keepWeeks?: number }): Promise<SweepResult> {
  const keep = opts.keepWeeks ?? KEEP_WEEKS;
  if (!Number.isInteger(keep) || keep < 1) throw new Error("keepWeeks must be a whole number of weeks, at least 1");
  const cleared = await sql`UPDATE watch_checks c SET shot_key = NULL, shot_width = NULL, shot_height = NULL, updated_at = now()
    FROM watch_profiles p
    WHERE p.id = c.profile_id AND c.shot_key IS NOT NULL AND (
      NOT watch_allowed(p.site_id)
      OR (c.week < ${opts.week}::date - make_interval(weeks => ${keep})
        AND c.id IS DISTINCT FROM p.last_check_id
        AND NOT EXISTS (SELECT 1 FROM watch_checks n WHERE n.previous_id = c.id AND n.shot_key IS NOT NULL
          AND n.week >= ${opts.week}::date - make_interval(weeks => ${keep}))))
    RETURNING c.id`;
  const out: SweepResult = { cleared: cleared.length, removed: 0, failed: 0 };
  for (const { key } of await sql`SELECT key FROM watch_shot_removals ORDER BY queued_at, key`) {
    try {
      await store.remove(key);
      await sql`DELETE FROM watch_shot_removals WHERE key = ${key}`;
      out.removed++;
    } catch (e) {
      out.failed++;
      console.error(`[watch] picture ${key} could not be removed, and stays listed: ${(e as Error).message}`);
    }
  }
  return out;
}
