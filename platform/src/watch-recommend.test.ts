// npm test: the one idea in a weekly issue (web/src/server/watch-recommend.ts), on a real Postgres (PGlite, every
// migration): the change and the shopper question a person approved with it are read from the database each time, and
// the example comes from the library: a file here, the database's reviewed examples in a production build. The stores and examples are Art's made-up ones (web/scripts/watch-recommendations.fixtures.mts).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { startLocalDb } from "./local-db.js";
import { LookError, runWeek, type Look } from "./watch-run.js";
import type { WatchTopic } from "../../web/src/contracts/api.ts";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { publishWeek, readIssue } from "../../web/src/server/watch-issues.ts";
import { libraryFile, reviewsOf, topicNow, type WatchLibrary } from "../../web/src/server/watch-recommend.ts";
import { amendFinding, decideCheck, WatchReviewError } from "../../web/src/server/watch-review.ts";
import type { EditorialExample } from "../../web/src/lib/watch-recommendations.ts";
import { bloomBox, pawplan } from "../../web/scripts/watch-recommendations.fixtures.mts";

let local: Awaited<ReturnType<typeof startLocalDb>>;
let sql: postgres.Sql;
let dir: string;
const BASE = "2026-11-30", WEEK = "2026-12-07", NEXT = "2026-12-14", LATER = new Date("2026-12-22T10:00:00Z");
const CHOOSE: WatchTopic = { question: "How do I choose the right subscription for me?", connection: "Beanpost names the choice of roast." };

const library = (over: Partial<WatchLibrary> = {}): WatchLibrary =>
  ({ categories: { "beanpost.example": "Coffee", "crema.example": "Coffee" }, quiet: { Coffee: "What if I need to skip a delivery?" }, examples: [pawplan, bloomBox], ...over });
/** Writes the file WATCH_LIBRARY names: the next read of any issue has it. */
const shelve = (l: WatchLibrary) => writeFile(join(dir, "library.json"), JSON.stringify(l));

const block = (headline: string, text: string, button: string | null = null): SeenSection => ({ type: "unknown", headline, text: `${headline} ${text}`, button });
const page = (button: string): SeenSection[] => [
  block("Good coffee, every two weeks", "Roasted to order and posted the same day.", button),
  block("Where it comes from", "Small farms in Huila, Yirgacheffe and Antigua, named on every bag."),
  block("Give it as a gift", "Three, six or twelve months, with a card in your own words."),
  block("Questions people ask", "Can I pause? Can I swap? What happens when I am away for a week?"),
];
const look = (button: string): Look => async (c) => ({ url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: `${c.week}T09:00:00.000Z`, sections: page(button) } satisfies Observation);
const check = (week: string, button: string | Look) => runWeek(sql, { week, look: typeof button === "string" ? look(button) : button, cap: 10, waitMinutes: 0 });
/** Approves everything that waits; each change gets `topic`. */
async function approve(week: string, topic: WatchTopic | null = null) {
  for (const c of await sql`SELECT id FROM watch_checks WHERE week = ${week}::date AND state = 'in-review'`) {
    const f = await sql`SELECT id FROM watch_findings WHERE check_id = ${c.id}`;
    await decideCheck(sql, c.id, null, { approve: true, reason: "Both pages loaded in full", findings: f.map((x) => ({ id: x.id, decision: "approve", reason: "Seen on both pages", topic })) });
  }
}
async function person(name: string) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan, trial_ends_at, watch_pilot) VALUES (${id}, ${`${name}@studio.test`}, 'pro', now() - interval '1 day', true)`;
  return id;
}
async function store(host: string, brand: string) {
  const [s] = await sql`INSERT INTO sites (host, origin, brand) VALUES (${host}, ${`https://${host}`}, ${brand}) RETURNING id`;
  return (await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${s.id}, ${`https://${host}/`}, 'IE', true, 'active') RETURNING id`)[0].id as string;
}
/** Everyone watches every store since the start; both weeks' issues are made. */
async function watchAll(users: string[], profiles: string[]) {
  for (const u of users) for (const p of profiles) await sql`SELECT set_watch(${u}, ${p}, 'increase-paid-subscriptions', 5, NULL)`;
  await sql`UPDATE watch_selections SET started_at = '2026-12-01T10:00:00Z'`;
}
const issue = async (user: string, week = WEEK) => {
  const [i] = await sql`SELECT id FROM watch_issues WHERE user_id = ${user} AND week = ${week}::date`;
  return (await readIssue(sql, user, i.id as string))!;
};
const theChange = async () => (await sql`SELECT f.id FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id WHERE c.week = ${WEEK}::date ORDER BY f.created_at`)[0].id as string;

