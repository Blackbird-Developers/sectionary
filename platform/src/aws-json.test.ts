// npm test: the calls Blimp's model makes to SageMaker and CloudWatch Logs (aws-json.ts). They are signed as AWS
// signs them: the signatures below are AWS's own example and what the AWS SDK's signer gives for the same requests.
// Nothing here talks to AWS: fetch is a stand-in that keeps what it is sent and answers as it is told.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AwsError, awsJson, sign, type Credentials } from "./aws-json.js";

const EXAMPLE_SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";

test("requests are signed with AWS Signature Version 4, as AWS signs them", () => {
  // AWS's worked example: IAM ListUsers, 30 August 2015.
  const iam = sign(
    { method: "GET", url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08", headers: { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" }, body: "" },
    { accessKeyId: "AKIDEXAMPLE", secretAccessKey: EXAMPLE_SECRET }, { region: "us-east-1", service: "iam", now: new Date("2015-08-30T12:36:00Z") },
  );
  assert.equal(iam.authorization, "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  assert.equal(iam["x-amz-date"], "20150830T123600Z");
  assert.equal(iam.host, "iam.amazonaws.com");

  // A SageMaker call with a task role's temporary credentials: the token is sent and signed.
  const sagemaker = sign(
    {
      method: "POST", url: "https://api.sagemaker.eu-west-1.amazonaws.com/",
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": "SageMaker.DescribeTrainingJob" }, body: '{"TrainingJobName":"blimp-1-0-20261204-130512"}',
    },
    { accessKeyId: "ASIAEXAMPLE", secretAccessKey: EXAMPLE_SECRET, sessionToken: "IQoJb3JpZ2luX2VjEXAMPLETOKEN//+==" },
    { region: "eu-west-1", service: "sagemaker", now: new Date("2026-12-04T13:05:12.345Z") },
  );
  assert.equal(sagemaker.authorization, "AWS4-HMAC-SHA256 Credential=ASIAEXAMPLE/20261204/eu-west-1/sagemaker/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=ff47e82d4cede6467a2c2850c616e608fe0aa9843fcf6bbe9e726ffcd7c4064c");
  assert.equal(sagemaker["x-amz-security-token"], "IQoJb3JpZ2luX2VjEXAMPLETOKEN//+==");
});

type Sent = { url: string; method: string; headers: Record<string, string>; body: string };

/** fetch as a stand-in: it keeps each request and gives the next answer, a Response or an error to throw. */
function standIn(...answers: (Response | Error)[]) {
  const sent: Sent[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) }, body: String(init?.body ?? "") });
    const answer = answers.shift();
    if (!answer) throw new Error("no answer left");
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/x-amz-json-1.1", ...headers } });

const CREDENTIALS: Credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: EXAMPLE_SECRET, sessionToken: "token" };

test("a call goes to the service's address with its name, signed, and gives back what AWS answered", async () => {
  const { fetch, sent } = standIn(json({ TrainingJobStatus: "InProgress" }), new Response("", { status: 200 }));
  let asked = 0;
  const call = awsJson({ region: "eu-west-1", credentials: async () => { asked++; return CREDENTIALS; }, fetch, now: () => new Date("2026-12-04T13:05:12Z") });

  assert.deepEqual(await call("sagemaker", "DescribeTrainingJob", { TrainingJobName: "blimp-1-0-20261204-130512" }), { TrainingJobStatus: "InProgress" });
  assert.equal(sent[0].url, "https://api.sagemaker.eu-west-1.amazonaws.com/");
  assert.equal(sent[0].method, "POST");
  assert.equal(sent[0].body, '{"TrainingJobName":"blimp-1-0-20261204-130512"}');
  assert.deepEqual(
    { target: sent[0].headers["x-amz-target"], type: sent[0].headers["content-type"], date: sent[0].headers["x-amz-date"], token: sent[0].headers["x-amz-security-token"] },
    { target: "SageMaker.DescribeTrainingJob", type: "application/x-amz-json-1.1", date: "20261204T130512Z", token: "token" },
  );
  assert.match(sent[0].headers.authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261204\/eu-west-1\/sagemaker\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-amz-target, Signature=[0-9a-f]{64}$/);
  assert.ok(!("host" in sent[0].headers), "fetch sets the host itself, from the address that was signed");

  assert.deepEqual(await call("logs", "GetLogEvents", { logGroupName: "/aws/sagemaker/TrainingJobs" }), {}, "an empty answer is an empty object");
  assert.equal(sent[1].url, "https://logs.eu-west-1.amazonaws.com/");
  assert.equal(sent[1].headers["x-amz-target"], "Logs_20140328.GetLogEvents");
  assert.match(sent[1].headers.authorization, /\/eu-west-1\/logs\/aws4_request, /);
  assert.equal(asked, 2, "the credentials are asked for each call, so renewed ones are used");
});

test("a refusal says AWS's code and message; a busy or unreachable AWS is asked again, three times in all", async () => {
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); };
  const make = (...answers: (Response | Error)[]) => {
    const stand = standIn(...answers);
    return { ...stand, call: awsJson({ region: "eu-west-1", credentials: async () => CREDENTIALS, fetch: stand.fetch, sleep }) };
  };

  const invalid = make(json({ __type: "com.amazon.coral.validate#ValidationException", message: "Requested resource not found" }, 400));
  await assert.rejects(invalid.call("sagemaker", "DescribeTrainingJob", { TrainingJobName: "blimp-x-20261204-130512" }), (err: unknown) => {
    assert.ok(err instanceof AwsError);
    assert.deepEqual([err.code, err.status, err.message], ["ValidationException", 400, "sagemaker DescribeTrainingJob: ValidationException: Requested resource not found"]);
    return true;
  });
  assert.equal(invalid.sent.length, 1, "a refusal is not asked again");

  const header = make(json({ Message: "no such group" }, 400, { "x-amzn-errortype": "ResourceNotFoundException:http://internal.amazon.com/coral/com.amazonaws.logs/" }));
  await assert.rejects(header.call("logs", "DescribeLogStreams", {}), { name: "AwsError", code: "ResourceNotFoundException", message: "logs DescribeLogStreams: ResourceNotFoundException: no such group" });

  slept.length = 0;
  const busy = make(json({ __type: "ThrottlingException", message: "Rate exceeded" }, 400), json({ TrainingJobStatus: "Completed" }));
  assert.deepEqual(await busy.call("sagemaker", "DescribeTrainingJob", {}), { TrainingJobStatus: "Completed" });
  assert.deepEqual(slept, [1000]);

  slept.length = 0;
  const down = make(json({ message: "boom" }, 500), new Response("", { status: 503 }), json({ __type: "InternalFailure", message: "still down" }, 500));
  await assert.rejects(down.call("sagemaker", "CreateTrainingJob", {}), { code: "InternalFailure", status: 500 });
  assert.equal(down.sent.length, 3);
  assert.deepEqual(slept, [1000, 2000]);

  slept.length = 0;
  const away = make(new TypeError("fetch failed"), json({ ok: true }));
  assert.deepEqual(await away.call("sagemaker", "DescribeTrainingJob", {}), { ok: true });
  const gone = make(new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed"));
  await assert.rejects(gone.call("sagemaker", "DescribeTrainingJob", {}), /^Error: sagemaker DescribeTrainingJob did not reach AWS: fetch failed$/);
});
