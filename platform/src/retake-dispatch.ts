// Instant retakes (migration 0035, docs/CRAWLER-AWS.md "Instant retakes"): the dispatcher. It runs all the time in AWS,
// as the small sectionary-retake-dispatch service, and every few seconds:
//   - closes a retake run that stopped answering (no heartbeat for three minutes): its unfinished jobs fail;
//   - when a job is queued and no run is going, opens one and starts the sectionary-crawler task (its newest
//     revision, which the Crawler workflow registers) with `retake-run --run <id>`, in the crawler's network;
//   - when a run's task stops before it has started working, closes the run, saying why;
//   - once it is past 02:00 UTC (LATER_HOUR_UTC), starts the retakes left for later before then (migration 0047): they
//     join the queue like any other, so the night's retakes go in one run.
// The app never starts anything in AWS itself: it has no AWS role. The database is the only thing the two share.
//
//   npm run retake-dispatch              every 5 seconds, until it is stopped
//   npm run retake-dispatch -- --once    one look, then end (for a test)
//
// Environment: DATABASE_URL; CRAWLER_SUBNETS (comma-separated) and CRAWLER_SECURITY_GROUP, the crawler's network;
// RETAKE_CLUSTER (sectionary) and RETAKE_TASK_FAMILY (sectionary-crawler). ops/aws/crawler-setup.sh sets them.

import { DescribeTasksCommand, ECSClient, RunTaskCommand } from "@aws-sdk/client-ecs";
import { resolve } from "node:path";
import postgres from "postgres";
import { captureSeconds, ESTIMATE, LATER_HOUR_UTC } from "../../web/src/lib/retake-progress.ts";
import { closeStaleRuns, finishRun, lastNightly, liveRun, noteQueued, openRun, queuedCount, setJobs, setRunTask, startLater } from "../../web/src/server/retake-jobs.ts";

type Sql = postgres.Sql;

export type DispatchConfig = { cluster: string; family: string; subnets: string[]; securityGroup: string; region: string };

/** The dispatcher's settings from the environment, or what is missing. */
export function configFrom(env: NodeJS.ProcessEnv): DispatchConfig | string {
  const subnets = (env.CRAWLER_SUBNETS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const securityGroup = env.CRAWLER_SECURITY_GROUP?.trim() ?? "";
  if (!subnets.length || !securityGroup) return "CRAWLER_SUBNETS and CRAWLER_SECURITY_GROUP are required: the crawler's network (ops/aws/crawler-setup.sh prints them).";
  return { cluster: env.RETAKE_CLUSTER?.trim() || "sectionary", family: env.RETAKE_TASK_FAMILY?.trim() || "sectionary-crawler", subnets, securityGroup, region: env.AWS_REGION?.trim() || "eu-west-1" };
}

/** How long a started task may take to start working (its first heartbeat turns the run to 'running'). */
export const START_LIMIT_MS = 6 * 60_000;

export type Starter = (runId: string) => Promise<string>;
export type TaskState = (taskArn: string) => Promise<{ stopped: boolean; reason: string | null }>;

/** Starts the crawler task for a run, and returns its ARN. */
export function ecsStarter(c: DispatchConfig, ecs = new ECSClient({ region: c.region })): { start: Starter; state: TaskState } {
  return {
    start: async (runId) => {
      const out = await ecs.send(new RunTaskCommand({
        cluster: c.cluster, taskDefinition: c.family, launchType: "FARGATE", count: 1, startedBy: "retake-dispatch",
        networkConfiguration: { awsvpcConfiguration: { subnets: c.subnets, securityGroups: [c.securityGroup], assignPublicIp: "ENABLED" } },
        overrides: { containerOverrides: [{ name: "crawler", command: ["retake-run", "--run", runId] }] },
      }));
      const arn = out.tasks?.[0]?.taskArn;
      if (!arn) throw new Error(`ECS did not start the task: ${JSON.stringify(out.failures ?? []).slice(0, 300)}`);
      return arn;
    },
    state: async (taskArn) => {
      const out = await ecs.send(new DescribeTasksCommand({ cluster: c.cluster, tasks: [taskArn] }));
      const t = out.tasks?.[0];
      return { stopped: !t || t.lastStatus === "STOPPED", reason: t?.stoppedReason ?? t?.containers?.[0]?.reason ?? null };
    },
  };
}

/** What one look did, for the log and the tests. */
export type Look = "idle" | "running" | "started" | "busy" | "start-failed" | "closed-stale" | "closed-stopped";

/** One look: close what stopped, and start a run when retakes are queued and none is going. */
export async function look(sql: Sql, start: Starter, state: TaskState, now = Date.now()): Promise<Look> {
  if (await closeStaleRuns(sql)) return "closed-stale";
  // The nightly start: queues their jobs (the trigger on block_reviews), so this look or the next starts a run for them.
  await startLater(sql, lastNightly(new Date(now), LATER_HOUR_UTC));
  const live = await liveRun(sql);
  if (live) {
    // A task that stops before its first heartbeat (no image, no room, a crash at start) never closes its run itself.
    if (live.status === "starting" && live.taskArn && now - Date.parse(live.startedAt) > 30_000) {
      const s = await state(live.taskArn).catch(() => null);
      if (s?.stopped || now - Date.parse(live.startedAt) > START_LIMIT_MS) {
        await finishRun(sql, live.id, "failed", `The crawler stopped before it started${s?.reason ? `: ${s.reason}` : "."} Press Try again.`);
        return "closed-stopped";
      }
    }
    return "running";
  }
  if (!(await queuedCount(sql))) return "idle";
  const runId = await openRun(sql, "dispatcher");
  if (!runId) return "busy";
  try {
    const arn = await start(runId);
    await setRunTask(sql, runId, arn);
    const queued = await sql`SELECT id FROM retake_jobs WHERE state = 'queued'`;
    await setJobs(sql, queued.map((r) => r.id as string), { etaSeconds: ESTIMATE.startSeconds + captureSeconds([1]), note: null });
    return "started";
  } catch (e) {
    const message = (e as Error).message.slice(0, 200);
    await finishRun(sql, runId, "failed", `Could not start the crawler: ${message}`);
    await noteQueued(sql, `Could not start the crawler: ${message}. Trying again.`);
    return "start-failed";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const config = configFrom(process.env);
  if (typeof config === "string") throw new Error(config);
  const once = process.argv.includes("--once");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const { start, state } = ecsStarter(config);
  let stopped = false;
  process.on("SIGTERM", () => { stopped = true; });
  process.on("SIGINT", () => { stopped = true; });
  console.log(`Retake dispatcher: watching for queued retakes; runs ${config.family} in ${config.cluster}.`);
  let last: Look | null = null;
  let wait = 5000;
  try {
    while (!stopped) {
      let did: Look;
      try {
        did = await look(sql, start, state);
        wait = did === "start-failed" ? 60_000 : 5000;
      } catch (e) {
        console.error(`dispatcher: ${(e as Error).message}`);
        did = "idle";
        wait = 30_000;
      }
      if (did !== last || (did !== "idle" && did !== "running")) console.log(`${new Date().toISOString()} ${did}`);
      last = did;
      if (once) break;
      for (let t = 0; t < wait && !stopped; t += 1000) await sleep(1000);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
