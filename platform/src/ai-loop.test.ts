// npm test: the weekly round and the daily check (ai-round.ts, ai-check.ts) against real Postgres databases (PGlite):
// the app's, with every migration applied, and the model's own, with platform/ai-db/ applied, as apart as they are in
// production. S3, SageMaker and CloudWatch Logs are stand-ins: a job is done the moment it is created, having answered
// the test.jsonl of its "snapshot" channel the way each test says, and left predictions.jsonl in its output.tar.gz,
// as job.py does. Nothing here talks to AWS.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import postgres from "postgres";
import { modelReviewer, RULES_REVIEWER } from "../../web/src/lib/review-rules.ts";
import { withdrawRuleFlags } from "../../web/src/server/recapture.ts";
import { score, type Prediction } from "./ai-bench.js";
import { actionFor, actOn, dailyCheck, DONE_BEFORE, FLAG_AT, HIDE_AT, LAST_OF_STORE, LOOK_BACK_MS, type CheckDeps, type CheckOptions } from "./ai-check.js";
import { cutSnapshot, newBlocks, type Example, type Snapshot } from "./ai-data.js";
import { migrateAiDb } from "./ai-db.js";
import { history, promote, registerVersion, reject, saveBenchmark, versions } from "./ai-models.js";
import { MIN_NEW_DECISIONS, newDecisions, nextVersion, ROUND_BY, weeklyRound, type RoundDeps, type RoundOptions } from "./ai-round.js";
import { tarGz, untarGz, type S3 } from "./ai-store.js";
import type { AwsSettings } from "./ai-train.js";
import type { AwsJson } from "./aws-json.js";
import { startLocalDb, type LocalDb } from "./local-db.js";

let local: LocalDb;
let sql: postgres.Sql;
let aiLocal: LocalDb;
let ai: postgres.Sql;
let ana: string;
const ANA = "ana@blimp.test";
const BUCKET = "blimp-ai-eu";
const SETTINGS: AwsSettings = { bucket: BUCKET, region: "eu-west-1", role: "arn:aws:iam::123456789012:role/blimp-sagemaker" };

type Store = { host: string; url: string; site: string; page: string; capture: string };
/** A store with one product page and its capture: approved by a person (so it is the page's live one) unless told. */
async function store(host: string, status: "approved" | "pending" = "approved"): Promise<Store> {
  const url = `https://${host}/products/mug`;
  const [s] = await sql`INSERT INTO sites (host, origin, platform) VALUES (${host}, ${`https://${host}`}, 'shopify') RETURNING id`;
  const [p] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${s.id}, ${url}, 'product', 'products-mug') RETURNING id`;
  return { host, url, site: s.id, page: p.id, capture: await capture({ page: p.id }, status) };
}
async function capture(s: { page: string }, status: "approved" | "pending" = "approved"): Promise<string> {
  const [c] = await sql`INSERT INTO captures (page_id, captured_at, review_status, reviewed_by, reviewed_at, desktop, mobile)
    VALUES (${s.page}, now(), ${status}, ${status === "approved" ? ANA : null}, ${status === "approved" ? new Date() : null},
      ${sql.json({ strategy: "shopify-sections+refine", fullHeight: 6000 })}, ${sql.json({ strategy: "flow", fullHeight: 9000 })})
    RETURNING id`;
  return c.id as string;
}
let nextIndex = 0;
/** A block of a store's capture: 500px, with words and a picture, on the wall, with a screenshot. */
async function block(s: Store, o: { hidden?: boolean } = {}): Promise<string> {
  const i = nextIndex++;
  const [b] = await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background,
      image_key, thumbnail_key, wall_hidden)
    VALUES (${s.capture}, ${`b${i}`}, ${i}, 'desktop', 'hero', ${i * 100}, 500, 1440, 'Shop the collection', 19, 0, 1, 0, '#fff',
      ${`https://cdn.test/${i}.webp`}, ${`https://cdn.test/${i}_thumb.webp`}, ${o.hidden ?? false})
    RETURNING id`;
  return b.id as string;
}
/** Ana's decision on a block: hidden for a fault, or kept. */
async function decide(s: Store, blockId: string, verdict: "problem" | "fine", issue = "overlay"): Promise<string> {
  const [r] = await sql`INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_id, reviewer_label, action, issue, status, resolved_by, resolved_by_id, resolved_at, applied_blocks)
    VALUES (${blockId}, ${sql.json({ host: s.host, url: s.url, viewport: "desktop", index: 0, top: 0, height: 500, type: "hero" })}, 'block', 'person', ${ana}, ${ANA},
      ${verdict === "problem" ? "hide" : "keep"}, ${verdict === "problem" ? issue : null}, 'applied', ${ANA}, ${ana}, now(), ARRAY[${blockId}::uuid])
    RETURNING id`;
  if (verdict === "problem") await sql`UPDATE blocks SET wall_hidden = true, wall_hidden_reason = ${`review: ${issue}`} WHERE id = ${blockId}`;
  return r.id as string;
}

/** What a stand-in job says of an item: nothing (it could not answer), or a verdict. */
type Said = { verdict: "fine" | "problem"; issue?: string; confidence?: number } | undefined;
type Item = { id: string; block: { id: string }; label?: { verdict: "fine" | "problem"; issue: string | null } };

/** The bucket, shared by every test as S3 is: a round reads the snapshot an earlier round put there. */
const objects = new Map<string, Buffer>();

/**
 * S3, SageMaker and CloudWatch Logs as stand-ins. A job created is done at once (or failed, when `fails` says so): it
 * has answered each item in its "snapshot" channel's test.jsonl with `answer`, in its output.tar.gz.
 */
function cloud(answer: (job: string, item: Item) => Said, fails: (job: string) => boolean = () => false) {
  const puts: string[] = [];
  const s3: S3 = {
    send: async (command: PutObjectCommand | GetObjectCommand) => {
      const where = `${command.input.Bucket}/${command.input.Key}`;
      if (command instanceof PutObjectCommand) {
        puts.push(command.input.Key!);
        objects.set(where, Buffer.from(command.input.Body as string | Buffer));
        return {};
      }
      const body = objects.get(where);
      if (!body) throw Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
      return { Body: { transformToByteArray: async () => new Uint8Array(body) } };
    },
  };
  type Channel = { ChannelName: string; DataSource: { S3DataSource: { S3Uri: string } } };
  const jobs: { name: string; hyper: Record<string, string>; channels: Record<string, string> }[] = [];
  const call: AwsJson = async (_service, action, body) => {
    const b = body as { TrainingJobName: string; HyperParameters: Record<string, string>; InputDataConfig: Channel[] };
    if (action === "CreateTrainingJob") {
      const channels = Object.fromEntries(b.InputDataConfig.map((c) => [c.ChannelName, c.DataSource.S3DataSource.S3Uri]));
      jobs.push({ name: b.TrainingJobName, hyper: b.HyperParameters, channels });
      const items = (objects.get(`${channels.snapshot.replace("s3://", "")}test.jsonl`)?.toString("utf8") ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Item);
      const lines = items.flatMap((item) => {
        const said = answer(b.TrainingJobName, item);
        return said ? [`${JSON.stringify({ id: item.id, verdict: said.verdict, issue: said.verdict === "problem" ? (said.issue ?? "other") : null, confidence: said.confidence ?? 0.99 })}\n`] : [];
      });
      objects.set(`${BUCKET}/blimp/jobs/${b.TrainingJobName}/output/output.tar.gz`, tarGz([{ name: "predictions.jsonl", body: Buffer.from(lines.join("")) }]));
      return {};
    }
    if (action === "DescribeTrainingJob") {
      const failed = fails(b.TrainingJobName);
      return {
        TrainingJobName: b.TrainingJobName, TrainingJobStatus: failed ? "Failed" : "Completed", ...(failed ? { FailureReason: "AlgorithmError: it broke" } : {}),
        ModelArtifacts: { S3ModelArtifacts: `s3://${BUCKET}/blimp/jobs/${b.TrainingJobName}/output/model.tar.gz` },
      };
    }
    if (action === "DescribeLogStreams") return { logStreams: [] };
    throw new Error(`The stand-in does not know ${action}`);
  };
  return { s3, call, puts, jobs };
}

