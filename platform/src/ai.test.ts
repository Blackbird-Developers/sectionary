// npm test: Blimp's own model against real Postgres databases (PGlite): the app's, with every migration applied,
// and the model's own, with platform/ai-db/ applied, as apart as they are in production. What each way a
// decision ends teaches (feedback_log), the failure keys and weekly counts, the training data a snapshot
// holds, scoring and the gate, the record of versions: register, shadow, live, rollback, and the app's page of
// versions reading that record back. Migration 31, ai-data.ts, ai-bench.ts, ai-db.ts, ai-models.ts,
// web/src/server/model-versions.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import sharp from "sharp";
import { RULES_REVIEWER } from "../../web/src/lib/review-rules.ts";
import { readOverviews, readVersion, RECENT } from "../../web/src/server/model-versions.ts";
import { compare, GATE, parsePredictions, rulesPredictions, score, type Benchmark, type Prediction } from "./ai-bench.js";
import { cutSnapshot, exampleText, failureWeeks, parseSnapshot, sameIssue, snapshotFiles, trainIssue, type Example, type Snapshot } from "./ai-data.js";
import { AI_MIGRATIONS_DIR, migrateAiDb, tlsOptions } from "./ai-db.js";
import { cardText, compareVersions, history, modelCard, promote, registerVersion, reject, rollback, saveBenchmark, versions, type Refusal } from "./ai-models.js";
import { BASE_MODEL, INSTANCE, MAX_HOURS, registerTrained, TRAIN_DEFAULTS, type JobRecord } from "./ai-train.js";
import { startLocalDb, type LocalDb } from "./local-db.js";

/** The app's database: what people decided. */
let local: LocalDb;
let sql: postgres.Sql;
/** The model's own database: its versions, their scores and their history. */
let aiLocal: LocalDb;
let ai: postgres.Sql;
/** A reviewer: users.id of ana@blimp.test. */
let ana: string;
const ANA = "ana@blimp.test";
/** Two stores, one on each side of the split (asserted in the first test). */
const TRAIN = "c.test";
const TEST = "e.test";
const HOUR = 3_600_000;
type Store = { host: string; url: string; site: string; page: string; capture: string; createdAt: Date };
let train: Store;
let test1: Store;

/** A store with one product page and its capture, approved by a person (so it is live). */
async function store(host: string): Promise<Store> {
  const url = `https://${host}/products/mug`;
  const [s] = await sql`INSERT INTO sites (host, origin, platform) VALUES (${host}, ${`https://${host}`}, 'shopify') RETURNING id`;
  const [p] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${s.id}, ${url}, 'product', 'products-mug') RETURNING id`;
  const [c] = await sql`INSERT INTO captures (page_id, captured_at, review_status, reviewed_by, reviewed_at, desktop, mobile)
    VALUES (${p.id}, now(), 'approved', ${ANA}, now(), ${sql.json({ strategy: "shopify-sections+refine", fullHeight: 6000 })}, ${sql.json({ strategy: "flow", fullHeight: 9000 })})
    RETURNING id, created_at`;
  return { host, url, site: s.id, page: p.id, capture: c.id, createdAt: c.created_at };
}

let nextIndex = 0;
/** A block of a store's capture: by default 500px, with words and a picture, on the wall, with a screenshot. */
async function block(s: Store, o: { height?: number; text?: string; images?: number; image?: string | null; hidden?: boolean } = {}): Promise<string> {
  const i = nextIndex++;
  const text = o.text ?? "Shop the collection";
  const image = o.image === undefined ? `https://cdn.test/${i}.webp` : o.image;
  const [b] = await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background,
      image_key, thumbnail_key, wall_hidden)
    VALUES (${s.capture}, ${`b${i}`}, ${i}, 'desktop', 'hero', ${i * 100}, ${o.height ?? 500}, 1440, ${text}, ${text.length}, 0, ${o.images ?? 1}, 0, '#fff',
      ${image}, ${image ? `https://cdn.test/${i}_thumb.webp` : null}, ${o.hidden ?? false})
    RETURNING id`;
  return b.id as string;
}

type ReviewOf = {
  action: string; status: string; issue?: string | null; person?: boolean; label?: string;
  /** Who closed it: ana (a person, with her users.id) unless told: 'import', 'hide-blocks' … */
  by?: string; note?: string | null; comment?: string | null; regions?: object[]; scope?: string; parent?: string | null; at?: Date;
};
/** A review row as the app writes one: raised by ana or an agent, decided (unless open) at `at`. */
async function review(s: Store, blockId: string | null, r: ReviewOf): Promise<string> {
  const person = r.person ?? true;
  const decided = r.status !== "open";
  const by = r.by ?? ANA;
  const at = r.at ?? new Date();
  const [row] = await sql`INSERT INTO block_reviews (block_id, capture_key, scope, parent_id, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment,
      status, resolved_by, resolved_by_id, resolved_at, resolution_note, regions, created_at, updated_at)
    VALUES (${blockId}, ${sql.json({ host: s.host, url: s.url, viewport: "desktop", index: 0, top: 0, height: 500, type: "hero" })}, ${r.scope ?? "block"}, ${r.parent ?? null},
      ${person ? "person" : "agent"}, ${person ? ana : null}, ${r.label ?? (person ? ANA : "claude-review")}, ${r.action}, ${r.issue ?? null}, ${r.comment ?? null},
      ${r.status}, ${decided ? by : null}, ${decided && by === ANA ? ana : null}, ${decided ? at : null}, ${r.note ?? null}, ${sql.json((r.regions ?? []) as never)}, ${at}, ${at})
    RETURNING id`;
  return row.id as string;
}

function ok<T>(r: T | Refusal): T {
  if (r && typeof r === "object" && "error" in r) assert.fail(`refused: ${(r as Refusal).error}`);
  return r as T;
}
function refusal(r: unknown): string {
  assert.ok(r && typeof r === "object" && "error" in r, `expected a refusal, got ${JSON.stringify(r)}`);
  return (r as Refusal).error;
}

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  aiLocal = await startLocalDb({ migrate: false });
  ai = postgres(aiLocal.url, { max: 2, prepare: false, onnotice: () => {} });
  await migrateAiDb(ai);
  [{ id: ana }] = await sql`INSERT INTO auth.users (id) VALUES (gen_random_uuid()) RETURNING id`;
  await sql`INSERT INTO users (id, email, is_staff) VALUES (${ana}, ${ANA}, true)`;
  train = await store(TRAIN);
  test1 = await store(TEST);
});
after(async () => { await sql.end(); await ai.end(); await local.stop(); await aiLocal.stop(); });

test("the model's database has its own migrations, each applied once, and the app's database has none of its tables", async () => {
  assert.deepEqual(await migrateAiDb(ai), { applied: [], had: ["0001_versions.sql", "0002_checks.sql", "0003_check_cursor.sql"] }, "a second run applies nothing");
  assert.deepEqual((await ai`SELECT name FROM ai_migrations ORDER BY name`).map((r) => r.name), ["0001_versions.sql", "0002_checks.sql", "0003_check_cursor.sql"]);
  for (const table of ["ai_models", "ai_benchmarks", "ai_model_events", "ai_checks"]) {
    const [{ here }] = await sql`SELECT to_regclass(${table}) IS NOT NULL AS here`;
    assert.equal(here, false, `${table} is not in the app's database`);
  }
  const [{ app }] = await ai`SELECT to_regclass('blocks') IS NOT NULL OR to_regclass('feedback_log') IS NOT NULL AS app`;
  assert.equal(app, false, "and the model's database has none of the app's");
  assert.match(AI_MIGRATIONS_DIR.replaceAll("\\", "/"), /platform\/ai-db$/);

  // The reader, what the web app's page of versions will read as, reads every table and writes none.
  for (const table of ["ai_models", "ai_benchmarks", "ai_model_events", "ai_checks"]) {
    const [rights] = await ai`SELECT has_table_privilege('blimp_ai_reader', ${table}, 'SELECT') AS reads,
      has_table_privilege('blimp_ai_reader', ${table}, 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes`;
    assert.deepEqual({ ...rights }, { reads: true, writes: false }, table);
  }
});

