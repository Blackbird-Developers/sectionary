// Training a version of Blimp's model in SageMaker (docs/AI.md): `npm run ai -- train` starts a training job, and
// `npm run ai -- job` follows it, then registers the version it made. A version that is trained already answers
// items in a job of the same kind that trains nothing (predictingJob): new blocks for `npm run ai -- check`, and a
// new snapshot's test items when the weekly round scores a trained live version on it (ai-round.ts).
//
// A training job runs platform/trainer/job.py in AWS's PyTorch image, on a machine with a GPU. It reads the
// snapshot from S3, fetches the base model from Hugging Face at its pinned revision, trains, has the new version
// answer the snapshot's test items, and leaves what it made in S3 (ai-store.ts says where): model.tar.gz with the
// adapter, blimp-run.json and predictions.jsonl, and output.tar.gz with the last two alone. Then the machine goes
// away, and we pay only for the time it ran. The calls to SageMaker and CloudWatch Logs are signed the way the AWS
// SDK signs its own (aws-json.ts).
//
// Environment: AI_BUCKET, AI_SAGEMAKER_ROLE_ARN, AWS_REGION (eu-west-1), and AWS credentials the usual way. In AWS
// the blimp-ai task has them, and its role is what may start a job (docs/AI.md).

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import type postgres from "postgres";
import { registerVersion, titleOf, versions, type Model, type Refusal } from "./ai-models.js";
import {
  AI_BUCKET_SETTING, codeKey, getObject, jobsUri, missingSettings, recordKey, snapshotUri, storeSettings, tarGz, type S3, type Setting, type Store,
} from "./ai-store.js";
import { AwsError, type AwsJson } from "./aws-json.js";

export const TRAINER_DIR = resolve(import.meta.dirname, "../trainer");
/** What SageMaker unpacks into /opt/ml/code: the trainer, its entry point and the libraries it installs. */
export const TRAINER_FILES = ["blimp_trainer.py", "job.py", "requirements.txt"] as const;
/** The open model every version starts from: Qwen3.5-4B (Apache 2.0), at the revision first chosen. */
export const BASE_MODEL = "Qwen/Qwen3.5-4B@851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a";
/** AWS's PyTorch training image for SageMaker: PyTorch 2.10, Python 3.13, CUDA 13. */
export const TRAINING_IMAGE = "pytorch-training:2.10.0-gpu-py313-cu130-ubuntu22.04-sagemaker";
/** Where AWS keeps its images, in most regions (eu-west-1 among them). */
const IMAGE_ACCOUNT = "763104351884";
/** One NVIDIA A10G GPU with 24 GB. */
export const INSTANCE = "ml.g5.xlarge";
/** A job that runs longer than this is stopped: training and answering should take a fraction of it. */
export const MAX_HOURS = 8;
/** A job that only answers is stopped after this: a day's new blocks take well under an hour. */
export const PREDICT_HOURS = 3;

/** Where the model's files are, and the role SageMaker trains as. */
export type AwsSettings = Store & { role: string };
const ROLE_SETTING: Setting = ["AI_SAGEMAKER_ROLE_ARN", "the role SageMaker trains as"];

/** Where Blimp's model lives in AWS, from the environment, or what is missing. */
export function awsSettings(env: NodeJS.ProcessEnv = process.env): AwsSettings | Refusal {
  const missing = [AI_BUCKET_SETTING, ROLE_SETTING].filter(([key]) => !env[key]?.trim());
  if (missing.length) return { error: missingSettings(missing) };
  const store = storeSettings(env);
  if ("error" in store) return store;
  const role = env.AI_SAGEMAKER_ROLE_ARN!.trim();
  if (!/^arn:aws:iam::\d{12}:role\/\S+$/.test(role)) return { error: `AI_SAGEMAKER_ROLE_ARN is not a role's ARN (arn:aws:iam::<account>:role/<name>): ${role}` };
  return { ...store, role };
}

export const imageUri = (region: string) => `${IMAGE_ACCOUNT}.dkr.ecr.${region}.amazonaws.com/${TRAINING_IMAGE}`;

