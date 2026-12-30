// The weekly job of Competitor Watch (migration 60): one check a profile a week, however many accounts watch the store
// and however often this runs.
//
//   WATCH_SCHEDULE=on npm run watch-run -- --fixtures ../fixtures/watch --week 2026-12-07
//   ... --shots FOLDER   also keeps each page's picture there, when the made-up page has one, and deletes the
//                        pictures that may no longer be kept (watch-shots.ts)
//
// Today it reads made-up pages from a folder and nothing else: it has no way to visit a store, and it refuses any
// database that is not on this computer. Off unless WATCH_SCHEDULE is exactly "on".
//
// A week: every funded profile gets its check (queueWeek); each is claimed on a lease, looked at, compared with the
// profile's last approved check (web/src/server/watch-compare.ts) and left for a person to review. One that fails is tried again, three
// times in all, then missed. A failed look never touches what the next one is compared with.

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { isWeek, nextWeek, weekOf } from "../../web/src/lib/watch.ts";
import type { Observation } from "../../web/src/server/watch-compare.ts";
import { compareWithLast } from "../../web/src/server/watch-review.ts";
import { folderStore, shotKey, sweepShots, type ShotStore } from "./watch-shots.ts";

type Sql = postgres.Sql;
export const TRIES = 3;
const LEASE_MINUTES = 10;

export type Claimed = {
  id: string; lease: string; attempt: number; week: string; profileId: string;
  host: string; url: string; market: string; viewport: "desktop" | "mobile"; settingsVersion: number;
};
/** A look that did not work. `problem` is one of the words web/src/lib/watch.ts has a sentence for; `final`: trying again will not help. */
export class LookError extends Error {
  constructor(readonly problem: string, readonly final = false) { super(problem); }
}
/** Where a page comes from. */
export type Look = (check: Claimed) => Promise<Observation>;

/** This week's check for every funded profile that may be checked. Run again, it adds nothing. `cap`: the most in a week. */
export async function queueWeek(sql: Sql, week: string, cap: number): Promise<number> {
  if (!isWeek(week)) throw new Error(`${week} is not a Monday`);
  return sql.begin(async (tx) => {
    // Two schedulers at once would each count the week before the other's checks are there.
    await tx`SELECT pg_advisory_xact_lock(hashtext('watch-queue'))`;
    const added = await tx`INSERT INTO watch_checks (profile_id, week)
      SELECT p.id, ${week}::date FROM watch_profiles p
      WHERE p.funded AND p.status IN ('new', 'active') AND watch_allowed(p.site_id)
        AND NOT EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.week = ${week}::date)
      ORDER BY p.created_at, p.id
      LIMIT greatest(0, ${cap}::int - (SELECT count(*)::int FROM watch_checks WHERE week = ${week}::date))
      ON CONFLICT (profile_id, week) DO NOTHING RETURNING id`;
    return added.length;
  }) as Promise<number>;
}

/** Ends what can no longer happen: a run that died on its last try, and checks of a week that is over. */
export async function settle(sql: Sql, week: string): Promise<number> {
  const ended = await sql`UPDATE watch_checks SET state = 'missed', problem = coalesce(problem, 'timeout'), lease_until = NULL, lease_id = NULL, updated_at = now()
    WHERE (state = 'running' AND lease_until < now() AND attempts >= ${TRIES})
       OR (week < ${week}::date AND (state = 'queued' OR (state = 'running' AND lease_until < now()))) RETURNING id`;
  return ended.length;
}

/** Takes the next check due, on a lease. One whose store was paused, or had its removal approved, since it was queued is missed
 *  instead, and so is one whose run died before that happened: the store is not visited again. */
