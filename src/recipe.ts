// What the crawler is told to do differently for a store or a page (docs/CONTRACTS.md, "Recipes and retake
// plans"; migration 0030). The platform chooses the recipes (web/src/lib/recipes.ts) and writes them in
// two files:
//   npm run retakes -- --plan FILE   the pages to capture again, each with its recipe (npm run crawl -- --retakes FILE)
//   npm run recipes -- --out FILE    every store's recipe, for an ordinary crawl (npm run crawl -- --recipes FILE)
// This reads them and checks every field, the same limits as the platform's: a file is never trusted to
// be well formed, and what does not check out is left out rather than guessed at. The crawler applies a
// recipe in capture-page.ts (captureViewportInner) and records it in the manifest (captureSettings).
//
// The platform's rules are not imported: the crawler reads nothing of web/ but the contract's types.
import { readFile } from 'node:fs/promises';
import type { CaptureRecipe, CutWay, HidePoint, RecipeBook, RetakePlan, RetakePlanPage } from '../web/src/contracts/manifest.js';

export const CUT_WAYS: readonly CutWay[] = ['shopify-sections', 'semantic', 'flow'];
/** The most a recipe may ask for (RECIPE_LIMITS in web/src/lib/recipes.ts). */
export const LIMITS = { settleMs: 20_000, imageWaitMs: 20_000, minHeight: { min: 40, max: 400 }, hide: 20, selector: 200, hideAt: 12 } as const;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const ms = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.min(Math.round(v), max) : undefined);
const selector = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0 && s.trim().length <= LIMITS.selector && !/[{};<@]|\/\*/.test(s);

function points(value: unknown): HidePoint[] {
  if (!Array.isArray(value)) return [];
  const out: HidePoint[] = [];
  for (const p of value as Partial<HidePoint>[]) {
    if (!p || (p.viewport !== 'desktop' && p.viewport !== 'mobile') || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    out.push({ viewport: p.viewport, x: clamp(p.x, 0, 1), y: Math.max(0, Math.round(p.y)) });
  }
  return out.slice(0, LIMITS.hideAt);
}

/** A recipe, checked field by field. Anything else, or nothing, is the empty recipe: a capture as without one. */
export function checkRecipe(input: unknown): CaptureRecipe {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const r = input as Record<string, unknown>;
  const out: CaptureRecipe = {};
  const settle = ms(r.settleMs, LIMITS.settleMs);
  if (settle) out.settleMs = settle;
  if (r.scroll === 'slow') out.scroll = 'slow';
  const images = ms(r.imageWaitMs, LIMITS.imageWaitMs);
  if (images) out.imageWaitMs = images;
  if (r.recheckOverlays === true) out.recheckOverlays = true;
  const hide = Array.isArray(r.hide) ? [...new Set(r.hide.filter(selector).map((s) => s.trim()))].slice(0, LIMITS.hide) : [];
  if (hide.length) out.hide = hide;
  const at = points(r.hideAt);
  if (at.length) out.hideAt = at;
  if (CUT_WAYS.includes(r.cut as CutWay)) out.cut = r.cut as CutWay;
  if (typeof r.minHeight === 'number' && Number.isFinite(r.minHeight)) out.minHeight = clamp(Math.round(r.minHeight), LIMITS.minHeight.min, LIMITS.minHeight.max);
  return out;
}

export const isEmpty = (recipe: CaptureRecipe | null | undefined) => !recipe || Object.keys(recipe).length === 0;

/** The store's recipe for every page with the page type's own on top (mergeRecipes in web/src/lib/recipes.ts). */
function onTop(base: CaptureRecipe, top: CaptureRecipe): CaptureRecipe {
  const out: CaptureRecipe = { ...base };
  if (top.settleMs) out.settleMs = Math.max(out.settleMs ?? 0, top.settleMs);
  if (top.scroll) out.scroll = top.scroll;
  if (top.imageWaitMs) out.imageWaitMs = Math.max(out.imageWaitMs ?? 0, top.imageWaitMs);
  if (top.recheckOverlays) out.recheckOverlays = true;
  if (top.hide) out.hide = [...new Set([...(out.hide ?? []), ...top.hide])].slice(0, LIMITS.hide);
  if (top.hideAt) out.hideAt = [...(out.hideAt ?? []), ...top.hideAt].slice(0, LIMITS.hideAt);
  if (top.cut) out.cut = top.cut;
  if (top.minHeight) out.minHeight = Math.max(out.minHeight ?? 0, top.minHeight);
  return out;
}

const host = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase().replace(/^www\./, '') : '');

/**
 * The pages of a retake plan, checked: a page without a store or a web address is left out, and said why. The
 * address may be on another host than the store's name (a store that redirects files under its own name, as in
 * a crawl); the plan's pages come from captures the crawler made.
 */
