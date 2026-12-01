// The review learner, by hand. The app runs it once a day by itself (web/src/server/learner-daily.ts);
// this runs the same code now (web/src/server/learner-run.ts). What it learns: web/src/lib/learner.ts.
// It reads the team's decisions and writes only a learner_runs row (migration 24).
//
//   npm run learn                learn now from the decisions not read yet
//   npm run learn -- --dry-run   what it would read, and the estimated cost; writes nothing
//   npm run learn -- --fresh     forget the lessons and learn again from every decision
//   npm run learn -- --status    the last runs, and what the lessons hold
//   npm run learn -- --md FILE   write the current lessons as Markdown, to share
//
// Environment: DATABASE_URL (platform/.env); ANTHROPIC_API_KEY (platform/.env or the root .env).
// LEARN_MODEL (default claude-sonnet-5-5), LEARN_MAX_COST_USD (default 3 a run), LEARN_MAX_DECISIONS
// (default 400 a run; the rest wait for the next).

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { renderMarkdown } from "../../web/src/lib/learner.ts";
import { latestLessons, recentRuns, runLearner } from "../../web/src/server/learner-run.ts";

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  try { process.loadEnvFile(resolve(import.meta.dirname, "../../.env")); } catch {}
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(`--${name}`);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 2, prepare: false, onnotice: () => {} });
  try {
    if (flag("status") || option("md")) {
      const lessons = await latestLessons(sql);
      const md = option("md");
      if (md) {
        if (!lessons) { console.log("Nothing learned yet: run npm run learn first."); return; }
        await writeFile(resolve(md), renderMarkdown(lessons));
        console.log(`Wrote the lessons to ${resolve(md)}.`);
        return;
      }
      for (const r of await recentRuns(sql, 10)) {
        console.log(`${r.startedAt.slice(0, 16).replace("T", " ")}  ${r.trigger.padEnd(6)} ${r.status.padEnd(8)} ${String(r.decisionsRead).padStart(4)} decisions  $${r.usd.toFixed(2)}  ${(r.message ?? "").slice(0, 100)}`);
      }
      if (lessons) console.log(`\nLessons: ${lessons.causes.length} causes, ${lessons.storeNotes.length} store notes, ${lessons.teamRules.length} team rules, ${lessons.taggerFixes.length} tagger fixes, ${lessons.questions.length} questions, from ${lessons.learnedFrom} decisions read.`);
      else console.log("\nNothing learned yet.");
      return;
    }
    const result = await runLearner(sql, { trigger: "manual", dryRun: flag("dry-run"), fresh: flag("fresh"), log: (line) => console.log(line) });
    if (result.status !== "dry-run") console.log(`${result.status}: read ${result.read} decisions for $${result.usd.toFixed(2)}. Staff can read the lessons at /review/lessons.`);
    if (result.status === "failed") process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
