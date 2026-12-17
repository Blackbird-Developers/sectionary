// Blimp's own model (docs/AI.md): its training data, its scores and its versions. These commands run in AWS, as
// the blimp-ai task (Actions -> Blimp AI -> Run workflow, .github/workflows/blimp-ai.yml). The model's files are
// kept in S3 (ai-store.ts) and its versions in its own database in AWS (ai-db.ts), never on the computer a command
// runs on. What people decided is read from the app's database (Supabase).
//
//   npm run ai                                    the versions of the model and where each stands
//   npm run ai -- export [--clean 3]
//       Cut a snapshot of what people decided (ai-data.ts) and put it in S3, s3://<AI_BUCKET>/blimp/snapshots/<id>/:
//       train.jsonl, test.jsonl and manifest.json. Changes nothing in the database.
//   npm run ai -- rules <snapshot> --by <name> [--no-images]
//       Score version 0, the capture rules, on the snapshot's test items and keep the scores. The blank
//       rule reads each block's thumbnail (S3_* or S3_PUBLIC_BASE_URL / TAGGER_IMAGE_BASE_URL,
//       tagger-images.ts). --no-images skips them and keeps nothing: without them the blank rule sees nothing.
//   npm run ai -- train <snapshot> --version <v> --by <name> [--notes <text>] [--epochs 2] [--lr 1e-4] [--rank 16]
//       [--seed 0] [--four-bit] [--limit <n>] [--instance ml.g5.xlarge] [--hours 8]
//       Start training version <v> on the snapshot, in a SageMaker training job (ai-train.ts). The trainer and what
//       was asked go to S3 beside the job, s3://<AI_BUCKET>/blimp/jobs/<job>/, and it says the job's name. --limit
//       trains on that many examples only: a trial, to try the whole way through, which is never registered.
//   npm run ai -- job <job> [--by <name>] [--once] [--stop]
//       Follow a training job until it ends, with every line it prints. When it is done, register the version it
//       made as a candidate and score it on the snapshot's test items, with the gate; a trial's scores are shown and
//       not kept. --by is who registers it, by default who started it. --once only says how the job stands, and
//       --stop stops it.
//   npm run ai -- bench <snapshot> <predictions> --version <v> --by <name>
//       Score a version from what it said of the test items, a line each: {"id": "r:…", "verdict":
//       "problem" or "fine", "issue": "blank" … or null}. <predictions> is the training job that made the
//       version, by its name, or an s3:// address of a predictions.jsonl or of a .tar.gz with one in it.
//       Keeps the scores and shows the gate against the live version.
//   npm run ai -- register <v> --base <open model@revision> --artifact s3://<bucket>/<path> --dataset <snapshot id>
//       --by <name> [--notes <text> | --notes-file <file>] [--card <file>]
//       Record a trained version as a candidate, with its release notes and its model card.
//   npm run ai -- promote <v> --to shadow|live --by <name> [--note <text>] [--early <why>]
//       Into shadow once it passes the gate against the live version; live after 7 days in shadow (sooner
//       with --early and the reason), which retires the version that was live.
//   npm run ai -- rollback --by <name> --note <why> [--to <v>]
//       The live version goes; the one live before it (or <v>, which was live once) comes back.
//   npm run ai -- reject <v> --by <name> --note <why>
//   npm run ai -- history [<v>]                   everything that happened to the versions, oldest first
//   npm run ai -- card <v> [--out <file>]         a version's model card: what it is, its scores, its history
//   npm run ai -- failures [--weeks 8]            problems per week by kind of failure, the most frequent first
//   npm run ai -- migrate                         give the model's database the tables it lacks (platform/ai-db/)
//   npm run ai -- round [--by "weekly round"] [--min 100] [--hours 4] [--dry-run]
//       The weekly round (ai-round.ts): when there are at least --min new decisions since the last trained version,
//       export, train the next version, score it and the live version on the snapshot, and put it in shadow if it
//       passes the gate (turn it down if not). It waits while a version is in shadow, for a person to decide on it,
//       and first takes a version an earlier round trained but did not get to the gate through it, training nothing.
//       --dry-run counts the new decisions and says what it would do. The Blimp AI workflow runs it every Monday.
//   npm run ai -- check [--limit 5000] [--hide-at 0.9] [--flag-at 0.6] [--hours 3] [--dry-run]
//       The daily check (ai-check.ts): every trained version in shadow or live looks at the new blocks it has not
//       looked at, in a SageMaker job, and what it said is kept. The live one also hides the blocks it is sure of and
//       flags the ones it is less sure of, in the app, as "Blimp <version>". Then how each version's answers stand
//       beside people's decisions. Nothing to do until a trained version is in shadow. The workflow runs it daily.
// --name <model> for a model other than blimp. A <snapshot> is its id: export says it, and reads it from S3.
// Environment: DATABASE_URL, the app's database, for export, failures, round and check (check writes the live
// version's flags and hides there); AI_DATABASE_URL, the model's database, for the rest; for export, rules, bench,
// train, job, round and check also AI_BUCKET and AWS_REGION (eu-west-1), and for train, round and check
// AI_SAGEMAKER_ROLE_ARN. The blimp-ai task has them (ops/aws/blimp-ai-task.json), and its role is what lets it into
// the bucket and SageMaker.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import postgres from "postgres";
import { issueTable, parsePredictions, rulesPredictions, score, scoreLine, type Benchmark } from "./ai-bench.js";
import { CLEAN_RATIO, cutSnapshot, failureWeeks, SPLITS, type Example, type FailureWeek, type Snapshot } from "./ai-data.js";
import { aiDatabaseUrl, migrateAiDb, tlsOptions } from "./ai-db.js";
import {
  benchmarksOf, compareVersions, gateFor, gateLine, history, modelCard, promote, registerVersion, reject, rollback, saveBenchmark, SHADOW_DAYS, titleOf,
  VERSION, versions, type Refusal,
} from "./ai-models.js";
import { getPredictions, getSnapshot, isJobName, modelUri, putSnapshot, storeSettings, type Store } from "./ai-store.js";
import {
  awsSettings, consoleUrl, describeTraining, followTraining, hasEnded, jobName, outcomeLine, readJobRecord, registerTrained, startTraining, stopTraining,
  trainSettings, type JobRecord,
} from "./ai-train.js";
import { awsJson } from "./aws-json.js";
import { CHECK_DEFAULTS, dailyCheck } from "./ai-check.js";
import { MIN_NEW_DECISIONS, ROUND_BY, ROUND_HOURS, weeklyRound } from "./ai-round.js";
import { imageSource } from "./tagger-images.js";

