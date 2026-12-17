// Incoming approval from the command line (block-review brief, section 8; migration 0026).
//
// Every capture the importer brings in waits as 'pending' and is shown to nobody. The team approves
// in the app, page by page (/review/incoming). This script is the same approval for the cases the
// screen is not for: a first import into an empty database, a run someone checked another way, and
// a look at how much is waiting.
//
//   npm run approve -- --status
//       How many captures wait, how old the oldest is, run by run. Changes nothing.
//
//   npm run approve -- (--all | --run <label> | --host <store>) --by <name> [--note <text>] [--clean] [--apply]
//       Approve the waiting captures of everything, of one harvest run, or of one store.
//         --by <name>   who approves: written on every capture (reviewed_by). Required.
//         --clean       only the captures nothing was found on: no flag from the capture rules or
//                       anyone else waits on their blocks. The others stay for a person.
//         --apply       do it. Without it this is a dry run that says what it would approve.
//
// Approving here is the app's own approval (approveCapture in web/src/server/recapture.ts): the
// capture goes live if it is the newest approved one of its page, the reviews of the capture it
// replaces follow to it, and its store and page facts are published. Then the wall's set, the store
// design profiles and the benchmarks are rebuilt, since they read approved captures only (the app
// does the same by itself a little after an approval made there: web/src/server/design-rebuild.ts).
//
// It only approves. Rejecting a capture, sending a page for a retake and taking a live page down
// have checks a person answers, and are done in the app.

import { resolve } from "node:path";
import postgres from "postgres";
import { approveCapture, carriedLine, NOTHING_CARRIED } from "../../web/src/server/recapture.ts";
import { rebuildDesign } from "../../web/src/server/design-rebuild.ts";
import { refreshWall } from "./wall.js";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined; };
const n = (count: number) => count.toLocaleString("en-US");

/** A capture with a finding still waiting: a flag on one of its blocks nobody has decided. */
const FOUND = (sql: postgres.Sql) => sql`EXISTS (SELECT 1 FROM blocks b JOIN block_reviews r ON r.block_id = b.id
  WHERE b.capture_id = c.id AND r.status IN ('open', 'needs_person') AND r.action <> 'retake')`;

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    if (flag("status")) {
      const [t] = await sql`SELECT count(*)::int AS waiting, min(created_at) AS oldest, count(*) FILTER (WHERE ${FOUND(sql)})::int AS found
        FROM captures c WHERE c.review_status = 'pending'`;
      const days = t.oldest ? Math.floor((Date.now() - new Date(t.oldest as string).getTime()) / 86_400_000) : 0;
      console.log(t.waiting
        ? `${n(t.waiting)} capture(s) wait for approval (${n(t.found)} with something found on them). The oldest has waited ${days} day(s), since ${new Date(t.oldest as string).toISOString().slice(0, 10)}.`
        : "No capture waits for approval.");
      const runs = await sql`SELECT coalesce(c.import_run, '(no run)') AS run, count(*)::int AS captures, count(DISTINCT p.site_id)::int AS stores, min(c.created_at) AS since
        FROM captures c JOIN pages p ON p.id = c.page_id WHERE c.review_status = 'pending' GROUP BY 1 ORDER BY min(c.created_at)`;
      for (const r of runs) console.log(`  ${r.run}: ${n(r.captures)} page(s) of ${n(r.stores)} store(s), since ${new Date(r.since as string).toISOString().slice(0, 10)}`);
      const [s] = await sql`SELECT count(*) FILTER (WHERE review_status = 'approved')::int AS approved, count(*) FILTER (WHERE review_status = 'rejected')::int AS rejected,
        count(*) FILTER (WHERE review_status = 'retake')::int AS retake, (SELECT count(*)::int FROM pages WHERE live_capture_id IS NOT NULL) AS live, live_capture_drift() AS drift FROM captures`;
      console.log(`${n(s.live)} page(s) are live. Captures: ${n(s.approved)} approved, ${n(s.rejected)} rejected, ${n(s.retake)} sent for a retake.`);
      if (s.drift) console.log(`WARNING: ${n(s.drift)} page(s) have a live capture that is not their newest approved one. That should never happen: tell whoever looks after the database.`);
      return;
    }

    const all = flag("all"), run = option("run"), host = option("host")?.toLowerCase(), by = option("by")?.trim();
    if ([all, Boolean(run), Boolean(host)].filter(Boolean).length !== 1) throw new Error("say what to approve: --all, --run <label> or --host <store> (or --status to look)");
    if (!by) throw new Error("--by <name> is required: an approval says who made it");
    const note = option("note")?.trim() || null;
    // Oldest first within a page, so when several captures of one page are approved the newest ends up live and each carries from the one before.
    const waiting = await sql`SELECT c.id, s.host, p.url, c.import_run, ${FOUND(sql)} AS found
      FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
      WHERE c.review_status = 'pending' ${run ? sql`AND c.import_run = ${run}` : sql``} ${host ? sql`AND s.host = ${host}` : sql``}
      ORDER BY s.host, p.url, c.captured_at`;
    const take = flag("clean") ? waiting.filter((c) => !c.found) : waiting;
    const left = waiting.length - take.length;
    const stores = new Set(take.map((c) => c.host as string)).size;
    console.log(`${n(take.length)} waiting capture(s) of ${n(stores)} store(s)${run ? ` in run "${run}"` : host ? ` of ${host}` : ""}${flag("clean") ? `, nothing found on them (${n(left)} with findings left for a person)` : `, ${n(waiting.filter((c) => c.found).length)} of them with something found`}.`);
    if (!flag("apply")) { console.log("Dry run: nothing changed. Add --apply to approve them."); return; }
    if (!take.length) return;

    const carried = { ...NOTHING_CARRIED };
    let live = 0, withdrawn = 0;
    const failed: string[] = [];
    for (const c of take) {
      try {
        const done = await sql.begin((tx) => approveCapture(tx, c.id as string, { label: by }, note));
        if (!done) continue;
        if (done.live) live++;
        withdrawn += done.withdrawn;
        for (const k of Object.keys(carried) as (keyof typeof carried)[]) carried[k] += done.carried[k];
      } catch (e) {
        // Each capture is its own transaction: one that fails stays waiting and does not stop the rest.
        failed.push(`${c.host} ${c.url}`);
        console.error(`FAILED ${c.host} ${c.url}: ${(e as Error).message}`);
      }
    }
    console.log(`Approved ${n(take.length - failed.length)} capture(s) as ${by}: ${n(live)} page(s) now show them${carriedLine(carried) ? `, ${carriedLine(carried)}` : ""}${withdrawn ? `, ${n(withdrawn)} rule flag(s) of the replaced captures withdrawn` : ""}${failed.length ? `, ${failed.length} failed` : ""}.`);
    if (failed.length) process.exitCode = 1;
    // What users see changed: the wall's set, and the design data built from approved captures.
    await refreshWall(sql);
    const design = (await rebuildDesign(sql, { all: true }))!;
    console.log(design.busy
      ? "Another rebuild of the design metadata is running (the app's, after an approval): it will cover these too."
      : `Rebuilt design metadata: ${design.profiles} store profile(s), ${design.benchmarks} benchmark row(s). Next: \`npm run tag-blocks\` and \`npm run embed\` for the new blocks.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
