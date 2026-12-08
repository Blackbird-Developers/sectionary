// The weekly round (docs/AI.md): `npm run ai -- round`, every Monday through the Blimp AI workflow. What `export`,
// `train`, `job`, `rules` or `bench`, and `promote` do by hand, in one go:
//
//   1. It waits while a version is in shadow: a person decides first whether that one goes live or not. When an
//      earlier round trained a version and did not get as far as the gate (the live version's job failed, or the run
//      ended first), it takes that version through steps 4 and 5 now, and trains nothing new.
//   2. It cuts a snapshot of what people decided (ai-data.ts) and counts the decisions that are new since the newest
//      trained version's snapshot. Under MIN_NEW_DECISIONS it stops there, having trained nothing and changed nothing.
//   3. It puts the snapshot in S3 and trains the next version on it in SageMaker (1.0, then 1.1 …), with the
//      trainer's defaults and ROUND_HOURS at most.
//   4. It registers the version as a candidate and scores it on the snapshot's test items (stores it never trained
//      on), and the live version on the same items: the capture rules read the thumbnails here; a trained live
//      version answers in a SageMaker job of its own.
//   5. The gate (GATE in ai-bench.ts): if the new version passes, it goes into shadow, and the daily check has it look
//      at new captures beside the live one (ai-check.ts). If it does not, it is turned down, with the gate's reasons.
//
// Going live stays a person's decision: npm run ai -- promote <v> --to live, after 7 days in shadow.

import type postgres from "postgres";
import { parsePredictions, rulesPredictions, score, scoreLine, type Benchmark } from "./ai-bench.js";
import { cutSnapshot, type Example, type Snapshot } from "./ai-data.js";
import { benchmarksOf, gateFor, gateLine, promote, reject, saveBenchmark, SHADOW_DAYS, titleOf, versions, type Model, type Refusal } from "./ai-models.js";
import { getPredictions, getSnapshot, modelUri, putSnapshot, snapshotUri, type S3 } from "./ai-store.js";
import {
  followTraining, INSTANCE, jobName, outcomeLine, PREDICT_HOURS, registerTrained, startPredicting, startTraining, TRAIN_DEFAULTS, type AwsSettings, type JobRecord,
} from "./ai-train.js";
import type { AwsJson } from "./aws-json.js";

/** A round trains only on at least this many decisions people made since the last trained version. */
export const MIN_NEW_DECISIONS = 100;
/** A round's training job is stopped after this, so the round fits in a GitHub run (six hours) with the scoring after it. */
export const ROUND_HOURS = 4;
/** Who a scheduled round acts as, in the versions' history. */
export const ROUND_BY = "weekly round";

/** The number after the highest version: 0 (the rules) is followed by 1.0, 1.0 by 1.1, 1.9 by 1.10, 2 by 2.1. */
export function nextVersion(top: string | undefined): string {
  if (!top) return "1.0";
  const parts = top.split(".").map(Number);
  if (parts.length === 1) return parts[0] === 0 ? "1.0" : `${parts[0]}.1`;
  parts[parts.length - 1]++;
  return parts.join(".");
}

/** The decisions (not clean blocks) in a snapshot that the one before did not have, by id. */
export function newDecisions(now: Snapshot, before?: Snapshot): string[] {
  const had = new Set(before ? [...before.train, ...before.test].map((e) => e.id) : []);
  return [...now.train, ...now.test].filter((e) => e.id.startsWith("r:") && !had.has(e.id)).map((e) => e.id);
}

export type RoundDeps = {
  app: postgres.Sql; ai: postgres.Sql; s3: S3; settings: AwsSettings; call: AwsJson; print: (line: string) => void;
  /** Reads a block's thumbnail for the blank rule, when the capture rules are the live version (tagger-images.ts). */
  shot: (e: Example) => Promise<Buffer | null>;
  every?: number; sleep?: (ms: number) => Promise<void>; now?: () => Date;
};
export type RoundOptions = { name: string; by: string; min: number; hours: number; dryRun: boolean };
export type Round =
  | { outcome: "waiting"; shadow: string }
  | { outcome: "too-few" | "dry-run"; fresh: number; snapshot: string }
  | { outcome: "failed"; version: string; job: string }
  | { outcome: "shadow" | "rejected" | "candidate"; version: string; job: string; fresh: number };

/** Score a version from what it said of the snapshot's test items, and keep the scores. */
async function keep(d: RoundDeps, o: { name: string; version: string; snapshot: Snapshot; bench: Benchmark; by: string }): Promise<Model | Refusal> {
  const saved = await saveBenchmark(d.ai, { name: o.name, version: o.version, dataset: o.snapshot.manifest.id, ...o.bench, by: o.by });
  if (!("error" in saved)) d.print(`${titleOf(saved)} on the ${o.snapshot.test.length} test items: it ${scoreLine(o.bench.scores)}.`);
  return saved;
}

