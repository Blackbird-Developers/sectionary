// npm test: a site retake that looks for new pages (lib/review-rules.ts RETAKE_REACH) reaches the crawler. The ask
// rides on the home page's retake (capture_key.explore); the database queues the retake like any other, and the plan
// gives the home page's try what to look for and the store's pages it has (web/src/server/retake-plan.ts, addExplore).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { addExplore, pagesToPlan, storeFailures } from "../../web/src/server/retake-plan.ts";
import { planRetakes } from "../../web/src/lib/recipes.ts";

let local: LocalDb;
let sql: postgres.Sql;
const HOST = "explore.test";
const HOME = "https://explore.test/";
const CART = "https://explore.test/cart";

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  const [site] = await sql`INSERT INTO sites (host, origin, platform) VALUES (${HOST}, 'https://explore.test', 'shopify') RETURNING id`;
  for (const [url, type, slug] of [[HOME, "home", "home"], [CART, "cart", "cart"]]) {
    await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${url}, ${type}, ${slug})`;
  }
});
after(async () => { await sql.end(); await local.stop(); });

const retake = async (url: string, explore?: string) => {
  const key = { host: HOST, url, viewport: "desktop", index: 0, top: 0, height: 0, type: "page", ...(explore ? { explore } : {}) };
  const [r] = await sql`INSERT INTO block_reviews (capture_key, scope, reviewer_kind, reviewer_label, action, issue, status)
    VALUES (${sql.json(key)}, 'page', 'person', 'ana@blimp.test', 'retake', 'whole-site', 'open') RETURNING id`;
  return r.id as string;
};

test("the home page's try carries what to look for and the pages the store has; other pages carry nothing", async () => {
  const home = await retake(HOME, "more");
  await retake(CART);
  const jobs = await sql`SELECT url, state FROM retake_jobs WHERE host = ${HOST} ORDER BY url`;
  assert.deepEqual(jobs.map((j) => [j.url, j.state]), [[HOME, "queued"], [CART, "queued"]].sort(), "the database queues it like any retake");
  const toPlan = await pagesToPlan(sql, [HOST]);
  const now = new Date();
  const plan = planRetakes(toPlan, await storeFailures(sql, now), now, { ignoreCooling: true });
  assert.equal(await addExplore(sql, toPlan, plan.pages), 1);
  const byUrl = new Map(plan.pages.map((p) => [p.url, p]));
  assert.equal(byUrl.get(HOME)?.explore, "more");
  assert.deepEqual(byUrl.get(HOME)?.known, [HOME, CART]);
  assert.deepEqual(byUrl.get(HOME)?.retakes, [home]);
  assert.equal(byUrl.get(CART)?.explore, undefined);
  assert.equal(byUrl.get(CART)?.known, undefined);
});

test("two asks on one home page, for shop pages and for landing pages, are one for the whole site", async () => {
  await retake(HOME, "landing");
  const toPlan = await pagesToPlan(sql, [HOST]);
  const now = new Date();
  const plan = planRetakes(toPlan, await storeFailures(sql, now), now, { ignoreCooling: true });
  await addExplore(sql, toPlan, plan.pages);
  assert.equal(plan.pages.find((p) => p.url === HOME)?.explore, "whole");
});