/** A clock that moves on a minute each time it is read, so no two jobs share a name. */
function clock(start = Date.now()) {
  let at = start;
  return () => new Date((at += 60_000));
}
/** Answers as people decided: what a version that learned well says. */
const right = (_job: string, item: Item): Said => (item.label ? { verdict: item.label.verdict, issue: item.label.issue ?? undefined } : { verdict: "fine" });
/** The other way round. */
const wrong = (_job: string, item: Item): Said => (item.label?.verdict === "fine" ? { verdict: "problem", issue: "overlay" } : { verdict: "fine" });

function roundWith(aws: ReturnType<typeof cloud>, lines: string[]): RoundDeps {
  return { app: sql, ai, s3: aws.s3, settings: SETTINGS, call: aws.call, print: (l) => lines.push(l), shot: async () => null, sleep: async () => {}, now: clock() };
}
const ROUND: RoundOptions = { name: "blimp", by: ROUND_BY, min: 4, hours: 4, dryRun: false };
function checkWith(aws: ReturnType<typeof cloud>, lines: string[]): CheckDeps {
  return { app: sql, ai, s3: aws.s3, settings: SETTINGS, call: aws.call, print: (l) => lines.push(l), sleep: async () => {}, now: clock() };
}
const CHECK: CheckOptions = { name: "blimp", limit: 5000, limits: { hideAt: HIDE_AT, flagAt: FLAG_AT }, hours: 3, dryRun: false };

const statusOf = async (version: string) => (await versions(ai, "blimp")).find((m) => m.version === version)?.status;

let train: Store;
let test1: Store;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  aiLocal = await startLocalDb({ migrate: false });
  ai = postgres(aiLocal.url, { max: 2, prepare: false, onnotice: () => {} });
  await migrateAiDb(ai);
  [{ id: ana }] = await sql`INSERT INTO auth.users (id) VALUES (gen_random_uuid()) RETURNING id`;
  await sql`INSERT INTO users (id, email, is_staff) VALUES (${ana}, ${ANA}, true)`;
  // c.test is a store to train on and e.test one to test on (ai.test.ts holds the split).
  train = await store("c.test");
  test1 = await store("e.test");
});
after(async () => { await sql.end(); await ai.end(); await local.stop(); await aiLocal.stop(); });

test("the number after a version, and which decisions are new", () => {
  assert.deepEqual(["0", "1.0", "1.9", "2", "3.0.1", undefined].map((v) => nextVersion(v)), ["1.0", "1.1", "1.10", "2.1", "3.0.2", "1.0"]);
  const ex = (id: string) => ({ id }) as Example;
  const now = { train: [ex("r:1"), ex("r:2"), ex("b:9")], test: [ex("r:3")] } as Snapshot;
  assert.deepEqual(newDecisions(now), ["r:1", "r:2", "r:3"], "clean blocks are not decisions");
  assert.deepEqual(newDecisions(now, { train: [ex("r:1")], test: [ex("b:9")] } as Snapshot), ["r:2", "r:3"]);
  assert.equal(MIN_NEW_DECISIONS, 100);
});