/** A job's name: the model, the version and when it started, e.g. blimp-1-0-20261203-130512 (SageMaker takes no dots). */
export function jobName(model: string, version: string, now = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return `${model}-${version}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 47) + `-${stamp}`;
}

/** How a version is trained: job.py's options, with the trainer's defaults. */
export type TrainOptions = {
  base: string; epochs: number; lr: number; rank: number; accum: number; maxImageTokens: number;
  images: "thumb" | "full"; fourBit: boolean; seed: number; limit?: number; imageBase?: string;
};
export const TRAIN_DEFAULTS: TrainOptions = { base: BASE_MODEL, epochs: 2, lr: 1e-4, rank: 16, accum: 8, maxImageTokens: 384, images: "thumb", fourBit: false, seed: 0 };

/** How a version is trained, and on what machine for how long at most. */
export type TrainSettings = { options: TrainOptions; instance: string; hours: number };

/** A training's settings from the command's options (--epochs 3, --four-bit …), or what is wrong with them. */
export function trainSettings(option: (name: string) => string | undefined, flag: (name: string) => boolean): TrainSettings | Refusal {
  const wrong: string[] = [];
  const read = (name: string, what: string, ok: (n: number) => boolean): number | undefined => {
    const text = option(name);
    if (text === undefined) return undefined;
    const n = Number(text);
    if (!text.trim() || !Number.isFinite(n) || !ok(n)) wrong.push(`--${name} takes ${what}`);
    return n;
  };
  const whole = (min: number, max: number) => (n: number) => Number.isInteger(n) && n >= min && n <= max;
  const epochs = read("epochs", "a whole number of passes, 1 to 20", whole(1, 20));
  const lr = read("lr", "a learning rate above 0 and at most 0.01, such as 1e-4", (n) => n > 0 && n <= 0.01);
  const rank = read("rank", "a whole number, 1 to 256", whole(1, 256));
  const limit = read("limit", "a whole number of examples, 1 or more", whole(1, 1_000_000));
  const seed = read("seed", "a whole number, 0 or more", whole(0, 2 ** 31 - 1));
  const hours = read("hours", "a number of hours above 0 and at most 24", (n) => n > 0 && n <= 24);
  const instance = option("instance")?.trim() || INSTANCE;
  if (!/^ml\.[a-z0-9]+\.[a-z0-9]+$/.test(instance)) wrong.push(`--instance takes a SageMaker machine type, such as ${INSTANCE}`);
  if (wrong.length) return { error: wrong.join("\n") };
  const options: TrainOptions = { ...TRAIN_DEFAULTS, fourBit: flag("four-bit") };
  if (epochs !== undefined) options.epochs = epochs;
  if (lr !== undefined) options.lr = lr;
  if (rank !== undefined) options.rank = rank;
  if (seed !== undefined) options.seed = seed;
  if (limit !== undefined) options.limit = limit;
  return { options, instance, hours: hours ?? MAX_HOURS };
}

/** Files a job reads, from S3: SageMaker puts them in /opt/ml/input/data/<name>/ before job.py starts. */
export type Channel = {
  ChannelName: string;
  DataSource: { S3DataSource: { S3DataType: "S3Prefix"; S3Uri: string; S3DataDistributionType: "FullyReplicated" } };
  InputMode: "File";
};
const channel = (name: string, uri: string): Channel => ({
  ChannelName: name, DataSource: { S3DataSource: { S3DataType: "S3Prefix", S3Uri: uri, S3DataDistributionType: "FullyReplicated" } }, InputMode: "File",
});

/** The part of SageMaker's CreateTrainingJob request that Blimp uses. */
export type TrainingJobRequest = {
  TrainingJobName: string;
  RoleArn: string;
  AlgorithmSpecification: { TrainingImage: string; TrainingInputMode: "File" };
  HyperParameters: Record<string, string>;
  InputDataConfig: Channel[];
  OutputDataConfig: { S3OutputPath: string };
  ResourceConfig: { InstanceType: string; InstanceCount: number; VolumeSizeInGB: number };
  StoppingCondition: { MaxRuntimeInSeconds: number };
  Environment: Record<string, string>;
  Tags: { Key: string; Value: string }[];
};

/**
 * job.py's options and what SageMaker's own tools add, each JSON-encoded the way those tools send them, so job.py
 * gets them back as they were.
 */
function hyperParameters(s: AwsSettings, job: string, options: Record<string, string | number>): Record<string, string> {
  const sagemaker = {
    sagemaker_program: "job.py", sagemaker_submit_directory: `s3://${s.bucket}/${codeKey(job)}`, sagemaker_region: s.region,
    sagemaker_job_name: job, sagemaker_container_log_level: 20,
  };
  return Object.fromEntries(Object.entries({ ...options, ...sagemaker }).map(([key, value]) => [key, JSON.stringify(value)]));
}

/**
 * The training job for a version: job.py in AWS's PyTorch image, the snapshot as its "snapshot" channel. The
 * options go in as hyperparameters, each JSON-encoded the way SageMaker's own tools send them, so job.py gets
 * them back as they were.
 */
