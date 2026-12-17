// A/B pictures now or later (migration 0051, docs/CRAWLER-AWS.md "A/B pictures"): the run that takes the queued "Can
// picture" answers of /review/ab, pictures them, and puts the pictures into Blimp, moving each answer's job on as it
// goes, so its card can show it. The dispatcher (retake-dispatch.ts) starts it in AWS as the sectionary-crawler task the
// moment an answer is queued; it can also be run by hand, from the Crawler workflow.
//
//   npm run ab-run                     open a run (unless one is going) and work until nothing is queued
//   npm run ab-run -- --run <id>       the run the dispatcher opened
//   npm run ab-run -- --linger 120     seconds to wait for more answers before ending (default 120)
//
// Each round does what the commands did by hand, for the answers queued only:
//   1. reads the stores' tests (ab-pass, which leaves out a store it read today already) and imports them (ab-import);
//   2. pictures the answers (ab-capture --asked) into a folder of its own under data/ab-runs/, so it has its own lock
//      and runs beside a long crawl. It shares data/'s ledger (--beside), so a store's pages and visits a day hold
//      whichever run makes them;
//   3. uploads the pictures it kept (image-process) and imports them (import --run "ab-capture <day>"), where the pages
//      wait in Incoming;
//   4. keeps Blimp's own finding of a broken test (ab-broken) and how each answer went (ab-outcomes), for its card.
// An answer whose store has had its visits for the day waits for the next night; one whose page another test of the
// round took goes in the next round. Then the run waits up to --linger seconds for the next answer before ending.
// Environment: DATABASE_URL (platform/.env, or the task's secret).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import {
  AB_TABLES, claimPictures, endPicture, movePictures, requeuePicture, waitLonger, type AbJobRow,
} from "../../web/src/server/ab-jobs.ts";
import { finishRun, heartbeat, openRun, queuedCount } from "../../web/src/server/retake-jobs.ts";
import type { AskedState } from "../../src/ab-capture-plan.ts";
import { readScripts, REPO, runSteps, type Step } from "../../ops/crawler/run.ts";
import { askedIn, picturesBucket, type AskedRow } from "./ab-asked.js";
import { AB_ESTIMATE, pictureSeconds } from "./ab-run-times.js";

type Sql = postgres.Sql;

/** The day's run label in Incoming, as ab-capture's own next steps give it. */
export const abRunLabel = (now: Date) => `ab-capture ${now.toISOString().slice(0, 10)}`;

/** Where a round's captures go, under the repository: data/ab-runs/<time>-<run>-<round>. */
export const abRoundFolder = (now: Date, runId: string, round: number) =>
  path.join("data", "ab-runs", `${now.toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${runId.slice(0, 8)}-${round}`);

/**
 * The answers as ab-capture --asked reads them. Each is counted from when it was asked for this time, so a person's
 * Try again is a new try; and one whose versions Blimp does not all show is pictured whatever an earlier run made.
 */
export function askedFile(asked: readonly AskedRow[], jobs: readonly AbJobRow[], now: Date) {
  const requested = new Map(jobs.map((j) => [j.reviewId, j.requestedAt]));
  return { version: 2, madeAt: now.toISOString(), picturesBucket: picturesBucket(), asked: asked.map((a) => ({ ...a, at: requested.get(a.answerId) ?? a.at, fresh: true })) };
}

/** A ledger's line about an answer (src/ab-capture-plan.ts CaptureTry). */
export type AnswerTry = { at: string; outcome: string; reason: string; visits: number };