/** Options that take a value: the word after them is not a command word. */
const VALUED = new Set([
  "name", "clean", "out", "by", "version", "base", "artifact", "dataset", "notes", "notes-file", "card", "to", "note", "early", "weeks",
  "epochs", "lr", "rank", "limit", "seed", "instance", "hours", "min", "hide-at", "flag-at",
]);

const refused = (r: unknown): r is Refusal => typeof r === "object" && r !== null && "error" in r;
/** True when it was done; otherwise says why not and makes the run fail. */
function done<T>(r: T | Refusal): r is T {
  if (!refused(r)) return true;
  console.error(r.error);
  process.exitCode = 1;
  return false;
}

const show = (b: Benchmark) => {
  console.log(`It ${scoreLine(b.scores)}.\n\n${issueTable(b.scores)}\n`);
  if (b.scores.answered < b.scores.items) console.log(`It said nothing about ${b.scores.items - b.scores.answered} items: they count as wrong.`);
};

/** Score a version from what it said of a snapshot's test items, keep the scores and show the gate. False when it could not. */
async function benchVersion(sql: postgres.Sql, s3: S3Client, store: Store, o: { name: string; version: string; snapshot: Snapshot; from: string; by: string }): Promise<boolean> {
  const { uri, text } = await getPredictions(s3, store, o.from);
  const { predictions, errors } = parsePredictions(text);
  if (errors.length) {
    console.error(`${uri} has lines that are not predictions:\n  ${errors.slice(0, 10).join("\n  ")}${errors.length > 10 ? `\n  and ${errors.length - 10} more` : ""}`);
    process.exitCode = 1;
    return false;
  }
  const ids = new Set(o.snapshot.test.map((e) => e.id));
  const stray = predictions.filter((p) => !ids.has(p.id)).length;
  const bench = score(o.snapshot.test, predictions);
  console.log(`${titleOf(o)} on the ${o.snapshot.test.length} test items of snapshot ${o.snapshot.manifest.id}`);
  show(bench);
  if (stray) console.log(`${stray} predictions are for items that are not in this snapshot's test set: left out.`);
  const saved = await saveBenchmark(sql, { name: o.name, version: o.version, dataset: o.snapshot.manifest.id, ...bench, by: o.by });
  if (!done(saved)) return false;
  console.log(`Kept as ${titleOf(saved)}'s scores on snapshot ${o.snapshot.manifest.id}.`);
  if (saved.status === "candidate" || saved.status === "shadow") {
    const gate = await gateFor(sql, saved);
    if (refused(gate)) console.log(gate.error);
    else console.log(`${gateLine(gate)}\n${gate.comparison.pass ? "It passes the gate." : `It does not pass the gate:\n  ${gate.comparison.reasons.join("\n  ")}`}`);
  }
  return true;
}

