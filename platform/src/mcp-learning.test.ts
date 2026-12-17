// What the MCP's staff tools give an agent to learn from (web/src/server/mcp/learning.ts): the learner's
// lessons, the pages and stores people decided, and people's design ratings. Run against the local
// database with every migration and the fixtures, as the app's role, which is what the MCP reads as.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { latestLessons } from "../../web/src/server/learner-run.ts";
import { emptyLessons } from "../../web/src/lib/learner.ts";
import { rateIn, suggestIn, undoIn } from "../../web/src/server/design-store.ts";
import { decisionExamples, designExamples, lessonsView } from "../../web/src/server/mcp/learning.ts";

const run = promisify(execFile);
let local: LocalDb;
let sql: postgres.Sql;
const here = resolve(import.meta.dirname, "..");
const script = (...args: string[]) => run("npx", ["tsx", ...args], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};
const tx = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => asApp(() => sql.begin(work) as Promise<T>);
const ORIGIN = "https://blimp.test";

const ana = { kind: "person" as const, id: randomUUID(), label: "ana@blimp.test" };
const bob = { kind: "person" as const, id: randomUUID(), label: "bob@blimp.test" };
let hosts: string[] = [];

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  await script("src/import.ts", resolve(here, "../fixtures/manifests"));
  await script("src/approve.ts", "--all", "--by", "test", "--apply");
  for (const p of [ana, bob]) {
    await sql`INSERT INTO auth.users (id) VALUES (${p.id})`;
    await sql`INSERT INTO users (id, email, is_staff) VALUES (${p.id}, ${p.label}, true)`;
  }
  hosts = (await sql`SELECT s.host FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL) ORDER BY s.host`).map((r) => r.host as string);
  assert.ok(hosts.length >= 3, `the fixtures have live stores (${hosts.length})`);
});
after(async () => { await sql?.end(); await local?.stop(); });

test("the lessons an agent reads are the newest finished run's, and say so when there are none", async () => {
  assert.equal(lessonsView(await asApp(() => latestLessons(sql))).learned, false, "no run yet");
  const lessons = {
    ...emptyLessons("2026-12-07T05:00:00.000Z"), learnedThrough: "2026-12-06T18:00:00.000Z", learnedFrom: 12, summary: "Popups and blank heroes.",
    teamRules: [{ id: "keep-busy-heroes", rule: "A busy hero is kept: busy is a design choice, not a fault.", examples: ["r1"], seen: 4, lastSeen: "2026-12-06" }],
    storeNotes: [{ host: hosts[0], note: "A newsletter popup covers the hero.", forRetake: "Hide .klaviyo-form.", examples: ["c:1"], updatedAt: "2026-12-06" }],
  };
  await sql`INSERT INTO learner_runs (trigger, status, finished_at, lessons) VALUES ('manual', 'done', now(), ${sql.json(lessons as never)})`;
  const v = lessonsView(await asApp(() => latestLessons(sql)), { host: `https://www.${hosts[0]}/` });
  assert.equal(v.learned, true);
  assert.deepEqual(v.team_rules.map((r) => r.rule), ["A busy hero is kept: busy is a design choice, not a fault."], "team rules hold for every store");
  assert.deepEqual(v.store_notes.map((n) => n.host), [hosts[0]], "the store's own note, however the host is typed");
  assert.deepEqual(lessonsView(lessons, { host: hosts[1] }).store_notes, [], "another store's note is not given");
});

