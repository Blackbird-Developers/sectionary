// npm test (platform): the A/B tests importer (migration 0033) against a throwaway database, from the
// contract's sample (fixtures/ab-tests/observations.jsonl: the two stores of the A/B test tracking brief
// as the tests pass read them on 2026-12-04, plus a store with no tool and one that failed).

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import postgres from "postgres";
import sharp from "sharp";
import type { AbExperiment, AbObservation, AbReading, AbTestType } from "../../web/src/contracts/ab-tests.ts";
import { ENDED_AFTER, excludedHosts, importLines, passTells, purgeExcluded } from "./ab-import.ts";
import { startLocalDb, type LocalDb } from "./local-db.ts";

const run = promisify(execFile);
const here = resolve(import.meta.dirname, "..");
const samplePath = resolve(here, "../fixtures/ab-tests/observations.jsonl");
const sample = readFileSync(samplePath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as AbObservation);
const sisterly = sample.find((o) => o.host === "sisterlylab.com")!;
const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T08:00:00.000Z`;
/** The same store read again on another day, its configuration changed by `edit` if given. */
const again = (o: AbObservation, host: string, d: number, edit?: (r: AbReading) => Partial<AbReading>): AbObservation =>
  ({ ...o, host, observedAt: day(d), reading: o.reading && edit ? { ...o.reading, ...edit(o.reading), configHash: `changed-${d}` } : o.reading });
const nothingLive = (r: AbReading) => ({ experiments: [] as AbExperiment[], config: { ...r.config, experiences: [] } });
const lines = (...obs: AbObservation[]) => obs.map((o) => ({ run: o.observedAt.slice(0, 10), obs: o }));
const nobody = () => false;

let local: LocalDb;
let sql: postgres.Sql;
const experiment = async (host: string, toolId: string) => (await sql`SELECT * FROM ab_experiments WHERE host = ${host} AND tool_id = ${toolId}`)[0];

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql?.end(); await local?.stop(); });

test("the sample imports: Sisterly's live test with both headlines, Spacegoods' seven traces, and no token anywhere", async () => {
  const { stdout } = await run("npx", ["tsx", "src/ab-import.ts", samplePath], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true });
  assert.match(stdout, /Imported 4 pass\(es\)/);
  assert.match(stdout, /Live now: 1 experiment\(s\) on 1 store\(s\)/);

  const obs = await sql`SELECT host, status, reason, tool, build, live_count, config IS NOT NULL AS has_config, tools_seen FROM ab_observations ORDER BY host`;
  assert.deepEqual(obs.map((o) => [o.host, o.status, o.live_count, o.has_config]), [
    ["allfreshseafood.com", "error", 0, false], ["myirelandbox.com", "no-tool", 0, false], ["sisterlylab.com", "ok", 1, true], ["spacegoods.com", "ok", 0, true],
  ]);
  assert.equal(obs.find((o) => o.host === "sisterlylab.com")!.build, "1794841912");
  assert.deepEqual(obs.find((o) => o.host === "sisterlylab.com")!.tools_seen, ["intelligems"]);
  const [shapes] = await sql`SELECT (SELECT jsonb_typeof(config) FROM ab_observations WHERE host = 'sisterlylab.com') AS config,
    (SELECT string_agg(DISTINCT jsonb_typeof(pages) || '/' || jsonb_typeof(audience), ',') FROM ab_experiments) AS experiment,
    (SELECT string_agg(DISTINCT jsonb_typeof(changes), ',') FROM ab_variations) AS changes`;
  assert.deepEqual({ ...shapes }, { config: "object", experiment: "array/object", changes: "array" }, "JSON stored as JSON, not as a string of it");

  const live = await sql`SELECT * FROM ab_experiments WHERE status = 'live'`;
  assert.equal(live.length, 1);
  const [e] = live;
  assert.deepEqual([e.host, e.tool, e.type, e.tool_type], ["sisterlylab.com", "intelligems", "content", "content/onsiteEdits"]);
  assert.deepEqual(e.pages, [{ on: "path", match: "equals", value: "/" }]);
  assert.deepEqual(e.audience.countries, ["IE", "GB"]);
  assert.equal(e.first_seen_at.toISOString(), "2026-12-04T08:00:01.000Z");
  const variations = await sql`SELECT name, control, share, changes FROM ab_variations WHERE experiment_id = ${e.id} ORDER BY control DESC`;
  assert.deepEqual(variations.map((v) => [v.name, v.control, v.share]), [["Control: Supplement", true, 50], ["Multivitamin", false, 50]]);
  assert.deepEqual(variations[1].changes.find((c: { kind: string }) => c.kind === "text"),
    { kind: "text", from: ["Doctor Formulated Supplement for Women"], to: ["Doctor Formulated Multivitamin for Women"] });

  const traces = await sql`SELECT host, exclusion_group, first_seen_at FROM ab_experiments WHERE status = 'paused-or-unknown' ORDER BY host, exclusion_group`;
  assert.equal(traces.filter((t) => t.host === "spacegoods.com").length, 7);
  assert.equal(traces.filter((t) => t.host === "sisterlylab.com").length, 2);
  assert.ok(traces.every((t) => t.first_seen_at === null), "never seen live, so no first or last seen");

  const [{ dump }] = await sql`SELECT (SELECT json_agg(o) FROM ab_observations o)::text || (SELECT json_agg(e) FROM ab_experiments e)::text || (SELECT json_agg(v) FROM ab_variations v)::text AS dump`;
  assert.ok(!/fake0000|storefrontToken/i.test(dump), "no stored record contains a storefront token");
});

test("importing the same lines again changes nothing", async () => {
  const state = async () => (await sql`SELECT (SELECT count(*) FROM ab_observations)::int AS observations, (SELECT count(*) FROM ab_experiments)::int AS experiments,
    (SELECT max(updated_at) FROM ab_experiments) AS changed`)[0];
  const was = await state();
  const counts = await importLines(sql, lines(...sample), nobody);
  assert.deepEqual([counts.passes, counts.replayed], [0, 4]);
  assert.deepEqual(await state(), was);
});

test(`a test missing from one pass is still live; missing from ${ENDED_AFTER} in a row, it is ended`, async () => {
  const host = "ended.test";
  const id = sisterly.reading!.experiments[0].id;
  await importLines(sql, lines(again(sisterly, host, 5)), nobody);
  await importLines(sql, lines(again(sisterly, host, 6, nothingLive)), nobody);
  let e = await experiment(host, id);
  assert.deepEqual([e.status, e.misses], ["live", 1], "one miss proves nothing");
  // A pass that was refused or failed says nothing about the test.
  await importLines(sql, lines({ host, observedAt: day(7), status: "refused", reason: "robots", toolsSeen: [] }, { host, observedAt: day(8), status: "error", reason: "timeout", toolsSeen: [] }), nobody);
  e = await experiment(host, id);
  assert.deepEqual([e.status, e.misses], ["live", 1]);
  // Back again: the misses start over.
  await importLines(sql, lines(again(sisterly, host, 9)), nobody);
  e = await experiment(host, id);
  assert.deepEqual([e.status, e.misses, e.last_seen_at.toISOString()], ["live", 0, day(9)]);
  // Then gone for good: the tool's configuration without it twice, then a page with no tool at all.
  await importLines(sql, lines(again(sisterly, host, 10, nothingLive), again(sisterly, host, 11, nothingLive)), nobody);
  assert.equal((await experiment(host, id)).status, "live");
  await importLines(sql, lines({ host, observedAt: day(12), status: "no-tool", pageUrl: `https://${host}/`, toolsSeen: [] }), nobody);
  e = await experiment(host, id);
  assert.deepEqual([e.status, e.misses, e.ended_at.toISOString()], ["ended", ENDED_AFTER, day(12)]);
  assert.equal(e.first_seen_at.toISOString(), day(5));
  assert.equal(e.first_live_at.toISOString(), day(5), "live for shoppers from the first pass, not in preview");
  assert.equal(e.last_seen_at.toISOString(), day(9), "how long it ran is first seen to last seen");
});

