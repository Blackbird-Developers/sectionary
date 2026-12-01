// Page retakes for the crawler (migration 0022): the pages reviewers asked to be captured again.
//
// A reviewer presses "Retake page" in the app, or hides a blank, whole-page or cut-mid-section
// block, and a retake review waits in block_reviews. The crawl queue is a local SQLite file and
// deliberately knows nothing of Postgres (src/queue.ts), so this is the bridge: it reads what is
// waiting and hands the crawler its stores.
//
//   npm run retakes                        what is waiting, by store, and the crawl command for it
//   npm run retakes -- --out retakes.csv   also write one line per page: host, url, issue, comment, asked_by, asked_at, learner_note, marked
//   npm run retakes -- --hosts             only the stores, comma-separated, for
//                                          npm run crawl -- --hosts "$(npm run -s retakes -- --hosts)" --recapture
//
// It changes nothing. The crawler recaptures a store, not a page (--recapture starts the store over).
// A retake closes by itself when the importer brings in a capture of that page made after it was
// asked for (platform/src/import.ts); one whose page the new crawl did not pick stays open until a
// reviewer answers it in the queue (K, "no retake needed").
// The parts of a block the reviewer marked (block_reviews.regions) come with the page: what each is,
// what is wrong with it, and where on the page it was, in pixels down the page at that viewport, so
// whoever runs the retake knows where to look in the new capture.
// What the review learner knows about a store (its current lessons, learner_runs) is printed beside
// it, so whoever runs the retake sees what went wrong there before.
// Environment: DATABASE_URL (platform/.env).

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { noteFor } from "../../web/src/lib/learner.ts";
import { regionLine, type CaptureKey, type ReviewRegion } from "../../web/src/lib/review-rules.ts";
import { latestLessons } from "../../web/src/server/learner-run.ts";

export interface Retake {
  host: string; url: string; issue: string | null; comment: string | null; askedBy: string; askedAt: string;
  /** The parts of the page's blocks reviewers marked, a line each (regionLine); empty when none were. */
  marked: string[];
}

/** The marked parts of one waiting retake, in words, placed on the page by where its block sat. Parts with no place to give (a malformed row) are left out. */
export function markedLines(regions: unknown, key: Partial<CaptureKey> | null): string[] {
  if (!Array.isArray(regions) || !key || typeof key.top !== "number" || typeof key.height !== "number") return [];
  const at = { viewport: key.viewport ?? "desktop", top: key.top, height: key.height };
  return (regions as ReviewRegion[]).filter((r) => r && [r.x, r.y, r.w, r.h].every((n) => typeof n === "number")).map((r) => regionLine(r, at));
}

/** The stores to recapture, most pages waiting first, each with its pages. */
export function byStore(retakes: Retake[]): { host: string; pages: Retake[] }[] {
  const stores = new Map<string, Retake[]>();
  for (const r of retakes) stores.set(r.host, [...(stores.get(r.host) ?? []), r]);
  return [...stores].map(([host, pages]) => ({ host, pages })).sort((a, b) => b.pages.length - a.pages.length || a.host.localeCompare(b.host));
}

/** The crawl that recaptures them (run from the repository root). */
export const crawlCommand = (hosts: string[]) => `npm run crawl -- --hosts ${hosts.join(",")} --recapture`;

const cell = (value: string | null) => (value == null ? "" : /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
/** One line per page, with a header: host, url, issue, comment, asked_by, asked_at, learner_note, marked (the marked parts, " | " between them). */
export function toCsv(retakes: Retake[], note: (host: string) => string | null = () => null): string {
  return ["host,url,issue,comment,asked_by,asked_at,learner_note,marked",
    ...retakes.map((r) => [r.host, r.url, r.issue, r.comment, r.askedBy, r.askedAt, note(r.host), r.marked.join(" | ") || null].map(cell).join(","))].join("\n") + "\n";
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    // regions through to_jsonb: a database before migration 0025 has no such column, and answers null.
    const rows = await sql`SELECT capture_key->>'host' AS host, capture_key->>'url' AS url, capture_key, issue, comment, reviewer_label, created_at,
        to_jsonb(block_reviews)->'regions' AS regions
      FROM block_reviews WHERE action = 'retake' AND status = 'open' ORDER BY created_at, id`;
    // One line per page: two reviewers asking for the same page is one retake, the first one's reason, with the parts either marked.
    const seen = new Map<string, Retake>();
    const retakes: Retake[] = [];
    for (const r of rows) {
      const key = `${r.host}\n${r.url}`;
      const marked = markedLines(r.regions, r.capture_key as Partial<CaptureKey>);
      const first = seen.get(key);
      if (first) { first.marked.push(...marked.filter((m) => !first.marked.includes(m))); continue; }
      const retake: Retake = { host: r.host, url: r.url, issue: r.issue, comment: r.comment, askedBy: r.reviewer_label, askedAt: (r.created_at as Date).toISOString(), marked };
      seen.set(key, retake);
      retakes.push(retake);
    }
    const stores = byStore(retakes);
    if (args.includes("--hosts")) { console.log(stores.map((s) => s.host).join(",")); return; }
    if (!retakes.length) { console.log("No page retakes are waiting."); return; }
    // Before migration 24 is applied there is no table: the retakes still print, without notes.
    const learned = await latestLessons(sql).catch(() => null);
    const note = (host: string) => noteFor(learned, host);
    console.log(`${retakes.length} page(s) of ${stores.length} store(s) are waiting for a retake:`);
    for (const s of stores) {
      console.log(`\n${s.host}`);
      const n = note(s.host);
      if (n) console.log(`  learner: ${n}`);
      for (const p of s.pages) {
        console.log(`  ${p.url}\n    ${p.issue ?? "retake"}${p.comment ? `: ${p.comment}` : ""} (${p.askedBy}, ${p.askedAt.slice(0, 10)})`);
        for (const m of p.marked) console.log(`    marked: ${m}`);
      }
    }
    const out = option("out");
    if (out) { await writeFile(resolve(out), toCsv(retakes, note));console.log(`\nWrote ${retakes.length} line(s) to ${resolve(out)}.`); }
    console.log(`\nTo recapture them, from the repository root:\n  ${crawlCommand(stores.map((s) => s.host))}\nThen import the new captures (npm run import): each retake closes when its page's new capture arrives.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
