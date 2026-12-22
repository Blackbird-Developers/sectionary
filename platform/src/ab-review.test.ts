// npm test (platform): the A/B tests review (migration 0043) against a real Postgres, AS THE APP'S ROLE.
//
// What /review/ab reads and writes (web/src/server/ab-review-store.ts) runs under SET ROLE sectionary_app, which may
// read and write only what migrations grant it, so a missing grant fails here and not in production. The tests,
// their versions and the stores are written as the owner, as the importer does.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { askedIn } from "./ab-asked.js";
import { BLIMP, brokenIn, findingsOf } from "./ab-broken.js";
import { outcomesIn, outcomesOf } from "./ab-outcomes.js";
import { abAnswerIn, abPictureFileIn, abPictureIn, abReviewListIn, abUndoIn } from "../../web/src/server/ab-review-store.ts";
import { AbReviewError } from "../../web/src/lib/ab-review.ts";

let local: LocalDb;
let sql: postgres.Sql;
const asApp = async <T>(work: () => Promise<T>): Promise<T> => {
  await sql`SET ROLE sectionary_app`;
  try { return await work(); } finally { await sql`RESET ROLE`; }
};
const tx = <T>(work: (t: postgres.TransactionSql) => Promise<T>) => asApp(() => sql.begin(work) as Promise<T>);

const ana = { id: randomUUID(), label: "ana@blimp.test" };
const bob = { id: randomUUID(), label: "bob@blimp.test" };
const ids = { content: "", price: "", ended: "", missed: "", takenDown: "" };

async function experiment(host: string, toolId: string, o: { type?: string; status?: string; misses?: number; name?: string; pages?: unknown[]; variations: { id: string; name: string; control?: boolean; changes: unknown[]; described?: unknown }[] }) {
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://www.${host}`}) ON CONFLICT DO NOTHING RETURNING id`;
  const siteId = site?.id ?? (await sql`SELECT id FROM sites WHERE host = ${host}`)[0].id;
  const [e] = await sql`INSERT INTO ab_experiments (site_id, host, tool, tool_id, name, type, pages, status, misses, first_live_at, last_seen_at, first_noted_at, last_noted_at)
    VALUES (${siteId}, ${host}, 'intelligems', ${toolId}, ${o.name ?? null}, ${o.type ?? "content"}, ${sql.json((o.pages ?? []) as postgres.JSONValue)}, ${o.status ?? "live"}, ${o.misses ?? 0},
      now() - interval '3 days', '2026-12-10T00:00:00Z', now(), now()) RETURNING id`;
  for (const v of o.variations) {
    await sql`INSERT INTO ab_variations (experiment_id, tool_id, name, control, share, changes, described, first_seen_at, last_seen_at)
      VALUES (${e.id}, ${v.id}, ${v.name}, ${v.control ?? false}, 50, ${sql.json(v.changes as postgres.JSONValue)}, ${v.described ? sql.json(v.described as postgres.JSONValue) : null}, now(), '2026-12-10T00:00:00Z')`;
  }
  return e.id as string;
}

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
  for (const p of [ana, bob]) {
    await sql`INSERT INTO auth.users (id) VALUES (${p.id})`;
    await sql`INSERT INTO users (id, email, is_staff) VALUES (${p.id}, ${p.label}, true)`;
  }
  ids.content = await experiment("dogs.test", "ig-test-1", {
    name: "Beef page limit",
    pages: [{ on: "path", match: "equals", value: "/pages/beef" }],
    variations: [
      { id: "ig-v-a", name: "Control Group", control: true, changes: [] },
      { id: "ig-v-b", name: "5 Jar Limit", changes: [{ kind: "text", from: [], to: ["Limit 5 jars"] }], described: { summary: "The buy box says shoppers may buy at most five jars.", items: [], pricing: false } },
    ],
  });
  ids.price = await experiment("dogs.test", "ig-test-2", {
    type: "price",
    variations: [{ id: "ig-p-a", name: "A", control: true, changes: [{ kind: "price" }] }, { id: "ig-p-b", name: "B", changes: [{ kind: "price" }] }],
  });
  ids.ended = await experiment("dogs.test", "ig-test-3", { status: "ended", variations: [{ id: "x", name: "A", control: true, changes: [] }, { id: "y", name: "B", changes: [] }] });
  // Still "live", but the newest read did not find it: it has stopped, and is only not yet marked ended (ENDED_AFTER).
  ids.missed = await experiment("dogs.test", "ig-test-5", { misses: 1, variations: [{ id: "x", name: "A", control: true, changes: [] }, { id: "y", name: "B", changes: [] }] });
  ids.takenDown = await experiment("gone.test", "ig-test-4", { variations: [{ id: "x", name: "A", control: true, changes: [] }, { id: "y", name: "B", changes: [] }] });
  await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@gone.test', 'gone.test', 'please')`;
});
after(async () => { await sql?.end(); await local?.stop(); });

