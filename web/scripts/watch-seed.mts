// Competitor Watch on made-up stores (fixtures/watch), for watch-acceptance.mts and watch-demo.mts: a throwaway
// database with every migration, and the weekly job and the publishing of issues run on it as a person would
// (npm run watch-run and npm run watch-publish, platform/).
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");

export const WEEKS = ["2026-11-30", "2026-12-07", "2026-12-14"] as const;
export const STORES = { "beanpost.example": "Beanpost (made up)", "leafclub.example": "Leaf Club (made up)", "suds.example": "Suds (made up)", "pawplan.example": "Pawplan (made up)" } as const;

export async function seedWatch() {
  const local = await startLocalDb();
  Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", AUTH_ENCRYPTION_KEY: "local-demo-key", WATCH_UI: "on", WATCH_REVIEW: "on" });
  const q = async <T = Record<string, unknown>,>(sql: string, params: unknown[] = []) => (await local.db.query<T>(sql, params)).rows;

  const profiles: Record<string, string> = {};
  const site = async (host: string, brand: string) =>
    (await q<{ id: string }>("INSERT INTO sites (host, origin, brand) VALUES ($1, $2, $3) RETURNING id", [host, `https://${host}`, brand]))[0].id;
  for (const [host, brand] of Object.entries(STORES)) {
    const id = await site(host, brand);
    [{ id: profiles[host] }] = await q<{ id: string }>("INSERT INTO watch_profiles (site_id, page_url, market, funded) VALUES ($1, $2, 'IE', true) RETURNING id", [id, `https://${host}/`]);
  }
  await site("shelfonly.example", "Shelf Only (made up)");

  /** The job as the command line runs it; what it printed. */
  const job = async (week: string, env: Record<string, string> = { WATCH_SCHEDULE: "on" }) =>
    (await run("npm", ["run", "-s", "watch-run", "--", "--fixtures", "../fixtures/watch", "--week", week],
      { cwd: resolve(root, "platform"), shell: process.platform === "win32", env: { ...process.env, WATCH_SCHEDULE: "", ...env } })).stdout.trim();

  /** The publishing command as the command line runs it; what it printed. */
  const publish = async (week: string, env: Record<string, string> = { WATCH_PUBLISH: "on" }) =>
    (await run("npm", ["run", "-s", "watch-publish", "--", "--week", week],
      { cwd: resolve(root, "platform"), shell: process.platform === "win32", env: { ...process.env, WATCH_PUBLISH: "", ...env } })).stdout.trim();

  /** The background run for stores that were asked for, as the command line runs it; what it printed. */
  const requests = async (cap = 10, env: Record<string, string> = { WATCH_REQUESTS: "on" }) =>
    (await run("npm", ["run", "-s", "watch-requests", "--", "--cap", String(cap)],
      { cwd: resolve(root, "platform"), shell: process.platform === "win32", env: { ...process.env, WATCH_REQUESTS: "", ...env } })).stdout.trim();

  const { database } = await import("@/server/db");
  const { decideCheck } = await import("@/server/watch-review");
  /** Approves every check of the week that waits, with its changes, all but the stores in `leave`. */
  const approve = async (week: string, leave: string[] = []) => {
    const checks = await q<{ id: string; host: string }>(`SELECT c.id, s.host FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
      WHERE c.week = $1::date AND c.state = 'in-review' ORDER BY s.host`, [week]);
    for (const c of checks) {
      if (leave.includes(c.host)) continue;
      const found = await q<{ id: string }>("SELECT id FROM watch_findings WHERE check_id = $1", [c.id]);
      await decideCheck(database() as never, c.id, null, { approve: true, reason: "Both pages read side by side",
        findings: found.map((f) => ({ id: f.id, decision: "approve", reason: "Seen on both pages" })) });
    }
  };
  /** A signed-in account and its cookie; `paid` false: its trial is over; `pilot` false: not invited to Watch. */
  const account = async (email: string, paid: boolean, pilot = true) => {
    const accounts = await import("@/server/accounts");
    const id = crypto.randomUUID();
    await q("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    await accounts.upsertUser(id, email);
    await q("UPDATE users SET plan = $2, trial_ends_at = now() - interval '1 day', onboarded_at = now(), watch_pilot = $3 WHERE id = $1", [id, paid ? "pro" : "free", pilot]);
    return { id, cookie: `${accounts.SESSION_COOKIE}=${(await accounts.createSession(id, "Local demo")).token}` };
  };
  /** The same account, as staff. */
  const makeStaff = (id: string) => q("UPDATE users SET is_staff = true WHERE id = $1", [id]);
  /** Stores taken on by hand: the demo shows a first check and a missed one, which a store is not normally watched through. */
  const admit = () => q("UPDATE watch_profiles SET status = 'active' WHERE status = 'new'");
  /** As if the account had been watching since before these weeks. */
  const backdate = () => q("UPDATE watch_selections SET started_at = '2026-12-01T09:00:00Z'::timestamptz + (started_at - (SELECT min(started_at) FROM watch_selections))");
  return { local, q, profiles, job, publish, requests, approve, account, makeStaff, admit, backdate };
}
