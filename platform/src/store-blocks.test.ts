// npm test (platform): removal requests and the block list (migration 0047, docs/STORE-REMOVAL.md).
//
// A request hides its store at once, before anyone has looked at it: the store is blocked, its pages lose their live
// capture (so no screen, API or MCP answer shows it), and the importer refuses its manifests. Rejecting the request
// brings everything back. The request is written AS THE APP'S ROLE, as the form on /bot writes it.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { blockedHosts } from "./blocked-hosts.js";

const run = promisify(execFile);
let local: LocalDb;
let sql: postgres.Sql;
const here = resolve(import.meta.dirname, "..");
const fixtures = resolve(here, "../fixtures/manifests");
const script = (...args: string[]) => run("npx", ["tsx", ...args], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};
/** Pages of the store with a live capture, and pages in all. */
const live = async (host: string) => (await sql`SELECT count(p.live_capture_id)::int AS live, count(*)::int AS pages, bool_or(s.blocked_at IS NOT NULL) AS blocked
  FROM sites s JOIN pages p ON p.site_id = s.id WHERE s.host = ${host}`)[0] as { live: number; pages: number; blocked: boolean };
const changes = async () => Number((await sql`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM content_changes`)[0].n);
const drift = async () => (await sql`SELECT live_capture_drift() AS n`)[0].n as number;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  await script("src/import.ts", fixtures);
  await script("src/approve.ts", "--all", "--by", "test", "--apply");
});
after(async () => { await sql?.end(); await local?.stop(); });

test("host_key compares hosts as the block list file does", async () => {
  const keys = await sql`SELECT host_key(x) AS k FROM unnest(${["https://WWW.Anker.com/products/a?b=1", " anker.com. ", "anker.com:443", "http://shop.anker.com#top", "", "www."]}::text[]) AS x`;
  assert.deepEqual(keys.map((r) => r.k), ["anker.com", "anker.com", "anker.com", "shop.anker.com", "", ""]);
});

test("the file's host is on the list from the start", async () => {
  const [row] = await sql`SELECT source, lifted_at FROM blocked_hosts WHERE host = 'beautyrout.com'`;
  assert.equal(row.source, "file");
  assert.equal(row.lifted_at, null);
  assert.equal((await sql`SELECT host_blocked('www.beautyrout.com') AS b`)[0].b, true);
});

test("a request from the form hides the store at once, and rejecting it brings the store back", async () => {
  const before = await live("anker.com");
  assert.ok(before.live > 0 && !before.blocked, "the fixture store is shown");
  const counted = await changes();

  const [req] = await asApp(() => sql`INSERT INTO takedown_requests (email, host, reason, source)
    VALUES ('owner@anker.com', 'anker.com', 'please remove us', 'form') RETURNING id`);
  const hidden = await live("anker.com");
  assert.equal(hidden.live, 0, "no page of the store has a live capture");
  assert.equal(hidden.blocked, true);
  assert.equal(await drift(), 0, "the live captures follow the rule, blocks included");
  assert.ok(await changes() > counted, "every server is told to drop its cached answers");
  const [block] = await sql`SELECT source, request_id, lifted_at FROM blocked_hosts WHERE host = 'anker.com'`;
  assert.deepEqual([block.source, block.request_id, block.lifted_at], ["request", req.id, null]);

  // Approving a waiting capture of a blocked store changes nothing users see. This is also the guard for THE RULE:
  // it lives in live_wanted (migration 46), and any later migration that rewrites it without the blocked_at line
  // (migration 47) brings blocked stores back here, since every migration runs before this test.
  const [page] = await sql`SELECT p.id, p.site_id FROM pages p JOIN sites s ON s.id = p.site_id WHERE s.host = 'anker.com' LIMIT 1`;
  await sql`SELECT refresh_live_capture(${page.id})`;
  assert.equal((await live("anker.com")).live, 0);
  const wanted = await sql`SELECT count(live)::int AS n FROM live_wanted(${page.site_id})`;
  assert.equal(wanted[0].n, 0, "the rule itself wants no live capture for a blocked store");
  assert.equal(await drift(), 0);

  await asApp(() => sql`UPDATE takedown_requests SET status = 'rejected', updated_at = now() WHERE id = ${req.id}`);
  const back = await live("anker.com");
  assert.deepEqual([back.live, back.blocked], [before.live, false], "every page shows its capture again");
  assert.ok((await sql`SELECT lifted_at FROM blocked_hosts WHERE host = 'anker.com'`)[0].lifted_at, "the block stays as a record, lifted");
  assert.equal(await drift(), 0);
});

