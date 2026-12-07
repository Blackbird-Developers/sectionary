// The stores an account follows (migration 29, store_follows) and its alerts: the tests of those stores that went live
// or ended lately (lib/follows.ts), read through ab_tests_shown like every other A/B test screen (server/ab-tests.ts),
// so the display rules hold here too. Any signed-in account may follow; what it hears about a test follows its plan.
import type { Alerts, FollowEmail, Follows, FollowState } from "@/contracts/api";
import { hasDatabase } from "@/server/blocks";
import { database } from "@/server/db";
import { STORE_SHOWN } from "@/server/sites";
import { libraryRows, showRows } from "@/server/ab-tests";
import { alertsFrom, alertsSince, ALERT_DAYS, followEmailOf, hostKey, MAX_ALERTS, MAX_FOLLOWS } from "@/lib/follows";

type Sql = ReturnType<typeof database>;

/** A request the account cannot make: too many stores followed. */
export class FollowError extends Error {
  // Fields written out, not as constructor parameters: plain Node (scripts/follow-emails.mts) strips types only.
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : null);
const WWW_LESS = (sql: Sql) => sql`(CASE WHEN lower(s.host) LIKE 'www.%' THEN substr(lower(s.host), 5) ELSE lower(s.host) END)`;

/** The stores the account follows, the latest followed first, each with how many of its tests are live now. */
export async function listFollows(userId: string): Promise<Follows> {
  if (!hasDatabase()) return { items: [], max: MAX_FOLLOWS, email: "weekly" };
  const sql = database();
  const rows = await sql`SELECT s.host, s.brand, s.industry, f.created_at,
      (SELECT count(*)::int FROM ab_tests_shown t WHERE t.host = ${WWW_LESS(sql)} AND t.status = 'live') AS live
    FROM store_follows f JOIN sites s ON s.id = f.site_id AND ${STORE_SHOWN(sql, "s")}
    WHERE f.user_id = ${userId} ORDER BY f.created_at DESC, s.host LIMIT ${MAX_FOLLOWS}`;
  const [user] = await sql`SELECT follow_email FROM users WHERE id = ${userId}`;
  return {
    items: rows.map((r) => {
      const host = String(r.host).toLowerCase();
      return {
        host,
        brand: typeof r.brand === "string" && r.brand.trim() ? r.brand.trim() : host,
        industry: typeof r.industry === "string" && r.industry ? r.industry : null,
        followedAt: iso(r.created_at)!,
        live: Number(r.live) || 0,
      };
    }),
    max: MAX_FOLLOWS,
    email: followEmailOf(user?.follow_email),
  };
}

/** Follows the store at `host` (`on`) or stops. Null when no store users may see has that host. */
export async function setFollow(userId: string, host: string, on: boolean): Promise<FollowState | null> {
  const sql = database();
  const [site] = await sql`SELECT id, host FROM sites WHERE host = ${host.trim().toLowerCase()} AND ${STORE_SHOWN(sql)} LIMIT 1`;
  if (!site) return null;
  if (on) {
    const [{ n, already }] = await sql`SELECT count(*)::int AS n, bool_or(site_id = ${site.id}) AS already FROM store_follows WHERE user_id = ${userId}`;
    if (!already && n >= MAX_FOLLOWS) {
      throw new FollowError(`You follow ${MAX_FOLLOWS} stores, the most for now. Stop following one first.`, 409, "TOO_MANY_FOLLOWS");
    }
    await sql`INSERT INTO store_follows (user_id, site_id) VALUES (${userId}, ${site.id}) ON CONFLICT DO NOTHING`;
  } else {
    await sql`DELETE FROM store_follows WHERE user_id = ${userId} AND site_id = ${site.id}`;
  }
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM store_follows WHERE user_id = ${userId}`;
  return { host: String(site.host).toLowerCase(), following: on, count: n };
}

/** What the account gets by email about the stores it follows. */
export async function setFollowEmail(userId: string, email: FollowEmail): Promise<FollowEmail> {
  const sql = database();
  const [row] = await sql`UPDATE users SET follow_email = ${email}, updated_at = now() WHERE id = ${userId} RETURNING follow_email`;
  return followEmailOf(row?.follow_email);
}

/** The followed stores' hosts as their tests are keyed (less www.). */
async function followedKeys(sql: Sql, userId: string): Promise<string[]> {
  const rows = await sql`SELECT DISTINCT ${WWW_LESS(sql)} AS key
    FROM store_follows f JOIN sites s ON s.id = f.site_id AND ${STORE_SHOWN(sql, "s")} WHERE f.user_id = ${userId}`;
  return rows.map((r) => hostKey(String(r.key)));
}

/**
 * The account's alerts: its followed stores' tests that went live or ended after `since` (by default the last
 * ALERT_DAYS), the latest first, at most MAX_ALERTS of them, each with its test as the library's page shows it when
 * `withTests` (a plan with A/B tests). `unread` counts all of them that came after the account last looked.
 */
export async function findAlerts(userId: string, opts: { withTests: boolean; since?: Date; now?: Date }): Promise<Alerts> {
  const now = opts.now ?? new Date();
  if (!hasDatabase()) return { items: [], total: 0, unread: 0, seenAt: null, following: 0, days: ALERT_DAYS };
  const sql = database();
  const [user] = await sql`SELECT alerts_seen_at FROM users WHERE id = ${userId}`;
  const seenAt = user?.alerts_seen_at ? new Date(user.alerts_seen_at) : null;
  const keys = await followedKeys(sql, userId);
  const rows = await libraryRows(sql, keys);
  const all = alertsFrom(rows, opts.since ?? alertsSince(now), seenAt);
  const items = all.slice(0, MAX_ALERTS);
  if (opts.withTests && items.length) {
    const byId = new Map(rows.map((r) => [r.test.id, r]));
    const shown = new Map((await showRows(sql, items.map((a) => byId.get(a.testId)!), now)).map((t) => [t.id, t]));
    for (const a of items) a.test = shown.get(a.testId) ?? null;
  }
  return { items, total: all.length, unread: all.filter((a) => a.fresh).length, seenAt: iso(seenAt), following: keys.length, days: ALERT_DAYS };
}

/** How many of the account's alerts came after it last looked: the nav's dot. No tests read. */
export async function unreadAlerts(userId: string, now = new Date()): Promise<number> {
  if (!hasDatabase()) return 0;
  const sql = database();
  const [user] = await sql`SELECT alerts_seen_at FROM users WHERE id = ${userId}`;
  const keys = await followedKeys(sql, userId);
  if (!keys.length) return 0;
  const seenAt = user?.alerts_seen_at ? new Date(user.alerts_seen_at) : null;
  return alertsFrom(await libraryRows(sql, keys), alertsSince(now), seenAt).filter((a) => a.fresh).length;
}

/** The account has looked at its alerts now. */
export async function markAlertsSeen(userId: string): Promise<string | null> {
  const sql = database();
  const [row] = await sql`UPDATE users SET alerts_seen_at = now() WHERE id = ${userId} RETURNING alerts_seen_at`;
  return iso(row?.alerts_seen_at);
}