test("pages decided in Incoming and store verdicts come as examples; only people's decisions that stand", async () => {
  const [page] = await sql`SELECT p.id, p.url, s.id AS site_id FROM pages p JOIN sites s ON s.id = p.site_id WHERE s.host = ${hosts[1]} LIMIT 1`;
  const capture = async (status: string, by: string, note: string | null) => (await sql`
    INSERT INTO captures (page_id, captured_at, review_status, reviewed_by, reviewed_at, review_note, desktop)
    VALUES (${page.id}, now(), ${status}, ${by}, now(), ${note}, ${sql.json({ image: { thumbnail: "https://cdn.test/s/home/desktop_thumb.webp" } })}) RETURNING id`)[0].id as string;
  const rejected = await capture("rejected", "ana@blimp.test", "A popup covers the hero.");
  await capture("approved", "migration 26", null);
  const verdict = async (v: string | null, status: string, kind = "person") => (await sql`
    INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, verdict, issue, status, comment)
    VALUES (${page.site_id}, ${hosts[1]}, ${kind}, ${kind === "person" ? "bob@blimp.test" : "agent"}, ${v}, ${v === "problem" ? "overlay" : null}, ${status}, 'Looked at every page.') RETURNING id`)[0].id as string;
  const valuable = await verdict("valuable", "applied");
  await verdict("problem", "rejected");
  await verdict(null, "open");
  await verdict("not-valuable", "open", "agent");

  const all = await asApp(() => decisionExamples(sql, { host: hosts[1], limit: 20, offset: 0, origin: ORIGIN }));
  const mine = all.items.filter((d) => [`c:${rejected}`, `s:${valuable}`].includes(d.id));
  assert.equal(mine.length, 2, "the rejection and the verdict");
  assert.ok(all.items.every((d) => d.by !== "migration 26" && d.by !== "agent"), "no migration approval, no agent's verdict, no flag, nothing taken back");
  const page1 = mine.find((d) => d.source === "page")!;
  assert.equal(page1.label, "problem");
  assert.equal(page1.note, "A popup covers the hero.");
  assert.deepEqual(page1.desktop, { thumbnail_url: "https://cdn.test/s/home/desktop_thumb.webp", full_url: "https://cdn.test/s/home/desktop.webp" });
  const site1 = mine.find((d) => d.source === "site")!;
  assert.equal(site1.label, "fine");
  assert.equal(site1.page_url, null, "a verdict on the whole store");

  const problems = await asApp(() => decisionExamples(sql, { host: hosts[1], label: "problem", source: "page", limit: 20, offset: 0, origin: ORIGIN }));
  assert.ok(problems.items.length >= 1 && problems.items.every((d) => d.source === "page" && d.label === "problem"));
});

test("design examples are each person's latest rating, with weak points; never an agent's suggestion or an undone rating", async () => {
  await tx((t) => rateIn(t, ana, { host: hosts[2], tier: 2, strengths: ["imagery"], note: "first look" }));
  await tx((t) => rateIn(t, ana, { host: hosts[2], tier: 3, strengths: ["imagery"], weaknesses: ["mobile"], note: "strong on desktop, cramped on a phone" }));
  const undone = await tx((t) => rateIn(t, bob, { host: hosts[2], tier: 1, note: "wrong store" }));
  await tx((t) => undoIn(t, bob, undone.rating.id));
  await suggestIn(sql, { kind: "agent", label: "agent" }, { host: hosts[2], tier: 4, reasons: "An agent's suggestion is never an example.", weaknesses: ["cart"] });

  const out = await asApp(() => designExamples(sql, { host: hosts[2], limit: 20, offset: 0, origin: ORIGIN }));
  assert.equal(out.total, 1, "ana's latest only");
  assert.equal(out.items[0].tier, 3);
  assert.deepEqual(out.items[0].weaknesses, ["mobile"]);
  assert.equal(out.items[0].note, "strong on desktop, cramped on a phone");
  assert.equal((await asApp(() => designExamples(sql, { weakness: "mobile", limit: 20, offset: 0, origin: ORIGIN }))).total, 1);
  assert.equal((await asApp(() => designExamples(sql, { weakness: "cart", limit: 20, offset: 0, origin: ORIGIN }))).total, 0, "the agent's weak point is not an example");
  await assert.rejects(() => suggestIn(sql, { kind: "agent", label: "agent" }, { host: hosts[2], tier: 2, reasons: "Both at once is refused.", strengths: ["mobile"], weaknesses: ["mobile"] }), /both a strength and a weak point/);
});
