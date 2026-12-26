// One store's dated history for the account that watches it (Competitor Watch, W04). Read from the shared checks and
// their approved findings, so a correction or a withdrawal shows here as it does in every issue. Nothing unreviewed is
// shown, and nothing about who else watches the store. W18 replaces this with the paginated history it serves.
//
// Pictures (migration 72): an approved check that has one names it as a path of this app (watch-shots.ts), and a
// changed week also names the picture of the check it was compared with, with where each change is on both. Only when
// pictures can be served at all, so a page never names one that would not load.
import type postgres from "postgres";
import { weekOf, type CheckRow } from "../lib/watch.ts";
import { HISTORY_WEEKS, historyWeeks, lastGoodOf, type HistoryCheck, type WatchHistory } from "../lib/watch-history.ts";
import { findingOf } from "./watch-issues.ts";
import { shotOf, shotsDir } from "./watch-shots.ts";
import type { WatchBox } from "../contracts/api.ts";

type Sql = postgres.Sql;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
/** A section's place on its check's picture, as the observation keeps it, or null. */
const boxOf = (v: unknown): WatchBox | null => {
  const b = v as { top?: unknown; height?: unknown } | null;
  return b && Number.isInteger(b.top) && Number.isInteger(b.height) && (b.height as number) > 0 ? { top: b.top as number, height: b.height as number } : null;
};

/** The store's history, or null when the account doesn't watch it: one it doesn't watch is not told apart from none. */
export async function readHistory(sql: Sql, userId: string, profileId: string, now = new Date(), shots: string | null = shotsDir()): Promise<WatchHistory | null> {
  const [p] = await sql`SELECT p.id, p.page_url, p.market, p.viewport, p.status, p.funded, s.host, s.brand, watch_allowed(s.id) AS allowed
    FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id
    WHERE w.user_id = ${userId} AND w.profile_id = ${profileId} AND w.active`;
  if (!p) return null;
  const host = String(p.host);
  const status = !p.allowed || p.status === "unavailable" ? "unavailable" : p.status === "paused" || !p.funded ? "paused" : "checked-weekly";
  const base = {
    profileId, host, brand: (p.brand as string | null)?.trim() || host, status,
    view: { url: p.page_url as string, market: p.market as string, viewport: p.viewport as "desktop" | "mobile" },
  } as const;
  if (status === "unavailable") return { ...base, lastGood: null, weeks: [] };

  const current = weekOf(now);
  const rows = await sql`SELECT c.id, c.week::text AS week, c.state, c.outcome, c.problem, c.observed_at, c.shot_key, c.shot_width, c.shot_height,
      b.id AS before_id, b.shot_key AS before_key, b.shot_width AS before_width, b.shot_height AS before_height
    FROM watch_checks c LEFT JOIN watch_checks b ON b.id = c.previous_id AND b.state = 'approved'
    WHERE c.profile_id = ${profileId} AND c.week <= ${current}::date ORDER BY c.week DESC LIMIT ${HISTORY_WEEKS}`;
  const approved = rows.filter((r) => r.state === "approved").map((r) => r.id as string);
  const findings = approved.length
    ? await sql`SELECT f.id, f.check_id, f.kind, f.state, f.before_text, f.after_text, f.fact, f.interpretation, f.corrected_at, p.page_url,
          c.observed_at AS after_at, b.observed_at AS before_at,
          c.observation #> ARRAY['sections', f.after_section::text, 'box'] AS after_box, b.observation #> ARRAY['sections', f.before_section::text, 'box'] AS before_box
        FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id JOIN watch_profiles p ON p.id = c.profile_id LEFT JOIN watch_checks b ON b.id = c.previous_id
        WHERE f.check_id IN ${sql(approved)} AND f.state IN ('approved', 'withdrawn')
        ORDER BY array_position(ARRAY['headline', 'offer', 'button', 'section-changed', 'section-added', 'section-removed'], f.kind), f.created_at, f.id`
    : [];
  const checks: HistoryCheck[] = rows.map((r) => {
    const own = findings.filter((f) => f.check_id === r.id);
    const shot = r.state === "approved" ? shotOf(profileId, r, shots) : null;
    const beforeShot = shotOf(profileId, { id: r.before_id, shot_key: r.before_key, shot_width: r.before_width, shot_height: r.before_height }, shots);
    return {
      shot, beforeShot,
      week: r.week as string, allowed: true, profile: p.status as CheckRow["profile"], state: r.state as CheckRow["state"],
      outcome: r.outcome as CheckRow["outcome"], problem: (r.problem as string | null) ?? null, checkedAt: iso(r.observed_at),
      // A change's place is given only on a picture that is shown.
      findings: own.filter((f) => f.state === "approved").map((f) => ({ ...findingOf(f), beforeBox: beforeShot ? boxOf(f.before_box) : null, afterBox: shot ? boxOf(f.after_box) : null })), withdrawn: own.filter((f) => f.state === "withdrawn").length,
    };
  });
  return { ...base, lastGood: lastGoodOf(checks), weeks: historyWeeks(checks, current, status === "paused" ? "paused" : "active") };
}
