// The stores the daily tests pass visits (A/B test tracking brief, AB-03): every library store, that is
// every store with at least one capture users can see, less the block list (config/blocklist.txt) and
// the stores with a take-down request that was not rejected. Written as a CSV (host, platform) for the
// pass, which takes each store's platform to pace it with others on the same servers.
//
//   npm run ab-library                       writes ../data/ab-tests/library.csv
//   npm run ab-library -- --out <file>       somewhere else
//
// Then, in the repository root: npm run ab-pass -- --seed data/ab-tests/library.csv
// Environment: DATABASE_URL (platform/.env).

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import postgres from "postgres";
import { csvLine } from "../../src/csv.ts";
import { excludedHosts } from "./ab-import.ts";

export type LibraryStore = { host: string; platform: string | null };

/** Library stores, highest ranked first, each host once and without www. */
export async function libraryStores(sql: postgres.Sql, excluded: (host: string) => boolean): Promise<LibraryStore[]> {
  const rows = await sql`SELECT regexp_replace(lower(s.host), '^www\\.', '') AS host, s.platform
    FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL)
    ORDER BY s.rank NULLS LAST, s.host`;
  const seen = new Set<string>();
  const out: LibraryStore[] = [];
  for (const r of rows) {
    const host = String(r.host);
    if (seen.has(host) || excluded(host)) continue;
    seen.add(host);
    out.push({ host, platform: (r.platform as string | null) ?? null });
  }
  return out;
}

/** The CSV the tests pass reads (src/ab-pass.ts, --seed), written with the crawler's own CSV helper. */
export const libraryCsv = (stores: LibraryStore[]) => [csvLine(["host", "platform"]), ...stores.map((s) => csvLine([s.host, s.platform]))].join("\n") + "\n";

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const out = resolve(at >= 0 && args[at + 1] ? args[at + 1] : resolve(import.meta.dirname, "../../data/ab-tests/library.csv"));
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const blocklist = await readFile(resolve(import.meta.dirname, "../../config/blocklist.txt"), "utf8").catch(() => "");
    const stores = await libraryStores(sql, await excludedHosts(sql, blocklist));
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, libraryCsv(stores));
    const root = resolve(import.meta.dirname, "../..");
    const seed = relative(root, out);
    console.log(`Wrote ${stores.length} store(s) to ${out}`);
    console.log(`Next, in the repository root: npm run ab-pass -- --seed ${seed.startsWith("..") ? out : seed.replace(/\\/g, "/")}`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