/** Beanpost's button changed in WEEK, approved with `topic`; A and B have their issues. */
async function changedWeek(topic: WatchTopic | null = CHOOSE) {
  const [a, b, p] = [await person("a"), await person("b"), await store("beanpost.example", "Beanpost")];
  await watchAll([a, b], [p]);
  await check(BASE, "Choose your coffee"); await approve(BASE);
  await check(WEEK, "Pick your roast"); await approve(WEEK, topic);
  await publishWeek(sql, WEEK, LATER);
  return { a, b, id: await theChange() };
}

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  dir = await mkdtemp(join(tmpdir(), "watch-library-"));
  process.env.WATCH_LIBRARY = join(dir, "library.json");
});
after(async () => { delete process.env.WATCH_LIBRARY; await sql.end(); await local.stop(); await rm(dir, { recursive: true, force: true }); });
beforeEach(async () => {
  for (const t of ["watch_weeks", "watch_issues", "sites", "takedown_requests", "users", "auth.users"]) await sql.unsafe(`DELETE FROM ${t}`);
  await shelve(library());
});

test("a change approved with its shopper question brings one dated example from another category and one test, the same to every account that has it", async () => {
  const { a, b, id } = await changedWeek();
  const [mine, theirs] = [await issue(a), await issue(b)];
  const [change] = mine.items[0].findings;
  assert.deepEqual([mine.items[0].state, change.before, change.after, change.id], ["changed", "Choose your coffee", "Pick your roast", id]);
  assert.deepEqual(mine.recommendation, {
    findingId: id, reason: null, madeUp: true,
    idea: {
      source: { brand: "Pawplan", category: "Pet food", observedAt: "2026-12-08T09:16:00.000Z", headline: "Dinner, sorted by breed", evidence: pawplan.source.evidence },
      question: CHOOSE.question, connection: `${CHOOSE.connection} ${pawplan.connection}`, limit: pawplan.limit, experiment: { ...pawplan.experiment },
    },
  });
  assert.deepEqual(theirs.recommendation, mine.recommendation);
  assert.ok(!JSON.stringify(mine).includes("Bloom Box"), "nothing else of the library is sent");
  assert.ok(!JSON.stringify(mine).includes("secondReviewed"), "nor how the example was reviewed");
});

test("without a question the change stays, and the issue says why there is no example", async () => {
  const { a, id } = await changedWeek(null);
  const i = await issue(a);
  assert.equal(i.items[0].findings.length, 1);
  assert.deepEqual(i.recommendation, { findingId: id, idea: null, reason: "We couldn’t confirm which shopper question to test.", madeUp: false });
});

test("any correction drops the advice, one of the reading alone too, until a person gives the question again; giving it is not marked as a correction", async () => {
  const { a, b, id } = await changedWeek();
  await amendFinding(sql, id, null, { interpretation: "It may help a shopper who knows how they like their coffee.", reason: "The reading said too much" });
  for (const u of [a, b]) {
    const i = await issue(u);
    assert.deepEqual([i.items[0].findings.length, i.items[0].findings[0].corrected, i.recommendation?.idea], [1, true, null]);
  }
  assert.equal(topicNow((await reviewsOf(sql, [id])).get(id)), null);
  await amendFinding(sql, id, null, { topic: CHOOSE, reason: "It still speaks to the choice" });
  assert.equal((await issue(b)).recommendation?.idea?.source.brand, "Pawplan");
  assert.deepEqual(topicNow((await reviewsOf(sql, [id])).get(id)), CHOOSE);

  await sql`UPDATE watch_findings SET corrected_at = NULL WHERE id = ${id}`;
  await amendFinding(sql, id, null, { topic: { ...CHOOSE, connection: "Beanpost asks for a roast by name." }, reason: "Plainer words for the question" });
  const i = await issue(a);
  assert.equal(i.items[0].findings[0].corrected, false, "the change reads as it did");
  assert.match(i.recommendation!.idea!.connection, /^Beanpost asks for a roast by name\. Pawplan/);
});

