// Asking Competitor Watch for a store it does not check yet (migration 66).
//
// An account's request is private to it and says one thing while it is open: "requested". Behind it stands one shared
// candidate for the storefront, which a background run (workRequests; `npm run watch-requests`, platform) takes through
// the same door as staff's admissions (admitOne, watch-admit.ts): the block list, approved removals and the capacity,
// under one lock. Admitted, its first check is queued and goes to staff's review like any other. Once two comparable
// checks are approved and the store is still paid for and allowed, the run publishes it, and only then is anyone told.
//
// Nothing here visits a store. A request is text; the weekly job visits what was admitted, and nothing else.
//
// A store that may not be checked (on the block list, removed by an admin, or hidden by the library) is "unavailable":
// the save writes nothing for it, and every account is told so whatever it asked before, without a reason
// (watch_unavailable(), migration 67). Each request keeps its type, "index" or "monitor", which the server decides.
import type postgres from "postgres";
import type { WatchGoal, WatchRequest, WatchRequestKind, WatchRequestQueue, WatchRequestQueueItem } from "../contracts/api.ts";
import { DEFAULT_GOAL, weekOf } from "../lib/watch.ts";
import { admissionTurn, admitOne, excludedForGood, placesTaken, storefrontOf, whyExcluded, type Storefront } from "./watch-admit.ts";

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

/** The market a request is for: the pilot's. A request has no way to name another yet. */
export const WATCH_REQUEST_MARKET = "IE";
/** The most requests an account may have open at once. */
export const WATCH_OPEN_REQUESTS = 20;

export type Saved = { outcome: "requested" | "published" | "unavailable" | "too-many" | "invalid" | "no-account"; storefront: Storefront | null };
/**
 * Saves the account's request for what it typed. The address is read as text (storefrontOf): the home page of the
 * host, in the pilot's market, on a desktop. Asked again it finds the open request and adds nothing; after a decline
 * it is a new request. "unavailable": the store may not be asked for, and nothing was written. request_watch() looks
 * again itself, whatever the lookup said a moment before.
 */
export async function saveRequest(sql: Sql, userId: string, typed: string, goal: WatchGoal = DEFAULT_GOAL): Promise<Saved> {
  const read = storefrontOf({ store: typed }, WATCH_REQUEST_MARKET);
  if ("why" in read) return { outcome: "invalid", storefront: null };
  const s = read.storefront;
  const [row] = await sql`SELECT request_watch(${userId}, ${typed.trim().slice(0, 300)}, ${s.host}, ${s.path}, ${s.market}, ${s.viewport}, ${s.settingsVersion}, ${goal}, ${WATCH_OPEN_REQUESTS}) AS outcome`;
  return { outcome: row.outcome as Saved["outcome"], storefront: s };
}

/**
 * How the account's request for a storefront stands: its newest one, with its type. Another account's request changes
 * nothing here. A store that may not be checked is "unavailable" to everyone, whatever was asked before.
 */
export async function requestOf(sql: Sql, userId: string, s: Storefront): Promise<WatchRequest> {
  const none: WatchRequest = { host: s.host, status: "none", kind: null, declineReason: null, profileId: null };
  const [{ gone }] = await sql`SELECT watch_unavailable(${s.host}) AS gone`;
  if (gone) return { ...none, status: "unavailable" };
  const [c] = await sql`SELECT c.id, c.state, c.profile_id, (c.profile_id IS NOT NULL AND watch_offered(c.profile_id)) AS offered
    FROM watch_candidates c WHERE c.host = ${s.host} AND c.path = ${s.path} AND c.market = ${s.market} AND c.viewport = ${s.viewport} AND c.settings_version = ${s.settingsVersion}`;
  if (!c) return none;
  const [r] = await sql`SELECT state, kind, decline_reason FROM watch_requests WHERE user_id = ${userId} AND candidate_id = ${c.id} ORDER BY created_at DESC, id DESC LIMIT 1`;
  const kind = (r?.kind as WatchRequestKind | undefined) ?? null;
  // A store that can be watched is no secret: an account that never asked, or was declined before, is told so too.
  if (c.state === "published") return { ...none, status: "published", kind, profileId: c.offered ? (c.profile_id as string) : null };
  // A request whose state is "unavailable" ended while the store could not be checked. The store can be asked for again.
  if (!r || r.state === "unavailable") return none;
  if (r.state === "declined") return { ...none, status: "declined", kind, declineReason: r.decline_reason as string };
  return { ...none, status: "requested", kind };
}

