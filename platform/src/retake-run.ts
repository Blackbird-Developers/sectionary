// Instant retakes (migration 0035, docs/CRAWLER-AWS.md "Instant retakes"): the run that takes the queued page
// retakes, captures them again and sends them to Incoming, writing how far each has got as it goes, so the review
// queue can show it. The dispatcher (retake-dispatch.ts) starts it in AWS as the sectionary-crawler task the moment a
// retake is queued; it can also be run by hand, from the Crawler workflow or a computer that crawls.
//
//   npm run retake-run                     open a run (unless one is going) and work until nothing is queued
//   npm run retake-run -- --run <id>       the run the dispatcher opened
//   npm run retake-run -- --linger 120     seconds to wait for more retakes before ending (default 120)
//
// Each round:
//   1. takes every queued job (claimQueued) and plans their pages as npm run retakes would (web/src/lib/recipes.ts):
//      the try and the recipe that come from what is wrong with the page. A page whose tries ran out goes to a
//      person instead, as the plan says; a store that is cooling off is retaken all the same, as a person asked;
//   2. captures them (crawl --retakes) into a folder of their own under data/retakes/, so the round has its own
//      lock and queue and runs alongside a long crawl; each page's line in the crawl's log moves its job on. A retake
//      records everything a page can show (RETAKE_CLIPS): clips of what moves, sliders, videos, the product page's
//      gallery and options, an FAQ, hovers, quick views and filters, and waits for each block to load;
//   3. uploads the pictures (image-process) and imports the folder only (import --run "Retakes <day>"); the import
//      closes the retakes, and each job ends done with its new capture, which waits in Incoming. Before that, the new
//      pages a site's retake found are named (name-pages) where their address and title do not say what they are.
// Then it waits up to --linger seconds for the next retake before ending, so a reviewer who presses Retake page on
// a few pages in a row gets one run. A heartbeat every 20 seconds tells the dispatcher it is alive.
// Environment: DATABASE_URL (platform/.env, or the task's secret).

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import type { RetakePlan } from "../../web/src/contracts/manifest.ts";
import { planRetakes, recipeLine, type RetakePlanResult } from "../../web/src/lib/recipes.ts";
import { failureInWords, inPartNote } from "../../web/src/lib/capture-failure.ts";
import { captureSeconds, ESTIMATE, pageKey, type RetakeJob } from "../../web/src/lib/retake-progress.ts";
import { EXPLORE_WORDS } from "../../web/src/lib/review-rules.ts";
import { addExplore, pagesToPlan, recordPlan, storeFailures } from "../../web/src/server/retake-plan.ts";
import {
  captureAt, claimQueued, finishJob, finishRun, heartbeat, openRun, queuedCount, setJobs,
} from "../../web/src/server/retake-jobs.ts";
import { readScripts, REPO, runSteps, type Step } from "../../ops/crawler/run.ts";

type Sql = postgres.Sql;

/** What a retake records besides the stills (Ben, 7 Dec 2026: "the clips and hovers and all those to be a part of it"). Moments stay out: they are for our own sites only. */
export const RETAKE_CLIPS = ["--clips", "--sliders", "--product", "--play", "--interact"] as const;

/** A page's line in crawl-log.jsonl, as crawl --retakes writes it (src/crawl.ts, retakePage). */
export type LogLine = { host?: string; url?: string; action?: string; reason?: string | null; explore?: { from?: string; found?: number } & Partial<LookedAt> };

/** What the search for new pages looked at (src/crawl.ts, explorePages): the store's different pages, and what was left out of them. */
export type LookedAt = { pages: number; known: number; skipped: number; sameTemplate: number; gone: number };
/** A home page's retake that looks for new pages: how many it found, captured and could not capture (each one's reason), and what it looked at. */
export type Explored = { found: number; captured: number; failed?: string[]; looked?: LookedAt };

/** The day's run label in Incoming: every instant retake of a day lands in one group. */
export const runLabel = (now: Date) => `Retakes ${now.toISOString().slice(0, 10)}`;

/** Where a round's captures go, under the repository: data/retakes/<time>-<run>-<round>. */
export const roundFolder = (now: Date, runId: string, round: number) =>
  path.join("data", "retakes", `${now.toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${runId.slice(0, 8)}-${round}`);

/** With this many new pages or fewer, the note says what else there was: "why only two?" (Ben, 15 Dec 2026). */
const FEW_PAGES = 3;

/** Why the crawler could not capture a page, in words: what the store did, then the crawler's own words for it (web/src/lib/capture-failure.ts). */
function inWords(reason: string): string {
  return failureInWords(reason);
}

