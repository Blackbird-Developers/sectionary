import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { randomBytes } from "node:crypto";
import { contentChanged } from "@/server/content-version";
import { database } from "@/server/db";
import { emailMatchesHost, isEmail, REMOVAL_HOURS, robotsHasLine, storeHost, UNVERIFIED_DAYS, WARN_HOURS, type RemovalScope } from "@/lib/removal";

// The staff queue for store removal requests (/review/removals, docs/STORE-REMOVAL.md, RM-07): what is open and how
// old, and the decisions on it. Every function here is called behind a staff check (review/removals/actions.ts).

export type QueueRequest = {
  id: string; host: string; email: string; reason: string; status: string; source: string; scope: RemovalScope;
  createdAt: string; ageHours: number; emailConfirmed: boolean; emailMatches: boolean; verifiedVia: string | null;
  verifiedAt: string | null; staffNote: string | null; verifyToken: string | null; resolvedAt: string | null;
  /** What the store holds now: stores, pages, blocks. Zero once removed. */
  held: { sites: number; blocks: number };
};
export type QueueRemoval = {
  id: string; host: string; startedAt: string; finishedAt: string | null; outcome: string; byKind: string;
  objectsFound: number; objectsDeleted: number; objectsKept: number; objectErrors: number; rows: Record<string, number>; cdn: string | null; note: string | null;
};
export type QueueBlock = { host: string; source: string; note: string | null; createdAt: string };
export type Queue = {
  open: QueueRequest[]; closed: QueueRequest[]; removals: QueueRemoval[]; blocks: QueueBlock[];
  clock: { open: number; oldestHours: number | null; late: boolean; promiseHours: number; warnHours: number; closeDays: number };
};

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

export async function removalQueue(now = new Date()): Promise<Queue> {
  const sql = database();
  const toRequest = (r: Record<string, unknown>): QueueRequest => ({
    id: r.id as string, host: r.host as string, email: r.email as string, reason: (r.reason as string) ?? "", status: r.status as string,
    source: r.source as string, scope: r.scope === "ab" ? "ab" : "store", createdAt: iso(r.created_at)!,
    ageHours: Math.floor((now.getTime() - new Date(r.created_at as string).getTime()) / 3_600_000),
    emailConfirmed: r.email_confirmed_at != null, emailMatches: emailMatchesHost(r.email as string, r.host as string),
    verifiedVia: (r.verified_via as string | null) ?? null, verifiedAt: iso(r.verified_at), staffNote: (r.staff_note as string | null) ?? null,
    verifyToken: (r.verify_token as string | null) ?? null, resolvedAt: iso(r.resolved_at),
    held: { sites: Number(r.sites ?? 0), blocks: Number(r.blocks ?? 0) },
  });
  const held = sql`(SELECT count(*) FROM store_sites(t.host))::int AS sites,
    (SELECT count(*) FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE p.site_id IN (SELECT id FROM store_sites(t.host)))::int AS blocks`;
  const [open, closed, removals, blocks] = await Promise.all([
    sql`SELECT t.*, ${held} FROM takedown_requests t WHERE t.status IN ('pending', 'verified') ORDER BY t.created_at`,
    sql`SELECT t.*, 0 AS sites, 0 AS blocks FROM takedown_requests t WHERE t.status IN ('resolved', 'rejected') ORDER BY t.updated_at DESC LIMIT 30`,
    sql`SELECT * FROM store_removals ORDER BY started_at DESC LIMIT 20`,
    sql`SELECT host, source, note, created_at FROM blocked_hosts WHERE lifted_at IS NULL AND source <> 'request' ORDER BY created_at DESC`,
  ]);
  const openRows = open.map(toRequest);
  const oldest = openRows.length ? Math.max(...openRows.map((r) => r.ageHours)) : null;
  return {
    open: openRows,
    closed: closed.map(toRequest),
    removals: removals.map((r) => ({
      id: r.id, host: r.host, startedAt: iso(r.started_at)!, finishedAt: iso(r.finished_at), outcome: r.outcome, byKind: r.by_kind,
      objectsFound: r.objects_found, objectsDeleted: r.objects_deleted, objectsKept: r.objects_kept, objectErrors: r.object_errors,
      rows: r.rows ?? {}, cdn: r.cdn ?? null, note: r.note ?? null,
    })),
    blocks: blocks.map((b) => ({ host: b.host, source: b.source, note: b.note ?? null, createdAt: iso(b.created_at)! })),
    clock: { open: openRows.length, oldestHours: oldest, late: oldest !== null && oldest >= WARN_HOURS, promiseHours: REMOVAL_HOURS, warnHours: WARN_HOURS, closeDays: UNVERIFIED_DAYS },
  };
}

export class QueueError extends Error {}

