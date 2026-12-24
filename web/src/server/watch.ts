// Competitor Watch on the server: the stores an account watches, whether a store can be watched, and what every Watch
// route asks first. Off until WATCH_UI is on, and then for invited accounts only (watchAccess).
import type { Plan, WatchCoverage, WatchGoal, WatchList, WatchedStore } from "@/contracts/api";
import { userForRequest, type SessionUser } from "@/server/accounts";
import { database } from "@/server/db";
import { fromAnotherSite } from "@/server/staff";
import { findingOf, watchSlots } from "@/server/watch-issues";
import { hostKey } from "@/lib/follows";
import { nextWeek, weekOf } from "@/lib/watch";

/** Whether customers can see Watch at all: its pages and routes. Read on each request; unset is off. */
export const watchOn = () => process.env.WATCH_UI === "on" && Boolean(process.env.DATABASE_URL);
/** Whether a store Watch does not check yet can be asked for (migration 66): its own switch, beside WATCH_UI for accounts and WATCH_REVIEW for staff. */
export const requestsSwitch = () => process.env.WATCH_REQUESTS === "on";
export const watchRequestsOn = () => watchOn() && requestsSwitch();

const PRIVATE = { "cache-control": "private, no-store" };
/** Every answer of a Watch route: never kept by a browser or a CDN. */
export const watchJson = (body: unknown, status = 200) => Response.json(body, { status, headers: PRIVATE });
export const watchMissing = () => watchJson({ error: "Not found", code: "NOT_FOUND" }, 404);
export const watchBad = (error: string) => watchJson({ error, code: "BAD_REQUEST" }, 400);

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Whether the account is in the pilot (users.watch_pilot, migration 62). Asked on each request, so taking someone out works at once. */
export async function inPilot(userId: string): Promise<boolean> {
  const [row] = await database()`SELECT watch_pilot FROM users WHERE id = ${userId}`;
  return row?.watch_pilot === true;
}

export type WatchAccess = "off" | "signed-out" | "not-invited" | "ok";
/**
 * May this person use Watch as a customer? The one place that decides, for every Watch route and page:
 * "off" while WATCH_UI is off and "not-invited" for an account outside the pilot are both a 404, so Watch does not
 * show that it exists; "signed-out" asks for a sign-in. Reviewing the weekly checks is apart (watchReviewer,
 * watch-queue.ts): being staff gives no place here, and a place here gives no say over a check.
 */
export async function watchAccess(user: { id: string } | null): Promise<WatchAccess> {
  if (!watchOn()) return "off";
  if (!user) return "signed-out";
  return (await inPilot(user.id)) ? "ok" : "not-invited";
}

