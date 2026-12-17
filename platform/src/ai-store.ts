// Where Blimp's model keeps its files (docs/AI.md): an S3 bucket in our AWS account, AI_BUCKET. Nothing of the
// model is kept on the computer a command runs on: `npm run ai -- export` puts a snapshot straight into S3, a
// training job reads it from there and leaves what it made there, and `rules` and `bench` read them from S3.
//
// In s3://<AI_BUCKET>/blimp/:
//   snapshots/<id>/                   train.jsonl, test.jsonl and manifest.json, put in that order
//   jobs/<job>/code.tar.gz            the trainer as it was when the job started
//   jobs/<job>/job.json               what `train` was asked: the version, the snapshot, the options, who and why
//   jobs/<job>/output/model.tar.gz    what the job made: the adapter, blimp-run.json and predictions.jsonl
//   jobs/<job>/output/output.tar.gz   blimp-run.json and predictions.jsonl alone, which `bench` reads; a job that
//                                     only answers (`check`, and the round scoring a trained live version) leaves
//                                     predictions.jsonl alone here
//   checks/<job>/                     test.jsonl and manifest.json: the new blocks a check job answers (`check`)
//
// Environment: AI_BUCKET, AWS_REGION (eu-west-1), and AWS credentials the usual way. In AWS the blimp-ai task
// has them, and its role is what lets it into the bucket (docs/AI.md).

import { gunzipSync, gzipSync } from "node:zlib";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { parseSnapshot, SNAPSHOT_FILES, snapshotFiles, type Snapshot } from "./ai-data.js";
import type { Refusal } from "./ai-models.js";

const PREFIX = "blimp";
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
/** A training job's name, as jobName() in ai-train.ts makes it: blimp-1-0-20261203-130512. */
const JOB = /^[a-z0-9][a-z0-9-]{0,46}-\d{8}-\d{6}$/;

/** Where the model's files are. */
export type Store = { bucket: string; region: string };

/** A setting and what it is for, to say when it is missing. */
export type Setting = readonly [key: string, what: string];
export const AI_BUCKET_SETTING: Setting = ["AI_BUCKET", "the S3 bucket for the model's data and versions"];

/** What to say when settings are missing. */
export function missingSettings(missing: readonly Setting[]): string {
  const it = missing.length === 1 ? "it" : "them";
  return `Set ${missing.map(([key, what]) => `${key} (${what})`).join(" and ")}. In AWS the blimp-ai task has ${it} (ops/aws/blimp-ai-task.json); docs/AI.md says what Ben sets up.`;
}