/** A request that came by email, entered by staff. The address wrote to us, so it counts as confirmed. */
export async function addRequestByHand(o: { host: string; email: string; reason: string; scope: RemovalScope }): Promise<string> {
  const host = storeHost(o.host);
  if (!host) throw new QueueError("That isn't a store's address.");
  if (!isEmail(o.email)) throw new QueueError("That isn't an email address.");
  const sql = database();
  const [row] = await sql`INSERT INTO takedown_requests (email, host, reason, source, scope, submission_id, verify_token, email_confirmed_at)
    VALUES (${o.email}, ${host}, ${o.reason.slice(0, 2000)}, 'email', ${o.scope}, gen_random_uuid(), ${randomBytes(6).toString("hex")}, now()) RETURNING id`;
  if (o.scope === "store") contentChanged(sql);
  return row.id as string;
}

/** Staff judge the request genuine, or the robots.txt line was found. */
export async function verifyRequest(id: string, via: "staff" | "robots", staffId: string, note: string | null): Promise<void> {
  const sql = database();
  const changed = await sql`UPDATE takedown_requests SET status = 'verified', verified_via = ${via}, verified_at = now(), verified_by = ${staffId},
      staff_note = coalesce(${note}, staff_note), updated_at = now()
    WHERE id = ${id} AND status = 'pending' RETURNING id`;
  if (!changed.length) throw new QueueError("That request is no longer waiting to be verified.");
}

/** Closes the request. The store shows again unless another request or a staff block still holds it. */
export async function rejectRequest(id: string, staffId: string, note: string | null): Promise<void> {
  const sql = database();
  const changed = await sql`UPDATE takedown_requests SET status = 'rejected', verified_by = coalesce(verified_by, ${staffId}),
      staff_note = coalesce(${note}, staff_note), updated_at = now()
    WHERE id = ${id} AND status IN ('pending', 'verified') RETURNING id`;
  if (!changed.length) throw new QueueError("That request is already closed.");
  contentChanged(sql);
}

export async function blockHost(host: string, staffId: string, note: string | null): Promise<string> {
  const k = storeHost(host);
  if (!k) throw new QueueError("That isn't a store's address.");
  const sql = database();
  await sql`INSERT INTO blocked_hosts (host, source, added_by, note) VALUES (${k}, 'staff', ${staffId}, ${note})
    ON CONFLICT (host) DO UPDATE SET source = 'staff', added_by = ${staffId}, note = coalesce(${note}, blocked_hosts.note),
      lifted_at = NULL, lifted_by = NULL, lift_note = NULL, updated_at = now()`;
  contentChanged(sql);
  return k;
}

/** Lifts a staff or file block. A removed store has nothing to show again; a request's block goes with the request. */
export async function liftBlock(host: string, staffId: string, note: string | null): Promise<void> {
  const sql = database();
  const changed = await sql`UPDATE blocked_hosts SET lifted_at = now(), lifted_by = ${staffId}, lift_note = ${note}, updated_at = now()
    WHERE host = ${host} AND source <> 'request' AND lifted_at IS NULL RETURNING host`;
  if (!changed.length) throw new QueueError("That host isn't blocked by hand.");
  contentChanged(sql);
}

/** Whether an address is one a request may never fetch: private, loopback, link-local, or not an address at all. */
export function privateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s.startsWith("::ffff:")) return privateAddress(s.slice(7));
    return s === "::1" || s === "::" || s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe8") || s.startsWith("fe9") || s.startsWith("fea") || s.startsWith("feb");
  }
  return true;
}

/**
 * Reads the store's robots.txt and looks for the request's line (lib/removal.ts, robotsLine). Found: the request is
 * verified. Only the store's public address over HTTPS, five seconds, 100 KB, no redirects off the host.
 */
export async function checkRobots(id: string, staffId: string): Promise<{ found: boolean; detail: string }> {
  const sql = database();
  const [r] = await sql`SELECT host, verify_token, status FROM takedown_requests WHERE id = ${id}`;
  if (!r) throw new QueueError("That request is gone.");
  if (!r.verify_token) throw new QueueError("This request has no robots.txt line to look for.");
  const host = storeHost(r.host as string);
  if (!host) throw new QueueError("The request's address isn't a store's address.");
  for (const name of [`www.${host}`, host]) {
    const text = await fetchRobots(name).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    if (typeof text !== "string") continue;
    if (robotsHasLine(text, r.verify_token as string)) {
      if (r.status === "pending") await verifyRequest(id, "robots", staffId, null);
      return { found: true, detail: `Found on ${name}/robots.txt.` };
    }
  }
  return { found: false, detail: `The line isn't in ${host}/robots.txt yet.` };
}

async function fetchRobots(name: string, hops = 0): Promise<string> {
  if (hops > 3) throw new Error("too many redirects");
  const addresses = await lookup(name, { all: true });
  if (!addresses.length || addresses.some((a) => privateAddress(a.address))) throw new Error("not a public address");
  const res = await fetch(`https://${name}/robots.txt`, { redirect: "manual", signal: AbortSignal.timeout(5_000), headers: { "user-agent": "SectionaryBot (removal check)" } });
  if (res.status >= 300 && res.status < 400) {
    const to = new URL(res.headers.get("location") ?? "", `https://${name}/`);
    if (to.protocol !== "https:" || storeHost(to.hostname) !== storeHost(name)) throw new Error("redirected off the store");
    return fetchRobots(to.hostname, hops + 1);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.text();
  return body.slice(0, 100_000);
}
