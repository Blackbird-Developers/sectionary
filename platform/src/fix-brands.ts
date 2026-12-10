// Store names already stored after a subdomain (web/src/lib/brand.ts): store.duolingo.com was saved as "store",
// us.boden.com as "us", store-usa.arduino.cc as "store-usa". The importer names new stores right; this fixes the
// stored ones.
//
//   npm run fix-brands             # dry run: every name it would change, writes nothing
//   npm run fix-brands -- --write  # store the new names
//
// Only a name the importer made is touched: one that is still the host's first label (or empty). A name someone
// typed in by hand is left alone. The store's title and its pages' titles decide a subdomain that is a brand of its
// own (athleta.gap.com stays "athleta"), and one that may be is left alone unless a title names the domain.

import { resolve } from "node:path";
import postgres from "postgres";
import { brandOf, domainLabels, isGenericSubdomain, titlesName } from "../../web/src/lib/brand.ts";

export type BrandRow = { id: string; host: string; brand: string | null; titles: (string | null)[] };

/** The name each store should have, for those whose stored name the importer made and that would change. */
export function brandFixes(rows: BrandRow[]): { id: string; host: string; from: string | null; to: string }[] {
  const fixes = [];
  for (const r of rows) {
    const first = r.host.toLowerCase().split(".")[0];
    if (r.brand && r.brand !== first) continue;
    // A subdomain that may be a brand of its own (athleta.gap.com, coffeeclub.unionroasted.com) is renamed only when a
    // title names the domain: without a title to say so, the name it has is the safer one to keep.
    const labels = domainLabels(r.host);
    if (labels.length > 1 && !isGenericSubdomain(labels[0]) && !titlesName(r.titles, labels.at(-1)!)) continue;
    const to = brandOf(r.host, r.titles);
    if (to !== r.brand) fixes.push({ id: r.id, host: r.host, from: r.brand, to });
  }
  return fixes;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const write = process.argv.includes("--write");
  const sql = postgres(url, { max: 1 });
  try {
    // The store's title first (its home page's), then its pages' own.
    const rows = await sql<BrandRow[]>`SELECT s.id::text AS id, s.host, s.brand,
        array_prepend(s.title, coalesce(array_agg(p.title) FILTER (WHERE p.title IS NOT NULL), '{}')) AS titles
      FROM sites s LEFT JOIN pages p ON p.site_id = s.id GROUP BY s.id`;
    const fixes = brandFixes(rows);
    for (const f of fixes) console.log(`${f.host.padEnd(40)} ${(f.from ?? "(none)").padEnd(20)} -> ${f.to}`);
    console.log(`${fixes.length} of ${rows.length} stores ${write ? "renamed" : "would be renamed (dry run: --write to store them)"}`);
    if (!write || fixes.length === 0) return;
    await sql.begin(async (tx) => {
      for (const f of fixes) await tx`UPDATE sites SET brand = ${f.to}, updated_at = now() WHERE id = ${f.id}`;
    });
    // Every web server drops its cached lists (migration 0041), so the Sites page shows the new names at once.
    const [{ seq }] = await sql`SELECT to_regclass('public.content_changes') IS NOT NULL AS seq`;
    if (seq) await sql`SELECT nextval('content_changes')`;
  } finally { await sql.end(); }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
