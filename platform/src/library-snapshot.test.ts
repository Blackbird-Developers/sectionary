import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.ts";
import { assertLibraryUntouched, libraryChanges, librarySnapshot } from "./library-snapshot.ts";

const here = resolve(import.meta.dirname, "..");
const run = promisify(execFile);
let local: LocalDb;
let sql: postgres.Sql;

before(async () => {
  local = await startLocalDb();
  await run(process.execPath, ["--import", "tsx", "src/import.ts", resolve(here, "../fixtures/manifests"), "--no-rules"], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, maxBuffer: 1 << 26 });
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql?.end(); await local?.stop(); });

test("reading changes nothing, and the snapshot holds the library it claims to", async () => {
  const before = await librarySnapshot(sql);
  for (const table of ["sites", "pages", "captures", "blocks"]) assert.ok((before.get(table)?.size ?? 0) > 0, `${table} has rows to compare`);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  assert.equal(before.size - (before.has("content_changes") ? 1 : 0), n, "every table is read, not a list of them");
  await sql`SELECT count(*) FROM blocks`;
  assertLibraryUntouched(before, await librarySnapshot(sql));
});

test("a capture that arrives in Incoming, an edit and a deletion are each told, by row and column", async () => {
  const [page] = await sql`SELECT page_id AS id FROM captures ORDER BY id LIMIT 1`;
  const [block] = await sql`SELECT id, text FROM blocks ORDER BY id LIMIT 1`;
  const [gone] = await sql`SELECT id FROM blocks ORDER BY id DESC LIMIT 1`;
  const before = await librarySnapshot(sql);
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at, review_status) VALUES (${page.id}, '2026-12-17T08:00:00Z', 'pending') RETURNING id`;
  await sql`UPDATE blocks SET text = 'A secret word' WHERE id = ${block.id}`;
  await sql`DELETE FROM blocks WHERE id = ${gone.id}`;
  const now = await librarySnapshot(sql);
  const changes = libraryChanges(before, now).filter((c) => c.table === "blocks" || c.table === "captures");
  assert.deepEqual(changes.map((c) => [c.table, c.key, c.change]).sort(), [["blocks", block.id, "changed"], ["blocks", gone.id, "removed"], ["captures", capture.id, "added"]].sort());
  assert.ok(changes.find((c) => c.key === block.id)!.columns.includes("text"));
  assert.throws(() => assertLibraryUntouched(before, now), (e: Error) => e.message.includes(capture.id) && !e.message.includes("secret"), "it names the rows and never prints what they hold");
});

test("what a run may write is left out by name or pattern, and nothing else is", async () => {
  await sql`CREATE TABLE zz_checks (id int PRIMARY KEY, note text)`;
  await sql`CREATE TABLE zz_log (note text)`;
  await sql`INSERT INTO zz_log VALUES ('same')`;
  const before = await librarySnapshot(sql);
  await sql`INSERT INTO zz_checks VALUES (1, 'a')`;
  await sql`INSERT INTO zz_log VALUES ('same')`;
  const now = await librarySnapshot(sql);
  assert.deepEqual(libraryChanges(before, now).map((c) => [c.table, c.change]), [["zz_checks", "added"], ["zz_log", "added"]], "a second copy of a row counts, in a table without a key too");
  assert.deepEqual(libraryChanges(before, now, { except: ["zz_checks"] }).map((c) => c.table), ["zz_log"]);
  assertLibraryUntouched(before, now, { except: [/^zz_/] });
});

test("telling the web servers that visitors' content changed is a change too", async () => {
  const before = await librarySnapshot(sql);
  await sql`SELECT nextval('content_changes')`;
  assert.deepEqual(libraryChanges(before, await librarySnapshot(sql)).map((c) => c.table), ["content_changes"]);
});