export async function claim(sql: Sql, week: string): Promise<Claimed | null> {
  await sql`UPDATE watch_checks c SET state = 'missed', problem = 'paused', lease_until = NULL, lease_id = NULL, updated_at = now() FROM watch_profiles p
    WHERE p.id = c.profile_id AND (c.state = 'queued' OR (c.state = 'running' AND c.lease_until < now()))
      AND NOT (p.funded AND p.status IN ('new', 'active') AND watch_allowed(p.site_id))`;
  const lease = randomUUID();
  const [row] = await sql`WITH got AS (
      UPDATE watch_checks SET state = 'running', attempts = attempts + 1, lease_id = ${lease}, lease_until = now() + make_interval(mins => ${LEASE_MINUTES}), updated_at = now()
      WHERE id = (SELECT c.id FROM watch_checks c WHERE c.week = ${week}::date AND c.attempts < ${TRIES}
          AND ((c.state = 'queued' AND c.not_before <= now()) OR (c.state = 'running' AND c.lease_until < now()))
        ORDER BY c.not_before, c.id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *), tried AS (UPDATE watch_profiles SET last_attempt_at = now(), updated_at = now() WHERE id = (SELECT profile_id FROM got))
    SELECT g.id, g.attempts, g.week::text AS week, p.id AS profile_id, s.host, p.page_url, p.market, p.viewport, p.settings_version
    FROM got g JOIN watch_profiles p ON p.id = g.profile_id JOIN sites s ON s.id = p.site_id`;
  return row ? { id: row.id, lease, attempt: row.attempts, week: row.week, profileId: row.profile_id, host: row.host, url: row.page_url,
    market: row.market, viewport: row.viewport, settingsVersion: row.settings_version } : null;
}

/** Writes what was seen and what changed, for a person to review. False when another run took the check over meanwhile. */
export async function finish(sql: Sql, check: Claimed, seen: Observation): Promise<boolean> {
  return sql.begin(async (tx) => {
    const [held] = await tx`SELECT 1 FROM watch_checks WHERE id = ${check.id} AND state = 'running' AND lease_id = ${check.lease} FOR UPDATE`;
    if (!held) return false;
    // With the profile held, no approval can change what this one is compared with before it is there to be seen.
    await tx`SELECT 1 FROM watch_profiles WHERE id = ${check.profileId} FOR UPDATE`;
    // The store's removal was approved while the page was being looked at (the approval waits for this row, or was
    // here first: migration 64). What was seen is not kept, and the check is over: it is not tried again.
    const [{ allowed }] = await tx`SELECT watch_allowed(site_id) AS allowed FROM watch_profiles WHERE id = ${check.profileId}`;
    if (!allowed) {
      await tx`UPDATE watch_checks SET state = 'missed', problem = 'paused', lease_until = NULL, lease_id = NULL, updated_at = now() WHERE id = ${check.id}`;
      return false;
    }
    // The picture is kept beside the check, not inside what it saw: the observation is words (and where they sit).
    const { shot, ...words } = seen;
    await compareWithLast(tx, check.profileId, check.id, words);
    await tx`UPDATE watch_checks SET state = 'in-review', observation = ${tx.json(words as never)}, observed_at = ${words.observedAt},
        shot_key = ${shot?.key ?? null}, shot_width = ${shot?.width ?? null}, shot_height = ${shot?.height ?? null}, lease_until = NULL, lease_id = NULL, updated_at = now()
      WHERE id = ${check.id}`;
    return true;
  }) as Promise<boolean>;
}

/** A look that did not work: back in the queue after `waitMinutes`, or missed once its tries are up. */
export async function fail(sql: Sql, check: Claimed, problem: string, final: boolean, waitMinutes: number): Promise<"queued" | "missed" | null> {
  const over = final || check.attempt >= TRIES;
  const [row] = await sql`UPDATE watch_checks SET state = ${over ? "missed" : "queued"}, problem = ${problem}, lease_until = NULL, lease_id = NULL,
      not_before = now() + make_interval(mins => ${waitMinutes}), updated_at = now()
    WHERE id = ${check.id} AND state = 'running' AND lease_id = ${check.lease} RETURNING state`;
  return (row?.state as "queued" | "missed" | undefined) ?? null;
}

export type RunResult = { queued: number; seen: number; retried: number; missed: number };

