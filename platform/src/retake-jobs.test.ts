// npm test: instant retakes (migration 35) against a real Postgres (PGlite, every migration applied): the job a retake
// opens, a try again, a run's claim and end, a run that stops answering, and the dispatcher's look.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { look } from "./retake-dispatch.js";
import { capturedAtIn, exploreNote, failureNote, planFor, readLog, roundFolder, runLabel } from "./retake-run.js";
import {
  captureAt, claimQueued, failedRetakes, finishJob, finishRun, heartbeat, lastNightly, laterRetakes, liveRun, openRun, queuedCount, requestRetake, retakeStatus, retryFailed, setJobs,
  startLater,
} from "../../web/src/server/retake-jobs.ts";
import { aboutNewPages, askedAgainNote, newPagesOf, pageKey, progressLine, siteRetakes } from "../../web/src/lib/retake-progress.ts";
import { inPartNote } from "../../web/src/lib/capture-failure.ts";

let local: LocalDb;
let sql: postgres.Sql;
const HOST = "nativepet.com";
const URL1 = "https://nativepet.com/products/x";
const URL2 = "https://nativepet.com/";

const retake = (url: string, status = "open") => sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status)
  VALUES (${sql.json({ host: HOST, url, viewport: "desktop" })}, 'page', 'person', 'Ben', 'retake', 'blank', ${status}) RETURNING id`;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql.end(); await local.stop(); });
beforeEach(async () => {
  await sql`DELETE FROM retake_jobs`;
  await sql`DELETE FROM retake_runs`;
  await sql`DELETE FROM block_reviews`;
});

test("a retake that opens queues one job for its page, and a second retake of the page does not add another", async () => {
  const [r] = await retake(URL1);
  await retake(URL1);
  const jobs = await sql`SELECT host, url, state, review_id FROM retake_jobs`;
  assert.equal(jobs.length, 1);
  assert.deepEqual({ ...jobs[0] }, { host: HOST, url: URL1, state: "queued", review_id: r.id });
  assert.equal(await queuedCount(sql), 1);
});

test("a retake sent back for one more try queues a job; other reviews and closed retakes do not", async () => {
  const [r] = await retake(URL1, "needs_person");
  await sql`INSERT INTO block_reviews (capture_key, reviewer_kind, reviewer_label, action, status) VALUES (${sql.json({ host: HOST, url: URL2 })}, 'person', 'Ben', 'hide', 'open')`;
  assert.equal(await queuedCount(sql), 0);
  await sql`UPDATE block_reviews SET status = 'open' WHERE id = ${r.id}`;
  assert.equal(await queuedCount(sql), 1);
});

test("try again queues a job only while the page's retake is open, and keeps an unfinished one", async () => {
  assert.equal(await requestRetake(sql, HOST, URL1, null), null, "no retake waits");
  await retake(URL1);
  const [job] = await sql`SELECT id FROM retake_jobs`;
  await finishJob(sql, job.id, { state: "failed", note: "The capture did not work: desktop: http-403" });
  const again = await requestRetake(sql, HOST, URL1, null);
  assert.ok(again && again !== job.id);
  assert.equal(await requestRetake(sql, HOST, URL1, null), again, "the unfinished job is kept");
});

test("a failed retake keeps showing, however old, until it is tried again or its retake closes; asking again tries it again", async () => {
  const [r] = await retake(URL1);
  const [job] = await sql`SELECT id FROM retake_jobs`;
  await finishJob(sql, job.id, { state: "failed", note: "The capture did not work: desktop: http-403" });
  await sql`UPDATE retake_jobs SET requested_at = now() - interval '3 days', updated_at = now() - interval '3 days'`;
  const shown = async () => (await retakeStatus(sql)).jobs.map((j) => [j.url, j.state, j.again]);
  assert.deepEqual(await shown(), [[URL1, "failed", true]], "nothing tries it again by itself, so it must be seen");
  assert.deepEqual(await failedRetakes(sql, HOST), [URL1]);
  assert.deepEqual(await failedRetakes(sql, HOST, URL2), []);

  // Left for later: it starts with the others, so it is not a failure to look at.
  await sql`UPDATE block_reviews SET retake_later = true WHERE id = ${r.id}`;
  assert.deepEqual(await shown(), []);
  await sql`UPDATE block_reviews SET retake_later = false WHERE id = ${r.id}`;
  await sql`DELETE FROM retake_jobs WHERE state = 'queued'`;

  // Asked again: one new job, and the old failure is not shown any more.
  assert.equal(await retryFailed(sql, HOST, URL1, null), 1);
  assert.equal(await retryFailed(sql, HOST, undefined, null), 0, "it is on its way");
  assert.deepEqual(await shown(), [[URL1, "queued", false]]);

  // Failed once more, then closed by a person: gone once its 20 minutes are over.
  await sql`UPDATE retake_jobs SET state = 'failed', updated_at = now() - interval '1 hour' WHERE state = 'queued'`;
  assert.deepEqual(await shown(), [[URL1, "failed", true]]);
  await sql`UPDATE block_reviews SET status = 'rejected' WHERE id = ${r.id}`;
  assert.deepEqual(await shown(), []);
});

test("a run claims the queued jobs, moves them on and ends them; the status lists them with a typical time", async () => {
  await retake(URL1);
  await retake(URL2);
  const run = await openRun(sql, "test");
  assert.ok(run);
  assert.equal(await openRun(sql, "second"), null, "one unfinished run at a time");
  assert.ok(await heartbeat(sql, run!));
  assert.equal((await liveRun(sql))?.status, "running");
  const jobs = await claimQueued(sql, run!, 120);
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((j) => j.state === "starting" && j.etaAt));
  assert.equal((await claimQueued(sql, run!, 120)).length, 0, "nothing is claimed twice");
  await setJobs(sql, jobs.map((j) => j.id), { state: "capturing", etaSeconds: 90, attempt: 1, recipe: "scrolls slowly, twice" });
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES (${HOST}, 'https://nativepet.com') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${URL1}, 'product', 'products-x') RETURNING id`;
  const at = "2026-12-07T20:00:00.000Z";
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, ${at}) RETURNING id`;
  assert.equal(await captureAt(sql, HOST.toUpperCase(), URL1, at), capture.id);
  const one = jobs.find((j) => j.url === URL1)!;
  const two = jobs.find((j) => j.url === URL2)!;
  await finishJob(sql, one.id, { state: "done", captureId: capture.id });
  await finishJob(sql, two.id, { state: "failed", note: "The crawler skipped the page" });
  await setJobs(sql, [one.id], { state: "importing" });
  const status = await retakeStatus(sql);
  const byUrl = new Map(status.jobs.map((j) => [j.url, j]));
  assert.equal(byUrl.get(URL1)?.state, "done", "an ended job stays ended");
  assert.equal(byUrl.get(URL1)?.captureId, capture.id);
  assert.equal(byUrl.get(URL1)?.recipe, "scrolls slowly, twice");
  assert.equal(byUrl.get(URL2)?.note, "The crawler skipped the page");
  assert.equal(typeof status.typicalSeconds, "number");
  await finishRun(sql, run!, "done");
  assert.equal(await liveRun(sql), null);
});

test("the dispatcher starts one run for queued retakes, and closes a run that stopped answering", async () => {
  const started: string[] = [];
  const start = async (id: string) => { started.push(id); return `arn:task/${id}`; };
  const state = async () => ({ stopped: false, reason: null });
  assert.equal(await look(sql, start, state), "idle");
  await retake(URL1);
  assert.equal(await look(sql, start, state), "started");
  assert.equal(await look(sql, start, state), "running");
  assert.equal(started.length, 1);
  const live = await liveRun(sql);
  assert.equal(live?.taskArn, `arn:task/${started[0]}`);
  const [job] = await sql`SELECT state, eta_at FROM retake_jobs`;
  assert.equal(job.state, "queued");
  assert.ok(job.eta_at, "the queued job has an estimate once the crawler is starting");
  // The run claims the job, then stops answering.
  await claimQueued(sql, live!.id, 100);
  await sql`UPDATE retake_runs SET heartbeat_at = now() - interval '10 minutes'`;
  assert.equal(await look(sql, start, state), "closed-stale");
  const [ended] = await sql`SELECT state, note FROM retake_jobs`;
  assert.equal(ended.state, "failed");
  assert.match(ended.note, /stopped answering/);
});

test("a task that stops before it starts closes its run, saying why; a start that fails leaves the jobs queued with a note", async () => {
  await retake(URL1);
  const start = async (id: string) => `arn:task/${id}`;
  assert.equal(await look(sql, start, async () => ({ stopped: true, reason: "CannotPullContainerError" })), "started");
  await sql`UPDATE retake_runs SET started_at = now() - interval '1 minute'`;
  assert.equal(await look(sql, start, async () => ({ stopped: true, reason: "CannotPullContainerError" })), "closed-stopped");
  assert.match((await sql`SELECT note FROM retake_runs`)[0].note, /CannotPullContainerError/);
  assert.equal(await look(sql, async () => { throw new Error("AccessDenied"); }, async () => ({ stopped: false, reason: null })), "start-failed");
  const [job] = await sql`SELECT state, note FROM retake_jobs`;
  assert.equal(job.state, "queued");
  assert.match(job.note, /AccessDenied/);
});

test("a retake left for later queues nothing until Start all, which queues every one (migration 47)", async () => {
  await sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status, retake_later)
    VALUES (${sql.json({ host: HOST, url: URL1, viewport: "desktop" })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', true),
           (${sql.json({ host: HOST, url: URL2, viewport: "desktop" })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', true)`;
  assert.equal(await queuedCount(sql), 0);
  assert.deepEqual((await laterRetakes(sql)).map((r) => r.url).sort(), [URL1, URL2].sort());
  assert.equal(await startLater(sql), 2);
  assert.equal(await queuedCount(sql), 2);
  assert.equal((await laterRetakes(sql)).length, 0);
  assert.equal(await startLater(sql), 0, "nothing left to start");
});