test("a second request blocks again; a verified or resolved one keeps the block", async () => {
  const [req] = await asApp(() => sql`INSERT INTO takedown_requests (email, host, reason, source)
    VALUES ('owner@anker.com', 'https://www.anker.com/', '', 'form') RETURNING id`);
  assert.equal((await live("anker.com")).live, 0);
  await sql`UPDATE takedown_requests SET status = 'verified', verified_via = 'email-domain', verified_at = now() WHERE id = ${req.id}`;
  assert.equal((await live("anker.com")).live, 0);
  await sql`UPDATE takedown_requests SET status = 'resolved', resolved_at = now() WHERE id = ${req.id}`;
  assert.equal((await live("anker.com")).live, 0);
  assert.equal((await sql`SELECT lifted_at FROM blocked_hosts WHERE host = 'anker.com'`)[0].lifted_at, null);
});

test("a request covers the store's subdomains, and an A/B-only opt-out hides nothing", async () => {
  await sql`INSERT INTO takedown_requests (email, host, reason, scope) VALUES ('owner@nanit.com', 'nanit.com', '', 'ab')`;
  assert.ok((await live("nanit.com")).live > 0, "scope 'ab' leaves the store shown");
  assert.equal((await sql`SELECT count(*)::int AS n FROM blocked_hosts WHERE host = 'nanit.com'`)[0].n, 0);

  await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@myzoobox.com', 'myzoobox.com', '')`;
  await sql`INSERT INTO sites (host, origin) VALUES ('shop.myzoobox.com', 'https://shop.myzoobox.com')`;
  const [sub] = await sql`SELECT blocked_at FROM sites WHERE host = 'shop.myzoobox.com'`;
  assert.ok(sub.blocked_at, "a new store row under a blocked host starts blocked");
  assert.equal((await sql`SELECT host_blocked('cdn.shop.myzoobox.com') AS b, host_blocked('notmyzoobox.com') AS n`)[0].b, true);
  assert.equal((await sql`SELECT host_blocked('notmyzoobox.com') AS n`)[0].n, false, "a suffix that is not a domain does not match");
});

test("a staff block stays when a request for the same host is rejected", async () => {
  await sql`INSERT INTO blocked_hosts (host, source, note) VALUES ('melula.com', 'staff', 'test')`;
  const [req] = await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('x@example.com', 'melula.com', '') RETURNING id`;
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE id = ${req.id}`;
  assert.equal((await live("melula.com")).live, 0);
  assert.equal((await sql`SELECT lifted_at FROM blocked_hosts WHERE host = 'melula.com'`)[0].lifted_at, null);
  await sql`UPDATE blocked_hosts SET lifted_at = now() WHERE host = 'melula.com'`;
  assert.ok((await live("melula.com")).live > 0, "lifting the staff block shows the store again");
});

test("blockedHosts reads the database and the file together", async () => {
  const blocked = await blockedHosts(sql, "# comment\nfarrow-ball.com\n");
  assert.equal(blocked("www.farrow-ball.com"), true, "from the file");
  assert.equal(blocked("anker.com"), true, "from the database");
  assert.equal(blocked("shop.beautyrout.com"), true, "a subdomain");
  assert.equal(blocked("charlottetilbury.com"), false);
});

test("the importer refuses a manifest for a blocked store and imports the rest", async () => {
  const dir = await mkdtemp(join(tmpdir(), "blocked-import-"));
  try {
    await cp(join(fixtures, "anker.com"), join(dir, "anker.com"), { recursive: true });
    await cp(join(fixtures, "papyrusonline.com"), join(dir, "papyrusonline.com"), { recursive: true });
    const [{ n: ankerBefore }] = await sql`SELECT count(*)::int AS n FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id WHERE s.host = 'anker.com'`;
    await sql`DELETE FROM sites WHERE host = 'papyrusonline.com'`;
    const { stdout } = await script("src/import.ts", dir);
    assert.match(stdout, /refused anker\.com/);
    assert.match(stdout, /refused for blocked store\(s\) anker\.com/);
    const [{ n: ankerAfter }] = await sql`SELECT count(*)::int AS n FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id WHERE s.host = 'anker.com'`;
    assert.equal(ankerAfter, ankerBefore, "nothing of the blocked store was written");
    assert.equal((await sql`SELECT count(*)::int AS n FROM sites WHERE host = 'papyrusonline.com'`)[0].n, 1, "the other store was imported");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