/** What a job's version said of the snapshot's test items, scored. */
async function fromJob(d: RoundDeps, snapshot: Snapshot, job: string): Promise<Benchmark | Refusal> {
  const { uri, text } = await getPredictions(d.s3, d.settings, job);
  const { predictions, errors } = parsePredictions(text);
  if (errors.length) return { error: `${uri} has lines that are not predictions: ${errors.slice(0, 5).join("; ")}` };
  return score(snapshot.test, predictions);
}

/** Run one round: see the top of this file. A refusal says why it could not go on. */
export async function weeklyRound(d: RoundDeps, o: RoundOptions): Promise<Round | Refusal> {
  const now = d.now ?? (() => new Date());
  const all = await versions(d.ai, o.name);
  const live = all.find((m) => m.status === "live");
  if (!live) return { error: `No version of ${o.name} is live: a round needs one to set the new version beside. npm run ai lists the versions.` };
  const shadow = all.find((m) => m.status === "shadow");
  if (shadow) {
    d.print(`${titleOf(shadow)} is in shadow. A person decides first whether it goes live (npm run ai -- promote ${shadow.version} --to live, after ${SHADOW_DAYS} days in shadow) ` +
      `or not (npm run ai -- reject ${shadow.version}); the daily check says how it does. Until then the round trains nothing.`);
    return { outcome: "waiting", shadow: shadow.version };
  }

  const trained = all.filter((m) => m.kind === "model").at(-1);
  if (trained?.status === "candidate" && trained.made_by === o.by && trained.dataset && trained.artifact) {
    return finish(d, o, { live, model: trained, dataset: trained.dataset, artifact: trained.artifact, all });
  }

  const snapshot = await cutSnapshot(d.app);
  const before = trained?.dataset ? await getSnapshot(d.s3, d.settings, trained.dataset) : undefined;
  const fresh = newDecisions(snapshot, before).length;
  const since = trained ? `since ${titleOf(trained)} was trained (snapshot ${trained.dataset})` : "in all, as no version has been trained yet";
  const { train, test } = snapshot.manifest.counts;
  d.print(`Snapshot ${snapshot.manifest.id}: ${train.decisions + test.decisions} decisions people stand behind (${train.decisions} to train on, ${test.decisions} to test on), ${fresh} of them new ${since}.`);
  if (fresh < o.min || !snapshot.train.length || !snapshot.test.length) {
    d.print(fresh < o.min
      ? `A round trains on at least ${o.min} new decisions: nothing was trained, and nothing was changed. The decisions made in /review count towards next week's.`
      : `It needs examples both to train on and to test on: nothing was trained, and nothing was changed.`);
    return { outcome: "too-few", fresh, snapshot: snapshot.manifest.id };
  }
  const version = nextVersion(all.at(-1)?.version);
  const title = titleOf({ name: o.name, version });
  if (o.dryRun) {
    d.print(`A dry run: the round would train ${title} on snapshot ${snapshot.manifest.id} (${snapshot.train.length} examples to train on, ${snapshot.test.length} to test on). Nothing was started.`);
    return { outcome: "dry-run", fresh, snapshot: snapshot.manifest.id };
  }

  const where = await putSnapshot(d.s3, d.settings, snapshot);
  d.print(`Snapshot ${snapshot.manifest.id} is in ${where}.`);
  const record: JobRecord = {
    job: jobName(o.name, version, now()), name: o.name, version, snapshot: snapshot.manifest.id, options: TRAIN_DEFAULTS, instance: INSTANCE, hours: o.hours,
    by: o.by, notes: `Trained by the weekly round on ${fresh} new decisions ${since}.`, started: now().toISOString(), trial: false,
  };
  await startTraining(d.call, d.s3, d.settings, record);
  d.print(`Started ${record.job}: ${title} from ${record.options.base} on an ${record.instance}, for ${record.hours} hours at most.`);
  const state = await followTraining({ call: d.call, job: record.job, print: d.print, every: d.every, sleep: d.sleep });
  d.print(outcomeLine(state));
  if (state.TrainingJobStatus !== "Completed") return { outcome: "failed", version, job: record.job };

  const registered = await registerTrained(d.ai, { record, artifact: state.ModelArtifacts?.S3ModelArtifacts ?? modelUri(d.settings, record.job), by: o.by });
  if ("error" in registered) return registered;
  const mine = await fromJob(d, snapshot, record.job);
  if ("error" in mine) return mine;
  const kept = await keep(d, { name: o.name, version, snapshot, bench: mine, by: o.by });
  if ("error" in kept) return kept;
  return judge(d, o, { live, model: kept, snapshot, job: record.job, fresh });
}

/**
 * An earlier round trained `model` and registered it, but did not get as far as the gate: the live version's job failed,
 * or the run ended first. Try that again on the same snapshot, and train nothing new: otherwise the version would wait
 * for another `--min` new decisions, though nothing was wrong with it. A person who would rather give up on it rejects it.
 */
