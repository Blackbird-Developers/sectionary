// Admitting stores to Competitor Watch's weekly check (migration 65): the one door a watch_profiles row comes through.
// Staff run it as `npm run watch-admit` (platform/src/watch-admit.ts). It never visits a store: it reads an address as
// text, and what it decides is whether the weekly job may visit later.
//
// A profile is one storefront's page seen one way: host, page, market, viewport and settings version. The same five
// asked for again find the profile that is there. Another market, viewport or page is another profile with a baseline
// of its own, so two regional versions of a store are never compared with each other.
//
// Capacity is the most stores checked a week: profiles that are paid for and not paused. It is counted under one lock
// with the exclusions, so two admissions at once cannot both take the last place.
import type postgres from "postgres";
import { nextWeek, WATCH_SOURCE } from "../lib/watch.ts";

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

/** The capture settings a new profile is made for. Raised when the settings change what a page looks like: old profiles keep theirs. */
export const WATCH_SETTINGS_VERSION = 1;

export type Storefront = {
  host: string; path: string; market: string; viewport: "desktop" | "mobile"; settingsVersion: number;
  /**
   * Only for a test page served by this computer (storefrontOf with `local`): where it is served, such as
   * "http://127.0.0.1:4192". A store's page is always https on its host, and has none.
   */
  origin?: string;
};
export type AdmitInput = { store: string; page?: string; market?: string; viewport?: string; settingsVersion?: number };

// The last label starts with a letter, so an address written in numbers is not a store.
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
// Names that only mean something inside a network.
const INSIDE = /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|onion|invalid|arpa)$/;
// This computer itself. Nothing else that is not a public store's address is ever let in.
const LOOPBACK = /^(?:127\.0\.0\.1|localhost)$/;
const onThisComputer = (url: URL) => LOOPBACK.test(url.hostname.toLowerCase());

function addressOf(typed: string, local = false): URL | null {
  const t = typed.trim();
  if (!t || t.length > 300 || /\s/.test(t)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    // A port is part of a test page's address and of no store's.
    return !url.port || (local && onThisComputer(url)) ? url : null;
  } catch { return null; }
}
const keyOf = (url: URL) => url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");

/**
 * What was typed as a storefront, or why it is not one. Text only: nothing is visited. `store` gives the host (www and
 * the scheme do not matter); the page is the home page unless `page` names another on the same host; a query and a
 * fragment are dropped, and so is a trailing slash.
 *
 * `local` also lets in a test page served by this computer (http://127.0.0.1:4192/, http://localhost:3000/), kept
 * with its scheme and port in `origin`. It is for a test on a database on this computer: the command that sets it
 * checks that (platform/src/watch-admit.ts, WATCH_ADMIT_LOCAL). Every other address that is not a public store's is
 * refused with or without it.
 */