test("a withdrawn change takes its advice with it in every issue, and no idea for a quiet week stands in for it", async () => {
  const { a, b, id } = await changedWeek();
  await amendFinding(sql, id, null, { withdraw: true, reason: "The store showed two versions" });
  for (const u of [a, b]) {
    const i = await issue(u);
    assert.deepEqual([i.items[0].findings.length, "recommendation" in i, i.title], [0, false, "No changes to report"]);
  }
});

test("an example taken down is gone from the next read of every issue; the change stays", async () => {
  const { a, b, id } = await changedWeek();
  await shelve(library({ examples: [{ ...pawplan, sourceStatus: "removed" }, bloomBox] }));
  for (const u of [a, b]) {
    const i = await issue(u);
    assert.equal(i.items[0].findings.length, 1);
    assert.deepEqual(i.recommendation, { findingId: id, idea: null, reason: "No reviewed example fits this shopper question this week.", madeUp: false });
  }
});

test("a quiet week can have an idea from the library, about no store the account watches; a missed week has none", async () => {
  const { a } = await changedWeek();
  await check(NEXT, "Pick your roast"); await approve(NEXT);
  await publishWeek(sql, NEXT, LATER);
  const quiet = await issue(a, NEXT);
  assert.equal(quiet.items[0].state, "quiet");
  assert.deepEqual([quiet.recommendation?.findingId, quiet.recommendation?.idea?.source.brand, quiet.recommendation?.idea?.source.observedAt], [null, "Bloom Box", bloomBox.source.observedAt]);
  assert.ok(!quiet.recommendation!.idea!.connection.includes("Beanpost"));

  await sql`UPDATE watch_checks SET state = 'missed', outcome = NULL, observation = NULL, problem = 'timeout' WHERE week = ${NEXT}::date`;
  const missed = await issue(a, NEXT);
  assert.deepEqual([missed.items[0].state, "recommendation" in missed], ["missed", false]);
});

test("a week no check worked, and a store that may no longer be shown, bring no idea at all", async () => {
  const { a } = await changedWeek();
  for (let i = 0; i < 3; i++) await check(NEXT, async () => { throw new LookError("timeout"); });
  await publishWeek(sql, NEXT, LATER);
  assert.deepEqual([(await issue(a, NEXT)).items[0].state, "recommendation" in (await issue(a, NEXT))], ["missed", false]);
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@beanpost.example', 'beanpost.example', 'please', 'approved')`;
  const gone = await issue(a);
  assert.deepEqual([gone.items[0].state, gone.items[0].findings.length, "recommendation" in gone], ["unavailable", 0, false]);
});

test("one idea an issue, however many stores changed: the first change in the issue's order whose question finds an example", async () => {
  const [a, first, second] = [await person("a"), await store("beanpost.example", "Beanpost"), await store("crema.example", "Crema")];
  await watchAll([a], [first, second]);
  await check(BASE, "Choose your coffee"); await approve(BASE);
  await check(WEEK, "Pick your roast");
  // The first store's change gets no question; the second's does.
  for (const c of await sql`SELECT c.id, c.profile_id FROM watch_checks c WHERE week = ${WEEK}::date`) {
    const f = await sql`SELECT id FROM watch_findings WHERE check_id = ${c.id}`;
    const topic = c.profile_id === second ? { ...CHOOSE, connection: "Crema names the choice of roast." } : null;
    await decideCheck(sql, c.id, null, { approve: true, reason: "Both pages loaded in full", findings: f.map((x) => ({ id: x.id, decision: "approve", reason: "Seen on both pages", topic })) });
  }
  await publishWeek(sql, WEEK, LATER);
  const i = await issue(a);
  assert.deepEqual(i.items.map((s) => s.state), ["changed", "changed"]);
  assert.equal(i.recommendation?.findingId, i.items.find((s) => s.brand === "Crema")!.findings[0].id);
  assert.match(i.recommendation!.idea!.connection, /^Crema names/);
});