export function trainingJob(o: {
  settings: AwsSettings; job: string; version: string; snapshot: string; options: TrainOptions; instance?: string; hours?: number;
}): TrainingJobRequest {
  const { settings: s, options: t } = o;
  const options: Record<string, string | number> = {
    base: t.base, epochs: t.epochs, lr: t.lr, rank: t.rank, accum: t.accum, max_image_tokens: t.maxImageTokens, images: t.images,
    four_bit: t.fourBit ? 1 : 0, seed: t.seed,
    ...(t.limit ? { limit: t.limit } : {}),
    ...(t.imageBase ? { image_base: t.imageBase } : {}),
  };
  return {
    TrainingJobName: o.job,
    RoleArn: s.role,
    AlgorithmSpecification: { TrainingImage: imageUri(s.region), TrainingInputMode: "File" },
    HyperParameters: hyperParameters(s, o.job, options),
    InputDataConfig: [channel("snapshot", snapshotUri(s, o.snapshot))],
    OutputDataConfig: { S3OutputPath: jobsUri(s) },
    ResourceConfig: { InstanceType: o.instance ?? INSTANCE, InstanceCount: 1, VolumeSizeInGB: 60 },
    StoppingCondition: { MaxRuntimeInSeconds: Math.round((o.hours ?? MAX_HOURS) * 3600) },
    Environment: { HF_HUB_DISABLE_TELEMETRY: "1" },
    Tags: [{ Key: "blimp-model", Value: o.version }, { Key: "blimp-snapshot", Value: o.snapshot }],
  };
}

/**
 * A job in which a trained version answers items and learns nothing: job.py --predict_only 1, on the same machine
 * and image as training. Its weights (the model.tar.gz of the job that trained it) are the "model" channel, and the
 * items the test.jsonl under `items`, a check's new blocks or a snapshot. It leaves predictions.jsonl alone in the
 * job's output.tar.gz, where getPredictions reads it. Its base model and options are the version's own, from the
 * blimp-run.json in its weights.
 */
export function predictingJob(o: {
  settings: AwsSettings; job: string; version: string; base: string; artifact: string; items: string; instance?: string; hours?: number;
}): TrainingJobRequest {
  const { settings: s } = o;
  return {
    TrainingJobName: o.job,
    RoleArn: s.role,
    AlgorithmSpecification: { TrainingImage: imageUri(s.region), TrainingInputMode: "File" },
    HyperParameters: hyperParameters(s, o.job, { base: o.base, predict_only: 1 }),
    InputDataConfig: [channel("snapshot", o.items), channel("model", o.artifact)],
    OutputDataConfig: { S3OutputPath: jobsUri(s) },
    ResourceConfig: { InstanceType: o.instance ?? INSTANCE, InstanceCount: 1, VolumeSizeInGB: 60 },
    StoppingCondition: { MaxRuntimeInSeconds: Math.round((o.hours ?? PREDICT_HOURS) * 3600) },
    Environment: { HF_HUB_DISABLE_TELEMETRY: "1" },
    Tags: [{ Key: "blimp-model", Value: o.version }, { Key: "blimp-answers", Value: o.items }],
  };
}

/** The trainer's files as they are now, packed for SageMaker. */
export async function trainerArchive(dir = TRAINER_DIR): Promise<Buffer> {
  return tarGz(await Promise.all(TRAINER_FILES.map(async (name) => ({ name, body: await readFile(resolve(dir, name)) }))));
}

/** Put the trainer in S3 for a job. Returns where. */
export async function uploadTrainer(s3: S3, s: Store, job: string, dir = TRAINER_DIR): Promise<string> {
  await s3.send(new PutObjectCommand({ Bucket: s.bucket, Key: codeKey(job), Body: await trainerArchive(dir), ContentType: "application/gzip" }));
  return `s3://${s.bucket}/${codeKey(job)}`;
}

/** What `train` was asked, kept beside the job in S3: `job` registers the version from it once the job is done. */
export type JobRecord = TrainSettings & {
  job: string; name: string; version: string; snapshot: string; by: string; notes: string | null; started: string;
  /** Trained on a few examples (--limit), to try the whole way through: it is not registered. */
  trial: boolean;
};

/** What `train` was asked for a job, from S3. */
export async function readJobRecord(s3: S3, s: Store, job: string): Promise<JobRecord> {
  const where = `s3://${s.bucket}/${recordKey(job)}`;
  const body = await getObject(s3, s.bucket, recordKey(job));
  if (!body) throw new Error(`There is no training job ${job}: ${where} is not there. npm run ai -- train starts one and names it.`);
  const record = JSON.parse(body.toString("utf8")) as JobRecord;
  if (record.job !== job) throw new Error(`${where} is about ${record.job}, not ${job}`);
  return record;
}

