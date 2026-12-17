// npm test: A/B pictures now or later (migration 51) against a real Postgres (PGlite, every migration applied): the job
// an answer opens, AS THE APP'S ROLE; later, Start all and the night; try again; the dispatcher's look; and a run's
// rounds, with the commands it calls played by the test (no store is visited).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import type { Step } from "../../ops/crawler/run.ts";
import type { AskedState } from "../../src/ab-capture-plan.ts";
import { statusOf } from "../../web/src/lib/ab-review.ts";
import { AB_TABLES, claimPictures, endPicture, pictureLater, startLaterAnswers, waitLonger } from "../../web/src/server/ab-jobs.ts";
import { abAgainIn, abAnswerIn, abReviewListIn, abStartLaterIn, abUndoIn } from "../../web/src/server/ab-review-store.ts";
import { finishRun, liveRun, openRun, queuedCount } from "../../web/src/server/retake-jobs.ts";
import { outcomesIn, outcomesOf } from "./ab-outcomes.js";
import { abRoundFolder, abRunLabel, askedFile, fateOf, holdsCaptures, round, triesOf, type RunSteps } from "./ab-run.js";
import { AB_ESTIMATE, pictureSeconds } from "./ab-run-times.js";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { AB_PICTURES, look, RETAKES } from "./retake-dispatch.js";

let local: LocalDb;
let sql: postgres.Sql;
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};
const tx = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => asApp(() => sql.begin(work) as Promise<T>);
const ana = { id: randomUUID(), label: "ana@blimp.test" };
const PAGE = "https://www.dogs.test/pages/beef";
const ids: string[] = [];
const HOSTS = ["dogs.test", "cats.test", "fish.test"];

/** A "Can picture" answer, as the page sends it. */
const answer = async (i: number, when?: "now" | "later") =>
  (await tx((t) => abAnswerIn(t, ana, { testId: ids[i], verdict: "can", pageUrl: `https://www.${HOSTS[i]}/pages/beef`, when }))).answer;
const jobs = async () => (await sql`SELECT review_id, state, note FROM ab_picture_jobs ORDER BY requested_at, id`).map((r) => ({ ...r }) as { review_id: string; state: string; note: string | null });
const shown = async (i: number) => {
  const t = (await asApp(() => abReviewListIn(sql))).stores.flatMap((s) => s.tests).find((x) => x.id === ids[i])!;
  return { status: statusOf(t), answer: t.answer! };
};
const start = async (id: string) => `arn:task/${id}`;
const alive = async () => ({ stopped: false, reason: null });

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  await sql`INSERT INTO auth.users (id) VALUES (${ana.id})`;
  await sql`INSERT INTO users (id, email, is_staff) VALUES (${ana.id}, ${ana.label}, true)`;
  for (const [i, host] of HOSTS.entries()) {
    const [site] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://www.${host}`}) RETURNING id`;
    const [e] = await sql`INSERT INTO ab_experiments (site_id, host, tool, tool_id, name, type, pages, status, misses, first_live_at, last_seen_at, first_noted_at, last_noted_at)
      VALUES (${site.id}, ${host}, 'intelligems', ${`ig-${i}`}, 'Limit', 'content', ${sql.json([{ on: "path", match: "equals", value: "/pages/beef" }])}, 'live', 0, now(), now(), now(), now()) RETURNING id`;
    for (const v of ["a", "b"]) {
      await sql`INSERT INTO ab_variations (experiment_id, tool_id, name, control, share, changes, first_seen_at, last_seen_at)
        VALUES (${e.id}, ${v}, ${v}, ${v === "a"}, 50, ${sql.json(v === "a" ? [] : [{ kind: "text", from: [], to: ["Limit 5 jars"] }])}, now(), now())`;
    }
    ids.push(e.id as string);
  }
});
after(async () => { await sql?.end(); await local?.stop(); });
beforeEach(async () => {
  await sql`DELETE FROM ab_picture_jobs`;
  await sql`DELETE FROM ab_picture_runs`;
  await sql`DELETE FROM ab_test_reviews`;
  await sql`DELETE FROM retake_jobs`;
  await sql`DELETE FROM retake_runs`;
});