test("the app's role reads every live test of a store not taken down, with the tool's ids, as links to each version", async () => {
  const list = await asApp(() => abReviewListIn(sql));
  assert.deepEqual(list.stores.map((s) => s.host), ["dogs.test"], "the taken-down store is left out");
  const tests = list.stores[0].tests;
  assert.deepEqual(tests.filter((t) => t.live).map((t) => t.id).sort(), [ids.content, ids.price].sort(), "live: the ones the newest read found");
  // Ben, 10 Dec 2026: finished tests stay, under Finished, with no links (never a preview link of a test not live).
  assert.deepEqual(tests.filter((t) => !t.live).map((t) => t.id).sort(), [ids.ended, ids.missed].sort(), "the ended test, and the one the newest read missed, are kept as finished");
  for (const f of tests.filter((x) => !x.live)) assert.deepEqual([f.page, ...f.versions.map((v) => v.link)], [null, null, null], "a finished test has no links");
  const t = tests.find((x) => x.id === ids.content)!;
  assert.equal(t.name, "Beef page limit");
  assert.equal(t.idea, "The buy box says shoppers may buy at most five jars.");
  assert.equal(t.page, "https://www.dogs.test/pages/beef");
  assert.equal(t.lastSeenAt, "2026-12-10T00:00:00.000Z", "the newest read that found it live");
  assert.deepEqual(t.versions.map((v) => v.link), [
    "https://www.dogs.test/pages/beef?ig-preview=ig-test-1&igTg=ig-v-a",
    "https://www.dogs.test/pages/beef?ig-preview=ig-test-1&igTg=ig-v-b",
  ]);
  const p = tests.find((x) => x.id === ids.price)!;
  assert.ok(p.never, "a price test is never pictured");
  assert.deepEqual(p.versions.map((v) => v.link), [null, null], "and has no links");
  assert.deepEqual(list.counts, { open: 1, waiting: 0, missed: 0, pictured: 0, cannot: 0, all: 2, archive: 2 });
});

test("an answer is kept with who gave it; the newest one not taken back is the test's answer", async () => {
  await assert.rejects(() => tx((t) => abAnswerIn(t, ana, { testId: ids.content, verdict: "can" })), (e: unknown) => e instanceof AbReviewError && e.status === 400, "can needs a page");
  await assert.rejects(() => tx((t) => abAnswerIn(t, ana, { testId: ids.content, verdict: "cannot" })), /Say why/);
  await assert.rejects(() => tx((t) => abAnswerIn(t, ana, { testId: ids.ended, verdict: "later" })), (e: unknown) => e instanceof AbReviewError && e.status === 404, "an ended test takes no answer");
  await assert.rejects(() => tx((t) => abAnswerIn(t, ana, { testId: ids.missed, verdict: "later" })), (e: unknown) => e instanceof AbReviewError && e.status === 404, "nor one the newest read missed");

  const first = await tx((t) => abAnswerIn(t, ana, { testId: ids.content, verdict: "cannot", reason: "cart-or-checkout", note: "  only in the cart drawer  " }));
  assert.equal(first.answer.verdict, "cannot");
  assert.equal(first.answer.note, "only in the cart drawer");
  assert.equal(first.answer.by, "ana", "the part of the email before the @");
  const second = await tx((t) => abAnswerIn(t, bob, { testId: ids.content, verdict: "can", pageUrl: "https://www.dogs.test/pages/beef", note: "the buy box, under the price" }));

  let t = (await asApp(() => abReviewListIn(sql))).stores[0].tests.find((x) => x.id === ids.content)!;
  assert.equal(t.answer?.id, second.answer.id);
  assert.equal(t.answer?.pageUrl, "https://www.dogs.test/pages/beef");

  const [row] = await sql`SELECT host, tool, experiment_tool_id, reviewer_id, reviewer_label FROM ab_test_reviews WHERE id = ${second.answer.id}`;
  assert.deepEqual({ ...row }, { host: "dogs.test", tool: "intelligems", experiment_tool_id: "ig-test-1", reviewer_id: bob.id, reviewer_label: "bob@blimp.test" });

  // Only your own answer can be taken back; then the one before it is the test's answer again.
  await assert.rejects(() => tx((x) => abUndoIn(x, ana, second.answer.id)), (e: unknown) => e instanceof AbReviewError && e.status === 404);
  const undone = await tx((x) => abUndoIn(x, bob, second.answer.id));
  assert.equal(undone.answer?.id, first.answer.id);
  t = (await asApp(() => abReviewListIn(sql))).stores[0].tests.find((x) => x.id === ids.content)!;
  assert.equal(t.answer?.verdict, "cannot");
  assert.equal((await sql`SELECT count(*)::int AS n FROM ab_test_reviews`)[0].n, 2, "nothing is deleted");
});