/** How a training job stands. */
export type JobStatus = "InProgress" | "Completed" | "Failed" | "Stopping" | "Stopped";

/** A training job as SageMaker describes it: the part Blimp reads. Times are in seconds since 1970. */
export type TrainingJobState = {
  TrainingJobName: string;
  TrainingJobStatus: JobStatus;
  SecondaryStatus?: string;
  FailureReason?: string;
  ModelArtifacts?: { S3ModelArtifacts?: string };
  SecondaryStatusTransitions?: { Status: string; StartTime?: number; EndTime?: number; StatusMessage?: string }[];
  TrainingStartTime?: number;
  TrainingEndTime?: number;
  BillableTimeInSeconds?: number;
};

const ENDED = new Set<JobStatus>(["Completed", "Failed", "Stopped"]);
export const hasEnded = (s: TrainingJobState) => ENDED.has(s.TrainingJobStatus);
export const consoleUrl = (region: string, job: string) => `https://${region}.console.aws.amazon.com/sagemaker/home?region=${region}#/jobs/${job}`;

export const describeTraining = async (call: AwsJson, job: string) =>
  (await call("sagemaker", "DescribeTrainingJob", { TrainingJobName: job })) as TrainingJobState;

export async function stopTraining(call: AwsJson, job: string): Promise<void> {
  await call("sagemaker", "StopTrainingJob", { TrainingJobName: job });
}

/**
 * Start training a version: the trainer and what was asked go to S3 beside the job, then SageMaker starts it. When
 * SageMaker has the job already, the call was tried again after the first got through: that job is the one.
 */
export async function startTraining(call: AwsJson, s3: S3, s: AwsSettings, record: JobRecord): Promise<TrainingJobRequest> {
  const request = trainingJob({
    settings: s, job: record.job, version: record.version, snapshot: record.snapshot, options: record.options, instance: record.instance, hours: record.hours,
  });
  await uploadTrainer(s3, s, record.job);
  await s3.send(new PutObjectCommand({ Bucket: s.bucket, Key: recordKey(record.job), Body: `${JSON.stringify(record, null, 2)}\n`, ContentType: "application/json" }));
  await createJob(call, request);
  return request;
}

/** Start a job in which a trained version answers items (predictingJob): the trainer goes to S3 beside it first. */
export async function startPredicting(call: AwsJson, s3: S3, s: AwsSettings, o: Omit<Parameters<typeof predictingJob>[0], "settings">): Promise<TrainingJobRequest> {
  const request = predictingJob({ settings: s, ...o });
  await uploadTrainer(s3, s, o.job);
  await createJob(call, request);
  return request;
}

/** Ask SageMaker for the job. When it has it already, the call was tried again after the first got through: that job is the one. */
async function createJob(call: AwsJson, request: TrainingJobRequest): Promise<void> {
  const instance = request.ResourceConfig.InstanceType;
  try {
    await call("sagemaker", "CreateTrainingJob", request);
  } catch (err) {
    if (err instanceof AwsError && err.code === "ResourceLimitExceeded") {
      throw new Error(`${err.message}\nEither another job has the account's ${instance} (one runs at a time: npm run ai -- job <job> --once says how it stands), or the account may not run one for training yet: Service Quotas, SageMaker, "${instance} for training job usage" (docs/AI.md, What Ben sets up in AWS).`);
    }
    if (!(err instanceof AwsError && err.code === "ResourceInUse")) throw err;
    await describeTraining(call, request.TrainingJobName);
  }
}

/** Where SageMaker keeps what a training job prints: a stream for each machine, <job>/algo-1-<time>. */
export const TRAINING_LOG_GROUP = "/aws/sagemaker/TrainingJobs";

