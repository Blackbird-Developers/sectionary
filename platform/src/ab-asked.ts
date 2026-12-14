// "Can picture" answers for the crawler (Ben, 10 Dec 2026). On /review/ab a person opens each live A/B test, finds
// where its change shows, and answers "Can picture" with the page and, in their own words, where on it
// (ab_test_reviews, migration 0043). The crawler knows nothing of Postgres (src/queue.ts), so this is the bridge, as
// retakes.ts is for retakes: it reads the newest answer of each test still live and, for the "Can picture" ones,
// writes the store, the tool's id of the test, the page and the words to a file that `ab-capture --asked` reads
// (src/ab-capture-plan.ts AskedPage, planAsked). Since migration 0047 an answer may also name the part of the page
// the reviewer clicked and bring their pictures of each version: the file carries the part, and where each picture is
// kept in the private bucket of review pictures, which the crawler's task may read (ops/aws/ab-pictures-setup.sh).
//
//   npm run ab-asked                          the answers, printed: store, test, page, words
//   npm run ab-asked -- --out <file>          also written for the crawler; then, from the repository root:
//                                               npm run ab-capture -- --asked <file>
//
// It changes nothing. A test whose newest answer was taken back, changed to "Can't picture", or that its store's
// newest read did not find live (status 'live' and misses 0, as the board's `live`) is left out.
// Environment: DATABASE_URL (platform/.env).

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import postgres from "postgres";

/** The private bucket of reviewers' pictures (web/src/server/ab-review.ts AB_PICTURES_BUCKET). */
export const picturesBucket = () => process.env.AB_PICTURES_BUCKET?.trim() || "sectionary-ab-pictures-944851228389";

/** One answer, in the shape src/ab-capture-plan.ts readAsked takes. */
export type AskedRow = {
  host: string;
  experimentId: string;
  url: string;
  note: string | null;
  at: string;
  /** The answer's id: the crawler's ledger lines name it, and ab-outcomes keeps how each run went for it. */
  answerId: string;
  /** The part the reviewer clicked (web/src/lib/ab-review.ts AbPart), when they did. */
  part: Record<string, unknown> | null;
  /** The reviewer's pictures: the version's id and where the picture is kept in the bucket. */
  pictures: { versionId: string; key: string }[];
};

/** The newest answer of each live test, where it is "Can picture" with a page. */
export async function askedIn(sql: postgres.Sql): Promise<AskedRow[]> {
  const rows = await sql`
    SELECT e.host, e.tool_id, a.id, a.page_url, a.note, a.part, a.created_at,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('versionId', p.variation_tool_id, 'key', p.s3_key) ORDER BY p.created_at, p.id), '[]'::jsonb)
        FROM ab_review_pictures p WHERE p.id = ANY(a.pictures)) AS pictures
    FROM (
      SELECT DISTINCT ON (experiment_id) id, experiment_id, verdict, page_url, note, part, pictures, created_at
      FROM ab_test_reviews WHERE undone_at IS NULL AND experiment_id IS NOT NULL
      ORDER BY experiment_id, created_at DESC, id DESC
    ) a
    JOIN ab_experiments e ON e.id = a.experiment_id
    WHERE a.verdict = 'can' AND a.page_url IS NOT NULL AND e.status = 'live' AND e.misses = 0
    ORDER BY a.created_at, e.host`;
  return rows.map((r) => ({
    host: String(r.host), experimentId: String(r.tool_id), url: String(r.page_url), note: r.note == null ? null : String(r.note), at: new Date(r.created_at as string).toISOString(),
    answerId: String(r.id),
    part: r.part && typeof r.part === "object" && !Array.isArray(r.part) ? (r.part as Record<string, unknown>) : null,
    pictures: Array.isArray(r.pictures) ? (r.pictures as { versionId: string; key: string }[]) : [],
  }));
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const i = args.indexOf("--out");
  const file = i >= 0 ? args[i + 1] : undefined;
  if (i >= 0 && !file) throw new Error("--out needs a file, such as --out ../data/ab-tests/asked.json");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const asked = await askedIn(sql);
    console.log(`"Can picture" answers of live tests: ${asked.length}.`);
    for (const a of asked) {
      const extra = [a.part ? `the part: ${a.part.type} #${a.part.index}` : "", a.pictures.length ? `${a.pictures.length} picture(s)` : ""].filter(Boolean).join(", ");
      console.log(`  ${a.host} · ${a.experimentId} · ${a.url}${a.note ? ` · "${a.note.replace(/\s+/g, " ").slice(0, 120)}"` : ""}${extra ? ` · ${extra}` : ""}`);
    }
    if (file) {
      await mkdir(dirname(resolve(file)), { recursive: true });
      await writeFile(resolve(file), JSON.stringify({ version: 2, madeAt: new Date().toISOString(), picturesBucket: picturesBucket(), asked }, null, 2) + "\n");
      console.log(`\nWrote them to ${resolve(file)}. To picture them, from the repository root:\n  npm run ab-capture -- --asked ${resolve(file)}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
