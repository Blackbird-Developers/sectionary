// One store's dated history for the account that watches it (Competitor Watch, W04). Read from the shared checks and
// their approved findings, so a correction or a withdrawal shows here as it does in every issue. Nothing unreviewed is
// shown, and nothing about who else watches the store. W18 replaces this with the paginated history it serves.
import type postgres from "postgres";
import { weekOf, type CheckRow } from "../lib/watch.ts";
import { HISTORY_WEEKS, historyWeeks, lastGoodOf, type HistoryCheck, type WatchHistory } from "../lib/watch-history.ts";
import { findingOf } from "./watch-issues.ts";

type Sql = postgres.Sql;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

/** The store's history, or null when the account doesn't watch it: one it doesn't watch is not told apart from none. */
export async function readHistory(sql: Sql, userId: string, profileId: string, now = new Date()): Promise<WatchHistory | null> {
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
  const rows = await sql`SELECT id, week::text AS week, state, outcome, problem, observed_at FROM watch_checks
    WHERE profile_id = ${profileId} AND week <= ${current}::date ORDER BY week DESC LIMIT ${HISTORY_WEEKS}`;
  const approved = rows.filter((r) => r.state === "approved").map((r) => r.id as string);
  const findings = approved.length
    ? await sql`SELECT f.id, f.check_id, f.kind, f.state, f.before_text, f.after_text, f.fact, f.interpretation, f.corrected_at, p.page_url,
          c.observed_at AS after_at, b.observed_at AS before_at
        FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id JOIN watch_profiles p ON p.id = c.profile_id LEFT JOIN watch_checks b ON b.id = c.previous_id
        WHERE f.check_id IN ${sql(approved)} AND f.state IN ('approved', 'withdrawn')
        ORDER BY array_position(ARRAY['headline', 'offer', 'button', 'section-changed', 'section-added', 'section-removed'], f.kind), f.created_at, f.id`
    : [];
  const checks: HistoryCheck[] = rows.map((r) => {
    const own = findings.filter((f) => f.check_id === r.id);
    return {
      week: r.week as string, allowed: true, profile: p.status as CheckRow["profile"], state: r.state as CheckRow["state"],
      outcome: r.outcome as CheckRow["outcome"], problem: (r.problem as string | null) ?? null, checkedAt: iso(r.observed_at),
      findings: own.filter((f) => f.state === "approved").map(findingOf), withdrawn: own.filter((f) => f.state === "withdrawn").length,
    };
  });
  return { ...base, lastGood: lastGoodOf(checks), weeks: historyWeeks(checks, current, status === "paused" ? "paused" : "active") };
}