test("Can picture for now queues a job; for later, or with nothing said, it waits and queues nothing", async () => {
  const now = await answer(0, "now");
  assert.deepEqual([now.laterAt, now.job?.state], [null, "queued"]);
  const later = await answer(1, "later");
  assert.ok(later.laterAt);
  assert.equal(later.job, null);
  assert.ok((await answer(2)).laterAt, "a page open since before the choice starts nothing in AWS");
  assert.deepEqual((await jobs()).map((j) => [j.review_id, j.state]), [[now.id, "queued"]]);
  assert.deepEqual([(await shown(0)).status, (await shown(1)).status], ["waiting", "waiting"]);
});

test("Start all queues every answer left for later, once", async () => {
  await answer(0, "later");
  await answer(1, "later");
  assert.deepEqual(await tx((t) => abStartLaterIn(t)), { started: 2 });
  assert.deepEqual(await tx((t) => abStartLaterIn(t)), { started: 0 });
  assert.equal(await queuedCount(sql, AB_TABLES), 2);
  assert.equal((await shown(0)).answer.laterAt, null);
});

test("an answer changed or taken back does not start: not its queued job, not at Start all", async () => {
  const old = await answer(0, "now");
  const anew = await answer(0, "now");
  assert.deepEqual((await jobs()).map((j) => [j.review_id, j.state]).sort(), [[old.id, "failed"], [anew.id, "queued"]].sort());
  await tx((t) => abUndoIn(t, ana, anew.id));
  assert.equal(await queuedCount(sql, AB_TABLES), 0);
  await answer(1, "later");
  await tx((t) => abAnswerIn(t, ana, { testId: ids[1], verdict: "cannot", reason: "login" }));
  assert.deepEqual(await tx((t) => abStartLaterIn(t)), { started: 0 });
});

test("the dispatcher starts an ab-run for a queued answer, and leaves page retakes to their own run", async () => {
  assert.equal(await look(sql, start, alive, Date.now(), AB_PICTURES), "idle");
  await answer(0, "now");
  assert.equal(await look(sql, start, alive, Date.now(), RETAKES), "idle", "no retake is queued");
  const retakes = await openRun(sql, "test");
  assert.ok(retakes);
  assert.equal(await look(sql, start, alive, Date.now(), AB_PICTURES), "started", "a retake run going does not hold it up");
  assert.equal(await look(sql, start, alive, Date.now(), AB_PICTURES), "running");
  assert.ok((await shown(0)).answer.job?.etaAt, "the card can say how long");
  assert.equal(AB_PICTURES.command, "ab-run");
  const live = await liveRun(sql, AB_TABLES);
  assert.equal(live?.taskArn, `arn:task/${live?.id}`);
  await claimPictures(sql, live!.id, 100);
  await sql`UPDATE ab_picture_runs SET heartbeat_at = now() - interval '10 minutes'`;
  assert.equal(await look(sql, start, alive, Date.now(), AB_PICTURES), "closed-stale");
  const s = await shown(0);
  assert.equal(s.status, "missed");
  assert.match(s.answer.job?.note ?? "", /^The A\/B run stopped answering/);
  assert.equal((await liveRun(sql))?.id, retakes, "the retake run goes on");
});

test("the night starts what was left before 02:00 UTC; one put back for the next night does not start again the same night", async () => {
  const a = await answer(0, "later");
  const b = await answer(1, "later");
  await sql`UPDATE ab_test_reviews SET later_at = '2026-12-14T22:00:00Z' WHERE id = ${a.id}`;
  await sql`UPDATE ab_test_reviews SET later_at = '2026-12-15T03:00:00Z' WHERE id = ${b.id}`;
  assert.equal(await look(sql, start, alive, Date.parse("2026-12-15T01:00:00Z"), AB_PICTURES), "idle");
  assert.equal(await look(sql, start, alive, Date.parse("2026-12-15T02:00:05Z"), AB_PICTURES), "started");
  const run = (await liveRun(sql, AB_TABLES))!.id;
  const taken = await claimPictures(sql, run, 100);
  assert.deepEqual(taken.map((j) => j.reviewId), [a.id]);
  await waitLonger(sql, taken[0], "Blimp has used its visits to this store for the day.");
  await sql`UPDATE ab_test_reviews SET later_at = '2026-12-15T02:06:00Z' WHERE id = ${a.id}`;
  await finishRun(sql, run, "done", null, AB_TABLES);
  assert.equal(await look(sql, start, alive, Date.parse("2026-12-15T02:30:00Z"), AB_PICTURES), "idle");
  const s = await shown(0);
  assert.equal(s.status, "waiting");
  assert.match(s.answer.job?.note ?? "", /visits to this store/);
  assert.equal(await look(sql, start, alive, Date.parse("2026-12-16T02:00:05Z"), AB_PICTURES), "started");
  assert.equal(await queuedCount(sql, AB_TABLES), 2);
});

