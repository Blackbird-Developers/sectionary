// npm test: what `npm run ai -- train` sends to AWS, and how `npm run ai -- job` follows it (ai-train.ts). Where
// Blimp's model lives in AWS, the SageMaker training job for a version, the trainer packed as SageMaker takes it and
// put in S3 with what was asked, the job's steps and log as they come, and how it ended. Nothing here talks to AWS:
// S3, SageMaker and CloudWatch Logs are stand-ins that keep what they are sent and answer as they are told.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { checkUri, modelUri, resultsUri, snapshotUri, untarGz, type S3 } from "./ai-store.js";
import {
  awsSettings, BASE_MODEL, followTraining, imageUri, INSTANCE, jobName, MAX_HOURS, outcomeLine, PREDICT_HOURS, predictingJob, readJobRecord, startPredicting,
  startTraining, stopTraining, TRAIN_DEFAULTS, trainerArchive, TRAINER_FILES, TRAINING_LOG_GROUP, trainingJob, trainSettings, uploadTrainer, type AwsSettings,
  type JobRecord, type TrainingJobState,
} from "./ai-train.js";
import { AwsError, type AwsJson } from "./aws-json.js";

const ROLE = "arn:aws:iam::123456789012:role/blimp-sagemaker";
const SETTINGS: AwsSettings = { bucket: "blimp-ai-eu", role: ROLE, region: "eu-west-1" };

