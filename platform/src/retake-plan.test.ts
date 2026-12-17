// npm test: planning page retakes against a real Postgres (PGlite, every migration applied). Which try at
// its page each retake is and the recipe it gets, a page whose tries ran out going to a person, a store
// whose retakes keep failing waiting, and a retake that worked teaching its store.
// web/src/server/retake-plan.ts and web/src/lib/recipes.ts, migration 30.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { pagesToPlan, pageTries, recordPlan, storeFailures } from "../../web/src/server/retake-plan.ts";
import { planRetakes, RETAKE_RULES } from "../../web/src/lib/recipes.ts";
import { approveCapture, settleRetakes } from "../../web/src/server/recapture.ts";

let local: LocalDb;
let sql: postgres.Sql;
const HOST = "plan.test";
const HOME = "https://plan.test/";
const MUG = "https://plan.test/products/mug";
const page: Record<string, string> = {};
const block: Record<string, string> = {};
const HOUR = 3_600_000;
/** The story's clock: each retake and each capture an hour after the one before. */
const start = Date.now() - 48 * HOUR;
let clock = 0;
const tick = () => new Date(start + ++clock * HOUR);

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  const [site] = await sql`INSERT INTO sites (host, origin, platform) VALUES (${HOST}, 'https://plan.test', 'shopify') RETURNING id`;
  for (const [url, type, slug, strategy] of [[HOME, "home", "home", "flow"], [MUG, "product", "products-mug", "shopify-sections+refine"]]) {
    const [p] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${url}, ${type}, ${slug}) RETURNING id`;
    const [c] = await sql`INSERT INTO captures (page_id, captured_at, desktop) VALUES (${p.id}, ${tick()}, ${sql.json({ strategy, fullHeight: 5000 })}) RETURNING id`;
    const [b] = await sql`
      INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background, image_key, thumbnail_key)
      VALUES (${c.id}, 'b2', 2, 'desktop', 'hero', 1000, 800, 1440, '', 0, 0, 0, 0, '#fff', 'https://cdn.test/h.webp', 'https://cdn.test/h_thumb.webp')
      RETURNING id`;
    page[url] = p.id;
    block[url] = b.id;
  }
});
after(async () => { await sql.end(); await local.stop(); });

const KEY = (url: string) => ({ host: HOST, url, viewport: "desktop", index: 2, top: 1000, height: 800, type: "hero" });
/** A retake waiting for the crawler, as the app opens one. */
async function retake(url: string, issue: string, more: { regions?: object[]; withBlock?: boolean } = {}) {
  const [r] = await sql`INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, status, regions, created_at, updated_at)
    VALUES (${more.withBlock === false ? null : block[url]}, ${sql.json(KEY(url))}, 'page', 'person', 'ana@blimp.test', 'retake', ${issue}, 'open', ${sql.json((more.regions ?? []) as never)}, ${tick()}, now())
    RETURNING id`;
  return r.id as string;
}
/** The crawler answered the page (the importer closes its retakes) with a capture made with `recipe`, and Incoming decided it. */
async function answer(url: string, decision: "approved" | "rejected" | "retaken", recipe: object | null, strategy = "flow") {
  await sql`UPDATE block_reviews SET status = 'applied', resolved_by = 'import', resolved_at = now(), updated_at = now()
    WHERE action = 'retake' AND status = 'open' AND capture_key->>'url' = ${url}`;
  const settings = { crawler: "SectionaryBot/0.9", commit: null, options: {}, ...(recipe ? { recipe } : {}) };
  const [c] = await sql`INSERT INTO captures (page_id, captured_at, desktop, settings) VALUES (${page[url]}, ${tick()}, ${sql.json({ strategy, fullHeight: 5000 })}, ${sql.json(settings as never)}) RETURNING id`;
  if (decision === "approved") await sql.begin((tx) => approveCapture(tx, c.id as string, { label: "ana@blimp.test" }));
  else await sql.begin((tx) => settleRetakes(tx, c.id as string, decision, "Still blank below the hero."));
  return c.id as string;
}
const plan = async (now = new Date(), ignoreCooling = false) => planRetakes(await pagesToPlan(sql), await storeFailures(sql, now), now, { ignoreCooling });
const recipeOf = async (id: string) => (await sql`SELECT attempt, recipe, status, resolved_by, resolution_note FROM block_reviews WHERE id = ${id}`)[0];

test("a first retake is try 1: the recipe for what is wrong, and the places people marked over the page", async () => {
  // A popup marked over the hero: the middle of the box, 1,000 + (0.25 + 0.25) × 800 = 1,400px down, halfway across.
  const id = await retake(HOME, "blank", { regions: [{ x: 0.3, y: 0.25, w: 0.4, h: 0.5, element: "popup", issue: null, note: null }] });
  const pages = await pagesToPlan(sql);
  assert.deepEqual(pages.map((p) => [p.url, p.pageType, p.platform, p.failed.length, p.strategies]), [[HOME, "home", "shopify", 0, ["flow"]]]);
  const { pages: planned, people, cooling } = await plan();
  assert.deepEqual([people, cooling], [[], []]);
  assert.equal(planned.length, 1);
  assert.deepEqual({ ...planned[0], why: undefined }, {
    host: HOST, url: HOME, pageType: "home", platform: "shopify", attempt: 1, why: undefined, retakes: [id],
    recipe: { settleMs: 4000, scroll: "slow", imageWaitMs: 10_000, recheckOverlays: true, hideAt: [{ viewport: "desktop", x: 0.5, y: 1400 }] },
  });
  assert.match(planned[0].why, /^Blank, try 1: waits 4 s longer before scrolling, scrolls slowly, twice, waits up to 10 s for each block's pictures, looks for popups again before every block, hides what floats where people marked a popup or banner\.$/);
  assert.deepEqual(await recordPlan(sql, { pages: planned, people, cooling }), { planned: 1, escalated: 0 });
  const saved = await recipeOf(id);
  assert.equal(saved.attempt, 1);
  assert.deepEqual(saved.recipe, planned[0].recipe);
});

test("a try that did not work makes the next one stronger, and keeps what the first one did", async () => {
  const [first] = await sql`SELECT recipe FROM block_reviews WHERE action = 'retake' AND capture_key->>'url' = ${HOME}`;
  await answer(HOME, "retaken", first.recipe);
  // Sent for another retake from Incoming: no block, so the page as it is speaks for the cut.
  const id = await retake(HOME, "blank", { withBlock: false });
  assert.equal((await pageTries(sql, HOST, HOME)).length, 1);
  const { pages } = await plan();
  assert.equal(pages[0].attempt, 2);
  assert.deepEqual(pages[0].recipe, { settleMs: 10_000, scroll: "slow", imageWaitMs: 20_000, recheckOverlays: true, hideAt: [{ viewport: "desktop", x: 0.5, y: 1400 }] });
  assert.match(pages[0].why, /^Blank, try 2 \(one before did not work\): /);
  await recordPlan(sql, await plan());
  assert.equal((await recipeOf(id)).attempt, 2);
});

test("after two tries that did not work the page waits for a person, who can send it back for one more", async () => {
  const [second] = await sql`SELECT recipe FROM block_reviews WHERE action = 'retake' AND attempt = 2`;
  await answer(HOME, "rejected", second.recipe);
  const id = await retake(HOME, "blank");
  const outcome = await plan();
  assert.deepEqual(outcome.pages, []);
  assert.deepEqual(outcome.people, [{ host: HOST, url: HOME, failed: 2, retakes: [id] }]);
  assert.deepEqual(await recordPlan(sql, outcome), { planned: 0, escalated: 1 });
  const waiting = await recipeOf(id);
  assert.equal(waiting.status, "needs_person");
  assert.equal(waiting.resolved_by, RETAKE_RULES);
  assert.match(waiting.resolution_note, /^2 retakes of this page did not fix it, so this one waits for a person/);
  assert.deepEqual((await plan()).people, [], "no longer waiting for the crawler, so not planned again");

  // A person sends it back (the app sets the next try's number): it goes, with everything at its most.
  await sql`UPDATE block_reviews SET status = 'open', attempt = 3, resolved_by = NULL, resolved_at = NULL WHERE id = ${id}`;
  const again = await plan();
  assert.deepEqual(again.people, []);
  assert.equal(again.pages[0].attempt, 3);
  assert.equal(again.pages[0].recipe.settleMs, 12_000);
});

test("a store whose retakes keep failing waits a week before another page is retaken; --all plans it anyway", async () => {
  const now = new Date();
  const failures = (await storeFailures(sql, now)).get(HOST);
  assert.equal(failures?.failed, 2);
  await retake(MUG, "whole-page");
  const cooling = await plan(now);
  // The page a person sent back still goes; the product page waits until a week after the last failure.
  assert.deepEqual(cooling.pages.map((p) => p.url), [HOME]);
  assert.deepEqual(cooling.cooling.map((c) => [c.host, c.failed, c.pages, c.until]), [[HOST, 2, 1, new Date(failures!.last.getTime() + 7 * 24 * HOUR).toISOString()]]);
  const all = await plan(now, true);
  const mug = all.pages.find((p) => p.url === MUG)!;
  // Cut as Shopify sections and called a whole page: try the page's sections and tags instead.
  assert.deepEqual([mug.attempt, mug.recipe], [1, { cut: "semantic" }]);
  const later = await plan(new Date(failures!.last.getTime() + 8 * 24 * HOUR));
  assert.deepEqual(later.pages.map((p) => p.url).sort(), [HOME, MUG].sort());
});

test("a retake that worked teaches the store its recipe, and the page's count starts again", async () => {
  await recordPlan(sql, await plan(new Date(), true));
  const [third] = await sql`SELECT recipe FROM block_reviews WHERE action = 'retake' AND attempt = 3`;
  await answer(HOME, "approved", third.recipe);
  const [kept] = await sql`SELECT host, page_type, recipe, source, made_by, note, from_review FROM capture_recipes`;
  // Everything but the place on that one page.
  assert.deepEqual({ ...kept, note: undefined, from_review: undefined }, {
    host: HOST, page_type: "home", recipe: { settleMs: 12_000, scroll: "slow", imageWaitMs: 20_000, recheckOverlays: true }, source: "retake", made_by: "ana@blimp.test", note: undefined, from_review: undefined,
  });
  assert.match(kept.note, /^Kept from a retake of https:\/\/plan\.test\/ that worked \(try 3\): /);
  assert.ok(kept.from_review);
  assert.deepEqual(await pageTries(sql, HOST, HOME), []);
  // The next retake of a home page of the store starts from the store's recipe, at try 1.
  await retake(HOME, "sliver");
  const next = (await plan(new Date(), true)).pages.find((p) => p.url === HOME)!;
  assert.equal(next.attempt, 1);
  assert.deepEqual(next.recipe, { settleMs: 12_000, scroll: "slow", imageWaitMs: 20_000, recheckOverlays: true, minHeight: 160 });
});