test("a configuration is kept only when it changed; an older pass is kept but moves nothing", async () => {
  const host = "configs.test";
  await importLines(sql, lines(again(sisterly, host, 5), again(sisterly, host, 6), again(sisterly, host, 7, nothingLive)), nobody);
  const kept = await sql`SELECT observed_at, config IS NOT NULL AS kept FROM ab_observations WHERE host = ${host} ORDER BY observed_at`;
  assert.deepEqual(kept.map((k) => k.kept), [true, false, true]);
  const counts = await importLines(sql, lines(again(sisterly, host, 4)), nobody);
  assert.equal(counts.late, 1);
  const e = await experiment(host, sisterly.reading!.experiments[0].id);
  assert.deepEqual([e.status, e.misses, e.first_seen_at.toISOString()], ["live", 1, day(5)], "the late pass did not make it seen earlier or reset its miss");
});

test("passes that cannot tell: a configuration that was not read, or the tool still on the page", () => {
  assert.equal(passTells({ host: "a.test", observedAt: day(1), status: "unreadable", reason: "no configuration in the Intelligems script", toolsSeen: ["intelligems"] }, "intelligems"), false);
  assert.equal(passTells({ host: "a.test", observedAt: day(1), status: "unreadable", reason: "no reader for this tool yet", toolsSeen: ["vwo"] }, "intelligems"), true);
  assert.equal(passTells({ host: "a.test", observedAt: day(1), status: "error", reason: "timeout", toolsSeen: [] }, "intelligems"), false);
});