test("the bucket and role come from the environment, and say what is missing", () => {
  assert.deepEqual(awsSettings({}), {
    error: "Set AI_BUCKET (the S3 bucket for the model's data and versions) and AI_SAGEMAKER_ROLE_ARN (the role SageMaker trains as). In AWS the blimp-ai task has them (ops/aws/blimp-ai-task.json); docs/AI.md says what Ben sets up.",
  });
  assert.match((awsSettings({ AI_BUCKET: "blimp-ai-eu" }) as { error: string }).error, /^Set AI_SAGEMAKER_ROLE_ARN /);
  assert.deepEqual(awsSettings({ AI_BUCKET: " s3://blimp-ai-eu/ ", AI_SAGEMAKER_ROLE_ARN: ROLE }), SETTINGS);
  assert.deepEqual(awsSettings({ AI_BUCKET: "blimp-ai-eu", AI_SAGEMAKER_ROLE_ARN: ROLE, AWS_REGION: "eu-central-1" }), { ...SETTINGS, region: "eu-central-1" });
  assert.match((awsSettings({ AI_BUCKET: "Blimp_AI", AI_SAGEMAKER_ROLE_ARN: ROLE }) as { error: string }).error, /not an S3 bucket name/);
  assert.match((awsSettings({ AI_BUCKET: "blimp-ai-eu", AI_SAGEMAKER_ROLE_ARN: "blimp-sagemaker" }) as { error: string }).error, /not a role's ARN/);
});

test("a job is named after the model, the version and when it started", () => {
  const now = new Date("2026-12-03T13:05:12.345Z");
  assert.equal(jobName("blimp", "1.0", now), "blimp-1-0-20261203-130512");
  assert.equal(jobName("Blimp", "10.2.1", now), "blimp-10-2-1-20261203-130512");
  const long = jobName("x".repeat(80), "1.0", now);
  assert.ok(long.length <= 63, long);
  assert.match(long, /^[a-zA-Z0-9](-*[a-zA-Z0-9]){0,62}$/);
});

test("the training job for a version", () => {
  const job = "blimp-1-0-20261203-130512";
  const request = trainingJob({ settings: SETTINGS, job, version: "1.0", snapshot: "5f0c1a2b3c4d", options: TRAIN_DEFAULTS });
  assert.deepEqual(request, {
    TrainingJobName: job,
    RoleArn: ROLE,
    AlgorithmSpecification: {
      TrainingImage: "763104351884.dkr.ecr.eu-west-1.amazonaws.com/pytorch-training:2.10.0-gpu-py313-cu130-ubuntu22.04-sagemaker",
      TrainingInputMode: "File",
    },
    HyperParameters: {
      base: JSON.stringify(BASE_MODEL), epochs: "2", lr: "0.0001", rank: "16", accum: "8", max_image_tokens: "384", images: '"thumb"', four_bit: "0", seed: "0",
      sagemaker_program: '"job.py"', sagemaker_submit_directory: `"s3://blimp-ai-eu/blimp/jobs/${job}/code.tar.gz"`, sagemaker_region: '"eu-west-1"',
      sagemaker_job_name: `"${job}"`, sagemaker_container_log_level: "20",
    },
    InputDataConfig: [{
      ChannelName: "snapshot",
      DataSource: { S3DataSource: { S3DataType: "S3Prefix", S3Uri: "s3://blimp-ai-eu/blimp/snapshots/5f0c1a2b3c4d/", S3DataDistributionType: "FullyReplicated" } },
      InputMode: "File",
    }],
    OutputDataConfig: { S3OutputPath: "s3://blimp-ai-eu/blimp/jobs/" },
    ResourceConfig: { InstanceType: "ml.g5.xlarge", InstanceCount: 1, VolumeSizeInGB: 60 },
    StoppingCondition: { MaxRuntimeInSeconds: 8 * 3600 },
    Environment: { HF_HUB_DISABLE_TELEMETRY: "1" },
    Tags: [{ Key: "blimp-model", Value: "1.0" }, { Key: "blimp-snapshot", Value: "5f0c1a2b3c4d" }],
  });
  // What job.py is given back: every value decodes to what it was.
  assert.deepEqual(Object.fromEntries(Object.entries(request.HyperParameters).map(([k, v]) => [k, JSON.parse(v)])).base, BASE_MODEL);
  assert.equal(modelUri(SETTINGS, job), `s3://blimp-ai-eu/blimp/jobs/${job}/output/model.tar.gz`);
  assert.equal(resultsUri(SETTINGS, job), `s3://blimp-ai-eu/blimp/jobs/${job}/output/output.tar.gz`, "what job.py leaves in SM_OUTPUT_DATA_DIR");

  const tried = trainingJob({
    settings: { ...SETTINGS, region: "eu-central-1" }, job, version: "1.0", snapshot: "5f0c1a2b3c4d", instance: "ml.g6.xlarge", hours: 1.5,
    options: { ...TRAIN_DEFAULTS, fourBit: true, limit: 40, imageBase: "https://cdn.test", images: "full" },
  });
  assert.equal(tried.AlgorithmSpecification.TrainingImage, imageUri("eu-central-1"));
  assert.equal(tried.ResourceConfig.InstanceType, "ml.g6.xlarge");
  assert.equal(tried.StoppingCondition.MaxRuntimeInSeconds, 5400);
  assert.deepEqual([tried.HyperParameters.four_bit, tried.HyperParameters.limit, tried.HyperParameters.image_base, tried.HyperParameters.images], ["1", "40", '"https://cdn.test"', '"full"']);
  assert.ok(!("limit" in request.HyperParameters) && !("image_base" in request.HyperParameters), "options left unset are not sent");
});

test("the trainer's archive holds what job.py needs, and not its tests", async () => {
  const names = untarGz(await trainerArchive()).map((f) => f.name);
  assert.deepEqual(names, [...TRAINER_FILES]);
  assert.ok(!names.some((n) => n.startsWith("test_")));
});

test("the trainer is put in S3 for a job", async () => {
  const sent: PutObjectCommand["input"][] = [];
  const s3 = { send: async (command: PutObjectCommand) => { sent.push(command.input); return {}; } };
  const job = "blimp-1-0-20261203-130512";
  assert.equal(await uploadTrainer(s3, SETTINGS, job), `s3://blimp-ai-eu/blimp/jobs/${job}/code.tar.gz`);
  assert.deepEqual(sent.map((p) => [p.Bucket, p.Key, p.ContentType]), [["blimp-ai-eu", `blimp/jobs/${job}/code.tar.gz`, "application/gzip"]]);
  assert.deepEqual(untarGz(sent[0].Body as Buffer).map((f) => f.name), [...TRAINER_FILES]);
});

test("how a version is trained comes from the command's options, and wrong ones are named", () => {
  const from = (args: Record<string, string>, flags: string[] = []) => trainSettings((name) => args[name], (name) => flags.includes(name));
  assert.deepEqual(from({}), { options: TRAIN_DEFAULTS, instance: "ml.g5.xlarge", hours: 8 });
  assert.deepEqual(from({ epochs: "3", lr: "2e-4", rank: "32", seed: "7", limit: "40", instance: "ml.g6.xlarge", hours: "1.5" }, ["four-bit"]), {
    options: { ...TRAIN_DEFAULTS, epochs: 3, lr: 2e-4, rank: 32, seed: 7, limit: 40, fourBit: true }, instance: "ml.g6.xlarge", hours: 1.5,
  });
  assert.deepEqual(from({ epochs: "0", lr: "0.5", limit: "forty", hours: "30", instance: "g5" }), {
    error: [
      "--epochs takes a whole number of passes, 1 to 20",
      "--lr takes a learning rate above 0 and at most 0.01, such as 1e-4",
      "--limit takes a whole number of examples, 1 or more",
      "--hours takes a number of hours above 0 and at most 24",
      "--instance takes a SageMaker machine type, such as ml.g5.xlarge",
    ].join("\n"),
  });
});

/** S3 as a map of bucket/key to bytes. It keeps what it is sent, and the order it was put in. */
function memoryS3() {
  const objects = new Map<string, Buffer>();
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
  return { s3, objects, puts };
}

/** SageMaker and CloudWatch Logs as a stand-in: it keeps every call and gives what `answer` says, throwing an Error. */
function standInAws(answer: (action: string, body: Record<string, unknown>) => unknown) {
  const calls: { service: string; action: string; body: Record<string, unknown> }[] = [];
  const call: AwsJson = async (service, action, body) => {
    calls.push({ service, action, body: body as Record<string, unknown> });
    const given = answer(action, body as Record<string, unknown>);
    if (given instanceof Error) throw given;
    return given;
  };
  return { call, calls };
}

const JOB = "blimp-1-0-20261204-130512";
const RECORD: JobRecord = {
  job: JOB, name: "blimp", version: "1.0", snapshot: "5f0c1a2b3c4d", options: TRAIN_DEFAULTS, instance: INSTANCE, hours: MAX_HOURS,
  by: "ana", notes: "The first version.", started: "2026-12-04T13:05:12.000Z", trial: false,
};

test("train puts the trainer and what was asked beside the job, then starts it in SageMaker", async () => {
  const { s3, objects, puts } = memoryS3();
  const { call, calls } = standInAws(() => ({ TrainingJobArn: `arn:aws:sagemaker:eu-west-1:123456789012:training-job/${JOB}` }));
  const request = await startTraining(call, s3, SETTINGS, RECORD);
  assert.deepEqual(request, trainingJob({ settings: SETTINGS, job: JOB, version: "1.0", snapshot: "5f0c1a2b3c4d", options: TRAIN_DEFAULTS }));
  assert.deepEqual(puts, [`blimp/jobs/${JOB}/code.tar.gz`, `blimp/jobs/${JOB}/job.json`], "both are in S3 before the job starts");
  assert.deepEqual(calls, [{ service: "sagemaker", action: "CreateTrainingJob", body: request }]);
  assert.deepEqual(untarGz(objects.get(`blimp-ai-eu/blimp/jobs/${JOB}/code.tar.gz`)!).map((f) => f.name), [...TRAINER_FILES]);
  assert.deepEqual(await readJobRecord(s3, SETTINGS, JOB), RECORD, "job reads back what train was asked");
  await assert.rejects(readJobRecord(s3, SETTINGS, "blimp-9-0-20261204-130512"), /There is no training job blimp-9-0-20261204-130512: s3:\/\/blimp-ai-eu\/blimp\/jobs\/blimp-9-0-20261204-130512\/job\.json is not there/);

  await stopTraining(call, JOB);
  assert.deepEqual(calls.at(-1), { service: "sagemaker", action: "StopTrainingJob", body: { TrainingJobName: JOB } });
});

test("a job SageMaker has already is the one started; with no quota for the machine, it says where to ask", async () => {
  const again = standInAws((action) => action === "CreateTrainingJob"
    ? new AwsError("ResourceInUse", "sagemaker CreateTrainingJob: ResourceInUse: Training job names must be unique within an AWS account and region", 400)
    : { TrainingJobName: JOB, TrainingJobStatus: "InProgress" });
  await startTraining(again.call, memoryS3().s3, SETTINGS, RECORD);
  assert.deepEqual(again.calls.map((c) => c.action), ["CreateTrainingJob", "DescribeTrainingJob"]);

  const none = standInAws(() => new AwsError("ResourceLimitExceeded", "sagemaker CreateTrainingJob: ResourceLimitExceeded: The account-level service limit 'ml.g5.xlarge for training job usage' is 0 Instances", 400));
  await assert.rejects(startTraining(none.call, memoryS3().s3, SETTINGS, RECORD), /is 0 Instances\nEither another job has the account's ml\.g5\.xlarge \(one runs at a time: npm run ai -- job <job> --once says how it stands\), or the account may not run one for training yet: Service Quotas, SageMaker, "ml\.g5\.xlarge for training job usage"/);

  const denied = standInAws(() => new AwsError("AccessDeniedException", "sagemaker CreateTrainingJob: AccessDeniedException: not authorized", 400));
  await assert.rejects(startTraining(denied.call, memoryS3().s3, SETTINGS, RECORD), { code: "AccessDeniedException" });
});

test("a trained version answers in a job that trains nothing: its weights as one channel, the items as the other", async () => {
  const job = "blimp-1-0-check-20261208-053000";
  const artifact = modelUri(SETTINGS, JOB);
  const request = predictingJob({ settings: SETTINGS, job, version: "1.0", base: BASE_MODEL, artifact, items: checkUri(SETTINGS, job) });
  assert.deepEqual(request, {
    TrainingJobName: job,
    RoleArn: ROLE,
    AlgorithmSpecification: { TrainingImage: imageUri("eu-west-1"), TrainingInputMode: "File" },
    HyperParameters: {
      base: JSON.stringify(BASE_MODEL), predict_only: "1",
      sagemaker_program: '"job.py"', sagemaker_submit_directory: `"s3://blimp-ai-eu/blimp/jobs/${job}/code.tar.gz"`, sagemaker_region: '"eu-west-1"',
      sagemaker_job_name: `"${job}"`, sagemaker_container_log_level: "20",
    },
    InputDataConfig: [
      {
        ChannelName: "snapshot",
        DataSource: { S3DataSource: { S3DataType: "S3Prefix", S3Uri: `s3://blimp-ai-eu/blimp/checks/${job}/`, S3DataDistributionType: "FullyReplicated" } },
        InputMode: "File",
      },
      {
        ChannelName: "model",
        DataSource: { S3DataSource: { S3DataType: "S3Prefix", S3Uri: `s3://blimp-ai-eu/blimp/jobs/${JOB}/output/model.tar.gz`, S3DataDistributionType: "FullyReplicated" } },
        InputMode: "File",
      },
    ],
    OutputDataConfig: { S3OutputPath: "s3://blimp-ai-eu/blimp/jobs/" },
    ResourceConfig: { InstanceType: INSTANCE, InstanceCount: 1, VolumeSizeInGB: 60 },
    StoppingCondition: { MaxRuntimeInSeconds: PREDICT_HOURS * 3600 },
    Environment: { HF_HUB_DISABLE_TELEMETRY: "1" },
    Tags: [{ Key: "blimp-model", Value: "1.0" }, { Key: "blimp-answers", Value: `s3://blimp-ai-eu/blimp/checks/${job}/` }],
  });
  assert.equal(resultsUri(SETTINGS, job), `s3://blimp-ai-eu/blimp/jobs/${job}/output/output.tar.gz`, "where its answers are read from");

  const { s3, puts } = memoryS3();
  const { call, calls } = standInAws(() => ({}));
  const started = await startPredicting(call, s3, SETTINGS, { job, version: "1.0", base: BASE_MODEL, artifact, items: snapshotUri(SETTINGS, "5f0c1a2b3c4d"), hours: 1 });
  assert.deepEqual(puts, [`blimp/jobs/${job}/code.tar.gz`], "the trainer goes to S3 first, and no job.json: job registers no version from it");
  assert.deepEqual(calls, [{ service: "sagemaker", action: "CreateTrainingJob", body: started }]);
  assert.equal(started.InputDataConfig[0].DataSource.S3DataSource.S3Uri, "s3://blimp-ai-eu/blimp/snapshots/5f0c1a2b3c4d/");
  assert.equal(started.StoppingCondition.MaxRuntimeInSeconds, 3600);
});

test("job follows a training job: every step it takes and every line it prints, once each, until it ends", async () => {
  const at = (h: number, m: number) => Date.UTC(2026, 11, 4, h, m) / 1000;
  const steps = [
    { Status: "Starting", StartTime: at(13, 5), StatusMessage: "Launching requested ML instances" },
    { Status: "Downloading", StartTime: at(13, 7), StatusMessage: "Downloading input data" },
    { Status: "Training", StartTime: at(13, 9), StatusMessage: "Training image download completed. Training in progress." },
    { Status: "Uploading", StartTime: at(13, 49), StatusMessage: "Uploading generated training model" },
    { Status: "Completed", StartTime: at(13, 50), StatusMessage: "Training job completed" },
  ];
  const states: TrainingJobState[] = [
    { TrainingJobName: JOB, TrainingJobStatus: "InProgress", SecondaryStatus: "Starting", SecondaryStatusTransitions: steps.slice(0, 1) },
    { TrainingJobName: JOB, TrainingJobStatus: "InProgress", SecondaryStatus: "Training", SecondaryStatusTransitions: steps.slice(0, 3) },
    {
      TrainingJobName: JOB, TrainingJobStatus: "Completed", SecondaryStatus: "Completed", SecondaryStatusTransitions: steps,
      TrainingStartTime: at(13, 9), TrainingEndTime: at(13, 49), BillableTimeInSeconds: 2450, ModelArtifacts: { S3ModelArtifacts: modelUri(SETTINGS, JOB) },
    },
  ];
  const stream = `${JOB}/algo-1-1764853500`;
  const streams: unknown[] = [
    new AwsError("ResourceNotFoundException", "logs DescribeLogStreams: ResourceNotFoundException: The specified log group does not exist.", 400),
    { logStreams: [{ logStreamName: stream }] }, { logStreams: [{ logStreamName: stream }] }, { logStreams: [{ logStreamName: stream }] },
  ];
  const pages: { token?: string; answer: unknown }[] = [
    { answer: { events: [{ message: "epoch 1 loss 0.91\n" }], nextForwardToken: "f/1" } },
    { token: "f/1", answer: { events: [], nextForwardToken: "f/1" } },
    { token: "f/1", answer: { events: [{ message: "epoch 2 loss 0.42" }], nextForwardToken: "f/2" } },
    { token: "f/2", answer: { events: [], nextForwardToken: "f/2" } },
    { token: "f/2", answer: { events: [{ message: "Reporting training SUCCESS" }], nextForwardToken: "f/3" } },
    { token: "f/3", answer: { events: [], nextForwardToken: "f/3" } },
  ];
  const { call } = standInAws((action, body) => {
    if (action === "DescribeTrainingJob") {
      assert.deepEqual(body, { TrainingJobName: JOB });
      return states.shift();
    }
    if (action === "DescribeLogStreams") {
      assert.deepEqual(body, { logGroupName: TRAINING_LOG_GROUP, logStreamNamePrefix: `${JOB}/` });
      return streams.shift();
    }
    const page = pages.shift()!;
    assert.deepEqual(body, { logGroupName: TRAINING_LOG_GROUP, logStreamName: stream, startFromHead: true, ...(page.token ? { nextToken: page.token } : {}) });
    return page.answer;
  });
  const printed: string[] = [];
  const slept: number[] = [];
  const ended = await followTraining({ call, job: JOB, print: (line) => printed.push(line), sleep: async (ms) => { slept.push(ms); } });
  assert.equal(ended.TrainingJobStatus, "Completed");
  assert.deepEqual(printed, [
    "13:05:00 Starting: Launching requested ML instances",
    "13:07:00 Downloading: Downloading input data",
    "13:09:00 Training: Training image download completed. Training in progress.",
    "epoch 1 loss 0.91",
    "13:49:00 Uploading: Uploading generated training model",
    "13:50:00 Completed: Training job completed",
    "epoch 2 loss 0.42",
    "Reporting training SUCCESS",
  ]);
  assert.deepEqual(slept, [30_000, 30_000, 5_000], "a look every 30 seconds, and a last one for the log");
  assert.equal(states.length + streams.length + pages.length, 0, "every answer was asked for");
  assert.equal(outcomeLine(ended), `${JOB} is done: it trained for 40 minutes, 41 minutes billed.`);
});

test("how a job ended, or how it stands, in a line", () => {
  const job = { TrainingJobName: JOB };
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "Failed", FailureReason: "AlgorithmError: CUDA out of memory", BillableTimeInSeconds: 170 }), `${JOB} failed, 3 minutes billed: AlgorithmError: CUDA out of memory`);
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "Failed" }), `${JOB} failed: SageMaker gave no reason`);
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "Stopped", SecondaryStatus: "MaxRuntimeExceeded" }), `${JOB} was stopped: it ran out of time (--hours).`);
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "Stopped", SecondaryStatus: "Stopped" }), `${JOB} was stopped.`);
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "InProgress", SecondaryStatus: "Training" }), `${JOB} is running: Training.`);
  assert.equal(outcomeLine({ ...job, TrainingJobStatus: "Stopping", SecondaryStatus: "Stopping" }), `${JOB} is stopping: Stopping.`);
});