test("the night starts the retakes left for later before 02:00 UTC, in the dispatcher's look; later ones wait", async () => {
  assert.equal(lastNightly(new Date("2026-12-14T09:30:00Z"), 2).toISOString(), "2026-12-14T02:00:00.000Z");
  assert.equal(lastNightly(new Date("2026-12-14T01:59:00Z"), 2).toISOString(), "2026-12-13T02:00:00.000Z");
  await sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status, retake_later, created_at)
    VALUES (${sql.json({ host: HOST, url: URL1 })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', true, '2026-12-13T22:00:00Z'),
           (${sql.json({ host: HOST, url: URL2 })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', true, '2026-12-14T03:00:00Z')`;
  const started: string[] = [];
  const start = async (id: string) => { started.push(id); return `arn:task/${id}`; };
  const state = async () => ({ stopped: false, reason: null });
  // Before the night: nothing starts.
  assert.equal(await look(sql, start, state, Date.parse("2026-12-14T01:00:00Z")), "idle");
  // Past 02:00 UTC: the one opened before then starts, in a run; the one opened after waits for the next night.
  assert.equal(await look(sql, start, state, Date.parse("2026-12-14T04:00:00Z")), "started");
  const jobs = await sql`SELECT url FROM retake_jobs`;
  assert.deepEqual(jobs.map((j) => j.url), [URL1]);
  assert.deepEqual((await laterRetakes(sql)).map((r) => r.url), [URL2]);
});

test("asking for a page's retake now starts the one already waiting for later", async () => {
  const [r] = await sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status, retake_later)
    VALUES (${sql.json({ host: HOST, url: URL1 })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', true) RETURNING id`;
  assert.equal(await queuedCount(sql), 0);
  await sql`UPDATE block_reviews SET retake_later = false WHERE id = ${r.id}`;
  assert.equal(await queuedCount(sql), 1);
});

test("a retake asked while its page's job runs gets one more job once that one is done, and only those asked since its capture count (nike.com, 21 Dec 2026)", async () => {
  const host = "nike.com";
  const url = "https://nike.com/";
  const ask = (at: string, later = false) => sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status, retake_later, created_at)
    VALUES (${sql.json({ host, url, viewport: "desktop" })}, 'page', 'person', 'Ben', 'retake', 'blank', 'open', ${later}, ${at}) RETURNING id`;
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, 'https://nike.com') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${url}, 'home', 'home') RETURNING id`;
  const capture = async (at: string) => (await sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, ${at}) RETURNING id`)[0].id as string;
  // What the import does (platform/src/import.ts): it closes the page's retakes asked before the capture was taken,
  // here all but `missed`, one it does not close for another reason.
  const imported = (at: string, missed: string) => sql`UPDATE block_reviews SET status = 'applied', resolved_by = 'import', resolved_at = now()
    WHERE action = 'retake' AND status = 'open' AND capture_key->>'url' = ${url} AND created_at < ${at}::timestamptz AND id <> ${missed}`;

  // 13:46:18: a block is marked, its retake queues a job and a run takes it.
  await ask("2026-12-21T13:46:18Z");
  const run = await openRun(sql, "test");
  const [first] = await claimQueued(sql, run!, 120);
  assert.ok(first);
  const [missed] = await ask("2026-12-21T13:40:00Z");
  // The page is captured at 13:46:20, and more blocks are marked from 13:46:35 while the job still runs: they queue nothing.
  const taken = "2026-12-21T13:46:20Z";
  const one = await capture(taken);
  await ask("2026-12-21T13:46:35Z");
  await ask("2026-12-21T13:47:37Z");
  await ask("2026-12-21T13:48:00Z", true);
  assert.equal(await queuedCount(sql), 0, "the trigger finds the page's job unfinished");
  await imported(taken, missed.id);

  // Done, the job queues one more for the two asked since its capture, and says so; not for the one left for later,
  // nor for the one asked before, which a retake after every retake would not close either.
  const next = await finishJob(sql, first.id, { state: "done", captureId: one });
  assert.ok(next);
  assert.equal(await queuedCount(sql), 1);
  const [queued] = await sql`SELECT j.state, r.created_at FROM retake_jobs j JOIN block_reviews r ON r.id = j.review_id WHERE j.id = ${next}`;
  assert.equal(queued.state, "queued");
  assert.equal(new Date(queued.created_at).toISOString(), "2026-12-21T13:47:37.000Z", "the newest of them");
  const done = (await retakeStatus(sql)).jobs.find((j) => j.id === first.id)!;
  assert.equal(done.note, askedAgainNote(2));
  assert.equal(progressLine(done, null, Date.now()), `Retake done: the new capture waits in Incoming. ${askedAgainNote(2)}`);
  assert.equal(await finishJob(sql, first.id, { state: "done", captureId: one }), null, "a job ends once");

  // The run's next round takes it. Its capture is newer than every ask, so the import closes them and it ends there.
  const [second] = await claimQueued(sql, run!, 120);
  assert.equal(second?.id, next);
  const again = "2026-12-21T13:52:00Z";
  const two = await capture(again);
  await imported(again, missed.id);
  assert.equal(await finishJob(sql, second.id, { state: "done", captureId: two }), null, "nobody asked again");
  assert.equal(await queuedCount(sql), 0);
  assert.equal((await retakeStatus(sql)).jobs.find((j) => j.id === second.id)?.note, null);

  // A failed job queues nothing: its page waits under Failed, for Try again.
  await ask("2026-12-21T14:00:00Z");
  const [third] = await claimQueued(sql, run!, 120);
  assert.ok(third);
  await ask("2026-12-21T14:01:00Z");
  assert.equal(await finishJob(sql, third.id, { state: "failed", note: "The capture did not work: desktop: http-403" }), null);
  assert.equal(await queuedCount(sql), 0);
  await finishRun(sql, run!, "done");
});

test("the app reads the number of new pages from the note a run leaves", () => {
  const done = (found: number, captured: number) => ({ state: "done" as const, note: exploreNote({ found, captured }, false) });
  for (const [found, captured] of [[7, 7], [1, 1], [10, 3], [4, 0], [0, 0]]) {
    assert.equal(newPagesOf(done(found, captured)), captured, done(found, captured).note);
  }
  // What the note adds to the number reaches the app too.
  const said = (e: Parameters<typeof exploreNote>[0]) => aboutNewPages({ state: "done", note: exploreNote(e, false) });
  const looked = { pages: 81, known: 12, skipped: 32, sameTemplate: 2, gone: 1 };
  assert.equal(said({ found: 0, captured: 0, looked }), "Found no new page. Looked at 81 pages: 12 the site has already, 32 legal, help and other pages left out, 2 built like a page it has, 1 gone.");
  assert.equal(said({ found: 0, captured: 0, looked: { pages: 1, known: 1, skipped: 0, sameTemplate: 0, gone: 0 } }), "Found no new page. Looked at 1 page: 1 the site has already.");
  assert.equal(said({ found: 0, captured: 0 }), "Found no new page.");
  assert.equal(said({ found: 6, captured: 0, failed: ["desktop: http-403", "desktop: http-403", "page-timeout"], looked }), "Found 6 new pages but captured none: the store refused the crawler (desktop: http-403).");
  assert.equal(said({ found: 7, captured: 6, failed: ["no block could be captured"], looked }), "1 could not be captured: no block could be captured.");
  assert.equal(said({ found: 1, captured: 1, looked }), "Looked at 81 pages: 12 the site has already, 32 legal, help and other pages left out, 2 built like a page it has, 1 gone.");
  assert.equal(said({ found: 8, captured: 8, looked }), null);
  assert.equal(newPagesOf({ state: "capturing", note: exploreNote({ found: 7, captured: 2 }, true) }), 0, "not while it goes");
  const job = { id: "j", host: HOST, url: URL2, attempt: 1, recipe: null, captureId: "c", requestedAt: "2026-12-15T14:00:00.000Z", startedAt: null, etaAt: null, finishedAt: null, updatedAt: "2026-12-15T14:00:00.000Z" };
  assert.equal(progressLine({ ...job, ...done(7, 7) }, null, 0), "Retake done: the new capture and 7 new pages wait in Incoming.");
});

test("a page captured at one width only: the done retake says which and why, with or without new pages (nike.com, 21 Dec 2026)", () => {
  const job = { id: "j", host: HOST, url: URL2, attempt: 1, recipe: null, captureId: "c", requestedAt: "2026-12-21T15:33:00.000Z", startedAt: null, etaAt: null, finishedAt: null, updatedAt: "2026-12-21T15:36:00.000Z" };
  const inPart = inPartNote("desktop: page-left: reloaded itself, on both tries");
  const why = "Captured in part: the web version did not capture (the page reloaded itself while Blimp was reading it, on both tries).";
  assert.equal(inPart, why);
  assert.equal(progressLine({ ...job, state: "done", note: inPart }, null, 0), `Retake done: the new capture waits in Incoming. ${why}`);
  // After what the search for new pages found, as the run writes it: the number is still read from the start.
  const both = `${exploreNote({ found: 7, captured: 7 }, false)} ${inPart}`;
  assert.equal(newPagesOf({ state: "done", note: both }), 7);
  assert.equal(progressLine({ ...job, state: "done", note: both }, null, 0), `Retake done: the new capture and 7 new pages wait in Incoming. ${why}`);
  assert.equal(siteRetakes([{ ...job, state: "done", note: inPart }], HOST, null, 0)?.line, `Retake done: the new capture waits in Incoming. ${why}`);
  // Two widths, one of them an older crawler's words, and a page with neither width.
  assert.equal(inPartNote("mobile: page-timeout"), "Captured in part: the mobile version did not capture (the page took too long (page-timeout)).");
  assert.equal(
    failureNote({ action: "failed", reason: "desktop: page-left: went to https://shop.test/x, on both tries; mobile: page.evaluate: Execution context was destroyed, most likely because of a navigation" }),
    "The capture did not work: the web version: the page moved to https://shop.test/x while Blimp was reading it, on both tries; the mobile version: the page reloaded or moved while Blimp was reading it",
  );
});

test("the run's helpers: its folder and label, a page's log lines, its manifest and its part of a plan", () => {
  const now = new Date("2026-12-07T20:01:02.345Z");
  assert.equal(runLabel(now), "Retakes 2026-12-07");
  assert.equal(roundFolder(now, "abcdef12-3456", 2), path.join("data", "retakes", "2026-12-07T20-01-02-abcdef12-2"));
  assert.equal(failureNote({ action: "failed", reason: "desktop: http-403" }), "The capture did not work: the store refused the crawler (desktop: http-403)");
  assert.equal(failureNote({ action: "failed", reason: "no block could be captured" }), "The capture did not work: no block could be captured");
  assert.equal(failureNote({ action: "skipped", reason: null }), "The crawler skipped the page");

  const dir = mkdtempSync(path.join(tmpdir(), "retake-run-"));
  const log = path.join(dir, "crawl-log.jsonl");
  writeFileSync(log, `${JSON.stringify({ host: HOST, url: URL1, action: "captured" })}\n{"host":"${HOST}","url":"${URL2}","act`);
  const first = readLog(log, 0);
  assert.equal(first.lines.length, 1, "a half-written line waits");
  writeFileSync(log, `${JSON.stringify({ host: HOST, url: URL1, action: "captured" })}\n${JSON.stringify({ host: HOST, url: URL2, action: "failed", reason: "x" })}\n`);
  const second = readLog(log, first.offset);
  assert.deepEqual(second.lines.map((l) => l.url), [URL2]);
  assert.equal(readLog(log, second.offset).lines.length, 0);

  mkdirSync(path.join(dir, HOST, "products-x"), { recursive: true });
  writeFileSync(path.join(dir, HOST, "products-x", "manifest.json"), JSON.stringify({ page: { url: URL1, capturedAt: "2026-12-07T20:00:00.000Z" } }));
  assert.equal(capturedAtIn(dir, HOST, URL1), "2026-12-07T20:00:00.000Z");
  assert.equal(capturedAtIn(dir, HOST, URL2), null);

  const plan = {
    pages: [{ host: HOST, url: URL1 }, { host: "other.com", url: "https://other.com/" }],
    people: [{ host: HOST, url: URL2, failed: 2, retakes: [] }],
    cooling: [{ host: "x.com", failed: 3, until: "2026-12-14", pages: 1 }],
  } as unknown as Parameters<typeof planFor>[0];
  const mine = planFor(plan, new Set([pageKey(HOST, URL1), pageKey(HOST, URL2)]));
  assert.deepEqual(mine.pages.map((p) => p.url), [URL1]);
  assert.deepEqual(mine.people.map((p) => p.url), [URL2]);
  assert.deepEqual(mine.cooling, []);
});
