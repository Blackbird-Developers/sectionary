// npm run test:pg: the tests that need a real Postgres (src/*.pg.test.ts), against a throwaway one in Docker.
//
//   npm run test:pg                  src/watch-concurrency.test.ts, then every src/*.pg.test.ts
//   npm run test:pg -- <file> ...    only these
//
// It starts Postgres 17 with pgvector on a free port of this machine, bound to 127.0.0.1, with nothing kept: the
// container and its data volume are removed when the tests end, pass or fail. Nothing outside Docker is touched.
// The image is pgvector/pgvector:pg17 (the migrations need the vector, pgcrypto and pg_trgm extensions).

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

const IMAGE = "pgvector/pgvector:pg17";
const WATCH = "src/watch-concurrency.test.ts";
const name = `blimp-test-pg-${randomBytes(4).toString("hex")}`;
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

try { docker("version", "--format", "{{.Server.Version}}"); }
catch { console.error("Docker is not running: start Docker Desktop, or set TEST_DATABASE_URL to a Postgres 17 on this machine and run npm test."); process.exit(1); }

// The password is made here for this one container and dies with it.
const password = randomBytes(12).toString("hex");
docker("run", "-d", "--rm", "--name", name, "-e", `POSTGRES_PASSWORD=${password}`, "-p", "127.0.0.1::5432", IMAGE, "-c", "max_connections=200", "-c", "fsync=off");
let status = 1;
try {
  const port = docker("port", name, "5432/tcp").split(/\r?\n/)[0].split(":").pop();
  const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  // The image starts Postgres once to set itself up and again to serve: wait until a query answers twice in a row.
  for (let ok = 0, tries = 0; ok < 2; tries += 1) {
    if (tries > 120) throw new Error("Postgres did not start within a minute");
    const sql = postgres(url, { max: 1, connect_timeout: 2, onnotice: () => {} });
    try { await sql`SELECT 1`; ok += 1; } catch { ok = 0; } finally { await sql.end({ timeout: 1 }).catch(() => {}); }
    await new Promise((r) => setTimeout(r, 500));
  }
  const src = resolve(import.meta.dirname);
  const given = process.argv.slice(2);
  const files = (given.length ? given : readdirSync(src).filter((f) => f.endsWith(".pg.test.ts")).map((f) => `src/${f}`)).filter((f) => f !== WATCH);
  const node = (list: string[], more: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["--import", "tsx", "--test", ...list], { cwd: resolve(src, ".."), stdio: "inherit", env: { ...process.env, TEST_DATABASE_URL: url, ...more } }).status ?? 1;
  status = 0;
  // Competitor Watch's test of requests at the same instant wants one empty database of its own, named in
  // WATCH_TEST_DATABASE_URL. It creates the Supabase roles itself and fails if the server already has them, so it runs
  // first, alone, on the server as it starts. The others take whatever roles they find (pg-db.ts).
  if (!given.length || given.includes(WATCH)) {
    const admin = postgres(url, { max: 1, onnotice: () => {} });
    try { await admin.unsafe("CREATE DATABASE watch_at_once"); } finally { await admin.end(); }
    const at = new URL(url);
    at.pathname = "/watch_at_once";
    status = node([WATCH], { WATCH_TEST_DATABASE_URL: at.toString() });
  }
  if (files.length) status = Math.max(status, node(files));
} finally {
  try { docker("rm", "-f", "-v", name); } catch {}
}
process.exit(status);
