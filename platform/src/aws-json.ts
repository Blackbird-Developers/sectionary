// The AWS calls Blimp's model makes besides S3's (docs/AI.md): SageMaker, to start, follow and stop a training job,
// and CloudWatch Logs, to show what the job prints. Both take JSON over HTTPS, and every call is signed with AWS
// Signature Version 4, the way the AWS SDK signs its own. The credentials are the S3 client's: in AWS, the blimp-ai
// task's role. So no other library is needed.

import { createHash, createHmac } from "node:crypto";

/** AWS credentials, as the SDK's providers give them. */
export type Credentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

/** The services, where they answer, and the prefix of their calls' names. */
const SERVICES = {
  sagemaker: { host: (region: string) => `api.sagemaker.${region}.amazonaws.com`, target: "SageMaker" },
  logs: { host: (region: string) => `logs.${region}.amazonaws.com`, target: "Logs_20140328" },
} as const;
export type Service = keyof typeof SERVICES;

/** A call to one of them: awsJson() in AWS, a stand-in in the tests. */
export type AwsJson = (service: Service, action: string, body: object) => Promise<unknown>;

/** What AWS answered when it refused a call: its code (ValidationException, ResourceInUse …) and its message. */
export class AwsError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
    this.name = "AwsError";
  }
}

const sha256 = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data, "utf8").digest();
/** RFC 3986, as Signature Version 4 encodes: everything but A-Z a-z 0-9 - _ . ~ */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A request to sign. */
export type Unsigned = { method: string; url: string; headers: Record<string, string>; body: string };

/**
 * The headers that sign a request with AWS Signature Version 4: the request's own (names in lower case), host,
 * x-amz-date, x-amz-security-token for temporary credentials, and authorization. All of them are signed.
 */
export function sign(r: Unsigned, credentials: Credentials, o: { region: string; service: string; now?: Date }): Record<string, string> {
  const url = new URL(r.url);
  const date = (o.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const day = date.slice(0, 8);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(r.headers)) headers[name.toLowerCase()] = value;
  headers.host = url.host;
  headers["x-amz-date"] = date;
  if (credentials.sessionToken) headers["x-amz-security-token"] = credentials.sessionToken;
  const names = Object.keys(headers).sort();
  const signed = names.join(";");
  // The path's segments are encoded once more (every service but S3 wants it so); the query is sorted by name, then value.
  const path = url.pathname.split("/").map(encode).join("/");
  const query = [...url.searchParams].map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [
    r.method.toUpperCase(), path, query,
    names.map((n) => `${n}:${headers[n].trim().replace(/\s+/g, " ")}\n`).join(""),
    signed, sha256(r.body),
  ].join("\n");
  const scope = `${day}/${o.region}/${o.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), o.region), o.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign, "utf8").digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}

/** AWS's error, from the x-amzn-errortype header or the body's __type ("com.amazon.coral.validate#ValidationException"). */
function refusal(headers: Headers, text: string): { code: string; message: string } {
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch {}
  const type = headers.get("x-amzn-errortype") ?? (typeof body.__type === "string" ? body.__type : "");
  const code = type.split(":")[0].split("#").pop() || "UnknownError";
  const said = body.message ?? body.Message ?? body.errorMessage;
  return { code, message: typeof said === "string" ? said : text.slice(0, 300) || "no message" };
}

/** Worth asking again: AWS was busy or did not answer. */
const TRANSIENT = new Set(["ThrottlingException", "ThrottledException", "TooManyRequestsException", "RequestLimitExceeded", "ServiceUnavailable", "InternalFailure"]);

/**
 * Calls to SageMaker and CloudWatch Logs in a region, signed with the credentials the provider gives (it renews
 * them). A call AWS was too busy for, or that did not reach it, is tried again, three times in all; a refusal
 * becomes an AwsError.
 */
export function awsJson(o: {
  region: string;
  credentials: () => Promise<Credentials>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  tries?: number;
}): AwsJson {
  const send = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tries = o.tries ?? 3;
  return async (service, action, body) => {
    const url = `https://${SERVICES[service].host(o.region)}/`;
    const text = JSON.stringify(body);
    for (let attempt = 1; ; attempt++) {
      const { host: _, ...headers } = sign(
        { method: "POST", url, headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `${SERVICES[service].target}.${action}` }, body: text },
        await o.credentials(), { region: o.region, service, now: o.now?.() },
      );
      let res: Response;
      try {
        res = await send(url, { method: "POST", headers, body: text, signal: AbortSignal.timeout(60_000) });
      } catch (err) {
        if (attempt < tries) { await sleep(1000 * 2 ** (attempt - 1)); continue; }
        throw new Error(`${service} ${action} did not reach AWS: ${err instanceof Error ? err.message : err}`);
      }
      const reply = await res.text();
      if (res.ok) return reply ? JSON.parse(reply) : {};
      const { code, message } = refusal(res.headers, reply);
      if ((res.status === 429 || res.status >= 500 || TRANSIENT.has(code)) && attempt < tries) { await sleep(1000 * 2 ** (attempt - 1)); continue; }
      throw new AwsError(code, `${service} ${action}: ${code}: ${message}`, res.status);
    }
  };
}