export function checkPlan(json: unknown): { madeAt: string; pages: RetakePlanPage[]; dropped: string[] } {
  const plan = json as Partial<RetakePlan> | null;
  if (!plan || typeof plan !== 'object' || plan.version !== 1 || !Array.isArray(plan.pages)) throw new Error('not a retake plan (npm run retakes -- --plan FILE writes one: { version: 1, pages: [...] })');
  const madeAt = typeof plan.madeAt === 'string' && !Number.isNaN(Date.parse(plan.madeAt)) ? new Date(plan.madeAt).toISOString() : new Date(0).toISOString();
  const pages: RetakePlanPage[] = [];
  const dropped: string[] = [];
  const seen = new Set<string>();
  for (const raw of plan.pages as Partial<RetakePlanPage>[]) {
    const h = host(raw?.host);
    let url: URL | null = null;
    try {
      url = typeof raw?.url === 'string' ? new URL(raw.url) : null;
    } catch {
      url = null;
    }
    if (!h || !url || !/^https?:$/.test(url.protocol)) { dropped.push(`${String(raw?.url ?? '?')}: no store or no web address`); continue; }
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    pages.push({
      host: h, url: url.href, pageType: typeof raw.pageType === 'string' ? raw.pageType : 'other', platform: typeof raw.platform === 'string' ? raw.platform : null,
      attempt: typeof raw.attempt === 'number' && raw.attempt >= 1 ? Math.round(raw.attempt) : 1, why: typeof raw.why === 'string' ? raw.why.slice(0, 500) : '',
      recipe: checkRecipe(raw.recipe), retakes: Array.isArray(raw.retakes) ? raw.retakes.filter((id): id is string => typeof id === 'string') : [],
      // A home page's retake that also looks for new pages (src/discover.ts, pickChecked), with the pages the store has and their templates.
      ...(raw.explore === 'more' || raw.explore === 'landing' || raw.explore === 'whole'
        ? {
            explore: raw.explore,
            known: Array.isArray(raw.known) ? raw.known.filter((k): k is string => typeof k === 'string').slice(0, 5000) : [],
            knownTemplates: Array.isArray(raw.knownTemplates) ? raw.knownTemplates.filter((k): k is string => typeof k === 'string' && /^[a-z]+:[\w .-]{1,200}$/.test(k)).slice(0, 500) : [],
          }
        : {}),
    });
  }
  return { madeAt, pages, dropped };
}

export async function readPlan(file: string): Promise<{ madeAt: string; pages: RetakePlanPage[]; dropped: string[] }> {
  return checkPlan(JSON.parse(await readFile(file, 'utf8')));
}

/** A store recipe book, checked, by store: what recipeFor reads. */
export function checkBook(json: unknown): Map<string, { pageType: string | null; recipe: CaptureRecipe }[]> {
  const book = json as Partial<RecipeBook> | null;
  if (!book || typeof book !== 'object' || book.version !== 1 || !Array.isArray(book.recipes)) throw new Error('not a recipe book (npm run recipes -- --out FILE writes one: { version: 1, recipes: [...] })');
  const out = new Map<string, { pageType: string | null; recipe: CaptureRecipe }[]>();
  for (const raw of book.recipes as Partial<RecipeBook['recipes'][number]>[]) {
    const h = host(raw?.host);
    const recipe = checkRecipe(raw?.recipe);
    if (!h || isEmpty(recipe)) continue;
    // Places on one page belong to a retake, never to a whole store.
    delete recipe.hideAt;
    out.set(h, [...(out.get(h) ?? []), { pageType: typeof raw?.pageType === 'string' ? raw.pageType : null, recipe }]);
  }
  return out;
}

export async function readBook(file: string): Promise<Map<string, { pageType: string | null; recipe: CaptureRecipe }[]>> {
  return checkBook(JSON.parse(await readFile(file, 'utf8')));
}

/** The recipe for one page of a store: the store's for every page, with its page type's on top. Undefined when it has none. */
export function recipeFor(book: ReadonlyMap<string, readonly { pageType: string | null; recipe: CaptureRecipe }[]> | null, store: string, pageType: string): CaptureRecipe | undefined {
  const rows = book?.get(host(store));
  if (!rows?.length) return undefined;
  const every = rows.find((r) => r.pageType == null)?.recipe ?? {};
  const own = rows.find((r) => r.pageType === pageType)?.recipe ?? {};
  const out = onTop(every, own);
  return isEmpty(out) ? undefined : out;
}

/** The style rules that hide a recipe's elements: one rule per selector, so a selector the browser does not understand drops only itself. */
export const hideRules = (selectors: readonly string[]) => selectors.map((s) => `${s} { display: none !important; visibility: hidden !important; }`).join('\n');

/**
 * How much longer a viewport may take with this recipe (captureViewport's time limit): the waits it adds,
 * a slow scroll's ceiling, every block's pictures (at most a minute in all), and looking for popups again.
 */
export function recipeExtraMs(recipe: CaptureRecipe | undefined): number {
  if (!recipe) return 0;
  return Math.round((recipe.settleMs ?? 0) * 1.5) + (recipe.scroll === 'slow' ? SLOW_SCROLL_MS : 0) + (recipe.imageWaitMs ? IMAGE_WAIT_TOTAL_MS : 0) + (recipe.recheckOverlays ? 30_000 : 0) + (recipe.hideAt?.length ? 5_000 : 0);
}
/** The longest a slow scroll (both passes) may take. */
export const SLOW_SCROLL_MS = 45_000;
/** The most a recipe's picture waits may take, all the blocks of a viewport together. */
export const IMAGE_WAIT_TOTAL_MS = 60_000;

/** A recipe in a few words, for the crawl's own log lines. */
export function recipeWords(recipe: CaptureRecipe | undefined): string {
  if (isEmpty(recipe)) return 'no recipe';
  const r = recipe!;
  return [
    r.settleMs ? `settle ${r.settleMs}ms` : null, r.scroll === 'slow' ? 'slow scroll' : null, r.imageWaitMs ? `pictures ${r.imageWaitMs}ms` : null,
    r.recheckOverlays ? 'popups again' : null, r.hide?.length ? `hide ${r.hide.length}` : null, r.hideAt?.length ? `hide at ${r.hideAt.length} place(s)` : null,
    r.cut ? `cut ${r.cut}` : null, r.minHeight ? `min ${r.minHeight}px` : null,
  ].filter(Boolean).join(', ');
}