test("the database keeps a reason with a cannot and only with it, and the Data API roles read nothing", async () => {
  const refused = (q: string) => sql.unsafe(q).then(() => "", (e: { constraint_name?: string }) => e.constraint_name ?? "refused");
  assert.equal(await refused(`INSERT INTO ab_test_reviews (host, tool, experiment_tool_id, verdict, reviewer_label) VALUES ('x', 'intelligems', 't', 'cannot', 'ana')`), "ab_test_reviews_reason");
  assert.equal(await refused(`INSERT INTO ab_test_reviews (host, tool, experiment_tool_id, verdict, reason, reviewer_label) VALUES ('x', 'intelligems', 't', 'can', 'login', 'ana')`), "ab_test_reviews_reason");
  const [g] = await sql`SELECT
    has_table_privilege('sectionary_app', 'ab_test_reviews', 'DELETE') AS deletes,
    has_table_privilege('anon', 'ab_test_reviews', 'SELECT') OR has_table_privilege('authenticated', 'ab_test_reviews', 'SELECT')
      OR has_table_privilege('anon', 'ab_tests_review', 'SELECT') OR has_table_privilege('authenticated', 'ab_tests_review', 'SELECT') AS data_api`;
  assert.deepEqual({ ...g }, { deletes: false, data_api: false });
});

test("ab-asked hands the crawler the newest answer of each live test, where it is \"Can picture\" with a page", async () => {
  const add = (experimentId: string, verdict: string, reason: string | null, page: string | null, at: string) =>
    sql`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, reason, page_url, note, reviewer_id, reviewer_label, created_at)
      SELECT id, host, tool, tool_id, ${verdict}, ${reason}, ${page}, 'under the price', ${ana.id}, ${ana.label}, ${at} FROM ab_experiments WHERE id = ${experimentId}`;
  await sql`DELETE FROM ab_test_reviews`;
  await add(ids.content, "can", null, "https://www.dogs.test/pages/beef", "2026-12-10T10:00:00Z");
  await add(ids.missed, "can", null, "https://www.dogs.test/pages/x", "2026-12-10T10:01:00Z");
  const asked = await askedIn(sql);
  assert.deepEqual(asked.map(({ answerId, ...a }) => (assert.match(answerId, /^[0-9a-f-]{36}$/), a)), [
    { host: "dogs.test", experimentId: "ig-test-1", url: "https://www.dogs.test/pages/beef", note: "under the price", at: "2026-12-10T10:00:00.000Z", part: null, pictures: [] },
  ], "the test its store's newest read missed is left out");
  await add(ids.content, "cannot", "no-change", null, "2026-12-10T11:00:00Z");
  assert.deepEqual(await askedIn(sql), [], "a newer Can't picture wins");
});