/** "Looked at 81 pages: 12 the site has already, 32 legal, help and other pages left out, 3 gone." */
function lookedLine(l: LookedAt | undefined): string {
  if (!l?.pages) return "";
  const parts = [
    l.known > 0 && `${l.known} the site has already`,
    l.skipped > 0 && `${l.skipped} legal, help and other pages left out`,
    l.sameTemplate > 0 && `${l.sameTemplate} built like a page it has`,
    l.gone > 0 && `${l.gone} gone`,
  ].filter(Boolean);
  return ` Looked at ${l.pages} page${l.pages === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}.`;
}

/**
 * What a home page's retake that looked for new pages found, for its job's note: while it goes, or once it is done. The
 * app reads the number from "Also captured 7 of 7 new pages; …" and shows what follows it (newPagesOf and
 * aboutNewPages, web/src/lib/retake-progress.ts): keep those words.
 */
export function exploreNote(e: Explored, going: boolean): string {
  const pages = (n: number) => `new page${n === 1 ? "" : "s"}`;
  if (going) return e.found ? `Captured ${e.captured} of ${e.found} ${pages(e.found)}…` : "Looking for new pages…";
  const looked = e.found <= FEW_PAGES ? lookedLine(e.looked) : "";
  if (!e.found) return `Found no new page.${looked}`;
  // The reason most of them gave: a store that refuses one refuses them all.
  const failed = e.failed ?? [];
  const reasons = failed.map(inWords);
  const why = [...new Set(reasons)].sort((a, b) => reasons.filter((r) => r === b).length - reasons.filter((r) => r === a).length)[0];
  if (!e.captured) return `Found ${e.found} ${pages(e.found)} but captured none${why ? `: ${why}` : ""}.${looked}`;
  const missed = e.found - e.captured;
  return `Also captured ${e.captured} of ${e.found} ${pages(e.found)}; ${e.captured === 1 ? "it waits" : "they wait"} in Incoming.${missed ? ` ${missed} could not be captured${why ? `: ${why}` : ""}.` : ""}${looked}`;
}

/** What a failed or skipped page's log line says, for the job's note. */
export function failureNote(line: LogLine): string {
  const why = line.reason?.trim() ? `: ${inWords(line.reason)}` : "";
  if (line.action === "skipped") return `The crawler skipped the page${why}`;
  return `The capture did not work${why}`;
}

/** The new lines of a log since `offset` bytes, and where the next read starts. A half-written last line waits. */
export function readLog(file: string, offset: number): { lines: LogLine[]; offset: number } {
  if (!existsSync(file)) return { lines: [], offset };
  if (statSync(file).size <= offset) return { lines: [], offset };
  const bytes = readFileSync(file).subarray(offset);
  const end = bytes.lastIndexOf(0x0a);
  if (end < 0) return { lines: [], offset };
  const lines: LogLine[] = [];
  for (const raw of bytes.subarray(0, end).toString("utf8").split("\n")) {
    try { if (raw.trim()) lines.push(JSON.parse(raw) as LogLine); } catch { /* not a page's line */ }
  }
  return { lines, offset: offset + end + 1 };
}

/** The manifest of a page in a round's folder: its time, read from <folder>/<host>/<slug>/manifest.json. */
export function capturedAtIn(folder: string, host: string, url: string): string | null {
  const dir = path.join(folder, host);
  if (!existsSync(dir)) return null;
  for (const slug of readdirSync(dir, { withFileTypes: true })) {
    if (!slug.isDirectory()) continue;
    const file = path.join(dir, slug.name, "manifest.json");
    if (!existsSync(file)) continue;
    try {
      const m = JSON.parse(readFileSync(file, "utf8")) as { page?: { url?: string; capturedAt?: string } };
      if (m.page?.url === url && m.page.capturedAt) return m.page.capturedAt;
    } catch { /* a manifest being written */ }
  }
  return null;
}

