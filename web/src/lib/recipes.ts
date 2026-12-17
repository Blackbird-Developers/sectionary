// Retake recipes (migration 0030): what the crawler does differently on a page retake, chosen by what
// is wrong with the page and by how many tries at it did not work, and when a person takes over.
//
// npm run retakes plans the waiting page retakes (planRetakes, with the facts web/src/server/retake-plan.ts
// reads) and hands each page to the crawler with a recipe (CaptureRecipe, docs/CONTRACTS.md):
//   blank             wait longer, scroll slower and wait longer for each block's pictures;
//                     then longer still, and look for popups before every block
//   overlay           look for popups before every block; then wait longer before looking
//   whole-page,       cut the page another way than the captures people complained about; then the
//   cut-mid-section   way left (its Shopify sections only on a Shopify store)
//   sliver            leave out strips thinner than 160px; then 240px
//   anything else     scroll slower and look for popups before every block; then wait longer too
// Where people marked a popup or a banner over a block, every try hides what floats there (hideAt).
// A try keeps what the tries before it did, and the store's own recipe (capture_recipes) is under all
// of it. Tries are counted since the page's last retake that worked. After MAX_ATTEMPTS that did not,
// the page waits for a person, who can send it back for one more try; a store whose retakes keep
// failing is retaken less often (cooldownDays).
//
// A retake that worked teaches its store: its recipe, without the places on that one page, becomes the
// store's recipe for that type of page (learned, kept by web/src/server/recapture.ts).
//
// Pure, like review-rules.ts beside it: the app, the platform's scripts and the tests read it. The
// crawler cannot import it (it reads the contract's types only) and checks what it is handed itself
// (src/recipe.ts).

import type { CaptureRecipe, CutWay, HidePoint, RetakePlanPage } from "../contracts/manifest.ts";
import { issueLabel, type ReviewRegion } from "./review-rules.ts";

/** How many tries at a page may fail before its retake waits for a person. */
export const MAX_ATTEMPTS = 2;

/** Who escalates a retake to a person, as resolved_by says. */
export const RETAKE_RULES = "retake rules";

/** The ways the crawler can cut a page into blocks, in the order a retake tries them. */
export const CUT_WAYS: readonly CutWay[] = ["shopify-sections", "semantic", "flow"];
const CUT_WORDS: Record<CutWay, string> = { "shopify-sections": "its Shopify sections", semantic: "its sections and page tags", flow: "the page's own rows" };
export const isCut = (value: unknown): value is CutWay => CUT_WAYS.includes(value as CutWay);

/** The most a recipe may ask for. */
export const RECIPE_LIMITS = { settleMs: 20_000, imageWaitMs: 20_000, minHeight: { min: 40, max: 400 }, hide: 20, selector: 200, hideAt: 12 } as const;

/** A store whose retakes failed this often in COOLING.days waits before it is retaken again (cooldownDays). */
export const COOLING = { days: 30, from: 2, stepDays: 7, maxDays: 28 } as const;

const DAY = 86_400_000;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const wait = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.min(Math.round(v), max) : undefined);

/** A selector a person may give: no braces, semicolons, comments or at-rules, so it can only ever be a selector in the crawler's style rule. */
const goodSelector = (s: string) => s.length > 0 && s.length <= RECIPE_LIMITS.selector && !/[{};<@]|\/\*/.test(s);