test("what the live version does with an answer: hide when sure, flag when less sure, 'other' only flagged", () => {
  const at = (verdict: "fine" | "problem" | null, issue: string | null, confidence: number | null) => actionFor({ verdict, issue, confidence });
  assert.equal(at("problem", "blank", 0.95), "hide");
  assert.equal(at("problem", "blank", HIDE_AT), "hide");
  assert.equal(at("problem", "overlay", 0.89), "flag");
  assert.equal(at("problem", "overlay", FLAG_AT), "flag");
  assert.equal(at("problem", "overlay", 0.59), "none");
  assert.equal(at("problem", "other", 0.99), "flag", "'other' says too little to hide for");
  assert.equal(at("fine", null, 0.99), "none");
  assert.equal(at(null, null, null), "none", "no answer, nothing done");
  assert.equal(at("problem", "blank", null), "none", "nor without a confidence");
  assert.equal(actionFor({ verdict: "problem", issue: "blank", confidence: 0.8 }, { hideAt: 0.75, flagAt: 0.5 }), "hide", "the limits are the command's");
});

test("until a trained version is in shadow, the check has nothing to look at and starts nothing", async () => {
  const aws = cloud(right);
  const lines: string[] = [];
  assert.deepEqual(await dailyCheck(checkWith(aws, lines), CHECK), []);
  assert.deepEqual(lines, ["No trained version of blimp is in shadow or live: there are no new blocks to look at. (npm run ai lists the versions.)"]);
  assert.deepEqual([aws.jobs, aws.puts], [[], []]);
});

test("a round with too few new decisions trains nothing and changes nothing", async () => {
  await decide(train, await block(train), "problem");
  const aws = cloud(right);
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), { ...ROUND, min: MIN_NEW_DECISIONS });
  assert.equal("error" in r ? r.error : r.outcome, "too-few");
  assert.equal((r as { fresh: number }).fresh, 1);
  assert.match(lines[0], /^Snapshot [0-9a-f]{12}: 1 decisions people stand behind \(1 to train on, 0 to test on\), 1 of them new in all, as no version has been trained yet\.$/);
  assert.match(lines[1], /at least 100 new decisions: nothing was trained, and nothing was changed/);
  assert.deepEqual([aws.jobs, aws.puts], [[], []], "nothing in S3, no job");
  assert.deepEqual((await versions(ai, "blimp")).map((m) => `${m.version} ${m.status}`), ["0 live"]);
});

test("a dry run says what the round would train, and starts nothing", async () => {
  await decide(train, await block(train), "fine");
  await decide(train, await block(train), "problem", "blank");
  await decide(test1, await block(test1), "problem");
  await decide(test1, await block(test1), "fine");
  for (let i = 0; i < 4; i++) { await block(train); await block(test1); } // clean blocks: on the wall, nobody reviewed them
  const aws = cloud(right);
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), { ...ROUND, dryRun: true });
  assert.equal("error" in r ? r.error : r.outcome, "dry-run");
  assert.equal((r as { fresh: number }).fresh, 5);
  assert.match(lines.at(-1)!, /^A dry run: the round would train Blimp 1\.0 on snapshot [0-9a-f]{12} \(\d+ examples to train on, \d+ to test on\)\. Nothing was started\.$/);
  assert.deepEqual([aws.jobs, aws.puts], [[], []]);
});

let firstSnapshot: string;
test("the round trains the next version, scores it beside the live one on the same items, and puts it in shadow when it passes the gate", async () => {
  const aws = cloud(right);
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), ROUND);
  if ("error" in r) assert.fail(r.error);
  assert.equal(r.outcome, "shadow");
  assert.equal((r as { version: string }).version, "1.0");
  const [job] = aws.jobs;
  assert.equal(aws.jobs.length, 1, "the rules, live, are scored here: no second job");
  assert.match(job.name, /^blimp-1-0-\d{8}-\d{6}$/);
  firstSnapshot = /blimp\/snapshots\/([0-9a-f]{12})\//.exec(job.channels.snapshot)![1];
  assert.deepEqual(aws.puts, [
    `blimp/snapshots/${firstSnapshot}/train.jsonl`, `blimp/snapshots/${firstSnapshot}/test.jsonl`, `blimp/snapshots/${firstSnapshot}/manifest.json`,
    `blimp/jobs/${job.name}/code.tar.gz`, `blimp/jobs/${job.name}/job.json`,
  ]);
  assert.equal(job.hyper.predict_only, undefined, "a training job");
  const record = JSON.parse(objects.get(`${BUCKET}/blimp/jobs/${job.name}/job.json`)!.toString("utf8"));
  assert.deepEqual([record.version, record.hours, record.by, record.trial, record.notes],
    ["1.0", 4, "weekly round", false, "Trained by the weekly round on 5 new decisions in all, as no version has been trained yet."]);

  assert.deepEqual((await versions(ai, "blimp")).map((m) => `${m.version} ${m.status}`), ["0 live", "1.0 shadow"]);
  const scored = await ai<{ version: string; dataset: string }[]>`SELECT m.version, b.dataset FROM ai_benchmarks b JOIN ai_models m ON m.id = b.model_id ORDER BY m.version`;
  assert.deepEqual(scored.map((s) => ({ ...s })), [{ version: "0", dataset: firstSnapshot }, { version: "1.0", dataset: firstSnapshot }], "both on the same items");
  const events = (await history(ai, "blimp", "1.0")).map((e) => [e.event, e.made_by]);
  assert.deepEqual(events, [["registered", "weekly round"], ["benchmarked", "weekly round"], ["shadow", "weekly round"]]);
  assert.match((await history(ai, "blimp", "1.0")).at(-1)!.note!, /Put in shadow by the weekly round\.$/);
  assert.match(lines.at(-1)!, /^Blimp 1\.0 passes the gate and is in shadow/);
});