/** `shots`: where the looks put their pictures, so one whose check was not written can be taken away again. */
export async function runWeek(sql: Sql, opts: { week: string; look: Look; cap: number; waitMinutes?: number; shots?: ShotStore }): Promise<RunResult> {
  const out: RunResult = { queued: 0, seen: 0, retried: 0, missed: await settle(sql, opts.week) };
  out.queued = await queueWeek(sql, opts.week, opts.cap);
  for (let check = await claim(sql, opts.week); check; check = await claim(sql, opts.week)) {
    let seen: Observation;
    try {
      seen = await opts.look(check);
    } catch (e) {
      const known = e instanceof LookError;
      if (!known) console.error(`[watch] ${check.host}: ${(e as Error).message}`);
      const now = await fail(sql, check, known ? e.problem : "timeout", known && e.final, opts.waitMinutes ?? 30);
      if (now === "missed") out.missed++;
      else if (now) out.retried++;
      continue;
    }
    if (await finish(sql, check, seen)) out.seen++;
    // Not written (another run took the check over, or the store's removal was approved meanwhile): no check names
    // this picture, so nothing would ever delete it.
    else if (seen.shot) await opts.shots?.remove(seen.shot.key).catch((e) => console.error(`[watch] picture ${seen.shot!.key} could not be removed: ${(e as Error).message}`));
  }
  return out;
}

/**
 * Made-up pages: <folder>/<week>/<host>.json, an Observation's `url`, `observedAt` and `sections`, or `{ "problem": "timeout" }`.
 * A page may name a drawn picture beside it, `"shot": { "file": "tea.example.jpg", "width": 2880, "height": 4454 }`:
 * with `shots` it is kept under the check's own key, and without it the page is read in words only.
 */
export const fixtureLook = (folder: string, shots?: ShotStore): Look => async (check) => {
  let raw: string;
  try {
    raw = await readFile(path.join(folder, check.week, `${check.host}.json`), "utf8");
  } catch {
    throw new LookError("not-found", true);
  }
  const page = JSON.parse(raw) as Partial<Omit<Observation, "shot">> & { problem?: string; shot?: { file: string; width: number; height: number } };
  if (page.problem) throw new LookError(page.problem);
  let shot: Observation["shot"];
  if (page.shot && shots) {
    if (path.basename(page.shot.file) !== page.shot.file) throw new Error(`${check.host}: a made-up page's picture sits beside it, not in ${page.shot.file}`);
    const key = shotKey(check);
    await shots.put(key, path.join(folder, check.week, page.shot.file));
    shot = { key, width: page.shot.width, height: page.shot.height };
  }
  // Without the picture, a section's place on it means nothing.
  const sections = (page.sections ?? []).map((s) => { if (shot) return s; const { box: _box, ...rest } = s; return rest; });
  return { ...(shot ? { shot } : {}), url: page.url ?? check.url, market: check.market, viewport: check.viewport, settingsVersion: check.settingsVersion,
    observedAt: page.observedAt ?? `${check.week}T09:00:00.000Z`, sections };
};

/** Why the job may not run, or null. Made-up pages must never reach a real database. */
export function refusal(env: { WATCH_SCHEDULE?: string; DATABASE_URL?: string }): string | null {
  if (env.WATCH_SCHEDULE !== "on") return "The weekly check is off (WATCH_SCHEDULE is not \"on\"). Nothing was done.";
  let host = "";
  try { host = new URL(env.DATABASE_URL ?? "").hostname; } catch { /* no address, refused below */ }
  return ["localhost", "127.0.0.1", "[::1]"].includes(host) ? null : "This job reads made-up pages, so it only runs on a database on this computer. Nothing was done.";
}

async function main() {
  const no = refusal(process.env);
  if (no) { console.log(no); return; }
  const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
  const folder = arg("fixtures");
  if (!folder) throw new Error("--fixtures FOLDER is needed: there is no other source of pages yet");
  const week = arg("week") ?? weekOf(new Date());
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const shots = arg("shots") ? folderStore(arg("shots")!) : undefined;
    const r = await runWeek(sql, { week, look: fixtureLook(folder, shots), cap: Number(arg("cap")) || 10, waitMinutes: 0, shots });
    console.log(`Week of ${week}: ${r.queued} queued, ${r.seen} waiting for review, ${r.retried} tried again, ${r.missed} missed. Next week starts ${nextWeek(week)}.`);
    if (shots) {
      const s = await sweepShots(sql, shots, { week });
      console.log(`Pictures: ${s.cleared} let go of, ${s.removed} deleted${s.failed ? `, ${s.failed} could not be deleted and will be tried again` : ""}.`);
    }
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