test("ab-broken keeps Blimp's answer for a test whose part of the page was missing, never over a person's \"Can picture\", and takes it back once found", async () => {
  const add = (experimentId: string, verdict: string, reason: string | null, at: string) =>
    sql`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, reason, page_url, note, reviewer_id, reviewer_label, created_at)
      SELECT id, host, tool, tool_id, ${verdict}, ${reason}, NULL, NULL, ${ana.id}, ${ana.label}, ${at} FROM ab_experiments WHERE id = ${experimentId}`;
  const newest = async (experimentId: string) => (await sql`SELECT verdict, reason, reviewer_id, reviewer_label, note FROM ab_test_reviews
    WHERE experiment_id = ${experimentId} AND undone_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`)[0];
  const line = (experimentId: string, at: string, gone: boolean, host = "www.dogs.test") =>
    JSON.stringify({ day: at.slice(0, 10), at, host, experimentId, url: "https://dogs.test/pages/beef", outcome: "not-pictured", pictures: 0, target: { key: "abcd1234", gone } });
  await sql`DELETE FROM ab_test_reviews`;

  // The newest finding of each test wins; a line without one, or not JSON, is left out.
  const ledger = [line("ig-test-1", "2026-12-10T09:00:00.000Z", false), "not json", JSON.stringify({ host: "dogs.test", experimentId: "ig-test-1", at: "2026-12-11T08:00:00.000Z", day: "2026-12-11" }), line("ig-test-1", "2026-12-11T09:00:00.000Z", true), line("ig-test-5", "2026-12-11T09:00:00.000Z", true)].join("\n");
  const found = findingsOf(ledger);
  assert.deepEqual(found.map((f) => [f.host, f.experimentId, f.gone]), [["dogs.test", "ig-test-1", true], ["dogs.test", "ig-test-5", true]]);

  // A person said Can't picture: Blimp adds its own answer, with the reason. The test the newest read missed is left.
  await add(ids.content, "cannot", "no-change", "2026-12-10T10:00:00Z");
  const dry = await brokenIn(sql, found, true);
  assert.deepEqual(dry.map((a) => a.did), ["answered", "left"]);
  assert.equal((await newest(ids.content)).reviewer_id, ana.id, "a dry run keeps nothing");
  assert.deepEqual((await brokenIn(sql, found)).map((a) => [a.did, a.why]), [["answered", "the part of the page it changes was not found on 2026-12-11"], ["left", "not live"]]);
  const blimp = await newest(ids.content);
  assert.deepEqual([blimp.verdict, blimp.reason, blimp.reviewer_id, blimp.reviewer_label], ["cannot", "no-change", null, BLIMP]);
  assert.match(blimp.note, /^Blimp looked on 11 Dec 2026 and could not find the part of the page this test changes/);
  // Run again: nothing more.
  assert.deepEqual((await brokenIn(sql, found)).map((a) => a.did), ["left", "left"]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM ab_test_reviews WHERE experiment_id = ${ids.content}`)[0].n, 2);

  // The board shows it as the test's answer, signed Blimp.
  const t = (await asApp(() => abReviewListIn(sql))).stores[0].tests.find((x) => x.id === ids.content)!;
  assert.equal(t.answer?.by, BLIMP);

  // Found again: Blimp takes back its own answer, and the person's is the test's again.
  assert.deepEqual((await brokenIn(sql, findingsOf(line("ig-test-1", "2026-12-18T09:00:00.000Z", false)))).map((a) => a.did), ["took back"]);
  assert.equal((await newest(ids.content)).reviewer_id, ana.id);

  // A person's "Can picture" is never gone over, and a found test with no answer of Blimp's is left as it is.
  await add(ids.content, "can", null, "2026-12-19T10:00:00Z");
  assert.deepEqual((await brokenIn(sql, findingsOf(line("ig-test-1", "2026-12-20T09:00:00.000Z", true)))).map((a) => [a.did, a.why]), [["left", 'a person answered "Can picture"']]);
  assert.deepEqual((await brokenIn(sql, findingsOf(line("ig-test-1", "2026-12-21T09:00:00.000Z", false)))).map((a) => a.did), ["left"]);
  assert.equal((await newest(ids.content)).verdict, "can");
  await sql`DELETE FROM ab_test_reviews`;
});

// ---- The part, the pictures and the outcome of an answer (migration 0049, Ben, 14 Dec 2026) ----

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3]);
/** One of Blimp's parts of a store's page, as the crawler kept it. */
async function blimpPart(host: string, url: string, o: { elementId: string | null; index: number; text: string }) {
  const [site] = await sql`SELECT id FROM sites WHERE host = ${host}`;
  const [p] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${url}, 'other', ${`p-${o.index}-${randomUUID().slice(0, 8)}`}) RETURNING id`;
  const [c] = await sql`INSERT INTO captures (page_id, captured_at, desktop, mobile) VALUES (${p.id}, now(), ${sql.json({ fullHeight: 4000 })}, ${sql.json({ fullHeight: 6000 })}) RETURNING id`;
  const [b] = await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, element_id, top, height, width, text, text_length, buttons, images, videos, background)
    VALUES (${c.id}, ${`b${o.index}`}, ${o.index}, 'desktop', 'product', ${o.elementId}, 640.4, 520, 1440, ${o.text}, ${o.text.length}, 1, 1, 0, '#fff') RETURNING id`;
  return b.id as string;
}

test("a picture is kept in the bucket first, then written down; the answer names it with the part it clicked", async () => {
  await sql`DELETE FROM ab_test_reviews`;
  const put: { key: string; type: string; n: number }[] = [];
  const keep = (testId: string, versionId: string, bytes = PNG) =>
    tx((t) => abPictureIn(t, ana, { testId, versionId, bytes }, async (key, b, type) => { put.push({ key, type, n: b.length }); }));
  const refused = (work: Promise<unknown>, status: number, why: RegExp) => assert.rejects(work, (e: unknown) => e instanceof AbReviewError && e.status === status && why.test(e.message));
  await refused(keep(ids.content, "ig-v-b", new Uint8Array([0x3c, 0x73, 0x76, 0x67])), 415, /PNG, JPEG or WebP/);
  await refused(keep(ids.content, "nope"), 400, /version of the test/);
  await refused(keep(ids.ended, "y"), 404, /finished/);
  await refused(keep(ids.content, "ig-v-b", new Uint8Array(5 * 1024 * 1024 + 1).fill(0x89)), 413, /5 MB/);
  assert.equal(put.length, 0, "nothing put away for a picture refused");

  const a = await keep(ids.content, "ig-v-a");
  const b = await keep(ids.content, "ig-v-b");
  assert.equal(put.length, 2);
  assert.match(put[0].key, new RegExp(`^ab-review/dogs\\.test/${ids.content}/${a.picture.id}\\.png$`));
  assert.deepEqual([put[0].type, put[0].n], ["image/png", PNG.length]);
  assert.equal(a.picture.url, `/api/reviews/ab/pictures/${a.picture.id}`);
  assert.deepEqual(await asApp(() => abPictureFileIn(sql, b.picture.id)), { key: put[1].key, type: "image/png" });
  assert.equal(await asApp(() => abPictureFileIn(sql, "nope")), null);

  // A picture of another test, a part of another store, or a part on another page than the one to picture, is refused.
  const other = await keep(ids.price, "ig-p-b");
  const partId = await blimpPart("dogs.test", "https://www.dogs.test/pages/beef", { elementId: "shopify-section-template--1__buy", index: 3, text: "Beef  jerky\n 5 jars" });
  const homePart = await blimpPart("dogs.test", "https://www.dogs.test/", { elementId: null, index: 0, text: "Hero" });
  await sql`INSERT INTO sites (host, origin) VALUES ('cats.test', 'https://cats.test') ON CONFLICT DO NOTHING`;
  const catsPart = await blimpPart("cats.test", "https://cats.test/pages/beef", { elementId: null, index: 1, text: "Fish" });
  const answer = (more: Record<string, unknown>) => tx((t) => abAnswerIn(t, ana, { testId: ids.content, verdict: "can", pageUrl: "https://dogs.test/pages/beef/", ...more }));
  await refused(answer({ pictures: [other.picture.id] }), 400, /not one given for this test/);
  await refused(answer({ partId: homePart }), 400, /another page/);
  await refused(answer({ partId: catsPart }), 400, /not one of this store/);
  await refused(tx((t) => abAnswerIn(t, ana, { testId: ids.content, verdict: "cannot", reason: "login", partId })), 400, /Can picture only/);

  const kept = await answer({ partId, pictures: [a.picture.id, b.picture.id] });
  assert.deepEqual(kept.answer.part, {
    blockId: partId, pageUrl: "https://www.dogs.test/pages/beef", viewport: "desktop", elementId: "shopify-section-template--1__buy", type: "product", index: 3, top: 640, height: 520, text: "",
  }, "kept by its place, from Blimp's own part, never its words");
  assert.deepEqual(kept.answer.pictures.map((p) => p.versionId), ["ig-v-a", "ig-v-b"]);
  assert.equal(kept.answer.run, null);
  const t = (await asApp(() => abReviewListIn(sql))).stores[0].tests.find((x) => x.id === ids.content)!;
  assert.deepEqual(t.answer?.pictures.map((p) => p.id), [a.picture.id, b.picture.id]);
  assert.equal(t.answer?.part?.elementId, "shopify-section-template--1__buy");

  // The database keeps a part and pictures with "Can picture" only.
  const bad = await sql.unsafe(`INSERT INTO ab_test_reviews (host, tool, experiment_tool_id, verdict, reason, part, reviewer_label) VALUES ('x', 'intelligems', 't', 'cannot', 'login', '{}', 'ana')`).then(() => "", (e: { constraint_name?: string }) => e.constraint_name ?? "refused");
  assert.equal(bad, "ab_test_reviews_part");

  // ab-asked hands the crawler the part and where each picture is kept.
  const [asked] = await askedIn(sql);
  assert.equal(asked.answerId, kept.answer.id);
  assert.equal(asked.part?.type, "product");
  assert.deepEqual(asked.pictures, [{ versionId: "ig-v-a", key: put[0].key }, { versionId: "ig-v-b", key: put[1].key }]);
  const [g] = await sql`SELECT has_table_privilege('sectionary_app', 'ab_review_pictures', 'DELETE') AS deletes,
    has_table_privilege('sectionary_app', 'ab_answer_runs', 'INSERT') AS writes_runs,
    has_table_privilege('anon', 'ab_review_pictures', 'SELECT') OR has_table_privilege('authenticated', 'ab_answer_runs', 'SELECT') AS data_api`;
  assert.deepEqual({ ...g }, { deletes: false, writes_runs: false, data_api: false });
});

test("ab-outcomes keeps each run of an answer once, and the card shows the newest: waiting, missed, then pictured", async () => {
  const [{ id: answerId }] = await sql`SELECT id FROM ab_test_reviews WHERE experiment_id = ${ids.content} AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1`;
  const status = async () => {
    const t = (await asApp(() => abReviewListIn(sql))).stores[0].tests.find((x) => x.id === ids.content)!;
    return [t.answer?.run?.outcome ?? null, (await import("../../web/src/lib/ab-review.ts")).statusOf(t)];
  };
  assert.deepEqual(await status(), [null, "waiting"]);
  // Left for later, and tried since by the command run by hand: it waits no more.
  await sql`UPDATE ab_test_reviews SET later_at = '2026-12-13T20:00:00Z' WHERE id = ${answerId}`;
  const line = (at: string, outcome: string, more: Record<string, unknown> = {}) =>
    JSON.stringify({ day: at.slice(0, 10), at, host: "dogs.test", experimentId: "ig-test-1", url: "https://dogs.test/pages/beef", outcome, pictures: 0, answer: answerId, ...more });
  const ledger = [
    line("2026-12-14T09:00:00.000Z", "not-pictured", { reason: "desktop A/B pinned versions: no block that changes holds what the test changes", check: "no-match" }),
    "not json",
    JSON.stringify({ day: "2026-12-14", at: "2026-12-14T09:30:00.000Z", host: "dogs.test", experimentId: "ig-test-1", outcome: "pictured" }),
    line("2026-12-14T10:00:00.000Z", "skipped", { answer: "6b7c6fb9-0000-4000-8000-000000000009" }),
  ].join("\n");
  const runs = outcomesOf(ledger);
  assert.deepEqual(runs.map((r) => [r.outcome, r.checked]), [["not-pictured", "no-match"], ["skipped", null]], "only lines naming an answer");
  assert.deepEqual(await outcomesIn(sql, runs, true), { kept: 1, known: 0, unknown: 1 });
  assert.deepEqual(await status(), [null, "waiting"], "a dry run keeps nothing");
  assert.deepEqual(await outcomesIn(sql, runs), { kept: 1, known: 0, unknown: 1 });
  assert.deepEqual(await outcomesIn(sql, runs), { kept: 0, known: 1, unknown: 1 }, "run again: nothing more");
  assert.deepEqual(await status(), ["not-pictured", "missed"]);
  await outcomesIn(sql, outcomesOf(line("2026-12-15T09:00:00.000Z", "pictured", { pictures: 4, check: "match" })));
  assert.deepEqual(await status(), ["pictured", "pictured"]);
});

test("a reviewer's pictures go with their test: removing a store's tests leaves none of their rows behind", async () => {
  const [{ n: before }] = await sql`SELECT count(*)::int AS n FROM ab_review_pictures WHERE experiment_id = ${ids.price}`;
  assert.ok(before > 0, "the price test has a picture from the test above");
  await sql`DELETE FROM ab_experiments WHERE id = ${ids.price}`;
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM ab_review_pictures WHERE experiment_tool_id = 'ig-test-2' OR experiment_id IS NULL`;
  assert.equal(n, 0);
});