function cleanPoints(value: unknown): HidePoint[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: HidePoint[] = [];
  for (const p of value as Partial<HidePoint>[]) {
    if (!p || (p.viewport !== "desktop" && p.viewport !== "mobile") || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const point: HidePoint = { viewport: p.viewport, x: Math.round(clamp(p.x, 0, 1) * 10_000) / 10_000, y: Math.max(0, Math.round(p.y)) };
    // Two marks on the same popup are one place.
    const key = `${point.viewport}:${Math.round(point.x * 20)}:${Math.round(point.y / 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(point);
  }
  return out.slice(0, RECIPE_LIMITS.hideAt);
}

/** A recipe, checked: only the fields the contract has, each within its limits. Anything else reads as an empty recipe. */
export function cleanRecipe(input: unknown): CaptureRecipe {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const r = input as Record<string, unknown>;
  const out: CaptureRecipe = {};
  const settle = wait(r.settleMs, RECIPE_LIMITS.settleMs);
  if (settle) out.settleMs = settle;
  if (r.scroll === "slow") out.scroll = "slow";
  const images = wait(r.imageWaitMs, RECIPE_LIMITS.imageWaitMs);
  if (images) out.imageWaitMs = images;
  if (r.recheckOverlays === true) out.recheckOverlays = true;
  const hide = Array.isArray(r.hide) ? [...new Set(r.hide.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(goodSelector))].slice(0, RECIPE_LIMITS.hide) : [];
  if (hide.length) out.hide = hide;
  const points = cleanPoints(r.hideAt);
  if (points.length) out.hideAt = points;
  if (isCut(r.cut)) out.cut = r.cut;
  if (typeof r.minHeight === "number" && Number.isFinite(r.minHeight)) out.minHeight = clamp(Math.round(r.minHeight), RECIPE_LIMITS.minHeight.min, RECIPE_LIMITS.minHeight.max);
  return out;
}

export const isEmptyRecipe = (recipe: CaptureRecipe | null | undefined) => !recipe || Object.keys(recipe).length === 0;

/**
 * Recipes one on top of another, the later on top: the longer wait, any "yes", every selector and place
 * to hide, the thicker smallest block, and the later cut (a try that cuts another way replaces the one
 * before).
 */
export function mergeRecipes(...recipes: (CaptureRecipe | null | undefined)[]): CaptureRecipe {
  const out: CaptureRecipe = {};
  for (const raw of recipes) {
    const r = cleanRecipe(raw);
    if (r.settleMs) out.settleMs = Math.max(out.settleMs ?? 0, r.settleMs);
    if (r.scroll) out.scroll = r.scroll;
    if (r.imageWaitMs) out.imageWaitMs = Math.max(out.imageWaitMs ?? 0, r.imageWaitMs);
    if (r.recheckOverlays) out.recheckOverlays = true;
    if (r.hide) out.hide = [...new Set([...(out.hide ?? []), ...r.hide])].slice(0, RECIPE_LIMITS.hide);
    if (r.hideAt) out.hideAt = cleanPoints([...(out.hideAt ?? []), ...r.hideAt]);
    if (r.cut) out.cut = r.cut;
    if (r.minHeight) out.minHeight = Math.max(out.minHeight ?? 0, r.minHeight);
  }
  return out;
}

/** A recipe in words, for the retake list, the review queue and the learner: "waits 4 s longer before scrolling, scrolls slowly…". */
export function recipeLine(recipe: CaptureRecipe | null | undefined): string {
  const r = cleanRecipe(recipe);
  const s = (ms: number) => `${Math.round(ms / 100) / 10} s`;
  const places = r.hideAt?.length ?? 0;
  const parts = [
    r.settleMs ? `waits ${s(r.settleMs)} longer before scrolling` : null,
    r.scroll === "slow" ? "scrolls slowly, twice" : null,
    r.imageWaitMs ? `waits up to ${s(r.imageWaitMs)} for each block's pictures` : null,
    r.recheckOverlays ? "looks for popups again before every block" : null,
    places ? `hides what floats where people marked ${places === 1 ? "a popup or banner" : `${places} popups or banners`}` : null,
    r.hide?.length ? `hides ${r.hide.join(", ")}` : null,
    r.cut ? `cuts the page by ${CUT_WORDS[r.cut]}` : null,
    r.minHeight ? `leaves out strips under ${r.minHeight}px` : null,
  ].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(", ") : "nothing different";
}

/** The store's recipe for one type of its pages: the one for every page, with the type's own on top. Null when it has none. */
export function recipeFor(rows: readonly { pageType: string | null; recipe: unknown }[], pageType: string | null): CaptureRecipe | null {
  const every = rows.find((r) => r.pageType == null)?.recipe as CaptureRecipe | undefined;
  const own = pageType ? (rows.find((r) => r.pageType === pageType)?.recipe as CaptureRecipe | undefined) : undefined;
  const out = mergeRecipes(every, own);
  return isEmptyRecipe(out) ? null : out;
}

/** What a recipe that worked teaches its store: all of it but the places on that one page. Null when that leaves nothing. */
export function learned(recipe: unknown): CaptureRecipe | null {
  const rest = { ...cleanRecipe(recipe) };
  delete rest.hideAt;
  return isEmptyRecipe(rest) ? null : rest;
}

/** The cut a capture used (captures.<viewport>.strategy), without "+refine". Null when it is not one of the ways. */
export function cutOf(strategy: string | null | undefined): CutWay | null {
  const way = (strategy ?? "").replace(/\+refine$/, "");
  return isCut(way) ? way : null;
}

/**
 * A marked part that is something covering the shot: marked as an overlay, a popup with nothing else
 * said about it, or a banner on a retake asked for an overlay. A banner marked only to name it, or a
 * popup marked as blank or cut off, is not.
 */
export const coversShot = (r: Pick<ReviewRegion, "element" | "issue">, issue: string | null) =>
  r.issue === "overlay" || (r.element === "popup" && r.issue == null) || (r.element === "banner" && r.issue == null && issue === "overlay");

/**
 * Where on the page the parts people marked as covering the shot were (coversShot): the middle of each,
 * across as a fraction of the width and down in pixels, from the block's place (its capture_key). Parts
 * carried from a capture before (`earlier`) are left out: their block may have moved.
 */
export function hidePoints(regions: unknown, key: { viewport?: unknown; top?: unknown; height?: unknown } | null, issue: string | null): HidePoint[] {
  if (!Array.isArray(regions) || !key || typeof key.top !== "number" || typeof key.height !== "number") return [];
  const viewport = key.viewport === "mobile" ? "mobile" : "desktop";
  const { top, height } = key;
  return cleanPoints(
    (regions as ReviewRegion[])
      .filter((r) => r && !r.earlier && [r.x, r.y, r.w, r.h].every((n) => typeof n === "number") && coversShot(r, issue))
      .map((r) => ({ viewport, x: r.x + r.w / 2, y: top + (r.y + r.h / 2) * height })),
  );
}

const STEPS: Partial<Record<string, CaptureRecipe[]>> = {
  blank: [{ scroll: "slow", settleMs: 4000, imageWaitMs: 10_000 }, { scroll: "slow", settleMs: 10_000, imageWaitMs: 20_000, recheckOverlays: true }],
  overlay: [{ recheckOverlays: true }, { recheckOverlays: true, settleMs: 8000 }],
  sliver: [{ minHeight: 160 }, { minHeight: 240 }],
};
const ANY_ISSUE: CaptureRecipe[] = [{ scroll: "slow", settleMs: 4000, recheckOverlays: true }, { scroll: "slow", settleMs: 10_000, imageWaitMs: 10_000, recheckOverlays: true }];
/** Past the ladder (a person sent the page back): everything that waits or looks again, at its most. */
const LAST_RESORT: CaptureRecipe = { scroll: "slow", settleMs: 12_000, imageWaitMs: 20_000, recheckOverlays: true };
const CUT_ISSUES: readonly string[] = ["whole-page", "cut-mid-section"];

/**
 * What a try adds for an issue, after `failed` tries that did not work. A cut issue takes the first way
 * not tried yet (`tried`: the cuts of the captures complained about and of the tries before); with none
 * left it falls back to waiting and looking again like any other issue.
 */
export function nextStep(issue: string | null, failed: number, tried: readonly (CutWay | null)[], platform: string | null): CaptureRecipe {
  if (issue && CUT_ISSUES.includes(issue)) {
    const way = CUT_WAYS.find((w) => !tried.includes(w) && (w !== "shopify-sections" || platform === "shopify"));
    if (way) return { cut: way };
  }
  const steps = STEPS[issue ?? ""] ?? ANY_ISSUE;
  return steps[failed] ?? mergeRecipes(steps[steps.length - 1], LAST_RESORT);
}

/** How long a store waits before its retakes go to the crawler again, for its failed tries in the last COOLING.days: none under two, then a week per failure, at most four. */
export const cooldownDays = (failed: number) => (failed < COOLING.from ? 0 : Math.min(COOLING.maxDays, COOLING.stepDays * (failed - COOLING.from + 1)));

/** Why a page's retake waits for a person, as its resolution note says. */
export const escalationNote = (failed: number) =>
  `${failed} retakes of this page did not fix it, so this one waits for a person: send it back to the crawler for one more try, or close it if the page cannot be captured better.`;

/** One page with retakes waiting, and what planning it needs (web/src/server/retake-plan.ts reads it). */
export type PageToPlan = {
  host: string;
  url: string;
  pageType: string;
  platform: string | null;
  /** Its retakes waiting for the crawler (status 'open'), oldest first. attempt: set once planned, or by a person who sent it back. */
  retakes: { id: string; issue: string | null; attempt: number | null; regions: unknown; key: { viewport?: unknown; top?: unknown; height?: unknown; explore?: unknown } | null }[];
  /** The tries at the page that did not work since its last that did, oldest first, with the recipe each was given. */
  failed: { recipe: CaptureRecipe | null }[];
  /** How the captures people complained about were cut (captures.<viewport>.strategy), this time and before. */
  strategies: (string | null)[];
  /** The store's recipe for this type of page (recipeFor). */
  store: CaptureRecipe | null;
};

/** A store's failed tries in the last COOLING.days, and when the last one was. */
export type StoreFailures = { failed: number; last: Date };

export type RetakePlanResult = {
  pages: RetakePlanPage[];
  /** Pages whose tries ran out: their retakes wait for a person (escalationNote). */
  people: { host: string; url: string; failed: number; retakes: string[] }[];
  /** Stores whose retakes keep failing: how many pages wait, and until when. */
  cooling: { host: string; failed: number; until: string; pages: number }[];
};

/**
 * The plan for the waiting retakes, page by page: which try each is, and its recipe; which pages wait for
 * a person instead; which stores wait. A retake a person sent back after the tries ran out (its attempt
 * past the failed ones) goes once more, cooling or not. `ignoreCooling` plans every store.
 */
export function planRetakes(pages: readonly PageToPlan[], stores: ReadonlyMap<string, StoreFailures>, now: Date, opts: { ignoreCooling?: boolean } = {}): RetakePlanResult {
  const out: RetakePlanResult = { pages: [], people: [], cooling: [] };
  const cooling = new Map<string, RetakePlanResult["cooling"][number]>();
  for (const p of pages) {
    if (!p.retakes.length) continue;
    const failed = p.failed.length;
    const ids = p.retakes.map((r) => r.id);
    const sentBack = p.retakes.some((r) => r.attempt != null && r.attempt > failed);
    if (failed >= MAX_ATTEMPTS && !sentBack) {
      out.people.push({ host: p.host, url: p.url, failed, retakes: ids });
      continue;
    }
    const store = stores.get(p.host);
    const days = store ? cooldownDays(store.failed) : 0;
    const until = store && days ? new Date(store.last.getTime() + days * DAY) : null;
    if (until && until > now && !opts.ignoreCooling && !(failed >= MAX_ATTEMPTS && sentBack)) {
      const c = cooling.get(p.host) ?? { host: p.host, failed: store!.failed, until: until.toISOString(), pages: 0 };
      c.pages++;
      cooling.set(p.host, c);
      continue;
    }
    // The newest retake that says what is wrong speaks for the page.
    const issue = [...p.retakes].reverse().find((r) => r.issue)?.issue ?? null;
    const points = p.retakes.flatMap((r) => hidePoints(r.regions, r.key, r.issue ?? issue));
    const tried = [...p.strategies.map(cutOf), ...p.failed.map((f) => cleanRecipe(f.recipe).cut ?? null)];
    const step = mergeRecipes(nextStep(issue, failed, tried, p.platform), points.length ? { recheckOverlays: true, hideAt: points } : null);
    const recipe = mergeRecipes(p.store, ...p.failed.map((f) => f.recipe), step);
    const attempt = failed + 1;
    const why = `${issue ? issueLabel(issue) : "Retake"}, try ${attempt}${failed ? ` (${failed === 1 ? "one" : failed} before did not work)` : ""}: ${recipeLine(step)}.`;
    out.pages.push({ host: p.host, url: p.url, pageType: p.pageType, platform: p.platform, attempt, why, recipe, retakes: ids });
  }
  out.cooling = [...cooling.values()];
  return out;
}