test("the commands encrypt their connections, unless the address says how or the database is on this machine", () => {
  assert.deepEqual(tlsOptions("postgres://blimp@blimp-ai.c1a2b3d4e5f6.eu-west-1.rds.amazonaws.com:5432/blimp"), { ssl: "require" });
  assert.deepEqual(tlsOptions("postgres://app@aws-0-eu-west-1.pooler.supabase.com:6543/postgres"), { ssl: "require" }, "Supabase, from AWS");
  assert.deepEqual(tlsOptions("postgres://blimp@blimp-ai.c1a2b3d4e5f6.eu-west-1.rds.amazonaws.com:5432/blimp?sslmode=verify-full"), {}, "postgres.js reads sslmode itself");
  for (const local of ["postgres://postgres@127.0.0.1:5432/postgres", "postgres://postgres@localhost:5432/postgres", "postgres://postgres@[::1]:5432/postgres"]) {
    assert.deepEqual(tlsOptions(local), {}, local);
  }
  assert.deepEqual(tlsOptions(aiLocal.url), {}, "the tests' PGlite");
});

test("stores are split for good by a hash of their host: 15 in 100 to test", async () => {
  const [s] = await sql`SELECT ai_split(${TRAIN}) AS a, ai_split(${TEST}) AS b, ai_split(upper(${TEST})) AS c, ai_split(NULL) AS d`;
  assert.deepEqual([s.a, s.b, s.c, s.d], ["train", "test", "test", "train"]);
  const [share] = await sql`SELECT avg((ai_split('store-' || i || '.test') = 'test')::int)::float AS share FROM generate_series(1, 20000) i`;
  assert.ok(share.share > 0.13 && share.share < 0.17, `test share ${share.share}`);
  const [live] = await sql`SELECT live_capture_id FROM pages WHERE id = ${test1.page}`;
  assert.equal(live.live_capture_id, test1.capture, "an approved capture is its page's live one");
});