export type OpenRequest = { host: string; ready: boolean };
/**
 * The stores the account has asked for and still waits for, the first asked first. One that may no longer be checked is
 * left out, as it is "unavailable" to everyone (requestOf). `ready`: staff added the store by hand, so it can be
 * watched already (watch_offered) although the background run has not closed the request yet.
 */
export async function openRequests(sql: Sql, userId: string): Promise<OpenRequest[]> {
  const rows = await sql`SELECT c.host, EXISTS (SELECT 1 FROM sites s JOIN watch_profiles p ON p.site_id = s.id
      WHERE regexp_replace(lower(s.host), '^www\\.', '') = c.host AND watch_offered(p.id)) AS ready
    FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id
    WHERE r.user_id = ${userId} AND r.state = 'requested' AND NOT watch_unavailable(c.host) ORDER BY r.created_at, r.id`;
  return rows.map((r) => ({ host: r.host as string, ready: Boolean(r.ready) }));
}

export type Worked = {
  week: string;
  /** Storefronts that waited and were looked at in this run. */
  looked: number;
  /** Of those, admitted now: each has a profile and its first check queued. */
  admitted: number;
  /** Of those, still waiting, with the reason kept for staff. */
  held: number;
  /** Storefronts published in this run, and the requests that were told. */
  published: number;
  told: number;
  /** Admitted storefronts that could not be published as they stand. Their requests stay as they are. */
  stuck: number;
  /** Requests ended in this run because their store may no longer be checked: blocked, or removed by an admin. */
  ended: number;
};

/**
 * Ends every open request of a candidate whose store may no longer be checked, without a word to anyone: the accounts
 * read "unavailable" for as long as the store is so, and no reason is kept with their requests. The candidate goes
 * back to waiting, with the reason for staff. A profile that came from the request and that nobody watches is no
 * longer paid for, so its place is free. The caller holds the candidate's row.
 */
async function endRequests(tx: Tx, candidateId: string, profileId: string | null, why: string): Promise<number> {
  const ended = await tx`UPDATE watch_requests SET state = 'unavailable', decided_at = now(), updated_at = now() WHERE candidate_id = ${candidateId} AND state = 'requested' RETURNING id`;
  await tx`UPDATE watch_candidates SET state = 'waiting', hold = ${`unavailable: ${why}`}, looked_at = now(), updated_at = now() WHERE id = ${candidateId}`;
  if (!profileId) return ended.length;
  const paused = await tx`UPDATE watch_profiles p SET status = 'paused', funded = false, updated_at = now()
    WHERE p.id = ${profileId} AND p.status IN ('new', 'active') AND NOT EXISTS (SELECT 1 FROM watch_selections w WHERE w.profile_id = p.id AND w.active) RETURNING p.id`;
  if (paused.length) {
    await tx`INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, reason, source)
      SELECT p.id, c.host, p.page_url, p.market, p.viewport, p.settings_version, 'pause', 'paused', ${`The store may no longer be checked: ${why}`}, 'request'
      FROM watch_profiles p JOIN watch_candidates c ON c.id = ${candidateId} WHERE p.id = ${profileId}`;
  }
  return ended.length;
}

/** Publishes a candidate if its store can be watched. The caller holds the candidate's row. */
async function publish(tx: Tx, candidateId: string, profileId: string | null): Promise<{ told: number } | { hold: string | null }> {
  if (!profileId) return { hold: "its profile is gone" };
  // The store's row, as set_watch() holds it, and then the look: a pause or an approved removal is seen or waits.
  await tx`SELECT 1 FROM watch_profiles WHERE id = ${profileId} FOR SHARE`;
  const [p] = await tx`SELECT status, funded, watch_allowed(site_id) AS allowed FROM watch_profiles WHERE id = ${profileId}`;
  if (!p) return { hold: "its profile is gone" };
  if (!p.allowed) return { hold: "cannot be published: the store may not be shown" };
  if (p.status === "paused" || p.status === "unavailable" || !p.funded) return { hold: "cannot be published: its weekly check is paused" };
  // 'new': its two comparable approved checks are still to come. Nothing is wrong.
  if (p.status !== "active") return { hold: null };
  await tx`UPDATE watch_candidates SET state = 'published', hold = NULL, published_at = now(), updated_at = now() WHERE id = ${candidateId}`;
  const told = await tx`UPDATE watch_requests SET state = 'published', decided_at = now(), updated_at = now() WHERE candidate_id = ${candidateId} AND state = 'requested' RETURNING id`;
  return { told: told.length };
}

