// npm test (platform): the web app's login (sectionary_app, migration 0012) can use every table it is granted.
//
// Row level security is on for every table, so a grant alone gives the role nothing: without a policy it sees no row
// and may write none, and no query of its own says so. Migration 0052 forgot the policy, every other test connects as
// the owner, which passes over policies, and on the live site no page's name showed or could be set (15 Dec 2026).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.ts";

let local: LocalDb, sql: postgres.Sql;
before(async () => { local = await startLocalDb(); sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} }); });
after(async () => { await sql?.end(); await local?.stop(); });

/** PGlite serves every connection from one session: the role is set and reset on the one connection used here. */
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};

/** Tables the role reaches only through a view or a function that runs as its owner, on purpose. */
const CLOSED: Record<string, string> = {
  ab_experiments: "read through ab_tests_shown, which keeps the rules on what may be shown (migration 0033)",
  ab_observations: "the same",
  ab_variations: "the same",
  ab_version_shots: "read through ab_version_shots_shown (migration 0033)",
  wall_refresh: "written by refresh_wall_shown() (migration 0018)",
};

test("every table the web app is granted has a policy for it, or is closed to it on purpose", async () => {
  const rows = await sql`SELECT c.relname AS name, c.relrowsecurity AS rls,
      has_any_column_privilege('sectionary_app', c.oid, 'SELECT') AS granted,
      EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND ('sectionary_app' = ANY(p.roles) OR 'public' = ANY(p.roles))) AS policy
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY 1`;
  assert.ok(rows.length > 30, "every migration ran");
  const locked = rows.filter((r) => r.rls && r.granted && !r.policy).map((r) => r.name as string);
  assert.deepEqual(locked.filter((t) => !(t in CLOSED)), [],
    `granted to sectionary_app without a policy, so the live site sees no row of them: add CREATE POLICY "web app" ON <table> TO sectionary_app USING (true) WITH CHECK (true);`);
  assert.deepEqual(Object.keys(CLOSED).filter((t) => !locked.includes(t)), [], "a table closed on purpose is open now: is that meant?");
});

test("as the web app: a page's name is read, set, changed and given back", async () => {
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES ('role.test', 'https://role.test') RETURNING id`;
  await sql`INSERT INTO page_names (site_id, match_key, name, source, set_by) VALUES (${site.id}, '/tax', 'legal', 'ai', 'claude')`;
  await asApp(async () => {
    assert.deepEqual((await sql`SELECT name, source FROM page_names WHERE site_id = ${site.id} FOR UPDATE`).map((r) => ({ ...r })), [{ name: "legal", source: "ai" }], "what Claude named is seen");
    const set = (key: string, name: string) => sql`INSERT INTO page_names (site_id, match_key, name, source, set_by) VALUES (${site.id}, ${key}, ${name}, 'person', 'ben@example.com')
      ON CONFLICT (site_id, match_key) DO UPDATE SET name = excluded.name, source = 'person', set_by = excluded.set_by`;
    await set("/tax", "press");
    await set("/new", "about");
    assert.equal((await sql`DELETE FROM page_names WHERE site_id = ${site.id} AND match_key = '/new'`).count, 1);
  });
  assert.deepEqual((await sql`SELECT match_key, name, source FROM page_names WHERE site_id = ${site.id}`).map((r) => ({ ...r })), [{ match_key: "/tax", name: "press", source: "person" }]);
});
