// Planning page retakes for the crawler (migration 0030), and the store recipes they leave behind.
//
// The rules are in lib/recipes.ts (planRetakes): which try at its page a retake is, the recipe that
// try gets, when a page waits for a person and when a store waits. This reads what they need:
//   - the retakes waiting for the crawler (action 'retake', status 'open'), page by page;
//   - each page's tries that did not work since its last that did (outcome 'failed', migration 29),
//     one per capture that answered them, with the recipe each was given;
//   - how the captures people complained about were cut, so a cut issue tries another way;
//   - the store's recipe for the page's type (capture_recipes);
//   - each store's failed tries in the last 30 days.
// npm run retakes (platform/src/retakes.ts) prints the plan and, with --plan, writes it for the crawler
// and records it here (recordPlan). The app asks pageTries when a retake opens (a page whose tries ran
// out waits for a person at once) and when a person sends one back for one more try.
//
// Shared with the platform's scripts: relative imports with their extension only, no "@/".

import type postgres from "postgres";
import type { CaptureRecipe, RetakePlanPage } from "../contracts/manifest.ts";
import { isRetakeExplore, joinExplore, type RetakeExplore } from "../lib/review-rules.ts";
import {
  cleanRecipe, COOLING, escalationNote, isEmptyRecipe, recipeFor, RETAKE_RULES,
  type PageToPlan, type RetakePlanResult, type StoreFailures,
} from "../lib/recipes.ts";

/** A connection or a transaction: either can read and write here. */
type Q = postgres.ISql;

/** A text[] literal, written the way pgArray (server/db.ts) writes one. */
const textArray = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
const recipeOf = (value: unknown): CaptureRecipe | null => {
  const r = cleanRecipe(value);
  return isEmptyRecipe(r) ? null : r;
};

/** One try at a page that did not work: the recipe it was given, and how the capture complained about and the one it made were cut. */
export type FailedTry = { recipe: CaptureRecipe | null; strategies: (string | null)[]; at: Date };

/**
 * A page's tries that did not work since its last retake that worked, oldest first. One per capture that
 * answered them: two retakes of the page that one capture answered are one try.
 */