test("each way a block review ends teaches what it should: a problem, fine, or nothing", async () => {
  const b = () => block(train);
  const hidden = await review(train, await b(), { action: "hide", status: "applied", issue: "blank" });
  const released = await review(train, await b(), { action: "hide", status: "rejected", issue: "overlay", by: "import", note: "No longer in force: its page was captured again." });
  const kept = await review(train, await b(), { action: "keep", status: "applied" });
  const flag = await review(train, await b(), { action: "hide", status: "open", issue: "not-loaded", person: false });
  const flagKept = await review(train, await b(), { action: "hide", status: "rejected", issue: "sliver", person: false, note: "Kept on the wall." });
  const turnedDown = await review(train, await b(), { action: "retake", status: "rejected", issue: "blank", person: false, scope: "page", note: "No retake needed." });
  const sentBlock = await b();
  const sent = await review(train, sentBlock, { action: "hide", status: "rejected", issue: "cut-mid-section", note: "Sent for a page retake instead." });
  const child = await review(train, sentBlock, { action: "retake", status: "open", issue: "cut-mid-section", scope: "page", parent: sent });
  const undone = await review(train, await b(), { action: "hide", status: "rejected", issue: "blank", note: `Undone by ${ANA}.` });
  const withdrawn = await review(train, await b(), { action: "hide", status: "rejected", issue: "whole-page", person: false, label: RULES_REVIEWER, by: "import", note: "Withdrawn: the page was captured again." });
  const broughtBack = await review(train, await b(), { action: "hide", status: "rejected", issue: "low-value", note: `Hidden from the wall. Brought back by ${ANA}.` });
  const retakeWithdrawn = await review(train, await b(), { action: "retake", status: "rejected", issue: "blank", scope: "page", parent: hidden, note: "Withdrawn: the capture was put back in Incoming." });
  const retag = await review(train, await b(), { action: "retag", status: "applied", issue: "wrong-type" });
  const standIn = await review(train, await b(), { action: "retake", status: "open", scope: "page", comment: "A popup covers everything." });
  const siteHide = await review(train, null, { action: "hide", status: "applied", scope: "site", issue: "whole-site" });
  const section = await review(train, await b(), { action: "hide", status: "applied", scope: "section", issue: "overlay" });
  const carried = await review(train, await b(), { action: "hide", status: "applied", issue: "blank", at: new Date(train.createdAt.getTime() - 24 * HOUR) });
  const aiHide = await review(train, await b(), { action: "hide", status: "applied", issue: "blank", person: false, by: "hide-blocks" });

  const rows = await sql`SELECT * FROM feedback_log WHERE source = 'block'`;
  const of = (id: string) => {
    const r = rows.find((x) => x.id === `r:${id}`);
    assert.ok(r, `r:${id} is in the log`);
    return [r.label, r.raised_by, r.by_person, r.about_block, r.on_this_capture];
  };
  assert.deepEqual(of(hidden), ["problem", "person", true, true, true], "a hide stands");
  assert.deepEqual(of(released), ["problem", "person", true, true, true], "a hide let go of when its page was captured again stood until then");
  assert.deepEqual(of(kept), ["fine", "person", true, true, true], "a keep");
  assert.deepEqual(of(flag), [null, "ai", false, true, true], "a flag still waiting says nothing yet");
  assert.deepEqual(of(flagKept), ["fine", "ai", true, true, true], "an AI's flag a person turned down: fine, and a person stands behind it");
  assert.deepEqual(of(turnedDown), ["fine", "ai", true, false, true], "an AI's retake a person turned down, about the page rather than its block");
  assert.deepEqual(of(sent), [null, "person", true, true, true], "a flag sent for a retake: the retake carries it");
  assert.deepEqual(of(child), ["problem", "person", true, true, true], "the retake a flag opened is about the flag's block");
  assert.deepEqual(of(undone)[0], null, "an undo");
  assert.deepEqual(of(withdrawn), [null, "rule", false, true, true], "the importer withdrawing a rule's flag");
  assert.deepEqual(of(broughtBack)[0], null, "a hide a later keep brought back: the keep is its own row");
  assert.deepEqual(of(retakeWithdrawn)[0], null, "a retake withdrawn with its capture");
  assert.deepEqual(of(retag)[0], null, "a type correction");
  assert.deepEqual(of(standIn), ["problem", "person", true, false, true], "a retake from Incoming names the page's first block only to have one");
  assert.deepEqual(of(siteHide).slice(0, 4), ["problem", "person", true, false], "a whole site hidden is not about one block");
  assert.deepEqual(of(section), ["problem", "person", true, true, true], "one decision for every copy of a section is about this block");
  assert.deepEqual(of(carried), ["problem", "person", true, true, false], "decided before its page was captured again: not this screenshot");
  assert.deepEqual(of(aiHide), ["problem", "ai", false, true, true], "an AI review's own hide: nobody stands behind it");

  const key = (id: string) => rows.find((x) => x.id === `r:${id}`)!.failure_key;
  assert.equal(key(hidden), "blank|product|shopify|shopify-sections|desktop");
  assert.equal(key(released), "overlay|product|shopify|shopify-sections|desktop");
  assert.equal(key(standIn), "other|product|shopify|shopify-sections|desktop", "a problem with no fault named");
  assert.equal(key(siteHide), "whole-site|product|shopify|-|desktop", "a review whose block is gone still has its store and page");
  assert.equal(key(kept), null, "only a problem has a failure key");
  assert.ok(rows.every((r) => r.split === "train"));

  const [week] = await sql`SELECT sum(n)::int AS n, sum(by_people)::int AS by_people FROM failure_weekly WHERE failure_key = 'blank|product|shopify|shopify-sections|desktop'`;
  assert.deepEqual([week.n, week.by_people], [3, 2], "the hide, the carried hide and the AI's own; people stand behind two");
  const recent = await failureWeeks(sql, 2);
  assert.ok(recent.some((w) => w.failure_key === "blank|product|shopify|shopify-sections|desktop" && w.n >= 1));
});