/** The part of a plan that answers these jobs: their pages to capture and their pages for a person. */
export function planFor(plan: RetakePlanResult, keys: ReadonlySet<string>): RetakePlanResult {
  return {
    pages: plan.pages.filter((p) => keys.has(pageKey(p.host, p.url))),
    people: plan.people.filter((p) => keys.has(pageKey(p.host, p.url))),
    cooling: [],
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One round: the jobs it took, planned, captured, uploaded and imported. */
async function round(sql: Sql, runId: string, jobs: RetakeJob[], n: number, stopping: () => boolean): Promise<void> {
  const now = new Date();
  const byKey = new Map(jobs.map((j) => [pageKey(j.host, j.url), j]));
  const hosts = [...new Set(jobs.map((j) => j.host))];
  const toPlan = await pagesToPlan(sql, hosts);
  const plan = planFor(planRetakes(toPlan, await storeFailures(sql, now), now, { ignoreCooling: true }), new Set(byKey.keys()));
  await recordPlan(sql, plan);
  // A site retake that looks for new pages (RETAKE_REACH): its home page's try also follows the links (crawl, explorePages).
  await addExplore(sql, toPlan, plan.pages);

  for (const p of plan.people) {
    const job = byKey.get(pageKey(p.host, p.url));
    if (job) await finishJob(sql, job.id, { state: "failed", note: `${p.failed} tries did not fix it, so it waits for a person in Retakes.` });
  }
  const planned = new Set(plan.pages.map((p) => pageKey(p.host, p.url)));
  const people = new Set(plan.people.map((p) => pageKey(p.host, p.url)));
  for (const [key, job] of byKey) {
    if (!planned.has(key) && !people.has(key)) await finishJob(sql, job.id, { state: "failed", note: "No retake waits for this page any more." });
  }
  if (!plan.pages.length) return;

  const working = plan.pages.map((p) => ({ page: p, job: byKey.get(pageKey(p.host, p.url))! }));
  for (const { page, job } of working) await setJobs(sql, [job.id], { attempt: page.attempt, recipe: recipeLine(page.recipe) });
  const perStore = [...working.reduce((m, w) => m.set(w.page.host, (m.get(w.page.host) ?? 0) + 1), new Map<string, number>()).values()];
  await setJobs(sql, working.map((w) => w.job.id), { state: "capturing", etaSeconds: captureSeconds(perStore) });

  const tmp = process.env.CRAWL_TMP || tmpdir();
  mkdirSync(tmp, { recursive: true });
  const planFile = path.join(tmp, `retakes-${runId}-${n}.json`);
  const written: RetakePlan = { version: 1, madeAt: now.toISOString(), pages: plan.pages };
  writeFileSync(planFile, JSON.stringify(written, null, 2) + "\n");
  const folder = path.join(REPO, roundFolder(now, runId, n));
  console.log(`Round ${n}: ${plan.pages.length} page(s) of ${perStore.length} store(s) -> ${folder}`);

  const scripts = readScripts();
  const failed = new Set<string>();
  // The pages captured at one width only, by their job: what their note says once the job is done ("Captured in part: …").
  const inPart = new Map<string, string>();
  // The new pages a home page's retake found and captured, by its job, for the job's note.
  const explored = new Map<string, Explored>();
  // Each page's line in the crawl's log moves its job on while the crawl goes.
  let offset = 0;
  const follow = async () => {
    const read = readLog(path.join(folder, "crawl-log.jsonl"), offset);
    offset = read.offset;
    for (const line of read.lines) {
      if (!line.host || !line.url) continue;
      if (line.explore?.from) {
        const from = working.find((x) => pageKey(x.page.host, x.page.url) === pageKey(line.host!, line.explore!.from!));
        if (!from) continue;
        const e: Explored = explored.get(from.job.id) ?? { found: 0, captured: 0, failed: [] };
        const x = line.explore;
        if (line.action === "explored") {
          e.found = x.found ?? 0;
          e.looked = { pages: x.pages ?? 0, known: x.known ?? 0, skipped: x.skipped ?? 0, sameTemplate: x.sameTemplate ?? 0, gone: x.gone ?? 0 };
        } else if (line.action === "captured" || line.action === "partial") e.captured += 1;
        else (e.failed ??= []).push(line.reason ?? "");
        explored.set(from.job.id, e);
        const left = Math.max(0, e.found - e.captured - (e.failed?.length ?? 0));
        await setJobs(sql, [from.job.id], { note: exploreNote(e, true), etaSeconds: left * ESTIMATE.pageSeconds + ESTIMATE.finishSeconds + ESTIMATE.importSeconds });
        continue;
      }
      const w = working.find((x) => pageKey(x.page.host, x.page.url) === pageKey(line.host!, line.url!));
      if (!w) continue;
      if (line.action === "captured" || line.action === "partial") {
        if (line.action === "partial") inPart.set(w.job.id, inPartNote(line.reason));
        if (w.page.explore) await setJobs(sql, [w.job.id], { note: `Home page captured${line.action === "partial" ? " in part" : ""}: looking for ${EXPLORE_WORDS[w.page.explore]}…` });
        else await setJobs(sql, [w.job.id], { etaSeconds: ESTIMATE.finishSeconds + ESTIMATE.importSeconds + 15, note: inPart.get(w.job.id) ?? null });
      } else if (line.action === "failed" || line.action === "skipped") {
        failed.add(w.job.id);
        await finishJob(sql, w.job.id, { state: "failed", note: failureNote(line) });
      }
    }
  };
  const following = setInterval(() => void follow().catch((e) => console.error(`following the crawl: ${(e as Error).message}`)), 3000);
  const steps = (s: Step[]) => runSteps(s, scripts);
  let code: number;
  try {
    code = await steps([{ name: "crawl", args: ["--retakes", planFile, "--out", folder, ...RETAKE_CLIPS], folder: "root" }]);
  } finally {
    clearInterval(following);
  }
  await follow();
  const left = () => working.filter((w) => !failed.has(w.job.id)).map((w) => w.job);
  const failAll = async (note: string) => { for (const j of left()) await finishJob(sql, j.id, { state: "failed", note }); };
  if (code !== 0 || stopping()) return failAll(stopping() ? "The retake run was stopped." : `The capture ended with exit code ${code}.`);
  if (!left().length) return;

  await setJobs(sql, left().map((j) => j.id), { state: "uploading", etaSeconds: ESTIMATE.finishSeconds + ESTIMATE.importSeconds });
  code = await steps([{ name: "image-process", args: [folder], folder: "root" }]);
  if (code !== 0 || stopping()) return failAll(stopping() ? "The retake run was stopped." : `Uploading the pictures ended with exit code ${code}.`);

  await setJobs(sql, left().map((j) => j.id), { state: "importing", etaSeconds: ESTIMATE.importSeconds });
  code = await steps([{ name: "import", args: [folder, "--run", runLabel(now)], folder: "platform" }]);
  if (code !== 0) return failAll(`The import ended with exit code ${code}.`);

  // What the new pages are called, for those whose address and title do not say (name-pages.ts). Only a name: whatever
  // goes wrong here, the captures are in and the retakes are done.
  if (explored.size && process.env.ANTHROPIC_API_KEY?.trim()) {
    const hosts = [...new Set(left().map((j) => j.host))];
    code = await steps([{ name: "name-pages", args: ["--host", hosts.join(",")], folder: "platform" }]);
    if (code !== 0) console.error(`name-pages ended with exit code ${code}: the pages it did not name show as Other until it runs again.`);
  }

  for (const job of left()) {
    const at = capturedAtIn(folder, job.host, job.url);
    const captureId = at ? await captureAt(sql, job.host, job.url, at) : null;
    const e = explored.get(job.id);
    const asked = working.find((w) => w.job.id === job.id)?.page.explore;
    // What the search for new pages found first, as the app reads it from the start (newPagesOf), then a width that did not capture.
    const note = [asked ? exploreNote(e ?? { found: 0, captured: 0 }, false) : null, inPart.get(job.id) ?? null].filter(Boolean).join(" ") || null;
    // A retake of the page asked while this one ran queues one more (finishJob): this run's next round takes it.
    if (captureId) {
      if (await finishJob(sql, job.id, { state: "done", captureId, note })) console.log(`${job.url}: asked again while it ran, so one more retake is queued.`);
    } else await finishJob(sql, job.id, { state: "failed", note: at ? "The new capture did not reach the database." : "The crawler made no capture of the page." });
  }
}

async function main(): Promise<void> {
  try { process.loadEnvFile(path.resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const linger = Math.max(0, Number(option("linger") ?? 120)) * 1000;
  const sql = postgres(url, { max: 2, prepare: false, onnotice: () => {} });
  let runId = option("run") ?? null;
  let stopped = false;
  const onStop = () => { stopped = true; };
  process.on("SIGTERM", onStop);
  process.on("SIGINT", onStop);
  let beat: NodeJS.Timeout | undefined;
  try {
    if (!runId) {
      runId = await openRun(sql, "by hand");
      if (!runId) { console.log("A retake run is going already: it takes the queued retakes."); return; }
    }
    const id = runId;
    if (!(await heartbeat(sql, id))) { console.log(`Run ${id} is closed already.`); return; }
    beat = setInterval(() => void heartbeat(sql, id).then((alive) => { if (!alive) stopped = true; }).catch(() => {}), 20_000);
    console.log(`Retake run ${id}: taking the queued retakes; it ends ${linger / 1000} s after the last one.`);
    let n = 0;
    let idleSince = Date.now();
    while (!stopped) {
      const jobs = await claimQueued(sql, id, captureSeconds([1]) + 10);
      if (!jobs.length) {
        if (Date.now() - idleSince >= linger) break;
        await sleep(4000);
        continue;
      }
      n += 1;
      console.log(`\n${jobs.length} retake(s) queued: ${jobs.map((j) => j.url).join(", ")}`);
      await round(sql, id, jobs, n, () => stopped);
      idleSince = Date.now();
    }
    const waiting = await queuedCount(sql);
    await finishRun(sql, id, stopped ? "failed" : "done", stopped ? "Stopped." : null);
    console.log(`\nRetake run ${id} ended after ${n} round(s).${waiting ? ` ${waiting} retake(s) queued meanwhile: the dispatcher starts the next run.` : ""}`);
  } catch (e) {
    if (runId) await finishRun(sql, runId, "failed", `The retake run failed: ${(e as Error).message}`.slice(0, 300)).catch(() => {});
    throw e;
  } finally {
    if (beat) clearInterval(beat);
    process.off("SIGTERM", onStop);
    process.off("SIGINT", onStop);
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) await main();
