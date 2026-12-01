// Page retakes for the crawler (migration 0022): the pages reviewers asked to be captured again.
//
// A reviewer presses "Retake page" in the app, or hides a blank, whole-page or cut-mid-section
// block, and a retake review waits in block_reviews. The crawl queue is a local SQLite file and
// deliberately knows nothing of Postgres (src/queue.ts), so this is the bridge: it reads what is
// waiting and hands the crawler its stores.
//
//   npm run retakes                        what is waiting, by store, and the crawl command for it
//   npm run retakes -- --out retakes.csv   also write one line per page: host, url, issue, comment, asked_by, asked_at, learner_note
//   npm run retakes -- --hosts             only the stores, comma-separated, for
//                                          npm run crawl -- --hosts "$(npm run -s retakes -- --hosts)" --recapture
//
// It changes nothing. The crawler recaptures a store, not a page (--recapture starts the store over).
// A retake closes by itself when the importer brings in a capture of that page made after it was
// asked for (platform/src/import.ts); one whose page the new crawl did not pick stays open until a
// reviewer answers it in the queue (K, "no retake needed").
// What the review learner knows about a store (npm run learn, docs/lessons/lessons.json) is printed
// beside it, so whoever runs the retake sees what went wrong there before.
// Environment: DATABASE_URL (platform/.env).

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { noteFor, type Lessons } from "./learn-core.js";

export interface Retake { host: string; url: string; issue: string | null; comment: string | null; askedBy: string; askedAt: string }

/** The stores to recapture, most pages waiting first, each with its pages. */
export function byStore(retakes: Retake[]): { host: string; pages: Retake[] }[] {
  const stores = new Map<string, Retake[]>();
  for (const r of retakes) stores.set(r.host, [...(stores.get(r.host) ?? []), r]);
  return [...stores].map(([host, pages]) => ({ host, pages })).sort((a, b) => b.pages.length - a.pages.length || a.host.localeCompare(b.host));
}

/** The crawl that recaptures them (run from the repository root). */
export const crawlCommand = (hosts: string[]) => `npm run crawl -- --hosts ${hosts.join(",")} --recapture`;

const cell = (value: string | null) => (value == null ? "" : /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
/** One line per page, with a header: host, url, issue, comment, asked_by, asked_at, learner_note. */
export function toCsv(retakes: Retake[], note: (host: string) => string | null = () => null): string {
  return ["host,url,issue,comment,asked_by,asked_at,learner_note", ...retakes.map((r) => [r.host, r.url, r.issue, r.comment, r.askedBy, r.askedAt, note(r.host)].map(cell).join(","))].join("\n") + "\n";
}

/** The learner's lessons (npm run learn), when there are any. */
async function lessons(): Promise<Lessons | null> {
  try { return JSON.parse(await readFile(resolve(import.meta.dirname, "../../docs/lessons/lessons.json"), "utf8")) as Lessons; } catch { return null; }
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const rows = await sql`SELECT capture_key->>'host' AS host, capture_key->>'url' AS url, issue, comment, reviewer_label, created_at
      FROM block_reviews WHERE action = 'retake' AND status = 'open' ORDER BY created_at, id`;
    // One line per page: two reviewers asking for the same page is one retake, the first one's reason.
    const seen = new Set<string>();
    const retakes: Retake[] = [];
    for (const r of rows) {
      const key = `${r.host}\n${r.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      retakes.push({ host: r.host, url: r.url, issue: r.issue, comment: r.comment, askedBy: r.reviewer_label, askedAt: (r.created_at as Date).toISOString() });
    }
    const stores = byStore(retakes);
    if (args.includes("--hosts")) { console.log(stores.map((s) => s.host).join(",")); return; }
    if (!retakes.length) { console.log("No page retakes are waiting."); return; }
    const learned = await lessons();
    const note = (host: string) => noteFor(learned, host);
    console.log(`${retakes.length} page(s) of ${stores.length} store(s) are waiting for a retake:`);
    for (const s of stores) {
      console.log(`\n${s.host}`);
      const n = note(s.host);
      if (n) console.log(`  learner: ${n}`);
      for (const p of s.pages) console.log(`  ${p.url}\n    ${p.issue ?? "retake"}${p.comment ? `: ${p.comment}` : ""} (${p.askedBy}, ${p.askedAt.slice(0, 10)})`);
    }
    const out = option("out");
    if (out) { await writeFile(resolve(out), toCsv(retakes, note));console.log(`\nWrote ${retakes.length} line(s) to ${resolve(out)}.`); }
    console.log(`\nTo recapture them, from the repository root:\n  ${crawlCommand(stores.map((s) => s.host))}\nThen import the new captures (npm run import): each retake closes when its page's new capture arrives.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