test("pages decided in Incoming and verdicts on stores are in the log too", async () => {
  const [about] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${train.site}, 'https://c.test/pages/about', 'about', 'pages-about') RETURNING id`;
  const capture = async (status: string, by: string, daysAgo: number) => (await sql`
    INSERT INTO captures (page_id, captured_at, review_status, reviewed_by, reviewed_at, review_note, desktop)
    VALUES (${about.id}, now() - make_interval(days => ${daysAgo}), ${status}, ${by}, now(), ${status === "rejected" ? "Half the page is missing." : null},
      ${sql.json({ strategy: "flow", fullHeight: 3000 })}) RETURNING id`)[0].id as string;
  const migrated = await capture("approved", "migration 26", 30);
  const rejected = await capture("rejected", ANA, 2);
  const approved = await capture("approved", ANA, 1);
  const pageRows = await sql`SELECT id, label, failure_key, note FROM feedback_log WHERE source = 'page' AND capture_id = ANY(${`{${[migrated, rejected, approved].join(",")}}`}::uuid[])`;
  assert.deepEqual(pageRows.map((r) => [r.label, r.id, r.failure_key]).sort((a, b) => a[0].localeCompare(b[0])), [
    ["fine", `c:${approved}`, null],
    ["problem", `c:${rejected}`, "rejected|about|shopify|flow|-"],
  ], "migration 26's approval of what was already live is not a decision");

  const verdict = async (v: string | null, status: string, action: string | null = null) => (await sql`
    INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_id, reviewer_label, verdict, issue, action, status, resolved_by, resolved_at)
    VALUES (${train.site}, ${TRAIN}, 'person', ${ana}, ${ANA}, ${v}, ${v === "problem" ? "overlay" : null}, ${action}, ${status}, ${ANA}, now()) RETURNING id`)[0].id as string;
  const valuable = await verdict("valuable", "applied");
  const notValuable = await verdict("not-valuable", "applied");
  const takenBack = await verdict("problem", "rejected");
  const hid = await verdict("problem", "applied", "hide");
  const siteRows = await sql`SELECT id, scope, action, issue, label FROM feedback_log WHERE source = 'site'`;
  const site = (id: string) => siteRows.find((r) => r.id === `s:${id}`);
  assert.deepEqual(Object.values(site(valuable)!), [`s:${valuable}`, "site", "verdict", null, "fine"]);
  assert.deepEqual(Object.values(site(notValuable)!), [`s:${notValuable}`, "site", "verdict", "low-value", "problem"]);
  assert.equal(site(takenBack)!.label, null, "a verdict taken back says nothing");
  assert.equal(site(hid), undefined, "hiding a site is written as block reviews, which the log has already");
});

/** Blocks for the export: decisions on the test store the rules can see, and blocks nobody reviewed. */
const ids: Record<string, string> = {};
let snapshot: Snapshot;

test("a snapshot holds the decisions people stand behind, the newest per block, and clean blocks, split by store", async () => {
  // The training store: the newest decision on a block stands; what is not a fault of the screenshot is left out; an AI's name for a fault is read as the people's.
  const changed = await block(train);
  await review(train, changed, { action: "hide", status: "applied", issue: "overlay" });
  ids.newer = await review(train, changed, { action: "keep", status: "applied", at: new Date(Date.now() + 60_000) });
  ids.wrongType = await review(train, await block(train), { action: "hide", status: "applied", issue: "wrong-type" });
  ids.notLoaded = await review(train, await block(train), { action: "hide", status: "applied", issue: "not-loaded", person: false, comment: "Model says: the image never loaded." });
  ids.noIssue = await review(train, await block(train), { action: "hide", status: "applied", issue: null });
  ids.worded = await review(train, await block(train), {
    action: "hide", status: "applied", issue: "overlay", comment: "A newsletter popup covers the products.",
    regions: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.3, element: "popup", issue: "overlay", note: null }],
  });
  for (let i = 0; i < 5; i++) ids[`trainClean${i}`] = await block(train);

  // The test store: one of each fault the rules know, one they do not, a keep, and blocks nobody reviewed.
  ids.blankBlock = await block(test1, { height: 600, text: "", images: 0 });
  ids.blank = await review(test1, ids.blankBlock, { action: "hide", status: "applied", issue: "blank" });
  ids.sliver = await review(test1, await block(test1, { height: 30, text: "", images: 0 }), { action: "hide", status: "applied", issue: "sliver" });
  ids.wholePage = await review(test1, await block(test1, { height: 5000 }), { action: "hide", status: "applied", issue: "whole-page" });
  ids.overlay = await review(test1, await block(test1), { action: "hide", status: "applied", issue: "overlay" });
  ids.keep = await review(test1, await block(test1), { action: "keep", status: "applied" });
  for (let i = 0; i < 15; i++) await block(test1, { text: `  ★ Free shipping on   order ${i}\n` });
  ids.offWall = await block(test1, { hidden: true });
  ids.noShot = await block(test1, { image: null });

  snapshot = await cutSnapshot(sql);
  const { train: tr, test: te, manifest } = snapshot;
  assert.ok(tr.every((e) => e.page.host === TRAIN && e.split === "train") && te.every((e) => e.page.host === TEST && e.split === "test"), "a store is on one side only");

  const decided = (examples: Example[]) => examples.filter((e) => e.id.startsWith("r:"));
  const byId = new Map([...tr, ...te].map((e) => [e.id, e]));
  assert.equal(byId.get(`r:${ids.newer}`)?.label.verdict, "fine", "the keep after the hide stands");
  assert.equal(decided(tr).filter((e) => e.block.id === byId.get(`r:${ids.newer}`)!.block.id).length, 1, "one example per block");
  assert.equal(byId.has(`r:${ids.wrongType}`), false, "a wrong type is not in the screenshot");
  assert.deepEqual(byId.get(`r:${ids.notLoaded}`)?.label, { verdict: "problem", issue: "blank" }, "an AI's 'not-loaded', confirmed by a person, is blank");
  assert.deepEqual(byId.get(`r:${ids.noIssue}`)?.label, { verdict: "problem", issue: "other" });
  assert.deepEqual(byId.get(`r:${ids.worded}`)?.why, {
    action: "hide", comment: "A newsletter popup covers the products.", outcome: null,
    regions: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.3, element: "popup", issue: "overlay", note: null }],
  }, "a person's words and marks go in");
  assert.deepEqual(byId.get(`r:${ids.notLoaded}`)?.why, { action: "hide", comment: null, regions: [], outcome: null }, "an AI's words do not");

  // Which decisions of the training store are in: those people stand behind, about the block, on its own capture.
  const trainDecisions = decided(tr).map((e) => [e.label.verdict, e.label.issue]);
  assert.equal(decided(tr).length, 10, JSON.stringify(trainDecisions));
  assert.deepEqual(decided(te).map((e) => e.id).sort(), [ids.blank, ids.sliver, ids.wholePage, ids.overlay, ids.keep].map((id) => `r:${id}`).sort());

  const clean = (examples: Example[]) => examples.filter((e) => e.id.startsWith("b:"));
  assert.equal(clean(te).length, 12, "three clean blocks for each of the test store's four problems");
  assert.equal(clean(tr).length, 5, "as many as there are when there are fewer");
  assert.ok(![...clean(tr), ...clean(te)].some((e) => [`b:${ids.offWall}`, `b:${ids.noShot}`].includes(e.id)), "not a block off the wall, nor one without a screenshot");
  assert.ok(clean(te).every((e) => e.weight === 0.5 && e.label.verdict === "fine" && e.why === null && e.block.text.startsWith("Free shipping on order")));
  assert.ok(decided(te).every((e) => e.weight === 1));
  assert.deepEqual(manifest.counts.test, { examples: 17, decisions: 5, clean: 12, problems: 4, fine: 13, issues: { blank: 1, overlay: 1, sliver: 1, "whole-page": 1 } });
  assert.equal(byId.get(`r:${ids.wholePage}`)?.page.cut, "shopify-sections");
  assert.equal(byId.get(`r:${ids.wholePage}`)?.page.height, 6000);

  // The same decisions make the same snapshot; another decision makes another.
  assert.equal((await cutSnapshot(sql)).manifest.id, manifest.id);
  // As the files it is kept as in S3 (ai-store.ts), and back.
  const files = snapshotFiles(snapshot);
  assert.equal(files["train.jsonl"].split("\n").length, tr.length + 1, "a line per example, and a last newline");
  const back = parseSnapshot(files);
  assert.deepEqual([back.train, back.test, back.manifest], [tr, te, manifest]);
  assert.equal((await cutSnapshot(sql, { clean: 0 })).test.length, 5, "no clean blocks when asked for none");
});

test("version 0, the capture rules, scored on the test items: what it finds, and what it cannot see", async () => {
  const flat = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const busy = await sharp(Buffer.from(Array.from({ length: 64 * 32 * 3 }, (_, i) => (i * 37) % 256)), { raw: { width: 64, height: 32, channels: 3 } }).png().toBuffer();
  const shot = async (e: Example) => (e.block.id === ids.blankBlock ? flat : busy);
  const said = new Map((await rulesPredictions(snapshot.test, shot)).map((p) => [p.id, p]));
  assert.deepEqual([ids.blank, ids.sliver, ids.wholePage, ids.overlay, ids.keep].map((id) => said.get(`r:${id}`)?.issue ?? said.get(`r:${id}`)?.verdict),
    ["blank", "sliver", "whole-page", "fine", "fine"]);
  const { scores, wrong } = score(snapshot.test, said.values());
  assert.deepEqual([scores.items, scores.answered, scores.right, wrong], [17, 17, 16, [`r:${ids.overlay}`]], "every item but the popup, which no rule looks for");
  assert.deepEqual(scores.issues.overlay, { support: 1, predicted: 0, found: 0, precision: null, recall: 0, f1: 0 });
  assert.deepEqual(scores.issues.blank, { support: 1, predicted: 1, found: 1, precision: 1, recall: 1, f1: 1 });
  const blind = score(snapshot.test, await rulesPredictions(snapshot.test));
  assert.equal(blind.scores.right, 15, "without the screenshots the blank rule sees nothing");
});

test("names, text and versions as the model reads them", () => {
  assert.deepEqual([trainIssue("blank"), trainIssue("not-loaded"), trainIssue("tiny-fragment"), trainIssue(null), trainIssue("broken-grid"), trainIssue("wrong-type"), trainIssue("duplicate"), trainIssue("site-review")],
    ["blank", "blank", "sliver", "other", "other", undefined, undefined, undefined]);
  assert.deepEqual([sameIssue("mostly-empty"), sameIssue(""), sameIssue("broken-grid")], ["blank", "other", "broken-grid"]);
  assert.equal(exampleText("  \n ★ Hello   world \n"), "Hello world");
  assert.equal(exampleText("★ ☆ —"), "");
  assert.equal(exampleText(`9 ${"x".repeat(600)}`).length, 400);
  assert.ok(compareVersions("1.10", "1.9") > 0 && compareVersions("2", "1.9.9") > 0 && compareVersions("1.0", "1") === 0 && compareVersions("0", "1.0") < 0);
});

/** Ten items: five problems, five fine. */
const ITEMS: Example[] = ["blank", "overlay", "overlay", "cut-mid-section", "low-value", null, null, null, null, null].map((issue, i) => ({
  id: `e${i}`, split: "test", image: `https://cdn.test/e${i}.webp`, thumb: null,
  block: { id: `block-${i}`, type: "hero", viewport: "desktop", index: i, top: 0, height: 500, width: 1440, images: 1, videos: 0, text: "Words" },
  page: { host: TEST, url: `https://${TEST}/`, type: "home", platform: "shopify", cut: "flow", height: 4000 },
  label: { verdict: issue ? "problem" : "fine", issue }, why: null, weight: 1, at: new Date(0).toISOString(),
}));
/** What a version says: the faults it gives for the first items, fine for the rest. */
const says = (...issues: (string | null)[]): Prediction[] =>
  ITEMS.map((e, i) => (issues[i] ? { id: e.id, verdict: "problem", issue: issues[i] } : { id: e.id, verdict: "fine", issue: null }));