test("a question must be one of the list, with a sentence of its own and no links; a refused one saves nothing", async () => {
  const [a, p] = [await person("a"), await store("beanpost.example", "Beanpost")];
  await watchAll([a], [p]);
  await check(BASE, "Choose your coffee"); await approve(BASE);
  await check(WEEK, "Pick your roast");
  for (const bad of [{ ...CHOOSE, question: "How do I choose the right subscription for me? " }, { ...CHOOSE, connection: " a " }, { ...CHOOSE, connection: "See www.pawplan.example" }]) {
    await assert.rejects(approve(WEEK, bad), WatchReviewError);
  }
  assert.deepEqual([(await sql`SELECT count(*)::int AS n FROM watch_reviews r JOIN watch_checks c ON c.id = r.check_id WHERE c.week = ${WEEK}::date`)[0].n, (await sql`SELECT state FROM watch_checks WHERE week = ${WEEK}::date`)[0].state], [0, "in-review"]);
});

test("a week published late can have an example approved before its issue was written; one approved after that is never added", async () => {
  const { a } = await changedWeek();
  await shelve(library({ examples: [{ ...pawplan, fictional: false, approvedAt: "2026-12-15T09:00:00Z" }] }));
  const writtenAt = async (at: string) => { await sql`UPDATE watch_issues SET created_at = ${at}`; return (await issue(a)).recommendation!; };
  const late = await writtenAt("2026-12-15T09:30:00Z");
  assert.deepEqual([late.idea?.source.brand, late.madeUp], ["Pawplan", false]);
  assert.deepEqual((await writtenAt("2026-12-15T08:30:00Z")).reason, "No reviewed example fits this shopper question this week.");
  assert.ok(!("publishedAt" in (await issue(a))), "the page is not told when it was written");
});

test("without the file, as in a production build, the example comes from the database, which takes no made-up one", async () => {
  const { a } = await changedWeek();
  const save = (e: EditorialExample) => sql`INSERT INTO watch_examples (id, example) VALUES (${e.id}, ${sql.json(e as never)}) ON CONFLICT (id) DO UPDATE SET example = EXCLUDED.example, updated_at = now()`;
  const file = process.env.WATCH_LIBRARY;
  delete process.env.WATCH_LIBRARY;
  try {
    assert.ok(!("recommendation" in (await issue(a))), "none is saved: the change stands alone");
    await assert.rejects(save(pawplan), /check constraint/);
    await save({ ...pawplan, fictional: false });
    assert.equal((await issue(a)).recommendation?.idea ?? null, null, "a store without a category gets none");
    await sql`INSERT INTO watch_store_categories (host, category) VALUES ('beanpost.example', 'Coffee')`;
    const { idea, madeUp } = (await issue(a)).recommendation!;
    assert.deepEqual([idea?.source.brand, madeUp], ["Pawplan", false]);
    await save({ ...pawplan, fictional: false, sourceStatus: "removed" });
    assert.equal((await issue(a)).recommendation?.idea ?? null, null, "taken down: gone from the next read");
  } finally {
    process.env.WATCH_LIBRARY = file;
    for (const t of ["watch_examples", "watch_store_categories"]) await sql.unsafe(`DELETE FROM ${t}`);
  }
});

test("the library is off unless WATCH_LIBRARY names it, and a production build never reads it", async () => {
  assert.equal(libraryFile({}), null);
  assert.equal(libraryFile({ WATCH_LIBRARY: "library.json" }), "library.json");
  assert.equal(libraryFile({ WATCH_LIBRARY: "library.json", NODE_ENV: "production" }), null);
  const { a } = await changedWeek();
  const file = process.env.WATCH_LIBRARY;
  delete process.env.WATCH_LIBRARY;
  try { assert.ok(!("recommendation" in (await issue(a)))); } finally { process.env.WATCH_LIBRARY = file; }
});
