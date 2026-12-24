// npm test: the schedule of Competitor Watch (watch-schedule.ts). Its replay on a test clock (npm run
// watch-schedule-replay) passes every one of its checks; then the switches, the times and the alert log on their own;
// the command that starts one run; and the schedules AWS would have (ops/aws/watch-schedules.json), all disabled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { weekOf } from "../../web/src/lib/watch.ts";
import { startLocalDb } from "./local-db.ts";
import { replay } from "./watch-schedule-replay.ts";
import { fileAlertLog, OWNERS, publishAt, refusal, reportMissedAt, reportUnpublishedAt, reportUnreviewedAt, SCHEDULE, switchesFrom, weeklyAfter, weeklyAt, type Alert } from "./watch-schedule.ts";

test("the replay on a test clock: a retry at 30 minutes, one alert for each thing that goes wrong, a lease that ends, the stop switch, publishing at the cutoff, a requested store published by itself, nothing done twice", async () => {
  const r = await replay();
  assert.deepEqual(r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.saw}`), []);
  assert.equal(r.checks.length, 42);
  assert.ok(Math.abs(Date.now() - new Date().getTime()) < 1000, "the test clock is put back");
});

test("the schedule is off unless WATCH_SCHEDULE is exactly on; WATCH_STOP stops it; WATCH_CAP is a whole number", () => {
  assert.deepEqual(switchesFrom({}), { on: false, stopped: false, publish: false, cap: SCHEDULE.cap, weekly: 6 * 3_600_000, requests: null });
  assert.equal(switchesFrom({ WATCH_PUBLISH: "on" }).publish, true);
  assert.equal(switchesFrom({ WATCH_PUBLISH: "yes" }).publish, false);
  assert.equal(switchesFrom({ WATCH_SCHEDULE: "true" }).on, false);
  assert.equal(switchesFrom({ WATCH_SCHEDULE: "on" }).on, true);
  assert.equal(switchesFrom({ WATCH_SCHEDULE: "on", WATCH_STOP: "on" }).stopped, true);
  assert.equal(switchesFrom({ WATCH_STOP: "yes" }).stopped, false);
  assert.equal(switchesFrom({ WATCH_CAP: "0" }).cap, 0);
  assert.equal(switchesFrom({ WATCH_CAP: " 25 " }).cap, 25);
  for (const bad of ["-1", "2.5", "ten"]) assert.equal(switchesFrom({ WATCH_CAP: bad }).cap, null, bad);
});

test("the weekly run is due on Monday at 06:00 UTC, and a week still without checks is reported at 08:00", () => {
  assert.equal(weeklyAt("2027-01-04").toISOString(), "2027-01-04T06:00:00.000Z");
  assert.equal(reportMissedAt("2027-01-04").toISOString(), "2027-01-04T08:00:00.000Z");
});

test("WATCH_WEEKLY_AT moves the weekly run, and the report of one that did not happen with it; anything but a day and a time is refused", () => {
  const at = weeklyAfter("tue 09:00")!;
  assert.equal(weeklyAt("2026-12-07", at).toISOString(), "2026-12-08T09:00:00.000Z");
  assert.equal(reportMissedAt("2026-12-07", at).toISOString(), "2026-12-08T11:00:00.000Z");
  assert.equal(weeklyAfter(" Mon 06:00 "), weeklyAfter(undefined));
  assert.equal(weeklyAfter(""), weeklyAfter(undefined));
  for (const bad of ["tuesday 09:00", "tue 9:00", "tue 24:00", "09:00", "xyz 09:00", "sun 22:00"]) assert.equal(weeklyAfter(bad), null, bad);
  assert.equal(switchesFrom({ WATCH_WEEKLY_AT: "soon" }).weekly, null);
});

test("the wakeups leave requests alone unless WATCH_REQUESTS is on, and admit none unless WATCH_CAPACITY says how many", () => {
  assert.equal(switchesFrom({ WATCH_CAPACITY: "5" }).requests, null);
  assert.equal(switchesFrom({ WATCH_REQUESTS: "on" }).requests, 0);
  assert.equal(switchesFrom({ WATCH_REQUESTS: "on", WATCH_CAPACITY: "5" }).requests, 5);
  assert.equal(switchesFrom({ WATCH_REQUESTS: "on", WATCH_CAPACITY: "five" }).requests, 0);
});

test("a week is published at its cutoff, the Monday after it at 00:00 UTC, and one whose issues are not all out is reported at 02:00", () => {
  assert.equal(publishAt("2027-01-04").toISOString(), "2027-01-11T00:00:00.000Z");
  assert.equal(reportUnpublishedAt("2027-01-04").toISOString(), "2027-01-11T02:00:00.000Z");
});

test("a check nobody has decided on is reported after two days, but not between midnight and 06:00 UTC", () => {
  assert.equal(reportUnreviewedAt(new Date("2027-01-04T06:00:00Z")).toISOString(), "2027-01-06T06:00:00.000Z");
  assert.equal(reportUnreviewedAt(new Date("2027-01-04T21:40:00Z")).toISOString(), "2027-01-06T21:40:00.000Z");
  assert.equal(reportUnreviewedAt(new Date("2027-01-05T00:10:00Z")).toISOString(), "2027-01-07T06:00:00.000Z");
});

test("the alert log writes an alert once: the same key again is not written", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-alerts-"));
  try {
    const log = fileAlertLog(join(dir, "logs", "alerts.jsonl"));
    assert.deepEqual(await log.read(), [], "no file yet is an empty log");
    const a: Alert = { key: "missed-run:2027-01-04", kind: "missed-run", owner: OWNERS["missed-run"], week: "2027-01-04", runId: "wakeup-x", at: "2027-01-04T08:00:00.000Z", message: "No checks." };
    assert.equal(await log.raise(a), true);
    assert.equal(await log.raise({ ...a, runId: "wakeup-y" }), false);
    assert.equal(await log.raise({ ...a, key: "missed-run:2027-01-11", week: "2027-01-11" }), true);
    assert.deepEqual((await log.read()).map((x) => `${x.week} ${x.runId}`), ["2027-01-04 wakeup-x", "2027-01-11 wakeup-x"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const HERE = "postgres://postgres:password@127.0.0.1:5432/postgres", REAL = "postgres://app:secret@db.blimp.example:5432/postgres";
test("the command starts one of the three runs, on a database on this computer only, and on made-up pages", () => {
  const all = { fixtures: "../fixtures/watch", alerts: "alerts.jsonl" };
  assert.match(refusal(undefined, { DATABASE_URL: HERE }, all)!, /weekly, wakeup or publish/);
  assert.match(refusal("daily", { DATABASE_URL: HERE }, all)!, /weekly, wakeup or publish/);
  for (const kind of ["weekly", "wakeup", "publish"]) {
    for (const url of [REAL, undefined, "not an address"]) assert.match(refusal(kind, { DATABASE_URL: url, WATCH_SCHEDULE: "on" }, all)!, /only on a database on this computer/, `${kind} ${url}`);
    assert.equal(refusal(kind, { DATABASE_URL: HERE }, all), null, kind);
  }
  assert.match(refusal("weekly", { DATABASE_URL: HERE }, { alerts: "alerts.jsonl" })!, /--fixtures/);
  assert.match(refusal("wakeup", { DATABASE_URL: HERE }, { fixtures: "../fixtures/watch" })!, /--alerts/);
  assert.equal(refusal("publish", { DATABASE_URL: HERE }, {}), null, "publishing looks at nothing and raises nothing");
});

test("npm run watch-schedule runs one run and ends: off unless switched on, and run again it adds nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-schedule-run-")), local = await startLocalDb();
  const sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const [s] = await sql`INSERT INTO sites (host, origin) VALUES ('tea.example', 'https://tea.example') RETURNING id`;
    await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${s.id}, 'https://tea.example/', 'IE', true, 'active')`;
    await sql.end();
    const week = weekOf(new Date()), alerts = join(dir, "alerts.jsonl");
    await mkdir(join(dir, week));
    await writeFile(join(dir, week, "tea.example.json"), JSON.stringify({ sections: [{ type: "unknown", headline: "Good tea, every month", text: "Good tea, every month. Loose leaf.", button: null }] }));
    const { WATCH_STOP: _, WATCH_CAP: __, WATCH_WEEKLY_AT: ___, WATCH_REQUESTS: ____, ...env } = process.env;
    const once = async (watch?: string) => (await promisify(execFile)(process.execPath, ["--import", "tsx", "src/watch-schedule.ts", "weekly", "--fixtures", dir, "--alerts", alerts],
      { cwd: resolve(import.meta.dirname, ".."), env: { ...env, DATABASE_URL: local.url, WATCH_SCHEDULE: watch } })).stdout;
    assert.match(await once(), /The schedule is off/);
    assert.match(await once("on"), new RegExp(`weekly run, week of ${week}: 1 queued, 1 looked at, 0 to try again, 0 missed\\. Week: due 1, attempted 1, missed 0, pending 1`));
    assert.match(await once("on"), /0 queued, 0 looked at/);
  } finally {
    await local.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the three schedules AWS would have are all disabled, at the times written here, each with a command that refuses any database but a local one", async () => {
  const repo = resolve(import.meta.dirname, "../..");
  const json = async (file: string) => JSON.parse(await readFile(join(repo, file), "utf8"));
  const { schedules } = await json("ops/aws/watch-schedules.json") as { schedules: { Name: string; State: string; ScheduleExpression: string; ScheduleExpressionTimezone: string; Target: { Input: string; EcsParameters: { TaskDefinitionArn: string } } }[] };
  assert.deepEqual(schedules.map((s) => `${s.Name} ${s.State} ${s.ScheduleExpression} ${s.ScheduleExpressionTimezone}`), [
    `blimp-watch-weekly DISABLED cron(0 ${SCHEDULE.weeklyHourUtc} ? * MON *) UTC`,
    `blimp-watch-wakeup DISABLED rate(${SCHEDULE.wakeupMinutes} minutes) UTC`,
    "blimp-watch-publish DISABLED cron(0 0 ? * MON *) UTC",
  ]);
  const task = await json("ops/aws/crawler-task.json") as { family: string; containerDefinitions: { name: string }[] };
  const { scripts } = await json("platform/package.json") as { scripts: Record<string, string> };
  for (const s of schedules) {
    const { containerOverrides } = JSON.parse(s.Target.Input) as { containerOverrides: { name: string; command: string[] }[] };
    const [command, kind] = containerOverrides[0].command;
    assert.equal(s.Target.EcsParameters.TaskDefinitionArn.split("/").at(-1), task.family, s.Name);
    assert.deepEqual([containerOverrides.length, containerOverrides[0].name, s.Name], [1, task.containerDefinitions[0].name, `blimp-watch-${kind}`]);
    assert.equal(scripts[command], "tsx src/watch-schedule.ts", s.Name);
    assert.match(refusal(kind, { DATABASE_URL: REAL, WATCH_SCHEDULE: "on", WATCH_PUBLISH: "on" }, {})!, /only on a database on this computer/, s.Name);
  }
});
