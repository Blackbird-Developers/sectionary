// Handing out the pictures Competitor Watch keeps of the pages it checks (migration 72). A picture is never linked to
// where it is kept: an account gets it only from GET /api/watch/[profileId]/shots/[checkId], and only when it watches
// the store, the store may still be shown, and a person approved the check. Anything else is the same 404, so a check
// that waits for review is not told apart from one that does not exist.
//
// Where the pictures are: a folder on this server, WATCH_SHOTS_DIR, laid out by key as the weekly job writes it
// (platform/src/watch-shots.ts). Unset, no picture is served and the history names none, so a page never shows a
// picture that would not load. The private bucket comes with the first real look.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type postgres from "postgres";
import type { WatchShot } from "../contracts/api.ts";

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