/** Where the model's files are, from the environment, or what is missing. */
export function storeSettings(env: NodeJS.ProcessEnv = process.env): Store | Refusal {
  if (!env.AI_BUCKET?.trim()) return { error: missingSettings([AI_BUCKET_SETTING]) };
  const bucket = env.AI_BUCKET.trim().replace(/^s3:\/\//, "").replace(/\/+$/, "");
  if (!BUCKET.test(bucket)) return { error: `AI_BUCKET is not an S3 bucket name: ${bucket}` };
  return { bucket, region: env.AWS_REGION?.trim() || "eu-west-1" };
}

type Bucket = { bucket: string };
export const snapshotKey = (id: string, file = "") => `${PREFIX}/snapshots/${id}/${file}`;
export const snapshotUri = (s: Bucket, id: string) => `s3://${s.bucket}/${snapshotKey(id)}`;
export const codeKey = (job: string) => `${PREFIX}/jobs/${job}/code.tar.gz`;
/** What `train` was asked for a job, which `job` registers the version from. */
export const recordKey = (job: string) => `${PREFIX}/jobs/${job}/job.json`;
/** Whether a name is a training job's, as jobName() in ai-train.ts makes them. */
export const isJobName = (name: string) => JOB.test(name);
/** Where SageMaker is told to leave what jobs make: it adds <job>/output/. */
export const jobsUri = (s: Bucket) => `s3://${s.bucket}/${PREFIX}/jobs/`;
/** The version a job made: its adapter, blimp-run.json and predictions.jsonl. */
export const modelUri = (s: Bucket, job: string) => `${jobsUri(s)}${job}/output/model.tar.gz`;
/** blimp-run.json and predictions.jsonl alone, without the adapter. */
export const resultsUri = (s: Bucket, job: string) => `${jobsUri(s)}${job}/output/output.tar.gz`;

/** The new blocks a check job answers, in a folder of their own named as the job: test.jsonl, then manifest.json. */
export const checkKey = (job: string, file = "") => `${PREFIX}/checks/${job}/${file}`;
export const checkUri = (s: Bucket, job: string) => `s3://${s.bucket}/${checkKey(job)}`;

/** s3://<bucket>/<key> as its bucket and key. */
export function parseS3Uri(uri: string): { bucket: string; key: string } | undefined {
  const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(uri.trim());
  return m && BUCKET.test(m[1]) ? { bucket: m[1], key: m[2] } : undefined;
}

/** The S3 calls the model's files take: put one, get one. An S3Client, or a stand-in in the tests. */
export type S3 = {
  send(command: PutObjectCommand): Promise<unknown>;
  send(command: GetObjectCommand): Promise<{ Body?: { transformToByteArray(): Promise<Uint8Array> } }>;
};

const notThere = (err: unknown) =>
  typeof err === "object" && err !== null &&
  ((err as { name?: unknown }).name === "NoSuchKey" || (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404);

/** An object's bytes, or undefined when there is no such object. */
export async function getObject(s3: S3, bucket: string, key: string): Promise<Buffer | undefined> {
  try {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return Body ? Buffer.from(await Body.transformToByteArray()) : Buffer.alloc(0);
  } catch (err) {
    if (notThere(err)) return undefined;
    throw err;
  }
}

/** Put a snapshot in S3, under snapshots/<id>/, its manifest last: a snapshot whose manifest is there is whole. Returns where. */
export async function putSnapshot(s3: S3, s: Bucket, snapshot: Snapshot): Promise<string> {
  const files = snapshotFiles(snapshot);
  for (const name of SNAPSHOT_FILES) {
    await s3.send(new PutObjectCommand({
      Bucket: s.bucket, Key: snapshotKey(snapshot.manifest.id, name), Body: files[name],
      ContentType: name.endsWith(".json") ? "application/json" : "application/x-ndjson",
    }));
  }
  return snapshotUri(s, snapshot.manifest.id);
}

/** A snapshot from S3, by its id. */
export async function getSnapshot(s3: S3, s: Bucket, id: string): Promise<Snapshot> {
  if (!/^[0-9a-f]{12}$/.test(id)) throw new Error(`${id} is not a snapshot's id: npm run ai -- export gives one, 12 characters of 0-9 and a-f`);
  const manifest = await getObject(s3, s.bucket, snapshotKey(id, "manifest.json"));
  if (!manifest) throw new Error(`There is no snapshot ${id} in ${snapshotUri(s, id)} (npm run ai -- export makes one)`);
  const [train, test] = await Promise.all((["train.jsonl", "test.jsonl"] as const).map(async (name) => {
    const body = await getObject(s3, s.bucket, snapshotKey(id, name));
    if (!body) throw new Error(`Snapshot ${id} has no ${name} in ${snapshotUri(s, id)}`);
    return body.toString("utf8");
  }));
  const snapshot = parseSnapshot({ "train.jsonl": train, "test.jsonl": test, "manifest.json": manifest.toString("utf8") });
  if (snapshot.manifest.id !== id) throw new Error(`${snapshotUri(s, id)} holds snapshot ${snapshot.manifest.id}, not ${id}`);
  return snapshot;
}

/**
 * What a version said of a snapshot's items, a line each: from a training job, by its name (its output.tar.gz);
 * or from an s3:// address of a predictions.jsonl, or of a .tar.gz with one in it (a job's output.tar.gz or
 * model.tar.gz). Returns the address it read and the text.
 */
export async function getPredictions(s3: S3, s: Bucket, from: string): Promise<{ uri: string; text: string }> {
  const uri = JOB.test(from.trim()) ? resultsUri(s, from.trim()) : from.trim();
  const place = parseS3Uri(uri);
  if (!place) throw new Error(`${from} is neither a training job's name nor an s3:// address of the version's predictions`);
  const body = await getObject(s3, place.bucket, place.key);
  if (!body) throw new Error(`There is nothing at ${uri}`);
  if (!/\.(tar\.gz|tgz)$/.test(place.key)) return { uri, text: body.toString("utf8") };
  const file = untarGz(body).find((f) => f.name === "predictions.jsonl" || f.name.endsWith("/predictions.jsonl"));
  if (!file) throw new Error(`${uri} has no predictions.jsonl in it`);
  return { uri, text: file.body.toString("utf8") };
}

/** A file in a tar archive. */
export type TarFile = { name: string; body: Buffer };

/** Files as a gzipped tar archive (ustar), the way SageMaker takes a job's code. */
export function tarGz(files: TarFile[], mtime = new Date(0)): Buffer {
  const blocks: Buffer[] = [];
  for (const f of files) {
    if (Buffer.byteLength(f.name) > 100) throw new Error(`${f.name}: a name in the archive has 100 bytes at most`);
    const header = Buffer.alloc(512);
    const put = (text: string, at: number, size: number) => header.write(text, at, size, "utf8");
    const octal = (n: number, size: number) => `${n.toString(8).padStart(size - 1, "0")}\0`;
    put(f.name, 0, 100);
    put(octal(0o644, 8), 100, 8);
    put(octal(0, 8), 108, 8);
    put(octal(0, 8), 116, 8);
    put(octal(f.body.length, 12), 124, 12);
    put(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12);
    put("        ", 148, 8);
    put("0", 156, 1);
    put("ustar\0", 257, 6);
    put("00", 263, 2);
    const sum = header.reduce((total, byte) => total + byte, 0);
    put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(header, f.body, Buffer.alloc((512 - (f.body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

/** The files in a gzipped tar archive (regular files only: SageMaker's model.tar.gz has folders too). */
export function untarGz(archive: Buffer): TarFile[] {
  const tar = gunzipSync(archive);
  const files: TarFile[] = [];
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const text = (from: number, size: number) => header.subarray(from, from + size).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(text(124, 12).trim() || "0", 8);
    const prefix = text(345, 155);
    const name = (prefix ? `${prefix}/` : "") + text(0, 100);
    const type = text(156, 1);
    if (type === "0" || type === "") files.push({ name: name.replace(/^\.\//, ""), body: Buffer.from(tar.subarray(at + 512, at + 512 + size)) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