test("while a version is in shadow, the round waits for a person to decide on it", async () => {
  const aws = cloud(right);
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), ROUND);
  assert.deepEqual(r, { outcome: "waiting", shadow: "1.0" });
  assert.match(lines[0], /^Blimp 1\.0 is in shadow\. A person decides first whether it goes live \(npm run ai -- promote 1\.0 --to live/);
  assert.deepEqual([aws.jobs, aws.puts], [[], []]);
});

test("against a trained live version the live one answers the same items in a job of its own, and a version that does worse is turned down", async () => {
  const moved = await promote(ai, { name: "blimp", version: "1.0", to: "live", by: "ana", early: "The tests do not wait seven days." });
  assert.ok(!("error" in moved), JSON.stringify(moved));
  for (const [s, verdict] of [[train, "problem"], [train, "fine"], [test1, "problem"], [test1, "fine"]] as const) await decide(s, await block(s), verdict);
  // 1.1 learned it all the wrong way round; 1.0 answers as people decided.
  const aws = cloud((job, item) => (job.startsWith("blimp-1-0-bench-") ? right(job, item) : wrong(job, item)));
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), ROUND);
  if ("error" in r) assert.fail(r.error);
  assert.equal(r.outcome, "rejected");
  assert.deepEqual(aws.jobs.map((j) => j.name.replace(/-\d{8}-\d{6}$/, "")), ["blimp-1-1", "blimp-1-0-bench"]);
  const [trained, bench] = aws.jobs;
  assert.equal(bench.hyper.predict_only, "1");
  assert.equal(bench.channels.snapshot, trained.channels.snapshot, "the live version answers the new version's test items");
  const live = (await versions(ai, "blimp")).find((m) => m.version === "1.0")!;
  assert.equal(bench.channels.model, live.artifact, "with its own weights");
  assert.deepEqual((await versions(ai, "blimp")).map((m) => `${m.version} ${m.status}`), ["0 retired", "1.0 live", "1.1 rejected"]);
  const turned = (await history(ai, "blimp", "1.1")).at(-1)!;
  assert.equal(turned.event, "rejected");
  assert.match(turned.note!, /^The weekly round turned it down: on snapshot [0-9a-f]{12} it does not pass the gate against Blimp 1\.0\. It agrees with people on 0\.0% of the items/);
  assert.match(lines.at(-1)!, /Blimp 1\.0 stays live\.$/);
});

test("new decisions are counted since the newest trained version, even one turned down", async () => {
  const aws = cloud(right);
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(aws, lines), ROUND);
  assert.equal("error" in r ? r.error : r.outcome, "too-few");
  assert.equal((r as { fresh: number }).fresh, 0);
  assert.match(lines[0], /0 of them new since Blimp 1\.1 was trained \(snapshot [0-9a-f]{12}\)\.$/);
});

// The daily check, with 1.0 live from here on. Its new blocks are those of captures made since it went into shadow.
let k: Store;
const b: Record<string, string> = {};
/** The model's hide of the blank block. */
let blankHide: string;