test("a store on the block list or with a take-down request has no test data", async () => {
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@spacegoods.example', 'www.spacegoods.com', 'remove us', 'pending')`;
  const excluded = await excludedHosts(sql, "# opt-outs\nsisterlylab.com\n");
  assert.deepEqual((await purgeExcluded(sql, excluded)).sort(), ["sisterlylab.com", "spacegoods.com"]);
  const left = await sql`SELECT DISTINCT host FROM ab_observations WHERE host IN ('sisterlylab.com', 'spacegoods.com') UNION SELECT DISTINCT host FROM ab_experiments WHERE host IN ('sisterlylab.com', 'spacegoods.com')`;
  assert.equal(left.length, 0);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM ab_variations v JOIN ab_experiments e ON e.id = v.experiment_id WHERE e.host = 'sisterlylab.com'`;
  assert.equal(n, 0);
  const counts = await importLines(sql, lines(again(sisterly, "shop.sisterlylab.com", 20), again(sisterly, "spacegoods.com", 20)), excluded);
  assert.deepEqual([counts.skipped, counts.passes], [2, 0], "nothing new is recorded for them, subdomains included");
  // A rejected request excludes nothing.
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE host = 'www.spacegoods.com'`;
  assert.equal((await excludedHosts(sql, ""))("spacegoods.com"), false);
});