/** The Monday each of the last `weeks` weeks began on (UTC), oldest first. */
function weekStarts(weeks: number, now = new Date()): string[] {
  const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - ((now.getUTCDay() + 6) % 7)));
  return Array.from({ length: weeks }, (_, i) => new Date(monday.getTime() - (weeks - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10));
}

/** Problems per week for the most frequent kinds of failure, as a text table. */
export function failureTable(rows: FailureWeek[], weeks: string[], top = 15): string {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.failure_key, (totals.get(r.failure_key) ?? 0) + r.n);
  const keys = [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, top).map(([key]) => key);
  const count = new Map(rows.map((r) => [`${r.week} ${r.failure_key}`, r.n]));
  const width = Math.max(40, ...keys.map((k) => k.length));
  const cell = (s: string | number) => String(s).padStart(6);
  return [
    `${"issue|page type|platform|cut|viewport".padEnd(width)}${weeks.map((w) => cell(w.slice(5))).join("")}${cell("total")}`,
    ...keys.map((k) => `${k.padEnd(width)}${weeks.map((w) => cell(count.get(`${w} ${k}`) ?? "·")).join("")}${cell(totals.get(k)!)}`),
  ].join("\n");
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
  };
  const flag = (name: string) => args.includes(`--${name}`);
  const need = (name: string, what: string) => {
    const value = option(name)?.trim();
    if (!value) throw new Error(`--${name} is needed: ${what}`);
    return value;
  };
  const words = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && VALUED.has(args[i - 1].slice(2))));
  const [command = "list", ...rest] = words;
  const name = option("name") ?? "blimp";
  let s3: { client: S3Client; store: Store } | undefined;
  /** The bucket the model's files are in, and a client for it. */
  const aws = () => {
    if (!s3) {
      const store = storeSettings();
      if ("error" in store) throw new Error(store.error);
      s3 = { client: new S3Client({ region: store.region }), store };
    }
    return s3;
  };
  const snapshotOf = async (what: string) => {
    if (!rest[0]) throw new Error(`Say which snapshot: npm run ai -- ${command} <snapshot id> (${what})`);
    const { client, store } = aws();
    return getSnapshot(client, store, rest[0]);
  };
  /** Calls to SageMaker and CloudWatch Logs, signed with the S3 client's credentials: in AWS, the task's role. */
  const calls = () => {
    const { client, store } = aws();
    return awsJson({ region: store.region, credentials: () => client.config.credentials() });
  };

  const open: postgres.Sql[] = [];
  const connect = (url: string) => {
    const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {}, ...tlsOptions(url) });
    open.push(sql);
    return sql;
  };
  let appDb: postgres.Sql | undefined;
  let aiDb: postgres.Sql | undefined;
  /** The app's database (Supabase): what people decided. */
  const app = () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required: the app's database, where people's decisions are");
    return (appDb ??= connect(process.env.DATABASE_URL));
  };
  /** The model's own database (AWS): its versions, their scores and their history. */
  const ai = () => {
    const url = aiDatabaseUrl();
    if (typeof url !== "string") throw new Error(url.error);
    return (aiDb ??= connect(url));
  };
  try {
    switch (command) {
      case "list": {
        const all = await versions(ai(), name);
        if (!all.length) { console.log(`There is no model called ${name}.`); return; }
        console.log(`${titleOf({ name, version: "" }).trim()}: ${all.length} version${all.length === 1 ? "" : "s"}`);
        for (const m of all) {
          const [newest] = await benchmarksOf(ai(), m.id);
          const what = m.kind === "rules" ? "the capture rules" : `${m.base_model} on snapshot ${m.dataset}`;
          console.log(`  ${m.version.padEnd(6)} ${m.status.padEnd(10)} ${what}`);
          console.log(`  ${"".padEnd(17)} ${newest ? `on snapshot ${newest.dataset}: ${scoreLine(newest.scores)}` : "not scored yet"}`);
        }
        return;
      }

      case "export": {
        const { client, store } = aws();
        const clean = option("clean") === undefined ? CLEAN_RATIO : Number(option("clean"));
        const snapshot = await cutSnapshot(app(), { clean });
        const uri = await putSnapshot(client, store, snapshot);
        for (const split of SPLITS) {
          const c = snapshot.manifest.counts[split];
          const issues = Object.entries(c.issues).sort((a, b) => b[1] - a[1]).map(([issue, n]) => `${issue} ${n}`).join(", ");
          console.log(`  ${split.padEnd(5)} ${c.examples} examples: ${c.decisions} decisions (${c.problems} problems${issues ? `: ${issues}` : ""}; ${c.fine - c.clean} fine) and ${c.clean} clean blocks`);
        }
        console.log(`Snapshot ${snapshot.manifest.id} is in ${uri}. Nothing in the database was changed.`);
        return;
      }

      case "rules": {
        const snapshot = await snapshotOf("score version 0 on its test items");
        const withImages = !flag("no-images");
        const by = withImages ? need("by", "who scored it") : "";
        const read = imageSource();
        let unread = 0;
        const shot = withImages ? (e: Example) => read(e.thumb ?? e.image).catch(() => { unread++; return null; }) : undefined;
        console.log(`Version 0, the capture rules, on the ${snapshot.test.length} test items of snapshot ${snapshot.manifest.id}${withImages ? ", reading their screenshots…" : ", without the screenshots"}`);
        const bench = score(snapshot.test, await rulesPredictions(snapshot.test, shot));
        show(bench);
        if (!withImages) { console.log("Not kept: without the screenshots the blank rule sees nothing, so these are not version 0's scores."); return; }
        if (unread) console.log(`${unread} screenshots could not be read: the blank rule did not see those blocks.`);
        bench.scores.unread = unread;
        const saved = await saveBenchmark(ai(), { name, version: option("version") ?? "0", dataset: snapshot.manifest.id, ...bench, by });
        if (done(saved)) console.log(`Kept as ${titleOf(saved)}'s scores on snapshot ${snapshot.manifest.id}.`);
        return;
      }

      case "train": {
        const snapshot = await snapshotOf("train a version on it");
        const version = need("version", "the number the new version will have: 1.0, 1.1 …");
        const by = need("by", "who starts it");
        if (!VERSION.test(version)) throw new Error(`"${version}" is not a version number: say 1.0, 1.1, 2.0 …`);
        const settings = awsSettings();
        if (refused(settings)) throw new Error(settings.error);
        const how = trainSettings(option, flag);
        if (refused(how)) throw new Error(how.error);
        if (!snapshot.train.length || !snapshot.test.length) {
          throw new Error(`Snapshot ${snapshot.manifest.id} has ${snapshot.train.length} examples to train on and ${snapshot.test.length} to test on: a version needs both.`);
        }
        const trial = how.options.limit !== undefined;
        const title = titleOf({ name, version });
        if (!trial) {
          const top = (await versions(ai(), name)).at(-1);
          if (top && compareVersions(version, top.version) <= 0) throw new Error(`${title} would not come after ${top.version}: a new version takes a higher number.`);
        }
        const job = jobName(name, version);
        const record: JobRecord = {
          job, name, version, snapshot: snapshot.manifest.id, ...how, by, notes: option("notes")?.trim() || null, started: new Date().toISOString(), trial,
        };
        const { client, store } = aws();
        await startTraining(calls(), client, settings, record);
        const t = record.options;
        console.log(`Started ${job}: ${title}${trial ? `, a trial on ${t.limit} examples,` : ""} from ${t.base} on snapshot ${record.snapshot} (${snapshot.train.length} examples to train on, ${snapshot.test.length} to test on), on an ${record.instance} for ${record.hours} hours at most.`);
        console.log(`In the AWS console: ${consoleUrl(store.region, job)}`);
        console.log(`Follow it: npm run ai -- job ${job}. When it is done, ${trial ? "that shows the trial's scores" : `that registers ${title} and scores it`}.`);
        return;
      }

      case "job": {
        const job = rest[0]?.trim();
        if (!job || !isJobName(job)) throw new Error("Say which training job: npm run ai -- job <job>, by the name npm run ai -- train gave it (blimp-1-0-20261204-130512).");
        const { client, store } = aws();
        const record = await readJobRecord(client, store, job);
        const call = calls();
        if (flag("stop")) {
          await stopTraining(call, job);
          console.log(`SageMaker is stopping ${job}: what it made is not kept as a version. npm run ai -- job ${job} --once says when it has stopped.`);
          return;
        }
        console.log(`${job}: ${titleOf(record)}${record.trial ? `, a trial on ${record.options.limit} examples` : ""}, on snapshot ${record.snapshot}, started by ${record.by} at ${record.started.slice(0, 16).replace("T", " ")} UTC`);
        console.log(consoleUrl(store.region, job));
        const state = flag("once") ? await describeTraining(call, job) : await followTraining({ call, job, print: (line) => console.log(line) });
        console.log(outcomeLine(state));
        if (!hasEnded(state)) return;
        if (state.TrainingJobStatus !== "Completed") { process.exitCode = 1; return; }
        const snapshot = await getSnapshot(client, store, record.snapshot);
        if (record.trial) {
          const { predictions } = parsePredictions((await getPredictions(client, store, job)).text);
          const answered = new Set(predictions.map((p) => p.id));
          const items = snapshot.test.filter((e) => answered.has(e.id));
          console.log(`A trial: it is not registered and its scores are not kept. On the ${items.length} test items it answered:`);
          show(score(items, predictions));
          return;
        }
        const artifact = state.ModelArtifacts?.S3ModelArtifacts ?? modelUri(store, job);
        const by = option("by") ?? record.by;
        const r = await registerTrained(ai(), { record, artifact, by });
        if (!done(r)) return;
        console.log(r.registered ? `${titleOf(r.model)} is registered as a candidate. Its weights: ${artifact}` : `${titleOf(r.model)} was registered from this job already.`);
        if (await benchVersion(ai(), client, store, { name: record.name, version: record.version, snapshot, from: job, by })) {
          console.log(`Next, once it passes the gate: npm run ai -- promote ${record.version} --to shadow --by <you>`);
        }
        return;
      }

      case "bench": {
        const snapshot = await snapshotOf("score a version on its test items");
        if (!rest[1]) throw new Error("Say where the version's predictions are: npm run ai -- bench <snapshot> <training job | s3://…> --version <v> --by <name>");
        const version = need("version", "the version that made these predictions");
        const by = need("by", "who scored it");
        const { client, store } = aws();
        await benchVersion(ai(), client, store, { name, version, snapshot, from: rest[1], by });
        return;
      }

      case "register": {
        if (!rest[0]) throw new Error("Say the version: npm run ai -- register <v> --base … --artifact s3://… --dataset … --by …");
        const notesFile = option("notes-file");
        const cardFile = option("card");
        const r = await registerVersion(ai(), {
          name, version: rest[0], base: need("base", "the open model it was trained from, with its revision"),
          artifact: need("artifact", "where its weights are, s3://<bucket>/<path>"), dataset: need("dataset", "the snapshot it was trained on"),
          by: need("by", "who registers it"),
          notes: notesFile ? await readFile(resolve(notesFile), "utf8") : option("notes"),
          card: cardFile ? await readFile(resolve(cardFile), "utf8") : null,
        });
        if (done(r)) console.log(`${titleOf(r)} is registered as a candidate. Next: score it (npm run ai -- bench <snapshot> <predictions> --version ${r.version}), then npm run ai -- promote ${r.version} --to shadow.`);
        return;
      }

      case "promote": {
        const to = option("to");
        if (!rest[0] || (to !== "shadow" && to !== "live")) throw new Error("npm run ai -- promote <v> --to shadow|live --by <name>");
        const r = await promote(ai(), { name, version: rest[0], to, by: need("by", "who moves it on"), note: option("note"), early: option("early") });
        if (!done(r)) return;
        console.log(gateLine(r.gate));
        console.log(to === "shadow"
          ? `${titleOf(r.model)} is in shadow: it looks at new captures beside ${titleOf(r.gate.live)} and decides nothing. It may go live after ${SHADOW_DAYS} days.`
          : `${titleOf(r.model)} is live.${r.retired ? ` ${titleOf(r.retired)} is retired: npm run ai -- rollback brings it back.` : ""}`);
        return;
      }

      case "rollback": {
        const r = await rollback(ai(), { name, by: need("by", "who rolls it back"), note: option("note") ?? "", to: option("to") });
        if (done(r)) console.log(`${titleOf(r.from)} is rolled back: ${titleOf(r.to)} is live again.`);
        return;
      }

      case "reject": {
        if (!rest[0]) throw new Error("npm run ai -- reject <v> --by <name> --note <why>");
        const r = await reject(ai(), { name, version: rest[0], by: need("by", "who turns it down"), note: option("note") ?? "" });
        if (done(r)) console.log(`${titleOf(r)} is turned down.`);
        return;
      }

      case "history": {
        const events = await history(ai(), name, rest[0]);
        if (!events.length) { console.log(rest[0] ? `Nothing has happened to ${name} ${rest[0]}.` : `There is no model called ${name}.`); return; }
        for (const e of events) console.log(`${new Date(e.at).toISOString().slice(0, 16).replace("T", " ")}  ${e.version.padEnd(6)} ${e.event.padEnd(12)} ${e.made_by}${e.note ? `: ${e.note}` : ""}`);
        return;
      }

      case "card": {
        if (!rest[0]) throw new Error("npm run ai -- card <v> [--out <file>]");
        const card = await modelCard(ai(), name, rest[0]);
        if (!done(card)) return;
        const out = option("out");
        if (out) { await writeFile(resolve(out), card); console.log(`Written to ${resolve(out)}.`); } else console.log(card);
        return;
      }

      case "failures": {
        const weeks = Number(option("weeks") ?? 8);
        if (!Number.isInteger(weeks) || weeks < 1 || weeks > 104) throw new Error("--weeks takes a number of weeks, 1 to 104");
        const rows = await failureWeeks(app(), weeks);
        if (!rows.length) { console.log(`No problems recorded in the last ${weeks} weeks.`); return; }
        console.log(`Problems per week (weeks starting Monday, UTC), the most frequent kinds of failure first:\n`);
        console.log(failureTable(rows, weekStarts(weeks)));
        return;
      }

      case "round": {
        const settings = awsSettings();
        if (refused(settings)) throw new Error(settings.error);
        const min = Number(option("min") ?? MIN_NEW_DECISIONS);
        const hours = Number(option("hours") ?? ROUND_HOURS);
        if (!Number.isInteger(min) || min < 1) throw new Error("--min takes a whole number of new decisions, 1 or more");
        if (!(hours > 0 && hours <= 5)) throw new Error("--hours takes the hours training may take, above 0 and at most 5, so the round fits in its six hours");
        const { client } = aws();
        const read = imageSource();
        const r = await weeklyRound(
          { app: app(), ai: ai(), s3: client, settings, call: calls(), print: (line) => console.log(line), shot: (e) => read(e.thumb ?? e.image) },
          { name, by: option("by")?.trim() || ROUND_BY, min, hours, dryRun: flag("dry-run") },
        );
        if (done(r) && r.outcome === "failed") process.exitCode = 1;
        return;
      }

      case "check": {
        const settings = awsSettings();
        if (refused(settings)) throw new Error(settings.error);
        const limit = Number(option("limit") ?? CHECK_DEFAULTS.limit);
        const hours = Number(option("hours") ?? CHECK_DEFAULTS.hours);
        const limits = { hideAt: Number(option("hide-at") ?? CHECK_DEFAULTS.limits.hideAt), flagAt: Number(option("flag-at") ?? CHECK_DEFAULTS.limits.flagAt) };
        if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit takes a whole number of blocks, 1 or more");
        if (!(hours > 0 && hours <= 5)) throw new Error("--hours takes the hours each version's job may take, above 0 and at most 5");
        const { client } = aws();
        const r = await dailyCheck(
          { app: app(), ai: ai(), s3: client, settings, call: calls(), print: (line) => console.log(line) },
          { name, limit, limits, hours, dryRun: flag("dry-run") },
        );
        if (done(r) && r.some((c) => c.failed)) process.exitCode = 1;
        return;
      }

      case "migrate": {
        const { applied, had } = await migrateAiDb(ai());
        for (const name of had) console.log(`${name} is already applied`);
        for (const name of applied) console.log(`Applied ${name}`);
        console.log(applied.length ? "The model's database is up to date." : "Nothing to apply: the model's database is up to date.");
        return;
      }

      default:
        throw new Error(`Unknown command "${command}": the commands are at the top of platform/src/ai.ts`);
    }
  } finally {
    await Promise.all(open.map((sql) => sql.end()));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  await main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
}