/** The newest line of each answer since `since`, from the ledger's text, read leniently. */
export function triesOf(ledger: string, since: string): Map<string, AnswerTry> {
  const out = new Map<string, AnswerTry>();
  for (const raw of ledger.split(/\r?\n/)) {
    if (!raw.includes('"answer"')) continue;
    try {
      const l = JSON.parse(raw) as Record<string, unknown>;
      if (typeof l.answer !== "string" || typeof l.at !== "string" || typeof l.outcome !== "string" || l.at < since) continue;
      if ((out.get(l.answer)?.at ?? "") > l.at) continue;
      out.set(l.answer, { at: l.at, outcome: l.outcome, reason: typeof l.reason === "string" ? l.reason : "", visits: typeof l.visits === "number" ? l.visits : 0 });
    } catch { /* a line cut short */ }
  }
  return out;
}

/** What becomes of a job after the capture: `kept` waits for its pictures to be in Blimp first. */
export type Fate = { end: "kept" | "done" | "failed" | "later" | "again"; note: string | null };

/** From the plan's word for an answer and its line in the ledger. */
export function fateOf(state: AskedState | undefined, tried: AnswerTry | undefined): Fate {
  if (!state) return { end: "failed", note: "Nothing came of the run for this test." };
  switch (state.state) {
    case "again": return { end: "again", note: null };
    case "later": case "today": return { end: "later", note: state.note };
    case "pictured": return { end: "done", note: "Every version has its picture already." };
    case "skipped": return { end: "done", note: null };
    case "asked": break;
    default: return { end: "failed", note: state.note ?? "Blimp could not picture it." };
  }
  if (!tried) return { end: "failed", note: "The run ended before it got to this test." };
  if (tried.outcome === "pictured" || tried.outcome === "partly") return { end: "kept", note: null };
  if (tried.outcome === "failed") return { end: "failed", note: `The page could not be captured${tried.reason ? `: ${tried.reason.replace(/\s+/g, " ").slice(0, 160)}` : "."}` };
  // Not its own doing: another test's safety check had stopped the run before its turn.
  if (tried.outcome === "skipped" && !tried.visits && /^pinning stopped for this run/.test(tried.reason)) return { end: "later", note: "A safety check stopped the run before its turn." };
  return { end: "done", note: null };
}

/** The answers whose test has a picture of every version in Blimp already. */
export async function picturedIn(sql: Sql, reviewIds: readonly string[]): Promise<Set<string>> {
  if (!reviewIds.length) return new Set();
  const rows = await sql`SELECT a.id, t.variations, t.pictured FROM ab_test_reviews a JOIN ab_tests_review t ON t.id = a.experiment_id
    WHERE a.id = ANY(${`{${reviewIds.join(",")}}`}::uuid[])`;
  return new Set(rows.filter((r) => {
    const versions = Array.isArray(r.variations) ? (r.variations as { id?: unknown }[]).map((v) => String(v.id)) : [];
    const pictured = new Set(Array.isArray(r.pictured) ? r.pictured.map(String) : []);
    return versions.length > 0 && versions.every((v) => pictured.has(v));
  }).map((r) => r.id as string));
}

/** Whether a folder holds a capture: <folder>/<host>/<page>/manifest.json. */
export function holdsCaptures(folder: string): boolean {
  const dirs = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => path.join(dir, e.name)) : []);
  return dirs(folder).some((host) => dirs(host).some((page) => existsSync(path.join(page, "manifest.json"))));
}

/** What runs a round's commands: npm's scripts, as a person would (ops/crawler/run.ts); the tests give their own. */
export type RunSteps = (steps: Step[]) => Promise<number>;