test("the web app reads tests only through the display rules: never a price, shipping or offer test, one only seen in preview, or a raw configuration", async () => {
  const typed = (type: AbTestType, extra: Partial<AbExperiment> = {}) => (r: AbReading) => ({ experiments: r.experiments.map((e) => ({ ...e, type, ...extra })) });
  await importLines(sql, lines(
    again(sisterly, "content.test", 5),
    again(sisterly, "theme.test", 5, typed("theme")),
    again(sisterly, "redirect.test", 5, typed("redirect")),
    again(sisterly, "prices.test", 5, typed("price")),
    again(sisterly, "shipping.test", 5, typed("shipping")),
    again(sisterly, "offer.test", 5, typed("offer")),
    again(sisterly, "unknown.test", 5, typed("unknown")),
    // Called a content test, but a variation changes prices: held back all the same.
    again(sisterly, "sneaky.test", 5, (r) => ({ experiments: r.experiments.map((e) => ({ ...e, variations: e.variations.map((v) => (v.control ? v : { ...v, changes: [...v.changes, { kind: "price" as const }] })) })) })),
    // Only ever in preview, for the store's own team, then gone: ended, and still never shown.
    again(sisterly, "preview.test", 5, typed("content", { preview: true })),
    again(sisterly, "preview.test", 6, nothingLive), again(sisterly, "preview.test", 7, nothingLive), again(sisterly, "preview.test", 8, nothingLive),
  ), nobody);
  const [priced] = await sql`SELECT type, status FROM ab_experiments WHERE host = 'prices.test' AND status = 'live'`;
  assert.deepEqual([priced.type, priced.status], ["price", "live"], "a price test is recorded");
  const [preview] = await sql`SELECT status, first_seen_at, first_live_at FROM ab_experiments WHERE host = 'preview.test' AND first_seen_at IS NOT NULL`;
  assert.deepEqual([preview.status, preview.first_live_at], ["ended", null]);

  const as = async <T>(role: string, fn: () => Promise<T>) => {
    await sql.unsafe(`SET ROLE ${role}`);
    try { return await fn(); } finally { await sql`RESET ROLE`; }
  };
  const shown = () => as("sectionary_app", () => sql`SELECT * FROM ab_tests_shown ORDER BY host`);
  const rows = await shown();
  const hosts = new Set(rows.map((r) => String(r.host)));
  for (const h of ["content.test", "theme.test", "redirect.test", "ended.test"]) assert.ok(hosts.has(h), `${h} is shown`);
  for (const h of ["prices.test", "shipping.test", "offer.test", "unknown.test", "sneaky.test", "preview.test"]) assert.ok(!hosts.has(h), `${h} is never shown`);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["audience", "ended_at", "first_live_at", "host", "id", "last_seen_at", "pages", "site_id", "status", "tool", "type", "variations"],
    "never the tool's ids, the experiment's own name or the configuration");
  const content = rows.find((r) => r.host === "content.test")!;
  assert.deepEqual([content.status, content.tool, content.type, content.first_live_at.toISOString()], ["live", "intelligems", "content", day(5)]);
  assert.deepEqual(content.variations.map((v: { name: string; control: boolean; share: number }) => [v.name, v.control, v.share]), [["Control: Supplement", true, 50], ["Multivitamin", false, 50]]);
  assert.ok(content.variations[1].changes.some((c: { kind: string }) => c.kind === "text"));
  assert.equal(rows.find((r) => r.host === "ended.test")!.status, "ended", "an ended test that was live is shown as ended");

  // The tables themselves: no row, and never the raw configuration.
  await as("sectionary_app", async () => {
    const [seen] = await sql`SELECT (SELECT count(*) FROM ab_experiments)::int AS experiments, (SELECT count(*) FROM ab_variations)::int AS variations, (SELECT count(*) FROM ab_observations)::int AS observations`;
    assert.deepEqual({ ...seen }, { experiments: 0, variations: 0, observations: 0 });
    await assert.rejects(sql`SELECT config FROM ab_observations LIMIT 1`, /permission denied/, "the raw configuration column is not the app's to read");
  });
  await as("anon", () => assert.rejects(sql`SELECT * FROM ab_tests_shown`, /permission denied/));
  await as("authenticated", () => assert.rejects(sql`SELECT * FROM ab_tests_shown`, /permission denied/));

  // A take-down request hides the store's tests at once, before the importer next runs; a rejected one does not.
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@theme.example', 'https://www.theme.test/', 'remove us', 'pending')`;
  assert.ok(!(await shown()).some((r) => r.host === "theme.test"));
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE host = 'https://www.theme.test/'`;
  assert.ok((await shown()).some((r) => r.host === "theme.test"));
});

test("pictures of a test's versions: imported with their capture, shown only through the display rules, never with the tool's ids", async () => {
  // A capture as src/capture-page.ts writes it, with the pictures src/ab-versions.ts made of each version of the hero
  // (the tests above recorded Sisterly's test on content.test, and the same test as a price test on prices.test).
  const dir = await mkdtemp(join(tmpdir(), "ab-shots-"));
  const jpeg = (r: number) => sharp({ create: { width: 120, height: 60, channels: 3, background: { r, g: 90, b: 40 } } }).jpeg().toBuffer();
  const ids = { test: "bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0", control: "797bc4d4-9bab-43af-a725-32dc086427d5", variation: "a81f4391-d2da-43f7-b613-20a1e210da67" };
  const block = (index: number) => ({ ref: `b${index}`, index, typeHint: "hero", parentType: null, tag: "section", id: null, classes: null, top: 90 * index, height: 60, width: 120,
    text: "Doctor Formulated Supplement for Women", textLength: 38, headline: "Doctor Formulated Supplement for Women", buttons: 0, images: 0, videos: 0, bg: "#f6efe6", viewport: "desktop", file: `blocks/d-0${index}-hero.jpg` });
  const version = (variationId: string, n: number, captured: boolean, experimentId = ids.test) =>
    ({ tool: "intelligems", experimentId, variationId, viewport: "desktop", ref: "b1", captured, file: `versions/d-01-6606d517-${n}.jpg`, width: 120, height: 60, text: n === 1 ? "Doctor Formulated Supplement for Women" : "Doctor Formulated Multivitamin for Women" });
  for (const host of ["content.test", "prices.test", "later.test"]) {
    const page = join(dir, host, "home");
    await mkdir(join(page, "blocks"), { recursive: true });
    await mkdir(join(page, "versions"), { recursive: true });
    for (const f of ["blocks/d-00-hero.jpg", "blocks/d-01-hero.jpg", "versions/d-01-6606d517-1.jpg", "versions/d-01-6606d517-2.jpg"]) await writeFile(join(page, f), await jpeg(f.length * 3));
    await writeFile(join(page, "manifest.json"), JSON.stringify({
      site: { host, origin: `https://${host}` }, page: { url: `https://${host}/`, type: "home", slug: "home", capturedAt: day(9) },
      viewports: { desktop: { file: "blocks/d-00-hero.jpg", width: 1440, fullHeight: 60, strategy: "test", status: 200, ms: 1 } },
      blocks: [block(0), block(1)],
      // later.test: a test the tests pass has not read yet. A picture whose file failed has none, and is not kept.
      abVersions: host === "later.test" ? [version("v-later", 1, true, "not-read-yet")] : [version(ids.control, 1, false), version(ids.variation, 2, true), { ...version(ids.variation, 3, false), ref: "b0", file: null, error: "timeout" }],
    }));
  }
  const importAll = () => run("npx", ["tsx", "src/import.ts", dir, "--no-rules"], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
  const { stdout } = await importAll();
  assert.match(stdout, /5 pictures of A\/B test versions/);
  await importAll(); // a replay writes them again, once
  const stored = await sql`SELECT s.host, s.experiment_tool_id, s.variation_tool_id, s.captured, s.image_key, s.thumbnail_key, s.image_width, s.image_height, s.blurhash, s.text, b.block_index
    FROM ab_version_shots s JOIN blocks b ON b.id = s.block_id ORDER BY s.host, s.variation_tool_id`;
  assert.equal(stored.length, 5);
  const multivitamin = stored.find((s) => s.host === "content.test" && s.variation_tool_id === ids.variation)!;
  assert.deepEqual([multivitamin.captured, multivitamin.block_index, multivitamin.image_width, multivitamin.image_height, multivitamin.text], [true, 1, 120, 60, "Doctor Formulated Multivitamin for Women"]);
  assert.equal(multivitamin.image_key, "/content.test/home/versions/d-01-6606d517-2.webp", "keyed like a block's picture, by the image pipeline's rule");
  assert.equal(multivitamin.thumbnail_key, "/content.test/home/versions/d-01-6606d517-2_thumb.webp");
  assert.ok(multivitamin.blurhash);

  const as = async <T>(role: string, fn: () => Promise<T>) => {
    await sql.unsafe(`SET ROLE ${role}`);
    try { return await fn(); } finally { await sql`RESET ROLE`; }
  };
  const shownShots = () => as("sectionary_app", () => sql`SELECT * FROM ab_version_shots_shown`);
  const rows = await shownShots();
  assert.equal(rows.length, 2, "content.test's two versions; never the price test's, nor one whose test is not recorded");
  assert.deepEqual(Object.keys(rows[0]).sort(), ["block_id", "blurhash", "captured", "image_height", "image_key", "image_width", "test_id", "thumbnail_key", "variation_id"], "never the tool's ids");
  const [test] = await as("sectionary_app", () => sql`SELECT id, variations FROM ab_tests_shown WHERE host = 'content.test'`);
  assert.ok(rows.every((r) => r.test_id === test.id));
  // The app matches a picture to its version by our own id, which ab_tests_shown's variations carry.
  const byVariation = new Map(test.variations.map((v: { id: string; name: string }) => [v.id, v.name]));
  assert.deepEqual(rows.map((r) => [byVariation.get(r.variation_id), r.captured]).sort(), [["Control: Supplement", false], ["Multivitamin", true]]);
  await as("sectionary_app", async () => {
    const [seen] = await sql`SELECT count(*)::int AS n FROM ab_version_shots`;
    assert.equal(seen.n, 0, "the table itself: no row");
  });
  await as("anon", () => assert.rejects(sql`SELECT * FROM ab_version_shots_shown`, /permission denied/));
  await as("authenticated", () => assert.rejects(sql`SELECT * FROM ab_version_shots_shown`, /permission denied/));

  // A take-down request hides the pictures with the test; the test read later brings its pictures in.
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@content.example', 'content.test', 'remove us', 'pending')`;
  assert.equal((await shownShots()).length, 0);
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE host = 'content.test'`;
  await importLines(sql, lines(again(sisterly, "later.test", 9, (r) => ({ experiments: r.experiments.map((e) => ({ ...e, id: "not-read-yet", variations: e.variations.map((v) => ({ ...v, id: v.control ? "v-later" : "v-later-b" })) })) }))), nobody);
  const later = await shownShots();
  assert.equal(later.length, 3);
  await rm(dir, { recursive: true, force: true });
});

test("pictures of each version's page (abPages): filed on the page's first block at their width, shown like version pictures", async () => {
  // A redirect test's "from" page as src/capture-page.ts writes it, with src/ab-page-versions.ts's first screens of each
  // version (content.test's test, recorded above, stands in for the redirect: the view keeps the same rules for both).
  const dir = await mkdtemp(join(tmpdir(), "ab-pages-"));
  const ids = { test: "bd7e5303-3ad4-4e41-9a9b-feccaecdb9c0", control: "797bc4d4-9bab-43af-a725-32dc086427d5", variation: "a81f4391-d2da-43f7-b613-20a1e210da67" };
  const jpeg = (r: number) => sharp({ create: { width: 144, height: 90, channels: 3, background: { r, g: 40, b: 90 } } }).jpeg().toBuffer();
  const block = (index: number) => ({ ref: `b${index}`, index, typeHint: index ? "text" : "hero", parentType: null, tag: "section", id: null, classes: null, top: 90 * index, height: 90, width: 144,
    text: `Block ${index}`, textLength: 7, headline: null, buttons: 0, images: 0, videos: 0, bg: "#ffffff", viewport: "desktop", file: `blocks/d-0${index}.jpg` });
  const shot = (variationId: string, n: number, viewport: "desktop" | "mobile", file: string | null) => ({
    tool: "intelligems", experimentId: ids.test, variationId, viewport, kind: "redirect", url: n === 1 ? "https://content.test/pages/old" : "https://content.test/pages/new",
    original: n === 1, file, width: file ? 1440 : 0, height: file ? 900 : 0, title: n === 1 ? "The old page" : "The new page", ...(file ? {} : { error: "timeout" }),
  });
  const page = join(dir, "content.test", "pages-old");
  await mkdir(join(page, "blocks"), { recursive: true });
  await mkdir(join(page, "versions"), { recursive: true });
  for (const f of ["blocks/d-00.jpg", "blocks/d-01.jpg", "versions/d-page-39f5c557-1.jpg", "versions/d-page-39f5c557-2.jpg", "versions/m-page-39f5c557-1.jpg"]) await writeFile(join(page, f), await jpeg(f.length * 4));
  await writeFile(join(page, "manifest.json"), JSON.stringify({
    site: { host: "content.test", origin: "https://content.test" }, page: { url: "https://content.test/pages/old", type: "page", slug: "pages-old", capturedAt: day(10) },
    viewports: { desktop: { file: "blocks/d-00.jpg", width: 1440, fullHeight: 180, strategy: "test", status: 200, ms: 1 } },
    blocks: [block(1), block(0)],
    // The mobile picture has no mobile block to go on (this capture has none); a failed one has no file. Neither is kept.
    abPages: [shot(ids.control, 1, "desktop", "versions/d-page-39f5c557-1.jpg"), shot(ids.variation, 2, "desktop", "versions/d-page-39f5c557-2.jpg"),
      shot(ids.control, 1, "mobile", "versions/m-page-39f5c557-1.jpg"), shot(ids.variation, 2, "mobile", null)],
  }));
  const { stdout } = await run("npx", ["tsx", "src/import.ts", dir, "--no-rules"], { cwd: here, env: { ...process.env, DATABASE_URL: local.url }, shell: true, maxBuffer: 1 << 26 });
  assert.match(stdout, /2 pictures of A\/B test versions/);
  const stored = await sql`SELECT s.variation_tool_id, s.captured, s.text, s.image_key, s.image_width, b.block_index, b.viewport
    FROM ab_version_shots s JOIN blocks b ON b.id = s.block_id JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id
    WHERE p.url = 'https://content.test/pages/old' ORDER BY s.variation_tool_id`;
  assert.deepEqual(stored.map((s) => [s.variation_tool_id, s.block_index, s.viewport, s.captured, s.text, s.image_width]).sort(),
    [[ids.control, 0, "desktop", false, "The old page", 144], [ids.variation, 0, "desktop", false, "The new page", 144]].sort(), "on the first block, never a claim of the version the capture shows");
  assert.equal(stored.find((s) => s.variation_tool_id === ids.variation)!.image_key, "/content.test/pages-old/versions/d-page-39f5c557-2.webp", "keyed like any version picture");
  // Shown through the same view, by our own ids, to the web app's role.
  const onPage = (await sql`SELECT b.id FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE p.url = 'https://content.test/pages/old'`).map((r) => r.id);
  await sql.unsafe("SET ROLE sectionary_app");
  try {
    const rows = await sql`SELECT test_id, captured FROM ab_version_shots_shown WHERE block_id = ANY(${onPage}::uuid[])`;
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => !r.captured));
  } finally {
    await sql`RESET ROLE`;
  }
  await rm(dir, { recursive: true, force: true });
});
