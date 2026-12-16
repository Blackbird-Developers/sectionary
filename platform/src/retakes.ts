// Page retakes for the crawler (migration 0022): the pages reviewers asked to be captured again, page by
// page, each with what the crawler should do differently this time (migration 0030).
//
// A reviewer presses "Retake page" in the app, or hides a blank, whole-page or cut-mid-section
// block, and a retake review waits in block_reviews. The crawl queue is a local SQLite file and
// deliberately knows nothing of Postgres (src/queue.ts), so this is the bridge: it reads what is
// waiting and plans it (web/src/lib/recipes.ts, planRetakes):
//   - which try at its page each retake is, counted since the page's last retake that worked, and
//     the recipe that try gets: what is wrong with the page decides it (wait longer and scroll slower
//     for a blank, look for popups again and hide the ones people marked for an overlay, cut the page
//     another way for a whole page or a cut mid-section), on top of the store's own recipe;
//   - a page whose two tries did not work waits for a person instead, in the review queue's Retakes;
//   - a store whose retakes keep failing waits a week or more before it is retaken (--all plans it).
//
//   npm run retakes                        the plan: page by page, the try and its recipe, and what waits
//   npm run retakes -- --plan retakes.json write it for the crawler and record it: each retake gets its
//                                          try and recipe, and the pages whose tries ran out wait for a
//                                          person. Then, from the repository root:
//                                            npm run crawl -- --retakes <that file>
//   npm run retakes -- --all               plan the stores that are cooling off too
//   npm run retakes -- --out retakes.csv   also write one line per page: host, url, issue, comment, asked_by, asked_at,
//                                          learner_note, marked, plan, recipe
//   npm run retakes -- --hosts             only the stores the plan captures, comma-separated
//
// Without --plan it changes nothing. A retake closes by itself when the importer brings in a capture
// of its page made after it was asked for (platform/src/import.ts); whether the new capture fixed the
// page is decided in Incoming (approved: it worked; rejected or retaken: it did not, and the next try
// gets the next recipe). A recipe that worked becomes the store's own (npm run recipes).
// The parts of a block the reviewer marked (block_reviews.regions) come with the page: what each is,
// what is wrong with it, and where on the page it was, in pixels down the page at that viewport.
// What the review learner knows about a store (its current lessons, learner_runs) is printed beside
// it, so whoever runs the retake sees what went wrong there before.
// Environment: DATABASE_URL (platform/.env).

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import type { RetakePlan } from "../../web/src/contracts/manifest.ts";
import { noteFor } from "../../web/src/lib/learner.ts";
import { planRetakes, recipeLine, type RetakePlanResult } from "../../web/src/lib/recipes.ts";
import { EXPLORE_WORDS, markedLines, type CaptureKey } from "../../web/src/lib/review-rules.ts";
import { latestLessons } from "../../web/src/server/learner-run.ts";
import { addExplore, pagesToPlan, recordPlan, storeFailures } from "../../web/src/server/retake-plan.ts";

export interface Retake {
  host: string; url: string; issue: string | null; comment: string | null; askedBy: string; askedAt: string;
  /** The parts of the page's blocks reviewers marked, a line each (regionLine); empty when none were. */
  marked: string[];
  /** What the plan does with the page: "try 2", "person" (its tries ran out) or "cooling until 2026-12-09"; null before it is planned. */
  plan?: string | null;
  /** The planned try's recipe, in words. */
  recipe?: string | null;
}

/** The marked parts of one waiting retake, in words (lib/review-rules.ts, which the review learner reads them with too). */
export { markedLines };

/** The stores to recapture, most pages waiting first, each with its pages. */
export function byStore(retakes: Retake[]): { host: string; pages: Retake[] }[] {
  const stores = new Map<string, Retake[]>();
  for (const r of retakes) stores.set(r.host, [...(stores.get(r.host) ?? []), r]);
  return [...stores].map(([host, pages]) => ({ host, pages })).sort((a, b) => b.pages.length - a.pages.length || a.host.localeCompare(b.host));
}

/** The crawl that recaptures whole stores (run from the repository root): what --hosts is for. */
export const crawlCommand = (hosts: string[]) => `npm run crawl -- --hosts ${hosts.join(",")} --recapture`;

/** The crawl that takes a plan's pages, and only those, each with its recipe (run from the repository root). */
export const planCommand = (file: string) => `npm run crawl -- --retakes ${/\s/.test(file) ? `"${file}"` : file}`;

/** What the plan does with each page, by "host\nurl": the try and its recipe, a person, or the store's wait. */
export function planWords(plan: RetakePlanResult): Map<string, { plan: string; recipe: string | null }> {
  const out = new Map<string, { plan: string; recipe: string | null }>();
  for (const p of plan.pages) out.set(`${p.host}\n${p.url}`, { plan: `try ${p.attempt}`, recipe: recipeLine(p.recipe) });
  for (const p of plan.people) out.set(`${p.host}\n${p.url}`, { plan: "person", recipe: null });
  return out;
}