/** One round: the jobs it took, each ended, put back for the night, or back in the queue for the next round. */
export async function round(sql: Sql, runId: string, jobs: AbJobRow[], n: number, stopping: () => boolean, steps: RunSteps, repo = REPO): Promise<void> {
  const now = new Date();
  const answers = new Map((await askedIn(sql)).map((a) => [a.answerId, a]));
  const pictured = await picturedIn(sql, jobs.map((j) => j.reviewId));
  let going: { job: AbJobRow; ask: AskedRow }[] = [];
  for (const job of jobs) {
    const ask = answers.get(job.reviewId);
    if (!ask) await endPicture(sql, job.id, "failed", "The answer was changed, or the test has finished.");
    else if (pictured.has(job.reviewId)) await endPicture(sql, job.id, "done", "Every version has its picture already.");
    else going.push({ job, ask });
  }
  if (!going.length) return;
  const failAll = async (note: string) => { for (const g of going) await endPicture(sql, g.job.id, "failed", note); };
  const jobIds = () => going.map((g) => g.job.id);
  const broke = (code: number, what: string) => (stopping() ? "The run was stopped. Press Try again." : `${what} did not finish (exit code ${code}).`);

  const perStore = [...going.reduce((m, g) => m.set(g.ask.host, (m.get(g.ask.host) ?? 0) + 1), new Map<string, number>()).values()];
  await movePictures(sql, jobIds(), "capturing", pictureSeconds(perStore));
  const folder = path.join(repo, abRoundFolder(now, runId, n));
  console.log(`Round ${n}: ${going.length} answer(s) of ${perStore.length} store(s) -> ${folder}`);

  // The stores' tests as they are today: a version is opened only with the id of a test that is live now.
  const hosts = [...new Set(going.map((g) => g.ask.host))];
  const passOf = (d: Date) => path.join(repo, "data", "ab-tests", `${d.toISOString().slice(0, 10)}.jsonl`);
  let code = await steps([{ name: "ab-pass", args: ["--hosts", hosts.join(",")], folder: "root" }]);
  if (code !== 0 || stopping()) return failAll(broke(code, "Reading the store’s tests"));
  // A pass that began just before midnight UTC wrote to the day it began on.
  const pass = [passOf(new Date()), passOf(now)].find((f) => existsSync(f));
  if (!pass) return failAll("The store’s tests could not be read today.");
  code = await steps([{ name: "ab-import", args: [pass], folder: "platform" }]);
  if (code !== 0 || stopping()) return failAll(broke(code, "Keeping the store’s tests"));

  const tmp = process.env.CRAWL_TMP || tmpdir();
  mkdirSync(tmp, { recursive: true });
  const file = path.join(tmp, `ab-asked-${runId}-${n}.json`);
  const reportFile = path.join(tmp, `ab-asked-${runId}-${n}-plan.json`);
  writeFileSync(file, JSON.stringify(askedFile(going.map((g) => g.ask), going.map((g) => g.job), now), null, 2) + "\n");
  code = await steps([{ name: "ab-capture", args: ["--asked", file, "--pass", pass, "--out", folder, "--beside", path.join(repo, "data"), "--report", reportFile], folder: "root" }]);
  if (code !== 0 || stopping()) return failAll(broke(code, "The capture"));

  const report = new Map<string, AskedState>((existsSync(reportFile) ? (JSON.parse(readFileSync(reportFile, "utf8")) as { answers: AskedState[] }).answers : []).map((a) => [a.answerId, a]));
  const ledger = path.join(repo, "data", "ab-captures.jsonl");
  const tries = triesOf(existsSync(ledger) ? readFileSync(ledger, "utf8") : "", now.toISOString());
  const fates = going.map((g) => ({ ...g, fate: fateOf(report.get(g.job.reviewId), tries.get(g.job.reviewId)) }));

  // The pictures it kept, into Blimp; only then does an answer count as pictured.
  let lost: string | null = null;
  if (holdsCaptures(folder)) {
    going = fates.filter((f) => f.fate.end === "kept");
    await movePictures(sql, jobIds(), "uploading", AB_ESTIMATE.finishSeconds + AB_ESTIMATE.importSeconds);
    code = await steps([{ name: "image-process", args: [folder], folder: "root" }]);
    if (code !== 0 || stopping()) lost = broke(code, "Uploading the pictures");
    else {
      await movePictures(sql, jobIds(), "importing", AB_ESTIMATE.importSeconds);
      code = await steps([{ name: "import", args: [folder, "--run", abRunLabel(now)], folder: "platform" }]);
      if (code !== 0) lost = broke(code, "Loading the pictures into Blimp");
    }
  }

  // What the ledger says of them, for the cards; trouble here costs the words, not the pictures.
  await steps([{ name: "ab-broken", args: ["--ledger", ledger], folder: "platform" }]);
  code = await steps([{ name: "ab-outcomes", args: ["--ledger", ledger], folder: "platform" }]);
  const unsaid = code !== 0 ? "How it went could not be kept." : null;

  // A round that could only put answers back would do so for ever: they wait for the night instead.
  const moved = fates.some((f) => f.fate.end !== "again");
  for (const { job, fate } of fates) {
    if (fate.end === "again" && moved) await requeuePicture(sql, job.id);
    else if (fate.end === "again" || fate.end === "later") await waitLonger(sql, job, fate.note ?? "Another test took its page for today.");
    else if (fate.end === "kept" && lost) await endPicture(sql, job.id, "failed", lost);
    else if (fate.end === "failed") await endPicture(sql, job.id, "failed", fate.note);
    else await endPicture(sql, job.id, unsaid ? "failed" : "done", unsaid ?? fate.note);
  }
  const count = (end: Fate["end"]) => fates.filter((f) => f.fate.end === end).length;
  console.log(`Round ${n}: ${count("kept")} pictured${lost ? ` (${lost})` : ""}, ${count("done")} tried or done already, ${count("failed")} failed, ${count("later")} left for the night, ${count("again")} for the next round.`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  try { process.loadEnvFile(path.resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const linger = Math.max(0, Number(option("linger") ?? 120)) * 1000;
  const sql = postgres(url, { max: 2, prepare: false, onnotice: () => {} });
  const scripts = readScripts();
  let runId = option("run") ?? null;
  let stopped = false;
  const onStop = () => { stopped = true; };
  process.on("SIGTERM", onStop);
  process.on("SIGINT", onStop);
  let beat: NodeJS.Timeout | undefined;
  try {
    if (!runId) {
      runId = await openRun(sql, "by hand", AB_TABLES);
      if (!runId) { console.log("An A/B run is going already: it takes the queued answers."); return; }
    }
    const id = runId;
    if (!(await heartbeat(sql, id, true, AB_TABLES))) { console.log(`Run ${id} is closed already.`); return; }
    beat = setInterval(() => void heartbeat(sql, id, true, AB_TABLES).then((alive) => { if (!alive) stopped = true; }).catch(() => {}), 20_000);
    console.log(`A/B run ${id}: taking the queued answers; it ends ${linger / 1000} s after the last one.`);
    let n = 0;
    let idleSince = Date.now();
    while (!stopped) {
      const jobs = await claimPictures(sql, id, pictureSeconds([1]));
      if (!jobs.length) {
        if (Date.now() - idleSince >= linger) break;
        await sleep(4000);
        continue;
      }
      n += 1;
      console.log(`\n${jobs.length} answer(s) queued.`);
      await round(sql, id, jobs, n, () => stopped, (s) => runSteps(s, scripts));
      idleSince = Date.now();
    }
    const waiting = await queuedCount(sql, AB_TABLES);
    await finishRun(sql, id, stopped ? "failed" : "done", stopped ? "The run was stopped. Press Try again." : null, AB_TABLES);
    console.log(`\nA/B run ${id} ended after ${n} round(s).${waiting ? ` ${waiting} answer(s) queued meanwhile: the dispatcher starts the next run.` : ""}`);
  } catch (e) {
    if (runId) await finishRun(sql, runId, "failed", `The A/B run failed: ${(e as Error).message}`.slice(0, 300), AB_TABLES).catch(() => {});
    throw e;
  } finally {
    if (beat) clearInterval(beat);
    process.off("SIGTERM", onStop);
    process.off("SIGINT", onStop);
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) await main();