test("an answer left for later and tried since by hand is not started again", async () => {
  const a = await answer(0, "later");
  await sql`UPDATE ab_test_reviews SET later_at = now() - interval '2 hours' WHERE id = ${a.id}`;
  await sql`INSERT INTO ab_answer_runs (review_id, at, day, outcome, pictures) VALUES (${a.id}, now() - interval '1 hour', current_date, 'not-pictured', 0)`;
  assert.equal((await shown(0)).status, "missed");
  assert.equal(await startLaterAnswers(sql), 0);
});

test("try again: now queues a new job, later waits; neither for an answer that is no longer the newest, or on its way", async () => {
  const a = await answer(0, "now");
  const [job] = await sql`SELECT id FROM ab_picture_jobs`;
  await assert.rejects(tx((t) => abAgainIn(t, ana, { id: a.id, when: "later" })), /on its way already/);
  await endPicture(sql, job.id as string, "failed", "The page could not be captured.");
  assert.equal((await shown(0)).status, "missed");
  const later = (await tx((t) => abAgainIn(t, ana, { id: a.id, when: "later" }))).answer;
  assert.ok(later.laterAt);
  assert.equal((await shown(0)).status, "waiting");
  const now = (await tx((t) => abAgainIn(t, ana, { id: a.id, when: "now" }))).answer;
  assert.deepEqual([now.laterAt, now.job?.state], [null, "queued"]);
  assert.equal(await queuedCount(sql, AB_TABLES), 1, "one job, though the wait ended too");
  await assert.rejects(tx((t) => abAgainIn(t, ana, { id: a.id, when: "soon" })), /now or later/);
  await answer(0, "later");
  await assert.rejects(tx((t) => abAgainIn(t, ana, { id: a.id, when: "now" })), (e: { status?: number }) => e.status === 409);
  assert.equal(await pictureLater(sql, a.id), false);
});

test("the app's role reads the jobs and runs, and writes neither", async () => {
  const [g] = await sql`SELECT has_table_privilege('sectionary_app', 'ab_picture_jobs', 'SELECT') AS reads, has_table_privilege('sectionary_app', 'ab_picture_jobs', 'INSERT') AS writes,
    has_table_privilege('sectionary_app', 'ab_picture_runs', 'UPDATE') AS writes_runs, has_table_privilege('anon', 'ab_picture_jobs', 'SELECT') AS data_api,
    has_function_privilege('anon', 'queue_ab_picture(uuid, uuid)', 'EXECUTE') AS anon_asks`;
  assert.deepEqual({ ...g }, { reads: true, writes: false, writes_runs: false, data_api: false, anon_asks: false });
});

// ---- A run's rounds, the commands played here ----

/** A repository of its own with the commands played: what each answer comes to, and which command breaks. */
function stage(o: { says: (answerId: string, host: string) => { state: AskedState["state"]; note?: string; outcome?: string; reason?: string }; breaks?: string; pass?: boolean }) {
  const repo = mkdtempSync(path.join(tmpdir(), "ab-run-"));
  const ledger = path.join(repo, "data", "ab-captures.jsonl");
  const ran: Step[] = [];
  const steps: RunSteps = async (list) => {
    for (const s of list) {
      ran.push(s);
      if (s.name === o.breaks) return 1;
      const arg = (name: string) => s.args[s.args.indexOf(name) + 1];
      if (s.name === "ab-pass" && o.pass !== false) {
        mkdirSync(path.join(repo, "data", "ab-tests"), { recursive: true });
        writeFileSync(path.join(repo, "data", "ab-tests", `${new Date().toISOString().slice(0, 10)}.jsonl`), "");
      }
      if (s.name === "ab-capture") {
        const { asked } = JSON.parse(readFileSync(arg("--asked"), "utf8")) as { asked: { answerId: string; host: string }[] };
        const answers: AskedState[] = [];
        for (const a of asked) {
          const x = o.says(a.answerId, a.host);
          answers.push({ answerId: a.answerId, state: x.state, note: x.note ?? null });
          if (!x.outcome) continue;
          const at = new Date().toISOString();
          mkdirSync(path.dirname(ledger), { recursive: true });
          appendFileSync(ledger, JSON.stringify({ day: at.slice(0, 10), at, host: a.host, experimentId: "ig", url: PAGE, outcome: x.outcome, pictures: x.outcome === "pictured" ? 4 : 0, answer: a.answerId, ...(x.reason ? { reason: x.reason } : {}) }) + "\n");
          if (x.outcome === "pictured") {
            mkdirSync(path.join(arg("--out"), a.host, "beef"), { recursive: true });
            writeFileSync(path.join(arg("--out"), a.host, "beef", "manifest.json"), "{}");
          }
        }
        writeFileSync(arg("--report"), JSON.stringify({ version: 1, answers }));
      }
      if (s.name === "ab-outcomes") await outcomesIn(sql, outcomesOf(readFileSync(ledger, "utf8")));
    }
    return 0;
  };
  return { repo, ran, steps, names: () => ran.map((s) => s.name), done: () => rmSync(repo, { recursive: true, force: true }) };
}
const go = async (s: ReturnType<typeof stage>, n = 1) => {
  const run = (await liveRun(sql, AB_TABLES))?.id ?? (await openRun(sql, "test", AB_TABLES))!;
  await round(sql, run, await claimPictures(sql, run, 100), n, () => false, s.steps, s.repo);
};