test("the live version hides what it is sure of, flags what it is less sure of, leaves the rest, and keeps every answer", async () => {
  k = await store("k.test");
  for (const name of ["blank", "fine", "unsure", "other", "hidden", "ruled", "doubt", "unseen"]) b[name] = await block(k);
  const m = await store("m.test");
  b.last = await block(m);
  // Already decided before the model looked: a person hid one, and the rules flagged another at import.
  await decide(k, b.hidden, "problem");
  await sql`INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment, status)
    VALUES (${b.ruled}, ${sql.json({ host: k.host, url: k.url })}, 'block', 'agent', ${RULES_REVIEWER}, 'hide', 'sliver', 'a strip', 'open')`;
  const says: Record<string, Said> = {
    [b.blank]: { verdict: "problem", issue: "blank", confidence: 0.95 },
    [b.fine]: { verdict: "fine", confidence: 0.9 },
    [b.unsure]: { verdict: "problem", issue: "overlay", confidence: 0.7 },
    [b.other]: { verdict: "problem", issue: "other", confidence: 0.95 },
    [b.hidden]: { verdict: "problem", issue: "overlay", confidence: 0.99 },
    [b.ruled]: { verdict: "problem", issue: "sliver", confidence: 0.95 },
    [b.doubt]: { verdict: "problem", issue: "low-value", confidence: 0.4 },
    [b.unseen]: undefined,
    [b.last]: { verdict: "problem", issue: "blank", confidence: 0.97 },
  };
  const aws = cloud((_job, item) => (item.block.id in says ? says[item.block.id] : { verdict: "fine" }));
  const lines: string[] = [];
  const r = await dailyCheck(checkWith(aws, lines), CHECK);
  if ("error" in r) assert.fail(r.error);
  assert.deepEqual(r, [{ version: "1.0", status: "live", looked: 9, hidden: 1, flagged: 3, failed: false }]);
  const [job] = aws.jobs;
  assert.match(job.name, /^blimp-1-0-check-\d{8}-\d{6}$/);
  assert.equal(job.hyper.predict_only, "1");
  assert.equal(job.channels.snapshot, `s3://${BUCKET}/blimp/checks/${job.name}/`);
  assert.deepEqual(aws.puts, [`blimp/checks/${job.name}/test.jsonl`, `blimp/checks/${job.name}/manifest.json`, `blimp/jobs/${job.name}/code.tar.gz`]);
  const items = objects.get(`${BUCKET}/blimp/checks/${job.name}/test.jsonl`)!.toString("utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(items.map((i) => i.block.id).sort(), Object.values(b).sort(), "every new block, decided or not; none of the older captures'");
  assert.ok(items.every((i) => !("label" in i) && i.split === "test" && i.id === `b:${i.block.id}` && i.page.host && i.thumb), JSON.stringify(items[0]));

  const reviews = await sql<{ block_id: string; scope: string; action: string; status: string; issue: string; comment: string; resolved_by: string | null; parent_id: string | null }[]>`
    SELECT block_id, scope, action, status, issue, comment, resolved_by, parent_id FROM block_reviews WHERE reviewer_label = ${modelReviewer("1.0")} ORDER BY scope, created_at`;
  const on = (id: string, scope = "block") => reviews.filter((x) => x.block_id === id && x.scope === scope).map((x) => `${x.action} ${x.status} ${x.issue}`);
  assert.deepEqual(on(b.blank), ["hide applied blank"]);
  assert.deepEqual(on(b.unsure), ["hide open overlay"]);
  assert.deepEqual(on(b.other), ["hide open other"], "'other' is flagged, however sure");
  assert.deepEqual(on(b.last), ["hide open blank"], "a store's last block is flagged, not hidden");
  assert.deepEqual([on(b.fine), on(b.hidden), on(b.ruled), on(b.doubt), on(b.unseen)], [[], [], [], [], []]);
  assert.equal(reviews.find((x) => x.block_id === b.unsure)!.comment, "Blimp 1.0 is 70% sure.");
  assert.equal(reviews.find((x) => x.block_id === b.last)!.comment, `Blimp 1.0 is 97% sure. ${LAST_OF_STORE}`);
  assert.equal(reviews.find((x) => x.block_id === b.blank && x.scope === "block")!.resolved_by, "Blimp 1.0");
  // Hiding a blank block opens a retake of its page, as a person's hide does, from the hide.
  const retake = reviews.filter((x) => x.scope === "page");
  assert.deepEqual(retake.map((x) => `${x.action} ${x.status} ${x.issue}`), ["retake open blank"]);
  blankHide = retake[0].parent_id!;
  const wall = async (id: string) => { const [x] = await sql`SELECT wall_hidden, wall_hidden_reason FROM blocks WHERE id = ${id}`; return [x.wall_hidden, x.wall_hidden_reason]; };
  assert.deepEqual(await wall(b.blank), [true, "review: blank: Blimp 1.0 is 95% sure."]);
  assert.deepEqual([await wall(b.last), await wall(b.unsure)], [[false, null], [false, null]], "flagged, still on the wall");

  // The model's own decisions are an AI's: they teach it nothing.
  const fed = await sql`SELECT DISTINCT raised_by, by_person FROM feedback_log WHERE id IN (SELECT 'r:' || id FROM block_reviews WHERE reviewer_label = ${modelReviewer("1.0")})`;
  assert.deepEqual(fed.map((x) => ({ ...x })), [{ raised_by: "ai", by_person: false }]);

  const kept = await ai<{ block_id: string; mode: string; verdict: string | null; issue: string | null; confidence: number | null; action: string; note: string | null }[]>`
    SELECT block_id, mode, verdict, issue, confidence, action, note FROM ai_checks ORDER BY block_id`;
  const row = (id: string) => kept.find((x) => x.block_id === id)!;
  assert.equal(kept.length, 9);
  assert.ok(kept.every((x) => x.mode === "live"));
  assert.deepEqual([row(b.blank).action, row(b.unsure).action, row(b.other).action, row(b.last).action], ["hidden", "flagged", "flagged", "flagged"]);
  assert.equal(row(b.last).note, LAST_OF_STORE);
  assert.deepEqual([row(b.hidden).action, row(b.ruled).action], ["none", "none"]);
  assert.match(row(b.hidden).note!, /^Not done: someone reviewed or hid the block/);
  assert.match(row(b.ruled).note!, /^Not done: someone reviewed or hid the block/);
  assert.deepEqual([row(b.fine).verdict, row(b.fine).issue, row(b.fine).action, row(b.fine).note], ["fine", null, "none", null]);
  assert.deepEqual([row(b.doubt).verdict, row(b.doubt).action], ["problem", "none"], "too unsure to act on, and kept");
  assert.deepEqual([row(b.unseen).verdict, row(b.unseen).confidence], [null, null], "no answer");
  assert.ok(Math.abs(row(b.unsure).confidence! - 0.7) < 1e-6);

  assert.ok(lines.includes("Blimp 1.0 answered for 8 blocks: 1 fine, 7 with a fault (blank 2, overlay 2, other 1, sliver 1, low-value 1). No answer for 1 block: its picture could not be fetched, and it is not asked about again."), lines.join("\n"));
  assert.ok(lines.includes("As Blimp 1.0 it hid 1 from the wall and flagged 3 for /review."), lines.join("\n"));
});

test("a person's decision on what the model did is what it learns from, and its answers are set beside people's", async () => {
  // Ana turns down the flag on the block it was unsure of: it was fine.
  const [flag] = await sql`UPDATE block_reviews SET status = 'rejected', resolved_by = ${ANA}, resolved_by_id = ${ana}, resolved_at = now(), resolution_note = 'Kept: nothing wrong with it.'
    WHERE block_id = ${b.unsure} AND reviewer_label = ${modelReviewer("1.0")} RETURNING id`;
  const [log] = await sql`SELECT label, by_person, raised_by FROM feedback_log WHERE id = ${`r:${flag.id}`}`;
  assert.deepEqual({ ...log }, { label: "fine", by_person: true, raised_by: "ai" }, "a person stands behind it now");
  const snapshot = await cutSnapshot(sql);
  const taught = [...snapshot.train, ...snapshot.test].find((e) => e.id === `r:${flag.id}`);
  assert.deepEqual([taught?.label, taught?.weight], [{ verdict: "fine", issue: null }, 1], "the next round trains on it");

  const aws = cloud(right);
  const lines: string[] = [];
  const r = await dailyCheck(checkWith(aws, lines), CHECK);
  assert.deepEqual(r, [{ version: "1.0", status: "live", looked: 0, hidden: 0, flagged: 0, failed: false }]);
  assert.deepEqual(aws.jobs, [], "each block is looked at once");
  // People decided on two of its blocks: the one ana kept (it said overlay) and the one she hid as overlay before (it said overlay too).
  assert.deepEqual(lines.slice(1), [
    `Blimp 1.0, live: it has answered for 8 new blocks since ${lines[1].slice(-11, -1)}.`,
    "  People have decided on 2 of them. Blimp 1.0 agrees with them on 1 (50.0%), the capture rules on 1 (50.0%).",
    "  People found a fault in 1 of them: it found 1 (100.0%), the same fault for 1; the rules found 0.",
    "  People kept 1 of them: it called 1 a problem, the rules 0.",
  ]);
  assert.match(lines[0], /^Blimp 1\.0 \(live\): no new blocks since \d{4}-\d{2}-\d{2} that it has not looked at\.$/);
});

test("when the page is captured again, what the model did to the old capture is withdrawn", async () => {
  const withdrawn = await sql.begin((tx) => withdrawRuleFlags(tx, k.capture, "2026-12-09"));
  assert.equal(withdrawn, 3, "its hide of the blank block, its flag still waiting on 'other', and the rules' flag");
  const [blank] = await sql`SELECT wall_hidden, wall_hidden_reason FROM blocks WHERE id = ${b.blank}`;
  assert.deepEqual({ ...blank }, { wall_hidden: false, wall_hidden_reason: null }, "back on the wall: the new capture is looked at afresh");
  const notes = await sql`SELECT block_id, status, resolved_by, resolution_note FROM block_reviews WHERE reviewer_label = ${modelReviewer("1.0")} AND scope = 'block' AND resolved_by = 'import'`;
  assert.deepEqual(notes.map((x) => x.block_id).sort(), [b.blank, b.other].sort());
  assert.ok(notes.every((x) => x.status === "rejected" && x.resolution_note === "Withdrawn: this page was captured again on 2026-12-09, and the model looks at the new capture in its daily check."));
  const [log] = await sql`SELECT label FROM feedback_log WHERE id = ${`r:${blankHide}`}`;
  assert.equal(log.label, null, "a withdrawn hide says nothing any more");
  const [kept] = await sql`SELECT status FROM block_reviews WHERE block_id = ${b.unsure} AND reviewer_label = ${modelReviewer("1.0")}`;
  assert.equal(kept.status, "rejected", "a person's decision on its flag stands");
});

test("a version in shadow only answers, beside the live one; a job that fails keeps nothing, so its blocks are looked at again", async () => {
  // 1.2 passes the gate against 1.0 on a snapshot both were scored on, and goes into shadow.
  const ex = (id: string, verdict: "fine" | "problem") => ({ id, label: { verdict, issue: verdict === "problem" ? "overlay" : null } }) as Example;
  const items = [ex("r:1", "problem"), ex("r:2", "fine"), ex("r:3", "fine")];
  const said = (verdicts: ("fine" | "problem")[]): Prediction[] => items.map((e, i) => ({ id: e.id, verdict: verdicts[i], issue: verdicts[i] === "problem" ? "overlay" : null }));
  const registered = await registerVersion(ai, { name: "blimp", version: "1.2", base: "Qwen/Qwen3.5-4B@851bf6e8", artifact: `s3://${BUCKET}/blimp/jobs/blimp-1-2-20261208-060000/output/model.tar.gz`, dataset: firstSnapshot, by: "ana" });
  if ("error" in registered) assert.fail(registered.error);
  await saveBenchmark(ai, { name: "blimp", version: "1.2", dataset: "aaaaaaaaaaaa", ...score(items, said(["problem", "fine", "fine"])), by: "ana" });
  await saveBenchmark(ai, { name: "blimp", version: "1.0", dataset: "aaaaaaaaaaaa", ...score(items, said(["fine", "fine", "fine"])), by: "ana" });
  const moved = await promote(ai, { name: "blimp", version: "1.2", to: "shadow", by: "ana" });
  assert.ok(!("error" in moved), JSON.stringify(moved));

  const n = await store("n.test", "pending");
  const fresh = [await block(n), await block(n)];
  const lines: string[] = [];
  const dry = await dailyCheck(checkWith(cloud(right), lines), { ...CHECK, dryRun: true });
  assert.deepEqual(dry, [
    { version: "1.0", status: "live", looked: 0, hidden: 0, flagged: 0, failed: false },
    { version: "1.2", status: "shadow", looked: 0, hidden: 0, flagged: 0, failed: false },
  ]);
  assert.ok(lines.includes("Blimp 1.2 (shadow) would look at 2 new blocks. A dry run: nothing was started."), lines.join("\n"));

  // 1.2's job fails: 1.0 still looks at the blocks waiting in Incoming, and acts on them.
  const failing = cloud(() => ({ verdict: "problem", issue: "overlay", confidence: 0.75 }), (job) => job.startsWith("blimp-1-2-check-"));
  const first = await dailyCheck(checkWith(failing, []), CHECK);
  assert.deepEqual(first, [
    { version: "1.0", status: "live", looked: 2, hidden: 0, flagged: 2, failed: false },
    { version: "1.2", status: "shadow", looked: 0, hidden: 0, flagged: 0, failed: true },
  ]);
  assert.deepEqual(failing.jobs.map((j) => j.name.replace(/-\d{8}-\d{6}$/, "")), ["blimp-1-0-check", "blimp-1-2-check"], "the live version first");
  assert.equal(failing.jobs[1].channels.model, registered.artifact);
  assert.deepEqual((await ai`SELECT count(*)::int AS n FROM ai_checks c JOIN ai_models m ON m.id = c.model_id WHERE m.version = '1.2'`)[0].n, 0);

  // The next day it answers, and decides nothing.
  const again = cloud(() => ({ verdict: "problem", issue: "blank", confidence: 0.99 }));
  const second = await dailyCheck(checkWith(again, []), CHECK);
  assert.deepEqual(second, [
    { version: "1.0", status: "live", looked: 0, hidden: 0, flagged: 0, failed: false },
    { version: "1.2", status: "shadow", looked: 2, hidden: 0, flagged: 0, failed: false },
  ]);
  const shadowed = await ai`SELECT c.block_id, c.mode, c.verdict, c.issue, c.action FROM ai_checks c JOIN ai_models m ON m.id = c.model_id WHERE m.version = '1.2' ORDER BY c.block_id`;
  assert.deepEqual(shadowed.map((x) => ({ ...x })), fresh.sort().map((id) => ({ block_id: id, mode: "shadow", verdict: "problem", issue: "blank", action: "none" })));
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM block_reviews WHERE reviewer_label = ${modelReviewer("1.2")}`;
  assert.equal(count, 0, "a version in shadow writes nothing to the app");
  assert.deepEqual(await statusOf("1.2"), "shadow");

  // Turned down, it is not asked again.
  await reject(ai, { name: "blimp", version: "1.2", by: "ana", note: "Done with it." });
  assert.deepEqual((await dailyCheck(checkWith(cloud(right), []), CHECK) as { version: string }[]).map((c) => c.version), ["1.0"]);
});

test("what an earlier check did and could not keep is kept as its own doing, not as someone else's decision", async () => {
  const s = await store("s.test", "pending");
  const [x, y] = [await block(s), await block(s)];
  // An earlier check acted on both, then failed before it kept its answers: the blocks are asked about again.
  await actOn(sql, modelReviewer("1.0"), [
    { block: x, issue: "blank", why: "Blimp 1.0 is 95% sure.", hide: true },
    { block: y, issue: "overlay", why: "Blimp 1.0 is 70% sure.", hide: false },
  ]);
  const says: Record<string, Said> = { [x]: { verdict: "problem", issue: "blank", confidence: 0.95 }, [y]: { verdict: "problem", issue: "overlay", confidence: 0.7 } };
  const lines: string[] = [];
  const r = await dailyCheck(checkWith(cloud((_job, item) => says[item.block.id] ?? { verdict: "fine" }), lines), CHECK);
  assert.deepEqual(r, [{ version: "1.0", status: "live", looked: 2, hidden: 0, flagged: 0, failed: false }], "nothing is done twice, nor counted as done today");
  const kept = await ai<{ block_id: string; action: string; note: string }[]>`SELECT block_id, action, note FROM ai_checks WHERE block_id IN ${ai([x, y])}`;
  assert.deepEqual(Object.fromEntries(kept.map((k) => [k.block_id, [k.action, k.note]])), { [x]: ["hidden", DONE_BEFORE], [y]: ["flagged", DONE_BEFORE] });
  assert.ok(lines.includes("It had acted on 2 of them already (hid 1, flagged 1), in an earlier check that could not keep its answers: those are kept now."), lines.join("\n"));
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM block_reviews WHERE block_id IN ${sql([x, y])} AND reviewer_label = ${modelReviewer("1.0")} AND scope = 'block'`;
  assert.equal(count, 2, "one review each, from the earlier check");
});

test("new blocks are read a page of ids at a time; what the version looked at is passed over, and only the blocks chosen are read whole", async () => {
  const q = await store("q.test", "pending");
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push(await block(q));
  const [{ at }] = await sql<{ at: Date }[]>`SELECT created_at AS at FROM captures WHERE id = ${q.capture}`;
  const order = [...ids].sort(); // one capture: its blocks by id
  const looked = new Set([order[0], order[1], order[3]]);
  const asked: string[][] = [];
  const seen = async (page: string[]) => { asked.push(page); return new Set(page.filter((id) => looked.has(id))); };

  const two = await newBlocks(sql, { from: at, limit: 2, page: 2, seen });
  assert.deepEqual(two.map((i) => i.block.id).sort(), [order[2], order[4]]);
  assert.deepEqual(asked, [[order[0], order[1]], [order[2], order[3]], [order[4]]], "in order, each id once, a page at a time");

  asked.length = 0;
  const one = await newBlocks(sql, { from: at, limit: 1, page: 2, seen });
  assert.deepEqual([one.map((i) => i.block.id), asked.length], [[order[2]], 2], "it stops reading once it has chosen enough");
  // Out of the way of the checks that follow: a capture turned down is neither live nor waiting.
  await sql`UPDATE captures SET review_status = 'rejected' WHERE id = ${q.capture}`;
});

test("each day goes on from the newest capture the version looked at, a day back: a capture that came in late is still looked at, an older one is not", async () => {
  const now = Date.now();
  const hours = (n: number) => new Date(now + n * 3_600_000);
  assert.ok(48 - 36 < LOOK_BACK_MS / 3_600_000 && 48 - 12 > LOOK_BACK_MS / 3_600_000, "36 hours is within a day of 48, 12 is not");
  // As if the newest capture 1.0 has looked at came in two days from now: today's look starts a day before that.
  const [newest] = await ai<{ id: number }[]>`SELECT c.id FROM ai_checks c JOIN ai_models m ON m.id = c.model_id WHERE m.version = '1.0' ORDER BY c.id DESC LIMIT 1`;
  await ai`UPDATE ai_checks SET capture_created_at = ${hours(48)} WHERE id = ${newest.id}`;
  // A capture that came in behind it (its import still running when the check looked), and one older than a day before it.
  const late = await store("late.test", "pending");
  const lateBlocks = [await block(late), await block(late)];
  await sql`UPDATE captures SET created_at = ${hours(36)} WHERE id = ${late.capture}`;
  const old = await store("old.test", "pending");
  await block(old);
  await sql`UPDATE captures SET created_at = ${hours(12)} WHERE id = ${old.capture}`;

  const aws = cloud(right);
  const first = await dailyCheck(checkWith(aws, []), CHECK);
  assert.deepEqual(first, [{ version: "1.0", status: "live", looked: 2, hidden: 0, flagged: 0, failed: false }]);
  const items = objects.get(`${BUCKET}/blimp/checks/${aws.jobs[0].name}/test.jsonl`)!.toString("utf8").trim().split("\n").map((l) => JSON.parse(l) as Item);
  assert.deepEqual(items.map((i) => i.block.id).sort(), [...lateBlocks].sort(), "the late capture's blocks; not the one older than a day before the newest");
  const kept = await ai<{ at: Date }[]>`SELECT capture_created_at AS at FROM ai_checks WHERE block_id IN ${ai(lateBlocks)}`;
  assert.deepEqual(kept.map((k) => new Date(k.at).getTime()), [hours(36).getTime(), hours(36).getTime()], "kept with when its capture came in");

  const again = cloud(right);
  const lines: string[] = [];
  assert.deepEqual(await dailyCheck(checkWith(again, lines), CHECK), [{ version: "1.0", status: "live", looked: 0, hidden: 0, flagged: 0, failed: false }]);
  assert.deepEqual(again.jobs, [], "nothing it looked at is asked about again");
  assert.match(lines[0], /^Blimp 1\.0 \(live\): no new blocks since \d{4}-\d{2}-\d{2} that it has not looked at\.$/);
  await sql`UPDATE captures SET review_status = 'rejected' WHERE id IN ${sql([late.capture, old.capture])}`;
});

test("a version an earlier round trained but did not get to the gate is taken through it by the next round, which trains nothing new", async () => {
  for (const [s, verdict] of [[train, "problem"], [train, "fine"], [test1, "problem"], [test1, "fine"]] as const) await decide(s, await block(s), verdict);
  // The live version's job fails: 1.3 is trained and scored, and stays a candidate.
  const failing = cloud(right, (job) => job.startsWith("blimp-1-0-bench-"));
  const lines: string[] = [];
  const r = await weeklyRound(roundWith(failing, lines), ROUND);
  if ("error" in r) assert.fail(r.error);
  assert.equal(r.outcome, "candidate");
  assert.equal((r as { version: string }).version, "1.3");
  const { fresh } = r as { fresh: number };
  assert.deepEqual(failing.jobs.map((j) => j.name.replace(/-\d{8}-\d{6}$/, "")), ["blimp-1-3", "blimp-1-0-bench"]);
  assert.match(lines.at(-1)!, /^Blimp 1\.3 stays a candidate: without Blimp 1\.0's scores on snapshot [0-9a-f]{12} there is no gate\. The next round tries that again/);
  assert.equal(await statusOf("1.3"), "candidate");
  const [made] = failing.jobs;
  const v13 = (await versions(ai, "blimp")).find((m) => m.version === "1.3")!;
  // Say its own scores were lost as well: they are made again from what its job said.
  await ai`DELETE FROM ai_benchmarks WHERE model_id = ${v13.id}`;

  const dryLines: string[] = [];
  const dry = await weeklyRound(roundWith(cloud(right), dryLines), { ...ROUND, dryRun: true });
  assert.deepEqual(dry, { outcome: "dry-run", fresh, snapshot: v13.dataset });
  assert.equal(dryLines[0], `Blimp 1.3 was trained by an earlier round, which did not get as far as the gate: this round tries that again, and trains nothing new. (To give up on it instead: npm run ai -- reject 1.3 --by <you> --note "<why>".)`);
  assert.equal(dryLines.at(-1), `A dry run: the round would set Blimp 1.3 beside Blimp 1.0 on snapshot ${v13.dataset}, through the gate. Nothing was started.`);

  // The next round: 1.0 answers this time, and worse than 1.3, which goes into shadow.
  const next = cloud((job, item) => (job.startsWith("blimp-1-0-bench-") ? wrong(job, item) : right(job, item)));
  const r2 = await weeklyRound(roundWith(next, []), ROUND);
  if ("error" in r2) assert.fail(r2.error);
  assert.deepEqual(r2, { outcome: "shadow", version: "1.3", job: made.name, fresh });
  assert.deepEqual(next.jobs.map((j) => j.name.replace(/-\d{8}-\d{6}$/, "")), ["blimp-1-0-bench"], "only the live version answers: nothing is trained");
  assert.deepEqual(next.puts.filter((key) => !key.startsWith("blimp/jobs/blimp-1-0-bench-")), [], "no new snapshot");
  const scored = await ai<{ version: string }[]>`SELECT m.version FROM ai_benchmarks b JOIN ai_models m ON m.id = b.model_id WHERE b.dataset = ${v13.dataset} ORDER BY m.version`;
  assert.deepEqual(scored.map((s) => s.version), ["1.0", "1.3"]);
  assert.equal(await statusOf("1.3"), "shadow");
});
