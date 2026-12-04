// Blimp's model keeps its own records in its own database, in our AWS account (docs/AI.md): its versions, their
// scores, and everything that happened to them (ai-models.ts). It is Amazon RDS for PostgreSQL in eu-west-1, inside the
// account's network: the blimp-ai task reaches it, and no computer outside AWS does. The app's database on Supabase
// keeps what people decide, and the model takes that in as snapshots in S3 (ai-data.ts, ai-store.ts).
//
// Its tables come from the files in platform/ai-db/, applied in name order, each once and each in a transaction of its
// own (`npm run ai -- migrate`), the way src/migrate.ts applies platform/drizzle/ to the app's database.
//
// Environment: AI_DATABASE_URL. The blimp-ai task has it, from Secrets Manager (sectionary/ai).

import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type postgres from "postgres";
import type { Refusal } from "./ai-models.js";
import { missingSettings } from "./ai-store.js";

export const AI_MIGRATIONS_DIR = resolve(import.meta.dirname, "../ai-db");

/** The model's database, from the environment, or what is missing. */
export function aiDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | Refusal {
  return env.AI_DATABASE_URL?.trim() || { error: missingSettings([["AI_DATABASE_URL", "the model's own database, in AWS"]]) };
}

/**
 * postgres.js options for a connection to `url`, the app's database or the model's: encrypted, unless the address says
 * how (sslmode=...) or the database is on this machine, the way the web app connects (web/src/server/db.ts). In AWS the
 * blimp-ai task reaches Supabase across the internet.
 */
export function tlsOptions(url: string): { ssl?: "require" } {
  try {
    const u = new URL(url);
    if (u.searchParams.has("sslmode") || u.searchParams.has("ssl")) return {};
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname) ? {} : { ssl: "require" };
  } catch {
    return {};
  }
}

/** Apply the migrations the model's database does not have yet. Returns the ones applied now and the ones it had. */
export async function migrateAiDb(sql: postgres.Sql, dir = AI_MIGRATIONS_DIR): Promise<{ applied: string[]; had: string[] }> {
  await sql`CREATE TABLE IF NOT EXISTS ai_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const names = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const had = new Set((await sql<{ name: string }[]>`SELECT name FROM ai_migrations`).map((r) => r.name));
  const applied: string[] = [];
  for (const name of names.filter((n) => !had.has(n))) {
    const migration = await readFile(resolve(dir, name), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(migration);
      await tx`INSERT INTO ai_migrations (name) VALUES (${name})`;
    });
    applied.push(name);
  }
  return { applied, had: names.filter((n) => had.has(n)) };
}