async function finish(
  d: RoundDeps, o: RoundOptions, f: { live: Model; model: Model; dataset: string; artifact: string; all: readonly Model[] },
): Promise<Round | Refusal> {
  const { live, model } = f;
  const title = titleOf(model);
  d.print(`${title} was trained by an earlier round, which did not get as far as the gate: this round tries that again, and trains nothing new. ` +
    `(To give up on it instead: npm run ai -- reject ${model.version} --by <you> --note "<why>".)`);
  const snapshot = await getSnapshot(d.s3, d.settings, f.dataset);
  const earlier = f.all.filter((m) => m.kind === "model" && m.id !== model.id).at(-1);
  const fresh = newDecisions(snapshot, earlier?.dataset ? await getSnapshot(d.s3, d.settings, earlier.dataset) : undefined).length;
  if (o.dryRun) {
    d.print(`A dry run: the round would set ${title} beside ${titleOf(live)} on snapshot ${snapshot.manifest.id}, through the gate. Nothing was started.`);
    return { outcome: "dry-run", fresh, snapshot: snapshot.manifest.id };
  }
  // What it said of the test items is beside its weights, in the job that trained it.
  const job = /\/jobs\/([^/]+)\/output\//.exec(f.artifact)?.[1] ?? f.artifact;
  let scored: Model | Refusal = model;
  if (!(await benchmarksOf(d.ai, model.id)).some((b) => b.dataset === snapshot.manifest.id)) {
    const mine = await fromJob(d, snapshot, f.artifact.replace(/model\.tar\.gz$/, "output.tar.gz"));
    if ("error" in mine) return mine;
    scored = await keep(d, { name: o.name, version: model.version, snapshot, bench: mine, by: o.by });
    if ("error" in scored) return scored;
  }
  return judge(d, o, { live, model: scored, snapshot, job, fresh });
}

/** Score the live version on the items the new one was scored on, unless it has been, and let the gate decide: shadow, or turned down. */
async function judge(
  d: RoundDeps, o: RoundOptions, j: { live: Model; model: Model; snapshot: Snapshot; job: string; fresh: number },
): Promise<Round | Refusal> {
  const now = d.now ?? (() => new Date());
  const { live, model, snapshot, job, fresh } = j;
  const { version } = model;
  const title = titleOf(model);
  const dataset = snapshot.manifest.id;

  // The live version on the same items, so the gate sets the two side by side.
  if (!(await benchmarksOf(d.ai, live.id)).some((b) => b.dataset === dataset)) {
    let theirs: Benchmark | Refusal;
    if (live.kind === "rules") {
      let unread = 0;
      theirs = score(snapshot.test, await rulesPredictions(snapshot.test, (e) => d.shot(e).catch(() => { unread++; return null; })));
      theirs.scores.unread = unread;
      if (unread) d.print(`${unread} thumbnails could not be read: the blank rule did not see those blocks.`);
    } else {
      const answering = jobName(o.name, `${live.version}-bench`, now());
      d.print(`${titleOf(live)} answers the same test items in ${answering}.`);
      await startPredicting(d.call, d.s3, d.settings, { job: answering, version: live.version, base: live.base_model!, artifact: live.artifact!, items: snapshotUri(d.settings, dataset), hours: PREDICT_HOURS / 2 });
      const answered = await followTraining({ call: d.call, job: answering, print: d.print, every: d.every, sleep: d.sleep });
      d.print(outcomeLine(answered));
      if (answered.TrainingJobStatus !== "Completed") {
        d.print(`${title} stays a candidate: without ${titleOf(live)}'s scores on snapshot ${dataset} there is no gate. ` +
          `The next round tries that again before it trains anything new (npm run ai -- round tries it now).`);
        return { outcome: "candidate", version, job, fresh };
      }
      theirs = await fromJob(d, snapshot, answering);
    }
    if ("error" in theirs) return theirs;
    const liveKept = await keep(d, { name: o.name, version: live.version, snapshot, bench: theirs, by: o.by });
    if ("error" in liveKept) return liveKept;
  }

  const gate = await gateFor(d.ai, model);
  if ("error" in gate) return gate;
  d.print(gateLine(gate));
  if (gate.comparison.pass) {
    const moved = await promote(d.ai, { name: o.name, version, to: "shadow", by: o.by, note: "Put in shadow by the weekly round." });
    if ("error" in moved) return moved;
    d.print(`${title} passes the gate and is in shadow: from tomorrow the daily check has it look at new captures, deciding nothing. A person decides whether it goes live, after ${SHADOW_DAYS} days.`);
    return { outcome: "shadow", version, job, fresh };
  }
  const why = gate.comparison.reasons.join(" ");
  const turned = await reject(d.ai, { name: o.name, version, by: o.by, note: `The weekly round turned it down: on snapshot ${gate.dataset} it does not pass the gate against ${titleOf(gate.live)}. ${why}` });
  if ("error" in turned) return turned;
  d.print(`${title} does not pass the gate, and is turned down. ${why} ${titleOf(live)} stays live.`);
  return { outcome: "rejected", version, job, fresh };
}
