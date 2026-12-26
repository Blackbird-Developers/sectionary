// Handing out the pictures Competitor Watch keeps of the pages it checks (migration 72). A picture is never linked to
// where it is kept: an account gets it only from GET /api/watch/[profileId]/shots/[checkId], and only when it watches
// the store, the store may still be shown, and a person approved the check. Anything else is the same 404, so a check
// that waits for review is not told apart from one that does not exist.
//
// Where the pictures are: a folder on this server, WATCH_SHOTS_DIR, laid out by key as the weekly job writes it
// (platform/src/watch-shots.ts). Unset, no picture is served and the history names none, so a page never shows a
// picture that would not load. The private bucket comes with the first real look.
//
// Staff who review the weekly checks see a picture before any customer does, to catch a cookie notice or a page that
// only half loaded. They ask at another path, GET /api/reviews/watch/[checkId]/shot, which answers staff only, and only
// for a check that waits for review or the one it is compared with.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type postgres from "postgres";
import type { WatchBox, WatchShot } from "../contracts/api.ts";

type Sql = postgres.Sql;

/** The folder the pictures are in, or null when none is set. Read on each request. */
export const shotsDir = (env: Record<string, string | undefined> = process.env): string | null => env.WATCH_SHOTS_DIR?.trim() || null;

/** The path of this app a check's picture is asked for at. */
export const shotUrl = (profileId: string, checkId: string) => `/api/watch/${profileId}/shots/${checkId}`;

/** A check's picture as the history names it, or null when the check has none or none can be served. */
export function shotOf(profileId: string, row: { id?: unknown; shot_key?: unknown; shot_width?: unknown; shot_height?: unknown } | undefined, dir = shotsDir()): WatchShot | null {
  if (!dir || !row || typeof row.shot_key !== "string") return null;
  return { url: shotUrl(profileId, String(row.id)), width: Number(row.shot_width), height: Number(row.shot_height) };
}

/**
 * The key of the picture this account may see, or null. One question, so nothing is told apart: the account watches
 * the profile, the store may be shown and is still available, the check is that profile's, a person approved it, and
 * it has a picture.
 */
export async function shotFor(sql: Sql, userId: string, profileId: string, checkId: string): Promise<string | null> {
  const [row] = await sql`SELECT c.shot_key
    FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id JOIN watch_checks c ON c.profile_id = p.id
    WHERE w.user_id = ${userId} AND w.profile_id = ${profileId} AND w.active AND c.id = ${checkId}
      AND c.state = 'approved' AND c.shot_key IS NOT NULL AND watch_allowed(s.id) AND p.status <> 'unavailable'`;
  return (row?.shot_key as string | undefined) ?? null;
}

/** The path of this app staff ask for a check's picture at, while it or the check after it waits for review. */
export const reviewShotUrl = (checkId: string) => `/api/reviews/watch/${checkId}/shot`;

const boxOf = (v: unknown): WatchBox | null => {
  const b = v as { top?: unknown; height?: unknown } | null;
  return b && typeof b.top === "number" && typeof b.height === "number" ? { top: b.top, height: b.height } : null;
};

export type ReviewShots = { shot: WatchShot | null; beforeShot: WatchShot | null; boxes: Map<string, { beforeBox: WatchBox | null; afterBox: WatchBox | null }> };

/**
 * The pictures of checks that wait for review, by check: its own, the one of the check it is compared with, and where
 * each draft change is on both. A check not waiting, or of a store that may not be shown, is left out. With no folder
 * set, no picture is named.
 */
export async function reviewShots(sql: Sql, checkIds: string[], dir = shotsDir()): Promise<Map<string, ReviewShots>> {
  const out = new Map<string, ReviewShots>();
  if (!dir || checkIds.length === 0) return out;
  const rows = await sql`SELECT c.id, c.shot_key, c.shot_width, c.shot_height, b.id AS before_id, b.shot_key AS before_key, b.shot_width AS before_width, b.shot_height AS before_height
    FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id LEFT JOIN watch_checks b ON b.id = c.previous_id
    WHERE c.id IN ${sql(checkIds)} AND c.state = 'in-review' AND watch_allowed(s.id)`;
  const named = (id: unknown, key: unknown, width: unknown, height: unknown): WatchShot | null =>
    typeof key === "string" ? { url: reviewShotUrl(String(id)), width: Number(width), height: Number(height) } : null;
  for (const r of rows) {
    out.set(r.id as string, { shot: named(r.id, r.shot_key, r.shot_width, r.shot_height), beforeShot: named(r.before_id, r.before_key, r.before_width, r.before_height), boxes: new Map() });
  }
  if (out.size === 0) return out;
  const drafts = await sql`SELECT f.id, f.check_id, c.observation #> ARRAY['sections', f.after_section::text, 'box'] AS after_box, b.observation #> ARRAY['sections', f.before_section::text, 'box'] AS before_box
    FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id LEFT JOIN watch_checks b ON b.id = c.previous_id
    WHERE f.state = 'draft' AND f.check_id IN ${sql([...out.keys()])}`;
  for (const f of drafts) {
    const of = out.get(f.check_id as string)!;
    of.boxes.set(f.id as string, { beforeBox: of.beforeShot ? boxOf(f.before_box) : null, afterBox: of.shot ? boxOf(f.after_box) : null });
  }
  return out;
}

/**
 * The key of a picture staff may see while reviewing, or null: the check waits for review, or a check that waits is
 * compared with it, and the store may still be shown. Who is staff is the route's question, not this one's.
 */
export async function shotForReview(sql: Sql, checkId: string): Promise<string | null> {
  const [row] = await sql`SELECT c.shot_key
    FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
    WHERE c.id = ${checkId} AND c.shot_key IS NOT NULL AND watch_allowed(s.id)
      AND (c.state = 'in-review' OR EXISTS (SELECT 1 FROM watch_checks n WHERE n.previous_id = c.id AND n.state = 'in-review'))`;
  return (row?.shot_key as string | undefined) ?? null;
}

/** The same rule as the contract and the column (watch_checks.shot_key): folders by "/", no "..", ending in .jpg. */
const KEY = /^[a-z0-9](?:[a-z0-9_-]|[./](?![./]))*\.jpg$/;

/** The picture's file, opened for reading, or null when the key is not one or no such file is in the folder. */
export async function openShot(dir: string, key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null> {
  if (!KEY.test(key) || key.length > 200) return null;
  const root = path.resolve(dir), file = path.resolve(root, key);
  if (!file.startsWith(root + path.sep)) return null;
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || info.size === 0) return null;
  return { size: info.size, body: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array> };
}