/**
 * One pass over what was asked for. Storefronts that wait, the longest first, go through admission: admitted, the
 * candidate gets its profile and its first check is queued for this week; otherwise it keeps waiting and `hold` says
 * why, for staff. Admitted storefronts whose store can now be watched are published and their requests told.
 * Safe to run again, and twice at once: a storefront is admitted once and takes one place, however many accounts
 * asked for it and however many runs look at it. A declined candidate is left alone until staff reopen it.
 * A storefront whose store was blocked or removed since it was asked for has its requests ended (endRequests). One
 * the library hides keeps waiting: it may be shown again.
 */
export async function workRequests(sql: Sql, o: { cap: number; listed?: (host: string) => boolean; now?: Date }): Promise<Worked> {
  if (!Number.isInteger(o.cap) || o.cap < 0) throw new Error("The capacity is a whole number from 0");
  const week = weekOf(o.now ?? new Date());
  const out: Worked = { week, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 };
  const waiting = await sql`SELECT c.id FROM watch_candidates c JOIN watch_requests r ON r.candidate_id = c.id AND r.state = 'requested'
    WHERE c.state = 'waiting' GROUP BY c.id ORDER BY min(r.created_at), c.id`;
  for (const { id } of waiting) {
    await sql.begin(async (tx) => {
      await admissionTurn(tx);
      const [c] = await tx`SELECT id, host, path, market, viewport, settings_version FROM watch_candidates WHERE id = ${id} AND state = 'waiting' FOR UPDATE`;
      // Another run took it meanwhile, or staff declined it.
      if (!c || !(await tx`SELECT 1 FROM watch_requests WHERE candidate_id = ${id} AND state = 'requested' LIMIT 1`).length) return;
      out.looked += 1;
      const s: Storefront = { host: c.host as string, path: c.path as string, market: c.market as string, viewport: c.viewport as Storefront["viewport"], settingsVersion: c.settings_version as number };
      const row = await admitOne(tx, s.host, s, await placesTaken(tx), { cap: o.cap, apply: true, by: null, source: "request", listed: o.listed, refusals: false });
      // Blocked or removed since it was asked for: the save refuses such a store, so this one changed afterwards.
      if (row.outcome === "excluded" && excludedForGood(row.why)) { out.ended += await endRequests(tx, id as string, null, row.why!); return; }
      if (row.outcome !== "admitted" && row.outcome !== "already") {
        out.held += 1;
        const hold = row.outcome === "full" ? `no place: ${row.why}` : row.outcome === "paused" ? "its weekly check is paused: resume it to go on" : `excluded: ${row.why}`;
        await tx`UPDATE watch_candidates SET hold = ${hold}, looked_at = now(), updated_at = now() WHERE id = ${id}`;
        return;
      }
      out.admitted += 1;
      await tx`UPDATE watch_candidates SET state = 'admitted', profile_id = ${row.profileId}, hold = NULL, looked_at = now(), updated_at = now() WHERE id = ${id}`;
      // Its first check, for this week: the weekly job makes it, and a person reviews it, like any other.
      await tx`INSERT INTO watch_checks (profile_id, week) SELECT p.id, ${week}::date FROM watch_profiles p
        WHERE p.id = ${row.profileId} AND p.funded AND p.status IN ('new', 'active') AND watch_allowed(p.site_id) ON CONFLICT (profile_id, week) DO NOTHING`;
      // A store staff admitted before anyone asked may be watchable already: it is published here, with no moment between.
      const said = await publish(tx, id as string, row.profileId);
      if ("told" in said) { out.published += 1; out.told += said.told; }
    });
  }
  const admitted = await sql`SELECT id FROM watch_candidates WHERE state = 'admitted' ORDER BY created_at, id`;
  for (const { id } of admitted) {
    await sql.begin(async (tx) => {
      const [c] = await tx`SELECT c.id, c.host, c.profile_id, p.site_id FROM watch_candidates c LEFT JOIN watch_profiles p ON p.id = c.profile_id
        WHERE c.id = ${id} AND c.state = 'admitted' FOR UPDATE OF c`;
      if (!c) return;
      const why = await whyExcluded(tx, c.host as string, (c.site_id as string | null) ?? null, o.listed);
      if (excludedForGood(why)) { out.ended += await endRequests(tx, id as string, c.profile_id as string | null, why!); return; }
      const said = await publish(tx, id as string, c.profile_id as string | null);
      if ("told" in said) { out.published += 1; out.told += said.told; return; }
      if (said.hold) out.stuck += 1;
      await tx`UPDATE watch_candidates SET hold = ${said.hold}, looked_at = now(), updated_at = now() WHERE id = ${id} AND hold IS DISTINCT FROM ${said.hold}`;
    });
  }
  return out;
}