const V0 = says("blank");
const WORSE = says();
const V10 = says("blank", "overlay", "overlay");
const V11 = says("blank", "overlay", "overlay", "cut-mid-section");

test("a new version passes the gate only when it agrees with people more often and is no worse at what the live one finds", () => {
  const live = score(ITEMS, V0);
  assert.deepEqual([live.scores.right, live.scores.problems.f1], [6, 2 / 6]);
  const better = compare(score(ITEMS, V10), live);
  assert.deepEqual([better.pass, better.fixed, better.broken, better.better, better.worse], [true, ["e1", "e2"], [], ["overlay"], []]);

  const same = compare(score(ITEMS, V0), live);
  assert.equal(same.pass, false, "as good is not better");
  assert.match(same.reasons[0], /has to do better/);

  const missing = score(ITEMS, V10.slice(0, 5));
  assert.deepEqual([missing.scores.answered, missing.scores.right], [5, 3], "an item it says nothing about is wrong");

  // A fault with enough items: no worse at it, even when it is right more often overall.
  const many: Example[] = Array.from({ length: 40 }, (_, i) => ({ ...ITEMS[0], id: `m${i}`, label: i < 20 ? { verdict: "problem", issue: "blank" } : { verdict: "problem", issue: "overlay" } }));
  const finder = many.map((e): Prediction => ({ id: e.id, verdict: "problem", issue: e.label.issue === "blank" ? "blank" : null }));
  const trader = many.map((e, i): Prediction => ({ id: e.id, verdict: "problem", issue: e.label.issue === "overlay" ? "overlay" : i < 10 ? "blank" : "overlay" }));
  const traded = compare(score(many, trader), score(many, finder));
  assert.ok((traded.agreement.candidate ?? 0) > (traded.agreement.live ?? 0));
  assert.equal(traded.pass, false);
  assert.match(traded.reasons.join("\n"), /worse at blank: F1 .* on 20 items/);
  const fewer = compare(score(many, trader), score(many, finder), { ...GATE, minSupport: 21 });
  assert.equal(fewer.pass, true, "under minSupport items a fault does not hold it back");

  const { predictions, errors } = parsePredictions(['{"id":"e0","verdict":"problem","issue":"blank","confidence":0.9}', "", "not json", '{"id":"e1","verdict":"maybe"}', '{"id":"e2","verdict":"fine","issue":"blank"}'].join("\n"));
  assert.deepEqual(predictions, [{ id: "e0", verdict: "problem", issue: "blank", confidence: 0.9 }, { id: "e2", verdict: "fine", issue: null }]);
  assert.deepEqual(errors, ["line 3: not JSON", 'line 4: needs "id" and "verdict" ("problem" or "fine")']);
});

