// npm test (platform): the A/B tests report (AB-05) and the store list for the daily pass, on the
// contract's sample (fixtures/ab-tests/observations.jsonl) in a throwaway database.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import type { AbExperiment, AbObservation, AbReading } from "../../web/src/contracts/ab-tests.ts";
import { parseCsv } from "../../src/csv.ts";
import { importLines } from "./ab-import.ts";
import { libraryCsv, libraryStores } from "./ab-library.ts";
import { abNumbers, reportLines, testingNow } from "./ab-report.ts";
import { startLocalDb, type LocalDb } from "./local-db.ts";

const run = promisify(execFile);
const here = resolve(import.meta.dirname, "..");
const sample = readFileSync(resolve(here, "../fixtures/ab-tests/observations.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as AbObservation);
const sisterly = sample.find((o) => o.host === "sisterlylab.com")!;
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T08:00:00.000Z`;
const again = (host: string, d: number, edit?: (r: AbReading) => Partial<AbReading>): AbObservation =>
  ({ ...sisterly, host, observedAt: day(d), reading: edit ? { ...sisterly.reading!, ...edit(sisterly.reading!), configHash: `changed-${d}` } : sisterly.reading });
const nothingLive = () => ({ experiments: [] as AbExperiment[] });
const lines = (...obs: AbObservation[]) => obs.map((o) => ({ run: "test", obs: o }));
const nobody = () => false;

let local: LocalDb;
let sql: postgres.Sql;

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  // Two library stores (a capture users can see), one of them in the sample, and a store whose only capture waits for review.
  for (const [host, platform, status] of [["sisterlylab.com", "shopify", "approved"], ["www.library-only.test", "woocommerce", "approved"], ["waiting.test", "shopify", "pending"]]) {
    const [site] = await sql`INSERT INTO sites (host, origin, platform) VALUES (${host}, ${`https://${host}`}, ${platform}) RETURNING id`;
    const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${`https://${host}/`}, 'home', 'home') RETURNING id`;
    await sql`INSERT INTO captures (page_id, captured_at, review_status) VALUES (${page.id}, now(), ${status})`;
  }
  await importLines(sql, lines(...sample), nobody);
});
after(async () => { await sql?.end(); await local?.stop(); });

test("the sample's numbers: two stores with a readable tool, one of them testing; one with no tool; one turned away", async () => {
  const n = await abNumbers(sql);
  assert.deepEqual(n.passes, { stores: 4, first: "2026-12-04", last: "2026-12-04" });
  assert.deepEqual(n.library, { stores: 2, passed: 1 });
  assert.deepEqual(n.latest, { read: 2, testing: 1, nothingLive: 1, notRead: 0, noTool: 1, refused: 0, failed: 1, turnedAway: 1 });
  assert.deepEqual(n.reasons, { notRead: {}, refused: {}, failed: { "page answered 423": 1 } });
  assert.deepEqual(n.tools, { intelligems: { seen: 2, read: 2 } });
  assert.deepEqual(n.experiments, {
    live: 1, liveStores: 1, byType: { content: 1 }, heldBack: 0, preview: 0, namedOnly: 9, namedOnlyStores: 2, ended: 0, endedMedianDays: null, endedLongestDays: null,
  });
});

test("the report in words, with Sisterly's test spelled out", async () => {
  const text = reportLines(await abNumbers(sql), await testingNow(sql)).join("\n");
  assert.match(text, /Passes {3}4 store\(s\), on 2026-12-04/);
  assert.match(text, /Library {2}2 store\(s\) with a capture users can see, 1 of them passed/);
  assert.match(text, /2 {2}tool read +1 testing now, 1 with nothing live/);
  assert.match(text, /1 {2}failed +1 turned away/);
  assert.match(text, /2 {2}Intelligems +configuration read on 2/);
  assert.match(text, /sisterlylab\.com {2}Intelligems, seen since 2026-12-04/);
  assert.match(text, /content test on \/ for visitors in IE, GB/);
  assert.match(text, /Control: Supplement \(control\) 50% \| Multivitamin 50%/);
  assert.match(text, /Multivitamin: "Doctor Formulated Supplement for Women" -> "Doctor Formulated Multivitamin for Women"/);
  assert.ok(!/bd7e5303|797bc4d4|storefrontToken/.test(text), "no tool ids, no token");
});

test("ended tests and their run time; a price test counted as held back", async () => {
  await importLines(sql, lines(
    again("ended.test", 5), again("ended.test", 9), again("ended.test", 10, nothingLive), again("ended.test", 11, nothingLive), again("ended.test", 12, nothingLive),
    again("prices.test", 12, (r) => ({ experiments: r.experiments.map((e) => ({ ...e, type: "price" as const })) })),
  ), nobody);
  const n = await abNumbers(sql);
  assert.deepEqual([n.experiments.ended, n.experiments.endedMedianDays, n.experiments.endedLongestDays], [1, 4, 4]);
  assert.deepEqual([n.experiments.live, n.experiments.heldBack, n.experiments.byType], [2, 1, { content: 1, price: 1 }]);
  assert.deepEqual(n.passes, { stores: 6, first: "2026-12-04", last: "2026-12-12" });
  const text = reportLines(n, await testingNow(sql)).join("\n");
  assert.match(text, /1 {2}ended +ran 4\.0 day\(s\) at the median, 4\.0 day\(s\) at the longest/);
  assert.match(text, /price test on \/ for visitors in IE, GB \[price test: never shown\]/);
});

test("the command prints the report, and --json the numbers", async () => {
  const env = { ...process.env, DATABASE_URL: local.url };
  const { stdout } = await run("npx", ["tsx", "src/ab-report.ts", "--stores"], { cwd: here, env, shell: true });
  assert.match(stdout, /Testing now\n {2}prices\.test/);
  const json = JSON.parse((await run("npx", ["tsx", "src/ab-report.ts", "--json"], { cwd: here, env, shell: true })).stdout);
  assert.equal(json.latest.testing, 2);
});

test("the daily pass's store list: library stores only, without www, less the excluded; read back by the pass's own CSV reader", async () => {
  const all = await libraryStores(sql, nobody);
  assert.deepEqual(all, [{ host: "sisterlylab.com", platform: "shopify" }, { host: "library-only.test", platform: "woocommerce" }]);
  const some = await libraryStores(sql, (h) => h === "sisterlylab.com");
  assert.deepEqual(some.map((s) => s.host), ["library-only.test"]);
  assert.deepEqual(parseCsv(libraryCsv(all)), [{ host: "sisterlylab.com", platform: "shopify" }, { host: "library-only.test", platform: "woocommerce" }]);
  assert.deepEqual(parseCsv(libraryCsv([{ host: "a.test", platform: null }])), [{ host: "a.test", platform: "" }]);
});