export async function pageTries(q: Q, host: string, url: string): Promise<FailedTry[]> {
  const rows = await q`SELECT DISTINCT ON (coalesce(r.answer_capture_id::text, r.id::text)) r.recipe, r.updated_at,
      CASE WHEN r.capture_key->>'viewport' = 'mobile' THEN bc.mobile->>'strategy' ELSE bc.desktop->>'strategy' END AS complained,
      CASE WHEN r.capture_key->>'viewport' = 'mobile' THEN ac.mobile->>'strategy' ELSE ac.desktop->>'strategy' END AS answered
    FROM block_reviews r
    LEFT JOIN blocks b ON b.id = r.block_id LEFT JOIN captures bc ON bc.id = b.capture_id
    LEFT JOIN captures ac ON ac.id = r.answer_capture_id
    WHERE r.action = 'retake' AND r.outcome = 'failed' AND r.capture_key->>'host' = ${host} AND r.capture_key->>'url' = ${url}
      AND r.created_at > coalesce((SELECT max(w.created_at) FROM block_reviews w WHERE w.action = 'retake' AND w.outcome = 'worked'
        AND w.capture_key->>'host' = ${host} AND w.capture_key->>'url' = ${url}), '-infinity'::timestamptz)
    ORDER BY coalesce(r.answer_capture_id::text, r.id::text), (r.recipe IS NULL), r.updated_at`;
  return rows
    .map((r) => ({ recipe: recipeOf(r.recipe), strategies: [r.complained as string | null, r.answered as string | null], at: new Date(r.updated_at as string | Date) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** Each store's failed tries in the last COOLING.days before `now` (one per capture that answered them), and the last one's time. */
export async function storeFailures(q: Q, now: Date): Promise<Map<string, StoreFailures>> {
  const rows = await q`SELECT capture_key->>'host' AS host, count(DISTINCT coalesce(answer_capture_id::text, id::text))::int AS failed, max(updated_at) AS last
    FROM block_reviews
    WHERE action = 'retake' AND outcome = 'failed' AND updated_at > ${now}::timestamptz - make_interval(days => ${COOLING.days}) AND updated_at <= ${now}::timestamptz
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.host as string, { failed: r.failed as number, last: new Date(r.last as string | Date) }]));
}

/** Every store recipe, by store (capture_recipes). */
export async function storeRecipes(q: Q, hosts?: readonly string[]): Promise<Map<string, { pageType: string | null; recipe: CaptureRecipe; source: string; note: string | null; madeBy: string; updatedAt: string }[]>> {
  const rows = await q`SELECT host, page_type, recipe, source, note, made_by, updated_at FROM capture_recipes
    ${hosts ? q`WHERE host = ANY(${textArray(hosts)}::text[])` : q``} ORDER BY host, page_type NULLS FIRST`;
  const out = new Map<string, { pageType: string | null; recipe: CaptureRecipe; source: string; note: string | null; madeBy: string; updatedAt: string }[]>();
  for (const r of rows) {
    const list = out.get(r.host as string) ?? [];
    list.push({ pageType: (r.page_type as string | null) ?? null, recipe: cleanRecipe(r.recipe), source: r.source as string, note: (r.note as string | null) ?? null, madeBy: r.made_by as string, updatedAt: new Date(r.updated_at as string | Date).toISOString() });
    out.set(r.host as string, list);
  }
  return out;
}

/**
 * The pages with retakes waiting for the crawler, with everything planRetakes needs about each. `hosts`
 * keeps only those stores. Oldest retake first, page by page in the order their first retake came.
 */
export async function pagesToPlan(q: Q, hosts?: readonly string[]): Promise<PageToPlan[]> {
  const rows = await q`SELECT r.id, r.capture_key, r.issue, r.attempt, r.regions,
      CASE WHEN r.capture_key->>'viewport' = 'mobile' THEN bc.mobile->>'strategy' ELSE bc.desktop->>'strategy' END AS complained
    FROM block_reviews r LEFT JOIN blocks b ON b.id = r.block_id LEFT JOIN captures bc ON bc.id = b.capture_id
    WHERE r.action = 'retake' AND r.status = 'open' ORDER BY r.created_at, r.id`;
  const wanted = hosts ? new Set(hosts) : null;
  const pages = new Map<string, PageToPlan>();
  for (const r of rows) {
    const key = r.capture_key as { host?: string; url?: string; viewport?: unknown; top?: unknown; height?: unknown; explore?: unknown };
    if (!key?.host || !key.url || (wanted && !wanted.has(key.host))) continue;
    const id = `${key.host}\n${key.url}`;
    const page = pages.get(id) ?? { host: key.host, url: key.url, pageType: "other", platform: null, retakes: [], failed: [], strategies: [], store: null };
    page.retakes.push({ id: r.id as string, issue: (r.issue as string | null) ?? null, attempt: (r.attempt as number | null) ?? null, regions: r.regions, key });
    page.strategies.push((r.complained as string | null) ?? null);
    pages.set(id, page);
  }
  const recipes = await storeRecipes(q, [...new Set([...pages.values()].map((p) => p.host))]);
  for (const page of pages.values()) {
    const [facts] = await q`SELECT p.type, s.platform, lc.desktop->>'strategy' AS desktop, lc.mobile->>'strategy' AS mobile
      FROM pages p JOIN sites s ON s.id = p.site_id LEFT JOIN captures lc ON lc.id = p.live_capture_id
      WHERE s.host = ${page.host} AND p.url = ${page.url} LIMIT 1`;
    if (facts) {
      page.pageType = (facts.type as string | null) ?? "other";
      page.platform = (facts.platform as string | null) ?? null;
      // A retake asked without a block (from Incoming, of the whole page) complains about the page as it is.
      const mobile = page.retakes[0].key?.viewport === "mobile";
      if (page.strategies.every((s) => !s)) page.strategies.push(((mobile ? facts.mobile : facts.desktop) as string | null) ?? null);
    }
    const tries = await pageTries(q, page.host, page.url);
    page.failed = tries.map((t) => ({ recipe: t.recipe }));
    page.strategies.push(...tries.flatMap((t) => t.strategies));
    page.store = recipeFor(recipes.get(page.host) ?? [], page.pageType);
  }
  return [...pages.values()];
}

/**
 * Write a plan down: each planned page's retakes get the try's number and its recipe, and the pages whose
 * tries ran out wait for a person (status 'needs_person', escalationNote). Only retakes still waiting for
 * the crawler change.
 */
export async function recordPlan(sql: postgres.Sql, plan: RetakePlanResult): Promise<{ planned: number; escalated: number }> {
  return sql.begin(async (tx) => {
    let planned = 0;
    let escalated = 0;
    for (const p of plan.pages) {
      planned += (await tx`UPDATE block_reviews SET attempt = ${p.attempt}, recipe = ${tx.json(p.recipe as never)}, updated_at = now()
        WHERE id = ANY(${textArray(p.retakes)}::uuid[]) AND action = 'retake' AND status = 'open'`).count;
    }
    for (const p of plan.people) {
      escalated += (await tx`UPDATE block_reviews SET status = 'needs_person', resolved_by = ${RETAKE_RULES}, resolved_by_id = NULL, resolved_at = now(),
          resolution_note = ${escalationNote(p.failed)}, updated_at = now()
        WHERE id = ANY(${textArray(p.retakes)}::uuid[]) AND action = 'retake' AND status = 'open'`).count;
    }
    return { planned, escalated };
  }) as Promise<{ planned: number; escalated: number }>;
}

/**
 * The planned pages whose retakes also look for new pages (a site retake's reach, lib/review-rules.ts RETAKE_REACH):
 * each gets what to look for, the store's pages it has already, so the crawler captures only new ones, and the
 * templates of its collection and product pages, so it takes no new one built the same way. A template is the number
 * Shopify's newer themes put in every section's id (shopify-section-template--27844559667294__main), which the blocks
 * keep (blocks.element_id); other stores' pages name none, and the crawler compares how the pages are built instead,
 * reading a few of the store's own again for it (src/discover.ts, buildOf).
 * `pages` is what pagesToPlan read; the planned pages are changed in place.
 */
export async function addExplore(q: Q, pages: readonly PageToPlan[], planned: RetakePlanPage[]): Promise<number> {
  const asked = new Map<string, RetakeExplore>();
  for (const p of pages) {
    let explore: RetakeExplore | null = null;
    for (const r of p.retakes) if (isRetakeExplore(r.key?.explore)) explore = joinExplore(explore, r.key.explore);
    if (explore) asked.set(`${p.host}\n${p.url}`, explore);
  }
  let n = 0;
  for (const page of planned) {
    const explore = asked.get(`${page.host}\n${page.url}`);
    if (!explore) continue;
    const known = await q`SELECT p.url FROM pages p JOIN sites s ON s.id = p.site_id WHERE s.host = ${page.host} ORDER BY p.url`;
    const templates = await q`SELECT DISTINCT substring(b.element_id from 'template--([0-9]+)__') AS id
      FROM pages p JOIN sites s ON s.id = p.site_id JOIN captures c ON c.page_id = p.id JOIN blocks b ON b.capture_id = c.id
      WHERE s.host = ${page.host} AND p.type IN ('product', 'collection', 'collection-list') AND b.element_id ~ 'template--[0-9]+__'
      ORDER BY 1`;
    page.explore = explore;
    page.known = known.map((r) => r.url as string);
    page.knownTemplates = templates.map((r) => `shopify:${r.id as string}`);
    n += 1;
  }
  return n;
}