test("versions: registered, held to the gate, in shadow, live, rolled back, and every step kept", async () => {
  const name = "blimp";
  const by = ANA;
  const v = (version: string, extra: object = {}) => ({ name, version, base: "Qwen/Qwen2.5-VL-7B-Instruct@a1b2c3", artifact: `s3://blimp-models/blimp/${version}/`, dataset: "snap-1", by, ...extra });
  const bench = (version: string, predictions: Prediction[]) => saveBenchmark(ai, { name, version, dataset: "snap-1", ...score(ITEMS, predictions), by });

  assert.deepEqual((await versions(ai, name)).map((m) => [m.version, m.kind, m.status]), [["0", "rules", "live"]], "version 0, the rules, is live from the start");
  assert.match(refusal(await registerVersion(ai, v("1.0", { artifact: "https://example.test/weights" }))), /s3:\/\//);
  assert.match(refusal(await registerVersion(ai, v("one"))), /not a version number/);
  const one = ok(await registerVersion(ai, v("1.0", { notes: "Finds popups over the products.", card: "Blimp 1.0 looks at a block's screenshot and says what is wrong with it." })));
  assert.equal(one.status, "candidate");
  assert.match(refusal(await registerVersion(ai, v("0.9"))), /does not come after 1\.0/);

  assert.match(refusal(await promote(ai, { name, version: "1.0", to: "shadow", by })), /have not been scored on the same snapshot/);
  ok(await bench("0", V0));
  ok(await bench("1.0", WORSE));
  assert.match(refusal(await promote(ai, { name, version: "1.0", to: "shadow", by })), /does not pass the gate on snapshot snap-1 against Blimp 0:\n {2}It agrees/);
  ok(await bench("1.0", V10));
  const [{ n: kept }] = await ai`SELECT count(*)::int AS n FROM ai_benchmarks b JOIN ai_models m ON m.id = b.model_id WHERE m.version = '1.0'`;
  assert.equal(kept, 1, "scoring again on a snapshot replaces the scores");
  assert.match(refusal(await promote(ai, { name, version: "1.0", to: "live", by })), /goes live from shadow/);

  const shadow = ok(await promote(ai, { name, version: "1.0", to: "shadow", by }));
  assert.deepEqual([shadow.model.status, shadow.gate.live.version, shadow.gate.comparison.fixed], ["shadow", "0", ["e1", "e2"]]);
  assert.match(refusal(await promote(ai, { name, version: "1.0", to: "live", by })), /in shadow for 0\.0 days: it goes live after 7/);
  const live = ok(await promote(ai, { name, version: "1.0", to: "live", by, now: new Date(Date.now() + 8 * 24 * HOUR) }));
  assert.deepEqual([live.model.status, live.retired?.version, live.retired?.status], ["live", "0", "retired"]);
  await assert.rejects(async () => { await ai`UPDATE ai_models SET status = 'live' WHERE name = ${name} AND version = '0'`; }, /ai_models_live_uidx/, "one live version per name");

  ok(await registerVersion(ai, v("1.1")));
  ok(await bench("1.1", V11));
  ok(await promote(ai, { name, version: "1.1", to: "shadow", by }));
  const early = ok(await promote(ai, { name, version: "1.1", to: "live", by, early: "Popups on the new theme hide products." }));
  assert.equal(early.retired?.version, "1.0");
  const [lastLive] = (await history(ai, name, "1.1")).filter((e) => e.event === "live");
  assert.match(lastLive.note ?? "", /Live after 0\.0 days in shadow: Popups on the new theme hide products\./);

  assert.match(refusal(await rollback(ai, { name, by, note: " " })), /Say why/);
  const back = ok(await rollback(ai, { name, by, note: "1.1 hides good hero blocks." }));
  assert.deepEqual([back.from.version, back.to.version], ["1.1", "1.0"], "back to the version live before");
  const again = ok(await rollback(ai, { name, by, note: "1.0 misses blank captures." }));
  assert.deepEqual([again.from.version, again.to.version], ["1.0", "0"], "1.1 was rolled back, so before 1.0 there was 0");
  assert.deepEqual((await versions(ai, name)).map((m) => [m.version, m.status]), [["0", "live"], ["1.0", "retired"], ["1.1", "retired"]]);

  ok(await registerVersion(ai, v("1.2")));
  assert.match(refusal(await rollback(ai, { name, by, note: "Try 1.2.", to: "1.2" })), /was never live/);
  assert.match(refusal(await reject(ai, { name, version: "0", by, note: "No." })), /rolled back/);
  assert.equal(ok(await reject(ai, { name, version: "1.2", by, note: "Trained on a snapshot with the wrong split." })).status, "rejected");

  assert.deepEqual((await history(ai, name, "1.0")).map((e) => e.event), ["registered", "benchmarked", "benchmarked", "shadow", "live", "retired", "live", "rolled-back"]);
  assert.deepEqual((await history(ai, name, "0")).map((e) => e.event), ["registered", "live", "benchmarked", "retired", "live"]);
  const card = ok(await modelCard(ai, name, "1.0"));
  for (const part of ["# Blimp 1.0", "Status: retired.", "Trained from: Qwen/Qwen2.5-VL-7B-Instruct@a1b2c3", "Blimp 1.0 looks at a block's screenshot",
    "## Release notes\n\nFinds popups over the products.", "### Snapshot snap-1", "| any problem | 5 | 3 | 3 |", "rolled-back by ana@blimp.test: 1.0 misses blank captures."]) {
    assert.ok(card.includes(part), `the card has "${part}"`);
  }
  assert.match(cardText({ ...one, card: null, notes: null }, [], []), /No card written yet[\s\S]*None\.[\s\S]*Not scored yet\./);
});

test("a finished training job's version is registered once, from what train was asked; a trial never is", async () => {
  const record: JobRecord = {
    job: "trained-2-0-20261204-130512", name: "trained", version: "2.0", snapshot: "5f0c1a2b3c4d", options: TRAIN_DEFAULTS, instance: INSTANCE, hours: MAX_HOURS,
    by: "ana@blimp.test", notes: "The first version trained in SageMaker.", started: "2026-12-04T13:05:12.000Z", trial: false,
  };
  const artifact = `s3://blimp-ai-eu/blimp/jobs/${record.job}/output/model.tar.gz`;
  const first = await registerTrained(ai, { record, artifact, by: "ben@blimp.test" });
  assert.ok(!("error" in first), JSON.stringify(first));
  assert.equal(first.registered, true);
  assert.deepEqual(
    [first.model.version, first.model.status, first.model.base_model, first.model.artifact, first.model.dataset, first.model.made_by],
    ["2.0", "candidate", BASE_MODEL, artifact, "5f0c1a2b3c4d", "ben@blimp.test"],
  );
  assert.equal(first.model.notes, `The first version trained in SageMaker.\n\nTrained in SageMaker job ${record.job} on an ml.g5.xlarge: 2 passes, learning rate 0.0001, LoRA rank 16.`);

  const again = await registerTrained(ai, { record, artifact, by: "ben@blimp.test" });
  assert.deepEqual(again, { model: first.model, registered: false }, "run again, it finds the version it registered");
  assert.deepEqual((await history(ai, "trained")).map((e) => [e.version, e.event]), [["2.0", "registered"]]);

  const other = await registerTrained(ai, { record, artifact: "s3://blimp-ai-eu/blimp/jobs/trained-2-0-20261205-090000/output/model.tar.gz", by: "ben@blimp.test" });
  assert.match((other as Refusal).error, /^Trained 2\.0 is registered already, from s3:\/\/blimp-ai-eu\/blimp\/jobs\/trained-2-0-20261204-130512\/output\/model\.tar\.gz: train under a new number/);

  const trial = await registerTrained(ai, { record: { ...record, version: "3.0", trial: true, options: { ...TRAIN_DEFAULTS, limit: 40 } }, artifact, by: "ben@blimp.test" });
  assert.deepEqual(trial, { error: `${record.job} was a trial on 40 examples: a trial is not registered.` });
  assert.deepEqual((await versions(ai, "trained")).map((m) => m.version), ["2.0"]);
});

test("the app's page of versions reads back what npm run ai wrote, with nothing but what blimp_ai_reader may read", async () => {
  // What the tests above left: blimp 0 live again after two rollbacks, 1.0 and 1.1 retired, 1.2 turned down, three of
  // them scored on snap-1; trained 2.0 a candidate, never scored.
  const whatHappened = (await history(ai, "blimp")).reverse().slice(0, RECENT).map((e) => [e.version, e.event, e.made_by, e.note, new Date(e.at).getTime()]);
  const ofOnePointOne = (await history(ai, "blimp", "1.1")).map((e) => [e.event, e.made_by, e.note]);
  const beside = compare(score(ITEMS, V11), score(ITEMS, V0));

  // The page reads as the web app does in AWS: the blimp_ai_reader role, which may only SELECT the three tables.
  const reader = postgres(aiLocal.url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await reader`SET ROLE blimp_ai_reader`;
    const [blimp, trained, ...more] = await readOverviews(reader);
    assert.equal(more.length, 0);
    assert.deepEqual(blimp.versions.map((v) => [v.version, v.status]), [["1.2", "rejected"], ["1.1", "retired"], ["1.0", "retired"], ["0", "live"]]);
    assert.equal(blimp.live?.version, "0");
    assert.deepEqual([blimp.snapshot, blimp.snapshots.map((s) => [s.dataset, s.versions])], ["snap-1", [["snap-1", 3]]]);
    assert.deepEqual(
      blimp.scored.map((s) => [s.version.version, s.scores]),
      [["1.1", score(ITEMS, V11).scores], ["1.0", score(ITEMS, V10).scores], ["0", score(ITEMS, V0).scores]],
      "the scores npm run ai saved, read back from jsonb",
    );
    assert.deepEqual(blimp.unscored.map((v) => v.version), ["1.2"]);
    assert.deepEqual(blimp.recent.map((h) => [h.version, h.event, h.made_by, h.note, h.at.getTime()]), whatHappened, "the newest of npm run ai's own history");
    assert.deepEqual([trained.name, trained.versions.map((v) => v.version), trained.live, trained.snapshot, trained.recent.map((h) => h.event)], ["trained", ["2.0"], null, null, ["registered"]]);

    const page = await readVersion(reader, "blimp", "1.1");
    assert.ok(page);
    assert.deepEqual([page.version.status, page.version.base_model, page.live?.version], ["retired", "Qwen/Qwen2.5-VL-7B-Instruct@a1b2c3", "0"]);
    assert.deepEqual(
      page.scored.map((s) => [s.dataset, s.scores, s.live?.scores, s.live?.fixed, s.live?.broken]),
      [["snap-1", score(ITEMS, V11).scores, score(ITEMS, V0).scores, beside.fixed.length, beside.broken.length]],
      "beside the live version on the same items, as the gate counts them",
    );
    assert.deepEqual([beside.fixed.length, beside.broken.length], [3, 0]);
    assert.deepEqual(page.history.map((h) => [h.event, h.made_by, h.note]), ofOnePointOne);
    assert.equal((await readVersion(reader, "blimp", "0"))?.scored[0].live, null, "the live version is not set beside itself");
    assert.equal(await readVersion(reader, "blimp", "9.9"), null);
    assert.deepEqual((await readVersion(reader, "trained", "2.0"))?.scored, []);
    await assert.rejects(reader`SELECT name FROM ai_migrations`, /permission denied/, "and nothing else");
  } finally {
    await reader`RESET ROLE`;
    await reader.end();
  }
});