test("a round pictures the queued answers in a folder of its own and loads them; each card says how it went", async () => {
  await answer(0, "now");
  await answer(1, "now");
  await answer(2, "now");
  const s = stage({ says: (_, host) => host === "dogs.test" ? { state: "asked", outcome: "pictured" }
    : host === "cats.test" ? { state: "asked", outcome: "not-pictured", reason: "desktop A/B pinned versions: no block that changes holds what the test changes" }
    : { state: "later", note: "Blimp has used its visits to this store for the day." } });
  try {
    await go(s);
    assert.deepEqual(s.names(), ["ab-pass", "ab-import", "ab-capture", "image-process", "import", "ab-broken", "ab-outcomes"]);
    const capture = s.ran[2].args;
    const folder = capture[capture.indexOf("--out") + 1];
    assert.match(path.relative(s.repo, folder).replaceAll("\\", "/"), /^data\/ab-runs\//);
    assert.equal(capture[capture.indexOf("--beside") + 1], path.join(s.repo, "data"), "the store's limits count from the one ledger");
    assert.deepEqual(s.ran[4].args, [folder, "--run", abRunLabel(new Date())]);
    assert.deepEqual([(await shown(0)).status, (await shown(1)).status, (await shown(2)).status], ["pictured", "missed", "waiting"]);
    assert.ok((await shown(2)).answer.laterAt, "its store's day is used up: the next night");
    assert.equal(await queuedCount(sql, AB_TABLES), 0);
  } finally { s.done(); }
});

test("pictures that never reached Blimp are missed, not pictured; nothing kept loads nothing", async () => {
  const first = await answer(0, "now");
  const lost = stage({ says: () => ({ state: "asked", outcome: "pictured" }), breaks: "import" });
  try {
    await go(lost);
    const s = await shown(0);
    assert.equal(s.status, "missed");
    assert.match(s.answer.job?.note ?? "", /Loading the pictures into Blimp did not finish \(exit code 1\)/);
  } finally { lost.done(); }
  await tx((t) => abAgainIn(t, ana, { id: first.id, when: "now" }));
  const nothing = stage({ says: () => ({ state: "asked", outcome: "not-pictured" }) });
  try {
    await go(nothing, 2);
    assert.deepEqual(nothing.names(), ["ab-pass", "ab-import", "ab-capture", "ab-broken", "ab-outcomes"]);
    assert.equal((await shown(0)).status, "missed");
  } finally { nothing.done(); }
});

test("a step that breaks ends every answer of the round, saying which; a test with no pass is not captured", async () => {
  await answer(0, "now");
  const broken = stage({ says: () => ({ state: "asked" }), breaks: "ab-capture" });
  try {
    await go(broken);
    assert.deepEqual(broken.names(), ["ab-pass", "ab-import", "ab-capture"]);
    assert.match((await jobs())[0].note ?? "", /The capture did not finish \(exit code 1\)/);
    assert.equal((await shown(0)).status, "missed");
  } finally { broken.done(); }
  await answer(1, "now");
  const none = stage({ says: () => ({ state: "asked" }), pass: false });
  try {
    await go(none, 2);
    assert.deepEqual(none.names(), ["ab-pass"]);
    assert.match((await shown(1)).answer.job?.note ?? "", /could not be read today/);
  } finally { none.done(); }
});

test("an answer whose page another test took goes in the next round; when nothing else moved, it waits for the night", async () => {
  const a = await answer(0, "now");
  await answer(1, "now");
  const s = stage({ says: (id) => id === a.id ? { state: "again" } : { state: "asked", outcome: "not-pictured" } });
  try {
    await go(s);
    assert.equal(await queuedCount(sql, AB_TABLES), 1);
    await go(s, 2);
    assert.equal(await queuedCount(sql, AB_TABLES), 0);
    assert.ok((await shown(0)).answer.laterAt);
  } finally { s.done(); }
});

test("a test finished, or pictured already, ends without a visit", async () => {
  const a = await answer(0, "now");
  await answer(1, "now");
  await sql`UPDATE ab_experiments SET status = 'ended' WHERE id = ${ids[0]}`;
  const s = stage({ says: () => ({ state: "asked", outcome: "not-pictured" }) });
  try {
    await go(s);
    const asked = JSON.parse(readFileSync(s.ran[2].args[s.ran[2].args.indexOf("--asked") + 1], "utf8")).asked as { host: string; fresh: boolean }[];
    assert.deepEqual(asked.map((x) => [x.host, x.fresh]), [["cats.test", true]]);
    assert.match((await jobs()).find((j) => j.review_id === a.id)?.note ?? "", /changed, or the test has finished/);
  } finally {
    s.done();
    await sql`UPDATE ab_experiments SET status = 'live' WHERE id = ${ids[0]}`;
  }
});

test("the run's helpers: an answer's newest try since the round began, what each state comes to, folders and times", () => {
  const line = (at: string, outcome: string, more = {}) => JSON.stringify({ at, outcome, answer: "a", ...more });
  const tries = triesOf([line("2026-12-15T01:00:00.000Z", "pictured"), line("2026-12-15T03:00:00.000Z", "skipped", { visits: 2, reason: "x" }), line("2026-12-15T02:30:00.000Z", "failed"), "{\"answer\""].join("\n"), "2026-12-15T02:00:00.000Z");
  assert.deepEqual([...tries], [["a", { at: "2026-12-15T03:00:00.000Z", outcome: "skipped", reason: "x", visits: 2 }]]);
  const s = (state: AskedState["state"], note: string | null = null): AskedState => ({ answerId: "a", state, note });
  const t = (outcome: string, reason = "", visits = 0) => ({ at: "", outcome, reason, visits });
  assert.equal(fateOf(undefined, undefined).end, "failed");
  assert.equal(fateOf(s("asked"), undefined).end, "failed");
  assert.equal(fateOf(s("asked"), t("pictured")).end, "kept");
  assert.equal(fateOf(s("asked"), t("partly")).end, "kept");
  assert.equal(fateOf(s("asked"), t("not-pictured")).end, "done");
  assert.match(fateOf(s("asked"), t("failed", "http-403")).note ?? "", /http-403/);
  assert.equal(fateOf(s("asked"), t("skipped", "pinning stopped for this run: a write got out")).end, "later");
  assert.equal(fateOf(s("asked"), t("skipped", "pinning stopped for this run: a write got out", 1)).end, "done", "its own visit stopped it");
  assert.equal(fateOf(s("blocked", "The store is on the block list."), undefined).note, "The store is on the block list.");
  assert.equal(fateOf(s("skipped"), t("skipped", "audience: visitors from IE only")).end, "done");
  const at = new Date("2026-12-15T02:00:05Z");
  assert.equal(abRoundFolder(at, "6b7c6fb9-0000-4000-8000-000000000001", 2).replaceAll("\\", "/"), "data/ab-runs/2026-12-15T02-00-05-6b7c6fb9-2");
  assert.equal(holdsCaptures(path.join(tmpdir(), "not-there")), false);
  assert.equal(pictureSeconds([1]), AB_ESTIMATE.passSeconds + AB_ESTIMATE.pageSeconds + AB_ESTIMATE.finishSeconds + AB_ESTIMATE.importSeconds);
  assert.equal(pictureSeconds([1, 1, 1, 1]) - pictureSeconds([1]), AB_ESTIMATE.pageSeconds, "two stores at a time");
  const file = askedFile([{ answerId: "a", at: "2026-12-13T10:00:00.000Z" } as never], [{ id: "j", reviewId: "a", requestedAt: "2026-12-15T02:00:00.000Z" }], at);
  assert.deepEqual([file.asked[0].at, file.asked[0].fresh], ["2026-12-15T02:00:00.000Z", true], "a try asked for is a new try");
});
