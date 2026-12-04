// npm test: where Blimp's model keeps its files (ai-store.ts). The bucket from the environment, a snapshot put
// in S3 and read back by its id, a version's predictions read from what a training job left, and the tar.gz
// archives SageMaker takes and gives back. Nothing here talks to AWS: S3 is a stand-in that keeps what it is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { PutObjectCommand, type GetObjectCommand } from "@aws-sdk/client-s3";
import type { Example, Manifest, Snapshot, Split } from "./ai-data.js";
import type { Refusal } from "./ai-models.js";
import { getPredictions, getSnapshot, modelUri, putSnapshot, resultsUri, storeSettings, tarGz, untarGz, type S3, type Store } from "./ai-store.js";

const STORE: Store = { bucket: "blimp-ai-eu", region: "eu-west-1" };

/** S3 as a map of bucket/key to bytes. It keeps what it is sent; `refuse` makes every read fail as S3 does without the right. */
function stand(o: { refuse?: boolean } = {}) {
  const objects = new Map<string, Buffer>();
  const puts: PutObjectCommand["input"][] = [];
  const s3: S3 = {
    send: async (command: PutObjectCommand | GetObjectCommand) => {
      const where = `${command.input.Bucket}/${command.input.Key}`;
      if (command instanceof PutObjectCommand) {
        puts.push(command.input);
        objects.set(where, Buffer.from(command.input.Body as string | Buffer));
        return {};
      }
      if (o.refuse) throw Object.assign(new Error("Access Denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } });
      const body = objects.get(where);
      if (!body) throw Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
      return { Body: { transformToByteArray: async () => new Uint8Array(body) } };
    },
  };
  return { s3, objects, puts };
}

const example = (id: string, split: Split): Example => ({
  id, split, image: `https://cdn.test/blocks/${id.slice(2)}.webp`, thumb: `https://cdn.test/blocks/${id.slice(2)}_thumb.webp`,
  block: { id: `b-${id.slice(2)}`, type: "hero", viewport: "desktop", index: 0, top: 0, height: 640, width: 1440, images: 1, videos: 0, text: "Shop now" },
  page: { host: "brand.test", url: "https://brand.test/", type: "home", platform: "shopify", cut: "shopify-sections", height: 7200 },
  label: { verdict: "problem", issue: "blank" },
  why: null,
  weight: 1,
  at: "2026-12-01T10:14:03.000Z",
});

const none = { examples: 0, decisions: 0, clean: 0, problems: 0, fine: 0, issues: {} };
const MANIFEST: Manifest = {
  id: "5f0c1a2b3c4d", made: "2026-12-04T09:00:00.000Z", from: "feedback_log", split: "by store", cleanRatio: 3, textChars: 400,
  issues: ["blank", "other"], counts: { train: { ...none, examples: 2, decisions: 2, problems: 2, issues: { blank: 2 } }, test: none },
};

test("the bucket comes from the environment, and says what is missing", () => {
  assert.deepEqual(storeSettings({}), {
    error: "Set AI_BUCKET (the S3 bucket for the model's data and versions). In AWS the blimp-ai task has it (ops/aws/blimp-ai-task.json); docs/AI.md says what Ben sets up.",
  });
  assert.deepEqual(storeSettings({ AI_BUCKET: " s3://blimp-ai-eu/ " }), STORE);
  assert.deepEqual(storeSettings({ AI_BUCKET: "blimp-ai-eu", AWS_REGION: "eu-central-1" }), { ...STORE, region: "eu-central-1" });
  assert.match((storeSettings({ AI_BUCKET: "Blimp_AI" }) as Refusal).error, /not an S3 bucket name/);
});

test("a snapshot is put in S3, its manifest last, and read back by its id", async () => {
  const { s3, puts } = stand();
  const snapshot: Snapshot = { manifest: MANIFEST, train: [example("r:1", "train"), example("r:2", "train")], test: [] };
  assert.equal(await putSnapshot(s3, STORE, snapshot), "s3://blimp-ai-eu/blimp/snapshots/5f0c1a2b3c4d/");
  assert.deepEqual(puts.map((p) => [p.Bucket, p.Key, p.ContentType]), [
    ["blimp-ai-eu", "blimp/snapshots/5f0c1a2b3c4d/train.jsonl", "application/x-ndjson"],
    ["blimp-ai-eu", "blimp/snapshots/5f0c1a2b3c4d/test.jsonl", "application/x-ndjson"],
    ["blimp-ai-eu", "blimp/snapshots/5f0c1a2b3c4d/manifest.json", "application/json"],
  ]);
  assert.equal(String(puts[0].Body), snapshot.train.map((e) => `${JSON.stringify(e)}\n`).join(""), "an example a line");
  assert.equal(String(puts[1].Body), "", "an empty split is an empty file");
  assert.deepEqual(await getSnapshot(s3, STORE, "5f0c1a2b3c4d"), snapshot);

  await assert.rejects(getSnapshot(s3, STORE, "0123456789ab"), {
    message: "There is no snapshot 0123456789ab in s3://blimp-ai-eu/blimp/snapshots/0123456789ab/ (npm run ai -- export makes one)",
  });
  await assert.rejects(getSnapshot(s3, STORE, "platform/data/ai/5f0c1a2b3c4d"), /is not a snapshot's id/);
  await assert.rejects(getSnapshot(stand({ refuse: true }).s3, STORE, "5f0c1a2b3c4d"), { name: "AccessDenied" }, "a refusal is not taken for a missing snapshot");
});

test("a version's predictions are read from its training job, or from a .jsonl or a .tar.gz in S3", async () => {
  const { s3, objects } = stand();
  const lines = '{"id":"r:1","verdict":"problem","issue":"blank","confidence":0.93}\n';
  const job = "blimp-1-0-20261203-130512";
  objects.set(`blimp-ai-eu/blimp/jobs/${job}/output/output.tar.gz`, tarGz([
    { name: "blimp-run.json", body: Buffer.from("{}") }, { name: "predictions.jsonl", body: Buffer.from(lines) },
  ]));
  objects.set(`blimp-ai-eu/blimp/jobs/${job}/output/model.tar.gz`, tarGz([
    { name: "./adapter/adapter_model.safetensors", body: Buffer.alloc(700, 1) }, { name: "./predictions.jsonl", body: Buffer.from(lines) },
  ]));
  objects.set("blimp-ai-eu/blimp/tries/predictions.jsonl", Buffer.from(lines));
  objects.set("blimp-ai-eu/blimp/tries/run.tar.gz", tarGz([{ name: "blimp-run.json", body: Buffer.from("{}") }]));

  assert.deepEqual(await getPredictions(s3, STORE, job), { uri: resultsUri(STORE, job), text: lines }, "a job's name: its output.tar.gz");
  assert.deepEqual((await getPredictions(s3, STORE, modelUri(STORE, job))).text, lines);
  assert.deepEqual(await getPredictions(s3, STORE, "s3://blimp-ai-eu/blimp/tries/predictions.jsonl"), { uri: "s3://blimp-ai-eu/blimp/tries/predictions.jsonl", text: lines });
  await assert.rejects(getPredictions(s3, STORE, "s3://blimp-ai-eu/blimp/tries/run.tar.gz"), /has no predictions.jsonl in it/);
  await assert.rejects(getPredictions(s3, STORE, "blimp-2-0-20261203-130512"), {
    message: "There is nothing at s3://blimp-ai-eu/blimp/jobs/blimp-2-0-20261203-130512/output/output.tar.gz",
  });
  await assert.rejects(getPredictions(s3, STORE, "predictions.jsonl"), /neither a training job's name nor an s3:\/\/ address/);
});

test("files are packed as a tar.gz SageMaker unpacks, and read back", () => {
  const files = [{ name: "job.py", body: Buffer.from("print('hi')\n") }, { name: "empty.txt", body: Buffer.alloc(0) }, { name: "big.bin", body: Buffer.alloc(1300, 7) }];
  const archive = tarGz(files);
  assert.deepEqual([...archive.subarray(0, 2)], [0x1f, 0x8b], "gzip");
  const tar = gunzipSync(archive);
  assert.equal(tar.length % 512, 0);
  const header = tar.subarray(0, 512);
  assert.equal(header.subarray(257, 262).toString(), "ustar");
  const sum = [...header].reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0);
  assert.equal(parseInt(header.subarray(148, 154).toString(), 8), sum, "the header's checksum");
  assert.deepEqual(untarGz(archive), files);
  assert.throws(() => tarGz([{ name: `${"a".repeat(101)}`, body: Buffer.alloc(1) }]), /100 bytes at most/);
});