/** The account behind a Watch request, or the answer to give instead: 404 while Watch is off or for an account outside the pilot, 401 signed out or for a change sent by another site's page. */
export async function watchUser(request: Request): Promise<SessionUser | Response> {
  if (!watchOn()) return watchMissing();
  const user = await userForRequest(request);
  if (!user || (request.method !== "GET" && fromAnotherSite(request))) return watchJson({ error: "Sign in to watch stores", code: "SIGN_IN_REQUIRED" }, 401);
  if ((await watchAccess(user)) !== "ok") return watchMissing();
  return user;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
type Account = { id: string; plan: Plan; trialEndsAt: string | null };

/** The stores the account watches, the longest watched first, each with its newest reviewed change. */
export async function listWatched(user: Account, now = new Date()): Promise<WatchList> {
  const sql = database();
  const week = weekOf(now);
  const rows = await sql`SELECT p.id AS profile_id, s.host, s.brand, p.page_url, p.market, p.viewport, p.status, p.funded, w.goal, w.started_at,
      watch_allowed(s.id) AS allowed, l.observed_at AS last_at,
      EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.week = ${week}::date AND c.state NOT IN ('queued', 'running')) AS done_this_week,
      EXISTS (SELECT 1 FROM watch_issue_stores x JOIN watch_issues i ON i.id = x.issue_id WHERE i.user_id = w.user_id AND x.profile_id = p.id) AS had_issue
    FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id LEFT JOIN watch_checks l ON l.id = p.last_check_id
    WHERE w.user_id = ${user.id} AND w.active ORDER BY w.started_at, p.id`;
  const ids = rows.filter((r) => r.allowed).map((r) => r.profile_id as string);
  const latest = ids.length
    ? await sql`SELECT DISTINCT ON (c.profile_id) c.profile_id, f.id, f.kind, f.before_text, f.after_text, f.fact, f.interpretation, f.corrected_at, p.page_url,
          c.observed_at AS after_at, b.observed_at AS before_at
        FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id AND c.state = 'approved' JOIN watch_profiles p ON p.id = c.profile_id
        LEFT JOIN watch_checks b ON b.id = c.previous_id
        WHERE f.state = 'approved' AND c.profile_id IN ${sql(ids)}
        ORDER BY c.profile_id, c.week DESC, array_position(ARRAY['headline', 'offer', 'button', 'section-changed', 'section-added', 'section-removed'], f.kind), f.created_at, f.id`
    : [];
  const limit = watchSlots(user);
  const stores = rows.map((r, i): WatchedStore => {
    const host = String(r.host);
    const status = !r.allowed || r.status === "unavailable" ? "unavailable" : r.status === "paused" || !r.funded ? "paused" : "checked-weekly";
    const found = latest.find((f) => f.profile_id === r.profile_id);
    return {
      profileId: r.profile_id as string, host, brand: (r.brand as string | null)?.trim() || host,
      view: { url: r.page_url as string, market: r.market as string, viewport: r.viewport as "desktop" | "mobile" },
      goal: r.goal as WatchGoal, since: iso(r.started_at)!, status, inIssue: i < limit,
      lastChecked: status === "unavailable" ? null : iso(r.last_at), nextWeek: status === "checked-weekly" ? (r.done_this_week ? nextWeek(week) : week) : null,
      firstPending: status === "checked-weekly" && i < limit && !r.had_issue,
      latest: found ? findingOf(found) : null,
    };
  });
  return { used: stores.length, limit, stores };
}

export type WatchOutcome = "watching" | "no-account" | "not-available" | "not-watched" | "full";
/** Watches a store, in place of `replace` when given. The database counts the places and looks at the store again under a lock (set_watch, migrations 60 and 62). */
export async function setWatch(user: Account, profileId: string, goal: WatchGoal, replace: string | null): Promise<WatchOutcome> {
  const [row] = await database()`SELECT set_watch(${user.id}, ${profileId}, ${goal}, ${watchSlots(user)}, ${replace}) AS outcome`;
  return row.outcome as WatchOutcome;
}
export async function stopWatch(userId: string, profileId: string): Promise<boolean> {
  const [row] = await database()`SELECT stop_watch(${userId}, ${profileId}) AS stopped`;
  return Boolean(row.stopped);
}

/** The host in what someone typed: an address, with or without https:// and www. Null when there is none. */
export function typedHost(typed: string): string | null {
  const t = typed.trim();
  if (!t || t.length > 300) return null;
  try {
    const host = hostKey(new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).hostname);
    return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]{2,}$/.test(host) ? host : null;
  } catch { return null; }
}

/**
 * Whether the store at `host` can be watched. A store that may not be asked for or checked is "unavailable": it is on
 * the block list, a Blimp admin approved its removal, or the library does not show it (watch_unavailable(), migration
 * 67). The answer never says which. A removal request that waits or was rejected changes nothing. A store that is only
 * there because someone asked for it and is not published yet is "unknown", like one Blimp never had: the lookup
 * never shows that anyone asked (watch_candidates, migration 66).
 */
export async function coverageOf(host: string): Promise<WatchCoverage> {
  const [{ gone }] = await database()`SELECT watch_unavailable(${host}) AS gone`;
  if (gone) return { host, brand: host, status: "unavailable", profileId: null, view: null, lastChecked: null };
  const [r] = await database()`SELECT s.host, s.brand, p.id, p.status, p.funded, p.page_url, p.market, p.viewport, l.observed_at AS last_at,
      NOT EXISTS (SELECT 1 FROM pages g WHERE g.site_id = s.id)
        AND EXISTS (SELECT 1 FROM watch_candidates c JOIN watch_profiles q ON q.id = c.profile_id WHERE q.site_id = s.id AND c.state <> 'published') AS asked_only
    FROM sites s LEFT JOIN watch_profiles p ON p.site_id = s.id AND p.status IN ('active', 'paused')
        AND NOT EXISTS (SELECT 1 FROM watch_candidates c WHERE c.profile_id = p.id AND c.state <> 'published')
      LEFT JOIN watch_checks l ON l.id = p.last_check_id
    WHERE regexp_replace(lower(s.host), '^www\\.', '') = ${host} AND watch_allowed(s.id)
    ORDER BY (p.status = 'active' AND p.funded) DESC NULLS LAST, p.settings_version DESC NULLS LAST, p.created_at LIMIT 1`;
  if (!r || (!r.id && r.asked_only)) return { host, brand: host, status: "unknown", profileId: null, view: null, lastChecked: null };
  const base = { host: String(r.host), brand: (r.brand as string | null)?.trim() || String(r.host) };
  if (!r.id) return { ...base, status: "library", profileId: null, view: null, lastChecked: null };
  const on = r.status === "active" && r.funded;
  return { ...base, status: on ? "weekly" : "paused", profileId: on ? (r.id as string) : null,
    view: { url: r.page_url as string, market: r.market as string, viewport: r.viewport as "desktop" | "mobile" }, lastChecked: iso(r.last_at) };
}