export type Declined = "declined" | "not-staff" | "not-found" | "published" | "no-reason";
/**
 * Staff's final decline of a storefront: every open request for it is declined with `customerReason`, the words
 * written for the customer. `note` is staff's own and is never given to an account.
 */
export async function declineCandidate(sql: Sql, candidateId: string, staffId: string, customerReason: string, note: string | null = null): Promise<Declined> {
  const [row] = await sql`SELECT decline_watch_candidate(${candidateId}, ${staffId}, ${customerReason}, ${note}) AS outcome`;
  return row.outcome as Declined;
}
export type Retried = "waiting" | "not-staff" | "not-found" | "not-declined";
/** Staff reopen a declined storefront: the next run looks at it again. Requests already declined stay declined. */
export async function retryCandidate(sql: Sql, candidateId: string, staffId: string): Promise<Retried> {
  const [row] = await sql`SELECT retry_watch_candidate(${candidateId}, ${staffId}) AS outcome`;
  return row.outcome as Retried;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

/**
 * What staff see: one row a storefront that is waited for, with how many accounts wait (never who), what holds it and
 * how its checks stand; then the newest thirty that nobody waits for any more: published, declined, or ended because
 * the store may no longer be checked (`hold` says so).
 */
export async function requestQueue(sql: Sql): Promise<WatchRequestQueue> {
  const rows = await sql`SELECT c.id, c.host, c.path, c.market, c.viewport, c.state, c.hold, c.created_at, c.customer_reason, c.staff_note, c.decided_at, p.page_url,
      (SELECT count(*)::int FROM watch_requests r WHERE r.candidate_id = c.id AND r.state = 'requested') AS waiting,
      (SELECT min(r.created_at) FROM watch_requests r WHERE r.candidate_id = c.id) AS first_asked,
      (SELECT count(*)::int FROM watch_checks k WHERE k.profile_id = c.profile_id AND k.state = 'approved') AS approved,
      l.week::text AS last_week, l.state AS last_state, l.problem AS last_problem
    FROM watch_candidates c LEFT JOIN watch_profiles p ON p.id = c.profile_id
    LEFT JOIN LATERAL (SELECT k.week, k.state, k.problem FROM watch_checks k WHERE k.profile_id = c.profile_id ORDER BY k.week DESC LIMIT 1) l ON true
    ORDER BY c.created_at, c.id`;
  const item = (c: postgres.Row): WatchRequestQueueItem => ({
    id: c.id as string, host: c.host as string,
    view: { url: (c.page_url as string | null) ?? `https://${c.host}${c.path}`, market: c.market as string, viewport: c.viewport as "desktop" | "mobile" },
    state: c.state as WatchRequestQueueItem["state"], waiting: c.waiting as number, firstAsked: iso(c.first_asked ?? c.created_at)!, hold: c.hold as string | null,
    approved: c.approved as number, lastCheck: c.last_week ? { week: c.last_week as string, state: c.last_state as string, problem: c.last_problem as string | null } : null,
    declined: c.decided_at ? { reason: c.customer_reason as string, note: c.staff_note as string | null, at: iso(c.decided_at)! } : null,
  });
  // A storefront nobody waits for any more that was never admitted, or went back to waiting, is done with.
  const open = rows.filter((c) => c.waiting > 0 || c.state === "admitted");
  const done = rows.filter((c) => !open.includes(c)).reverse().slice(0, 30);
  return { items: [...open, ...done].map(item) };
}
