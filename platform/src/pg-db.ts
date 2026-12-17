// A real Postgres 17 for the tests PGlite cannot run: anything where two connections act at the same moment.
//
// PGlite (local-db.ts) serves every connection from one session, so a lock is never contended and "two people take
// the last place at once" always passes there. These tests need separate sessions, so they need a server.
//
//   npm run test:pg     starts a throwaway Postgres 17 in Docker, runs every src/*.pg.test.ts against it, removes it
//
// Under plain `npm test` the same files skip, with the reason: TEST_DATABASE_URL is not set. To use a server of your
// own, set TEST_DATABASE_URL to it. It must be on this machine: each test creates a database on it and drops it, and
// a hosted database is refused before anything is sent.
//
// Each startPgDb() gets its own database, so test files do not see each other's rows. Roles belong to the whole
// server, not to one database, so the Supabase roles are created only when missing.

import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);

/** The test server's address, or null when there is none and the test should skip. Throws on a server that is not local. */
export function pgTestUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env.TEST_DATABASE_URL;
  if (!url) return null;
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`TEST_DATABASE_URL points at ${host}: these tests create and drop databases, so they run only against a Postgres on this machine`);
  return url;
}

/** For test(): `{ skip: PG_SKIP }`. False when a server is there. */
export const PG_SKIP: string | false = pgTestUrl() ? false : "TEST_DATABASE_URL is not set: run npm run test:pg (needs Docker)";

// What the migrations take for granted on Supabase. The same stand-ins as local-db.ts, safe to run on a server
// that already has the roles.
const SUPABASE_STUBS = `
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
  END $$;`;

const SETUP_LOCK = 7_240_118; // any number: an advisory lock only this file takes

export interface Migration { name: string; sql: string }

/** Every migration file in this checkout, in the order migrate.ts runs them. */
export async function migrationFiles(): Promise<Migration[]> {
  const dir = resolve(import.meta.dirname, "../drizzle");
  const names = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(resolve(dir, name), "utf8") })));
}

export interface PgDb {
  url: string;
  /** One connection as the owner, for setting up and looking. */
  sql: postgres.Sql;
  /** Names applied so far, in the order they ran. */
  migrations: string[];
  /** Run more migrations the way migrate.ts does: each in its own transaction, each recorded. */
  apply(files: Migration[]): Promise<void>;
  /** A separate session, as a second worker or a second person would have. Closed by stop(). */
  connect(max?: number): postgres.Sql;
  stop(): Promise<void>;
}

/** A new empty database on the test server. `migrate: false` leaves it with only the Supabase stand-ins; `files` runs those instead of this checkout's. */
export async function startPgDb(opts: { migrate?: boolean; files?: Migration[] } = {}): Promise<PgDb> {
  const base = pgTestUrl();
  if (!base) throw new Error("TEST_DATABASE_URL is not set: guard the test with { skip: PG_SKIP }");
  const name = `blimp_test_${randomBytes(6).toString("hex")}`;
  const admin = postgres(base, { max: 1, prepare: false, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const at = new URL(base);
  at.pathname = `/${name}`;
  const url = at.toString();

  const open: postgres.Sql[] = [];
  const connect = (max = 1) => { const c = postgres(url, { max, prepare: false, onnotice: () => {} }); open.push(c); return c; };
  const sql = connect();
  const migrations: string[] = [];
  // Roles and their settings belong to the whole server. Two test files that create a role or run ALTER ROLE ... SET
  // at the same moment, each in its own database, collide on the server's catalog. So setting up and migrating take
  // turns: one lock, held on the server's shared database, where every test process can see it.
  const inTurn = async <T>(work: () => Promise<T>): Promise<T> => {
    await admin`SELECT pg_advisory_lock(${SETUP_LOCK})`;
    try { return await work(); } finally { await admin`SELECT pg_advisory_unlock(${SETUP_LOCK})`; }
  };
  const apply = (files: Migration[]) => inTurn(async () => {
    for (const file of files) {
      await sql.begin(async (tx) => {
        await tx.unsafe(file.sql);
        await tx`INSERT INTO sectionary_migrations (name) VALUES (${file.name})`;
      });
      migrations.push(file.name);
    }
  });
  const stop = async () => {
    await Promise.all(open.map((c) => c.end({ timeout: 5 })));
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  };

  try {
    await inTurn(() => sql.unsafe(SUPABASE_STUBS));
    await sql`CREATE TABLE sectionary_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
    if (opts.migrate !== false) await apply(opts.files ?? await migrationFiles());
  } catch (err) { await stop(); throw err; }
  return { url, sql, migrations, apply, connect, stop };
}

/**
 * Run the attempts at the same moment, each on its own session, and say how each ended.
 *
 * Every attempt first waits at a shared gate inside its own transaction, so all of them are already connected and
 * inside a transaction when the gate opens: the race is over the work, not over who connected first.
 */
export async function race<T>(db: PgDb, attempts: ((tx: postgres.TransactionSql) => Promise<T>)[]): Promise<PromiseSettledResult<T>[]> {
  const GATE = 7_240_117; // any number: an advisory lock only these tests take
  const keeper = db.connect();
  await keeper`SELECT pg_advisory_lock(${GATE})`;
  const running = attempts.map((work) => db.connect().begin(async (tx) => {
    await tx`SELECT pg_advisory_lock_shared(${GATE})`;
    await tx`SELECT pg_advisory_unlock_shared(${GATE})`;
    return work(tx);
  }) as Promise<T>);
  // Open the gate only once every attempt is waiting at it.
  for (;;) {
    const [{ n }] = await keeper`SELECT count(*)::int AS n FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    if (n >= attempts.length) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  await keeper`SELECT pg_advisory_unlock(${GATE})`;
  return Promise.allSettled(running);
}