const cell = (value: string | null | undefined) => (value == null ? "" : /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
/** One line per page, with a header: host, url, issue, comment, asked_by, asked_at, learner_note, marked (the marked parts, " | " between them), plan, recipe. */
export function toCsv(retakes: Retake[], note: (host: string) => string | null = () => null): string {
  return ["host,url,issue,comment,asked_by,asked_at,learner_note,marked,plan,recipe",
    ...retakes.map((r) => [r.host, r.url, r.issue, r.comment, r.askedBy, r.askedAt, note(r.host), r.marked.join(" | ") || null, r.plan, r.recipe].map(cell).join(","))].join("\n") + "\n";
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const rows = await sql`SELECT capture_key->>'host' AS host, capture_key->>'url' AS url, capture_key, issue, comment, reviewer_label, created_at, regions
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
    const now = new Date();
    const toPlan = await pagesToPlan(sql);
    const plan = planRetakes(toPlan, await storeFailures(sql, now), now, { ignoreCooling: args.includes("--all") });
    await addExplore(sql, toPlan, plan.pages);
    const words = planWords(plan);
    const coolingUntil = new Map(plan.cooling.map((c) => [c.host, c.until.slice(0, 10)]));
    for (const r of retakes) {
      const w = words.get(`${r.host}\n${r.url}`);
      r.plan = w?.plan ?? (coolingUntil.has(r.host) ? `cooling until ${coolingUntil.get(r.host)}` : null);
      r.recipe = w?.recipe ?? null;
    }
    const planned = new Set(plan.pages.map((p) => p.host));
    if (args.includes("--hosts")) { console.log(byStore(retakes).map((s) => s.host).filter((h) => planned.has(h)).join(",")); return; }
    const [{ waiting }] = await sql`SELECT count(DISTINCT (capture_key->>'host', capture_key->>'url'))::int AS waiting FROM block_reviews WHERE action = 'retake' AND status = 'needs_person'`;
    if (!retakes.length) {
      console.log(`No page retakes are waiting for the crawler.${waiting ? ` ${waiting} page(s) wait for a person in the review queue (Retakes).` : ""}`);
      return;
    }
    // Before migration 24 is applied there is no table: the retakes still print, without notes.
    const learned = await latestLessons(sql).catch(() => null);
    const note = (host: string) => noteFor(learned, host);
    const byPage = new Map(plan.pages.map((p) => [`${p.host}\n${p.url}`, p]));
    const people = new Map(plan.people.map((p) => [`${p.host}\n${p.url}`, p.failed]));
    const file = option("plan");
    console.log(`${retakes.length} page(s) of ${byStore(retakes).length} store(s) have a retake waiting. The plan: ${plan.pages.length} to capture again, ${plan.people.length} for a person, ${retakes.length - plan.pages.length - plan.people.length} waiting while their store cools off.`);
    for (const s of byStore(retakes)) {
      console.log(`\n${s.host}${coolingUntil.has(s.host) ? `  (cooling off until ${coolingUntil.get(s.host)}: its retakes keep failing)` : ""}`);
      const n = note(s.host);
      if (n) console.log(`  learner: ${n}`);
      for (const p of s.pages) {
        console.log(`  ${p.url}\n    ${p.issue ?? "retake"}${p.comment ? `: ${p.comment}` : ""} (${p.askedBy}, ${p.askedAt.slice(0, 10)})`);
        for (const m of p.marked) console.log(`    marked: ${m}`);
        const planPage = byPage.get(`${p.host}\n${p.url}`);
        if (planPage) console.log(`    ${planPage.why}\n    recipe: ${recipeLine(planPage.recipe)}${planPage.explore ? `\n    then looks for ${EXPLORE_WORDS[planPage.explore]} it links to (${planPage.known?.length ?? 0} known page(s) left out)` : ""}`);
        else if (p.plan === "person") console.log(`    ${people.get(`${p.host}\n${p.url}`)} tries did not fix it: it goes to a person (the review queue's Retakes), not the crawler${file ? "" : ", with --plan"}`);
      }
    }
    if (waiting) console.log(`\n${waiting} page(s) already wait for a person in the review queue (Retakes).`);
    const out = option("out");
    if (out) { await writeFile(resolve(out), toCsv(retakes, note)); console.log(`\nWrote ${retakes.length} line(s) to ${resolve(out)}.`); }
    if (!file) {
      if (plan.pages.length || plan.people.length) console.log(`\nNothing was changed. To hand the plan to the crawler: npm run retakes -- --plan retakes.json`);
      return;
    }
    const written: RetakePlan = { version: 1, madeAt: now.toISOString(), pages: plan.pages };
    await writeFile(resolve(file), JSON.stringify(written, null, 2) + "\n");
    const done = await recordPlan(sql, plan);
    console.log(`\nWrote the plan for ${plan.pages.length} page(s) to ${resolve(file)}; ${done.planned} retake(s) carry their try and recipe now.`);
    if (done.escalated) console.log(`${done.escalated} retake(s) of ${plan.people.length} page(s) wait for a person now.`);
    if (plan.pages.length) console.log(`To capture them, from the repository root:\n  ${planCommand(resolve(file))}\nThen import the new captures (npm run import) and decide them in Incoming: each retake closes when its page's new capture arrives, and the decision says whether it worked.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
