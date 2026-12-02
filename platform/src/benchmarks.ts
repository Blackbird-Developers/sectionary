// Benchmarks (L4, SEC-31 brief sections 4.5 and 7.3), by hand:
//
//   npm run benchmarks     # rebuild the benchmarks table
//
// The work is in web/src/server/benchmarks-build.ts, which the app also runs a little after an
// approval (web/src/server/design-rebuild.ts), so this is rarely needed: after a change to a metric,
// or after tagging (block metrics come from the tagger's block_type).

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { MIN_BENCHMARK_N } from "../../web/src/contracts/design.js";
import { rebuildBenchmarks } from "../../web/src/server/benchmarks-build.ts";

export * from "../../web/src/server/benchmarks-build.ts";

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const written = await rebuildBenchmarks(sql);
    console.log(written < 0 ? "Another benchmarks rebuild is running: nothing written." : `Wrote ${written} benchmark rows (groups of at least ${MIN_BENCHMARK_N} stores).`);
  } finally { await sql.end(); }
}