/** A reader of what a job prints: each call gives the lines printed since the call before. */
export function jobLog(call: AwsJson, job: string): () => Promise<string[]> {
  const place = new Map<string, string>();
  return async () => {
    let streams: { logStreamName: string }[];
    try {
      const r = (await call("logs", "DescribeLogStreams", { logGroupName: TRAINING_LOG_GROUP, logStreamNamePrefix: `${job}/` })) as { logStreams?: { logStreamName: string }[] };
      streams = r.logStreams ?? [];
    } catch (err) {
      // There is no such group until a first job prints.
      if (err instanceof AwsError && err.code === "ResourceNotFoundException") return [];
      throw err;
    }
    const lines: string[] = [];
    for (const { logStreamName } of streams) {
      // CloudWatch Logs pages forward until its token stays the same.
      for (let page = 0; page < 100; page++) {
        const token = place.get(logStreamName);
        const r = (await call("logs", "GetLogEvents", {
          logGroupName: TRAINING_LOG_GROUP, logStreamName, startFromHead: true, ...(token ? { nextToken: token } : {}),
        })) as { events?: { message?: string }[]; nextForwardToken?: string };
        for (const e of r.events ?? []) lines.push((e.message ?? "").replace(/\s+$/, ""));
        if (!r.nextForwardToken || r.nextForwardToken === token) break;
        place.set(logStreamName, r.nextForwardToken);
      }
    }
    return lines;
  };
}

const clock = (seconds?: number) => (seconds === undefined ? "" : new Date(seconds * 1000).toISOString().slice(11, 19));
/** A step a job took, as a line: 13:05:40 Training: Training image download completed. Training in progress. */
export const stepLine = (t: { Status: string; StartTime?: number; StatusMessage?: string }) =>
  `${clock(t.StartTime)} ${t.Status}${t.StatusMessage ? `: ${t.StatusMessage}` : ""}`.trim();

/**
 * Follow a job until it ends: every step it takes and every line it prints, as they come, a look each `every`
 * milliseconds. Returns the job as it ended.
 */
export async function followTraining(o: {
  call: AwsJson; job: string; print: (line: string) => void; every?: number; sleep?: (ms: number) => Promise<void>;
}): Promise<TrainingJobState> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const read = jobLog(o.call, o.job);
  let steps = 0;
  for (;;) {
    const state = await describeTraining(o.call, o.job);
    const transitions = state.SecondaryStatusTransitions ?? [];
    for (const t of transitions.slice(steps)) o.print(stepLine(t));
    steps = transitions.length;
    for (const line of await read()) o.print(line);
    if (hasEnded(state)) {
      // The last lines reach CloudWatch a moment after the job ends.
      await sleep(5_000);
      for (const line of await read()) o.print(line);
      return state;
    }
    await sleep(o.every ?? 30_000);
  }
}

/** How a job ended, or how it stands, in a line. */
export function outcomeLine(s: TrainingJobState): string {
  const ran = s.TrainingStartTime && s.TrainingEndTime ? `: it trained for ${Math.round((s.TrainingEndTime - s.TrainingStartTime) / 60)} minutes` : "";
  const billed = s.BillableTimeInSeconds ? `, ${Math.ceil(s.BillableTimeInSeconds / 60)} minutes billed` : "";
  switch (s.TrainingJobStatus) {
    case "Completed": return `${s.TrainingJobName} is done${ran}${billed}.`;
    case "Failed": return `${s.TrainingJobName} failed${billed}: ${s.FailureReason ?? "SageMaker gave no reason"}`;
    case "Stopped": return `${s.TrainingJobName} was stopped${s.SecondaryStatus === "MaxRuntimeExceeded" ? ": it ran out of time (--hours)" : ""}${billed}.`;
    default: return `${s.TrainingJobName} is ${s.TrainingJobStatus === "Stopping" ? "stopping" : "running"}: ${s.SecondaryStatus ?? s.TrainingJobStatus}.`;
  }
}

/**
 * Register the version a finished job made, from what `train` was asked, with how it was trained in its notes. Run
 * again, it finds the version it registered. A trial is not registered, nor a number another job's version has.
 */
export async function registerTrained(sql: postgres.Sql, o: { record: JobRecord; artifact: string; by: string }): Promise<{ model: Model; registered: boolean } | Refusal> {
  const r = o.record;
  if (r.trial) return { error: `${r.job} was a trial on ${r.options.limit} examples: a trial is not registered.` };
  const same = (await versions(sql, r.name)).find((m) => m.version === r.version);
  if (same) {
    return same.artifact === o.artifact ? { model: same, registered: false } : { error: `${titleOf(r)} is registered already, from ${same.artifact}: train under a new number (--version).` };
  }
  const t = r.options;
  const how = `Trained in SageMaker job ${r.job} on an ${r.instance}: ${t.epochs} passes, learning rate ${t.lr}, LoRA rank ${t.rank}${t.fourBit ? ", in 4 bits" : ""}.`;
  const model = await registerVersion(sql, {
    name: r.name, version: r.version, base: t.base, artifact: o.artifact, dataset: r.snapshot, by: o.by, notes: [r.notes, how].filter(Boolean).join("\n\n"),
  });
  return "error" in model ? model : { model, registered: true };
}