export function storefrontOf(input: AdmitInput, market = input.market, local = false): { storefront: Storefront } | { why: string } {
  const url = addressOf(input.store ?? "", local);
  if (!url) return { why: "not a store's address" };
  const here = local && onThisComputer(url);
  // Written without a scheme an address is read as https, which a test page seldom is: it has to say which.
  if (here && !/^https?:\/\//i.test((input.store ?? "").trim())) return { why: "write a test page's address in full, starting with http:// or https://" };
  // A test page is named with its port: two pages served side by side are two stores.
  const host = here ? url.host.toLowerCase() : keyOf(url);
  if (!here && (host.length > 253 || !HOST.test(host) || INSIDE.test(host))) return { why: "not a public store's address" };
  let path = "/";
  if (input.page !== undefined) {
    const page = addressOf(input.page, local);
    if (!page || (here ? page.host.toLowerCase() : keyOf(page)) !== host) return { why: "the page is not on the store's host" };
    path = page.pathname.replace(/\/+$/, "") || "/";
  }
  const m = (market ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(m)) return { why: "the market is two letters, such as IE" };
  const viewport = input.viewport ?? "desktop";
  if (viewport !== "desktop" && viewport !== "mobile") return { why: "the viewport is desktop or mobile" };
  const settingsVersion = input.settingsVersion ?? WATCH_SETTINGS_VERSION;
  if (!Number.isInteger(settingsVersion) || settingsVersion < 1) return { why: "the settings version is a whole number from 1" };
  return { storefront: { host, path, market: m, viewport, settingsVersion, ...(here ? { origin: `${url.protocol}//${host}` } : {}) } };
}

export type AdmitOutcome = "admitted" | "already" | "paused" | "full" | "excluded" | "invalid";
export type Admitted = {
  /** What was asked, as typed. */
  store: string;
  outcome: AdmitOutcome;
  /** Why not, for staff. Never shown to a customer. */
  why: string | null;
  pageUrl: string | null;
  market: string | null;
  viewport: string | null;
  profileId: string | null;
};
export type AdmitRun = { applied: boolean; cap: number; before: number; after: number; rows: Admitted[] };
export type AdmitOptions = {
  /** The most stores checked a week. Zero admits none. */
  cap: number;
  /** False: decide everything and write nothing. */
  apply: boolean;
  /** The staff account deciding, or null when a customer's request led here. */
  by?: string | null;
  source?: "staff" | "request";
  /** Whether a host is on the block list (config/blocklist.txt). */
  listed?: (host: string) => boolean;
  /** False: a refusal is not written to watch_admissions. For a caller that asks again on every run and keeps the reason itself. */
  refusals?: boolean;
  /** True: a test page served by this computer may be admitted too (storefrontOf). Only for a database on this computer. */
  local?: boolean;
};

/** Everyone who admits, pauses or resumes takes this first, so capacity is counted by one of them at a time. */
export const admissionTurn = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtext('watch-admit'))`;
/** How many places are taken: profiles paid for and not paused. Call it holding admissionTurn. */
export async function placesTaken(tx: Tx): Promise<number> {
  const [{ n }] = await tx`SELECT count(*)::int AS n FROM watch_profiles WHERE funded AND status IN ('new', 'active')`;
  return n as number;
}

const BLOCKED = "on the block list", REMOVED = "its removal was approved", HIDDEN = "not shown in the library";
/**
 * Whether a refusal stands until a person undoes it: staff put the store on the block list, or an admin approved its
 * removal. A store the library hides may be shown again, so that one is not for good.
 */
export const excludedForGood = (why: string | null) => why === BLOCKED || why === REMOVED;

/**
 * Why the store may not be checked, or null: the block list, an approved removal, and a store the library hides. The
 * same three as watch_unavailable() (migration 67), which the lookup and the save ask; here with the reason, for
 * staff. The block list is the files' as the command read them (`listed`) and the database's copy of them.
 */
export async function whyExcluded(tx: Tx, host: string, siteId: string | null, listed?: (host: string) => boolean): Promise<string | null> {
  if (listed?.(host)) return BLOCKED;
  const [r] = await tx`SELECT EXISTS (SELECT 1 FROM watch_blocked_hosts b WHERE ${host} = b.host OR right(${host}, length(b.host) + 1) = '.' || b.host) AS blocked,
    removal_approved(${host}) AS removed, ${siteId}::uuid IS NOT NULL AND NOT watch_allowed(${siteId}::uuid) AS hidden`;
  return r.blocked ? BLOCKED : r.removed ? REMOVED : r.hidden ? HIDDEN : null;
}

const LISTABLE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
/**
 * Copies the block list into the database (watch_blocked_hosts, migration 67), where the web app reads it: the files
 * themselves are not in its image. `hosts` is the whole list as the files have it now, so a host taken off the files
 * is taken off here. Staff's commands call it each time they write. Lines that are not a host are left out.
 */
export async function syncBlockedHosts(sql: Sql, hosts: readonly string[]): Promise<{ listed: number; added: number; removed: number }> {
  const list = [...new Set(hosts.map((h) => h.trim().toLowerCase().replace(/^www\./, "")).filter((h) => h.length <= 253 && LISTABLE.test(h)))];
  // A Postgres array as text. Every host is letters, digits, dots and hyphens (LISTABLE), so none needs quoting.
  const all = `{${list.join(",")}}`;
  return await sql.begin(async (tx) => {
    const removed = await tx`DELETE FROM watch_blocked_hosts WHERE host <> ALL(${all}::text[]) RETURNING host`;
    const added = await tx`INSERT INTO watch_blocked_hosts (host) SELECT unnest(${all}::text[]) ON CONFLICT (host) DO NOTHING RETURNING host`;
    return { listed: list.length, added: added.length, removed: removed.length };
  }) as { listed: number; added: number; removed: number };
}

/**
 * Decides on one storefront inside a transaction that holds admissionTurn, and writes it. `taken` is how many places
 * are taken before it; the answer says whether it took one.
 */
export async function admitOne(tx: Tx, typed: string, s: Storefront, taken: number, o: AdmitOptions): Promise<Admitted> {
  // The store as the library knows it, with or without www; one that already has a profile first.
  const [site] = await tx`SELECT s.id, s.host FROM sites s WHERE regexp_replace(lower(s.host), '^www\\.', '') = ${s.host}
    ORDER BY EXISTS (SELECT 1 FROM watch_profiles p WHERE p.site_id = s.id) DESC, lower(s.host) = ${s.host} DESC, s.created_at LIMIT 1`;
  const pageUrl = s.origin ? `${s.origin}${s.path}` : `https://${site ? String(site.host).toLowerCase() : s.host}${s.path}`;
  const said = (outcome: AdmitOutcome, why: string | null, profileId: string | null): Admitted =>
    ({ store: typed, outcome, why, pageUrl, market: s.market, viewport: s.viewport, profileId });
  const note = async (outcome: "admitted" | "full" | "excluded", why: string | null, profileId: string | null) => {
    if (outcome !== "admitted" && o.refusals === false) return;
    await tx`INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, reason, cap, taken, source, by_user)
      VALUES (${profileId}, ${s.host}, ${pageUrl}, ${s.market}, ${s.viewport}, ${s.settingsVersion}, 'admit', ${outcome}, ${why}, ${o.cap}, ${taken}, ${o.source ?? "staff"}, ${o.by ?? null})`;
  };

  const [profile] = site
    ? await tx`SELECT id, status, funded FROM watch_profiles WHERE site_id = ${site.id} AND page_url = ${pageUrl} AND market = ${s.market}
        AND viewport = ${s.viewport} AND settings_version = ${s.settingsVersion} FOR UPDATE`
    : [];
  const no = await whyExcluded(tx, s.host, (site?.id as string | undefined) ?? null, o.listed);
  if (no) { await note("excluded", no, (profile?.id as string | undefined) ?? null); return said("excluded", no, (profile?.id as string | undefined) ?? null); }
  if (profile?.status === "unavailable") { await note("excluded", "marked as a store that cannot be checked", profile.id as string); return said("excluded", "marked as a store that cannot be checked", profile.id as string); }
  if (profile?.status === "paused") return said("paused", "paused: resume it instead", profile.id as string);
  if (profile?.funded) return said("already", null, profile.id as string);
  if (taken >= o.cap) { await note("full", `every place is taken, ${taken} of ${o.cap}`, (profile?.id as string | undefined) ?? null); return said("full", `every place is taken, ${taken} of ${o.cap}`, (profile?.id as string | undefined) ?? null); }

  const siteId = site?.id ?? (await tx`INSERT INTO sites (host, origin, sources) VALUES (${s.host}, ${s.origin ?? `https://${s.host}`}, ARRAY[${WATCH_SOURCE}]::text[])
    ON CONFLICT (host) DO UPDATE SET updated_at = sites.updated_at RETURNING id`)[0].id;
  // A profile that was there and not paid for keeps what it has seen; a new one starts as 'new', with no baseline.
  const [made] = await tx`INSERT INTO watch_profiles (site_id, page_url, market, viewport, settings_version, funded)
    VALUES (${siteId}, ${pageUrl}, ${s.market}, ${s.viewport}, ${s.settingsVersion}, true)
    ON CONFLICT (site_id, page_url, market, viewport, settings_version) DO UPDATE SET funded = true, updated_at = now() RETURNING id`;
  await note("admitted", null, made.id as string);
  return said("admitted", null, made.id as string);
}

class DryRun extends Error {}

/**
 * Admits a list of stores, or says what admitting it would do (`apply: false`: the same decisions in the same
 * transaction, then undone, so the preview cannot differ from the real run). Safe to run again with the same list:
 * a store that is in already stays as it is, and no second profile is made.
 */
export async function admitStores(sql: Sql, inputs: AdmitInput[], o: AdmitOptions): Promise<AdmitRun> {
  if (!Number.isInteger(o.cap) || o.cap < 0) throw new Error("The capacity is a whole number from 0");
  let run: AdmitRun | undefined;
  try {
    await sql.begin(async (tx) => {
      await admissionTurn(tx);
      const before = await placesTaken(tx);
      let taken = before;
      const rows: Admitted[] = [];
      for (const input of inputs) {
        const read = storefrontOf(input, input.market, o.local);
        if ("why" in read) { rows.push({ store: String(input.store ?? ""), outcome: "invalid", why: read.why, pageUrl: null, market: null, viewport: null, profileId: null }); continue; }
        const row = await admitOne(tx, input.store, read.storefront, taken, o);
        if (row.outcome === "admitted") taken += 1;
        rows.push(row);
      }
      run = { applied: o.apply, cap: o.cap, before, after: taken, rows };
      if (!o.apply) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return run!;
}

export type Paused = "paused" | "already-paused" | "not-found";
/**
 * Stops a store's weekly check: no new check is queued, one that waits is not made, and nobody can newly choose the
 * store. Accounts that watch it keep it, shown as paused. Its place is free for another store. What it has seen stays.
 */
export async function pauseProfile(sql: Sql, profileId: string, o: { by: string | null; reason: string }): Promise<Paused> {
  const reason = reasonOf(o.reason);
  return await sql.begin(async (tx) => {
    await admissionTurn(tx);
    const [p] = await tx`SELECT p.id, p.status, p.funded, p.page_url, p.market, p.viewport, p.settings_version, regexp_replace(lower(s.host), '^www\\.', '') AS host
      FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE p.id = ${profileId} FOR UPDATE OF p`;
    if (!p) return "not-found";
    if (p.status === "paused" && !p.funded) return "already-paused";
    const taken = await placesTaken(tx);
    await tx`UPDATE watch_profiles SET status = 'paused', funded = false, updated_at = now() WHERE id = ${profileId}`;
    await tx`INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, reason, taken, by_user)
      VALUES (${profileId}, ${p.host}, ${p.page_url}, ${p.market}, ${p.viewport}, ${p.settings_version}, 'pause', 'paused', ${reason}, ${taken}, ${o.by})`;
    return "paused";
  }) as Paused;
}

export type Resumed = { outcome: "resumed" | "not-paused" | "full" | "excluded" | "not-found"; why: string | null; status: "new" | "active" | null };
/**
 * Starts a paused store's weekly check again, if it may still be checked and a place is free: both are looked at
 * again, under the lock. It comes back as it was: watchable when it had two comparable approved checks, otherwise
 * still waiting for them.
 */
export async function resumeProfile(sql: Sql, profileId: string, o: { cap: number; by: string | null; reason: string; listed?: (host: string) => boolean }): Promise<Resumed> {
  const reason = reasonOf(o.reason);
  return await sql.begin(async (tx) => {
    await admissionTurn(tx);
    const [p] = await tx`SELECT p.id, p.site_id, p.status, p.funded, p.page_url, p.market, p.viewport, p.settings_version, regexp_replace(lower(s.host), '^www\\.', '') AS host,
        EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.state = 'approved' AND c.outcome IN ('changed', 'unchanged')) AS compared
      FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE p.id = ${profileId} FOR UPDATE OF p`;
    if (!p) return { outcome: "not-found", why: null, status: null };
    if (p.status === "unavailable" || (p.funded && p.status !== "paused")) return { outcome: "not-paused", why: null, status: null };
    const taken = await placesTaken(tx);
    const note = (outcome: "resumed" | "full" | "excluded", why: string) =>
      tx`INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, reason, cap, taken, by_user)
        VALUES (${profileId}, ${p.host}, ${p.page_url}, ${p.market}, ${p.viewport}, ${p.settings_version}, 'resume', ${outcome}, ${why}, ${o.cap}, ${taken}, ${o.by})`;
    const no = await whyExcluded(tx, p.host as string, p.site_id as string, o.listed);
    if (no) { await note("excluded", no); return { outcome: "excluded", why: no, status: null }; }
    if (taken >= o.cap) { const why = `every place is taken, ${taken} of ${o.cap}`; await note("full", why); return { outcome: "full", why, status: null }; }
    const status = p.status === "paused" ? (p.compared ? "active" : "new") : (p.status as "new" | "active");
    await tx`UPDATE watch_profiles SET status = ${status}, funded = true, updated_at = now() WHERE id = ${profileId}`;
    await note("resumed", reason);
    return { outcome: "resumed", why: null, status };
  }) as Resumed;
}

const reasonOf = (reason: string) => {
  const r = (reason ?? "").trim();
  if (r.length < 3 || r.length > 1000) throw new Error("Say why, in 3 to 1,000 characters");
  return r;
};

export type ProfileStatus = {
  profileId: string; host: string; pageUrl: string; market: string; viewport: string; settingsVersion: number;
  /** new: waiting for two comparable approved checks. active: can be watched. paused: not checked. removed: may not be checked or shown. */
  availability: "new" | "active" | "paused" | "unavailable" | "removed";
  lastAttempt: string | null;
  /** The last approved check: what the next one is compared with. */
  lastApproved: { week: string; outcome: string; at: string } | null;
  /** The week (its Monday) of the next check, or null when none is due: paused, not paid for, or removed. */
  nextDue: string | null;
};
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);

/** Every profile as it stands in `week`: whether it is checked, when it was last tried, what was last approved, and when it is next due. */
export async function admissionStatus(sql: Sql, week: string): Promise<ProfileStatus[]> {
  const rows = await sql`SELECT p.id, s.host, p.page_url, p.market, p.viewport, p.settings_version, p.status, p.funded, p.last_attempt_at, watch_allowed(s.id) AS allowed,
      l.week::text AS last_week, l.outcome AS last_outcome, l.observed_at AS last_at,
      EXISTS (SELECT 1 FROM watch_checks c WHERE c.profile_id = p.id AND c.week = ${week}::date) AS has_check
    FROM watch_profiles p JOIN sites s ON s.id = p.site_id LEFT JOIN watch_checks l ON l.id = p.last_check_id
    ORDER BY s.host, p.page_url, p.market, p.viewport, p.settings_version`;
  return rows.map((r): ProfileStatus => {
    const availability = !r.allowed ? "removed" : r.status === "unavailable" ? "unavailable" : r.status === "paused" || !r.funded ? "paused" : (r.status as "new" | "active");
    const due = availability === "new" || availability === "active";
    return {
      profileId: r.id as string, host: String(r.host), pageUrl: r.page_url as string, market: r.market as string, viewport: r.viewport as string, settingsVersion: r.settings_version as number,
      availability, lastAttempt: iso(r.last_attempt_at),
      lastApproved: r.last_week ? { week: r.last_week as string, outcome: r.last_outcome as string, at: iso(r.last_at)! } : null,
      nextDue: due ? (r.has_check ? nextWeek(week) : week) : null,
    };
  });
}

/** The staff account with this address, or null: only staff admit, pause and resume. */
export async function staffId(sql: Sql, email: string): Promise<string | null> {
  const [row] = await sql`SELECT id FROM users WHERE lower(email) = lower(${email.trim()}) AND is_staff`;
  return (row?.id as string | undefined) ?? null;
}
