// Store recipes (migration 0030): what the crawler does differently for a store, or for one type of its
// pages (the contract's CaptureRecipe, docs/CONTRACTS.md; the rules in web/src/lib/recipes.ts).
//
// A recipe comes from a page retake that worked: when its new capture is approved, the recipe it was
// made with (but the places on that one page) becomes the store's for that type of page
// (web/src/server/recapture.ts). A person can set one too, for what no retake learns, such as an
// element of the store to hide on every page. npm run retakes puts the store's recipe under every
// retake of its pages; an ordinary crawl uses them when it is given the file --out writes.
//
//   npm run recipes                                   every store's recipe, in words
//   npm run recipes -- --host brand.com               one store's
//   npm run recipes -- --out recipes.json             write them all for an ordinary crawl, then from the
//                                                     repository root: npm run crawl -- --recipes <that file> …
//   npm run recipes -- --set brand.com [--type product] --by <name> [--note <why>] settle=4000 scroll=slow
//       images=10000 overlays=yes hide=".promo-popup,#chat-launcher" cut=semantic min=160
//                                                     set one by hand: it replaces the store's (or the type's)
//                                                     recipe. Each part is optional:
//         settle=<ms>      wait this much longer once the page has loaded (at most 20000)
//         scroll=slow      scroll slowly, twice
//         images=<ms>      wait up to this long for each block's pictures (at most 20000)
//         overlays=yes     look for popups again before every block
//         hide=<css>       hide these elements, selectors separated by commas
//         cut=<way>        cut pages by shopify-sections, semantic or flow
//         min=<px>         leave out blocks thinner than this
//   npm run recipes -- --clear brand.com [--type product]   remove one
// Environment: DATABASE_URL (platform/.env).

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import type { CaptureRecipe, RecipeBook } from "../../web/src/contracts/manifest.ts";
import { cleanRecipe, CUT_WAYS, isCut, isEmptyRecipe, recipeLine, RECIPE_LIMITS } from "../../web/src/lib/recipes.ts";
import { storeRecipes } from "../../web/src/server/retake-plan.ts";

const PARTS = ["settle", "scroll", "images", "overlays", "hide", "cut", "min"] as const;

/** A recipe from `key=value` words (see the top of this file), or what is wrong with them. */
export function parseRecipe(words: readonly string[]): { recipe: CaptureRecipe } | { error: string } {
  const raw: Record<string, unknown> = {};
  for (const word of words) {
    const at = word.indexOf("=");
    const key = at > 0 ? word.slice(0, at).trim().toLowerCase() : "";
    const value = at > 0 ? word.slice(at + 1).trim() : "";
    if (!(PARTS as readonly string[]).includes(key)) return { error: `"${word}": say ${PARTS.map((p) => `${p}=…`).join(", ")}` };
    const ms = Number(value);
    if (key === "settle" || key === "images") {
      const max = key === "settle" ? RECIPE_LIMITS.settleMs : RECIPE_LIMITS.imageWaitMs;
      if (!Number.isFinite(ms) || ms < 1 || ms > max) return { error: `${key}= takes milliseconds, from 1 to ${max}` };
      raw[key === "settle" ? "settleMs" : "imageWaitMs"] = ms;
    } else if (key === "scroll") {
      if (value !== "slow") return { error: "scroll= takes slow" };
      raw.scroll = "slow";
    } else if (key === "overlays") {
      if (!/^(yes|no)$/i.test(value)) return { error: "overlays= takes yes or no" };
      if (/^yes$/i.test(value)) raw.recheckOverlays = true;
    } else if (key === "hide") {
      const selectors = value.split(",").map((s) => s.trim()).filter(Boolean);
      const kept = cleanRecipe({ hide: selectors }).hide ?? [];
      const dropped = selectors.filter((s) => !kept.includes(s));
      if (dropped.length) return { error: `hide=: not a selector the crawler can use: ${dropped.join(", ")}` };
      raw.hide = kept;
    } else if (key === "cut") {
      if (!isCut(value)) return { error: `cut= takes ${CUT_WAYS.join(", ")}` };
      raw.cut = value;
    } else if (key === "min") {
      if (!Number.isFinite(ms) || ms < RECIPE_LIMITS.minHeight.min || ms > RECIPE_LIMITS.minHeight.max) return { error: `min= takes pixels, from ${RECIPE_LIMITS.minHeight.min} to ${RECIPE_LIMITS.minHeight.max}` };
      raw.minHeight = ms;
    }
  }
  const recipe = cleanRecipe(raw);
  return isEmptyRecipe(recipe) ? { error: "say what the recipe does: settle=, scroll=, images=, overlays=, hide=, cut= or min=" } : { recipe };
}

/** The file an ordinary crawl reads (npm run crawl -- --recipes FILE). */
export function recipeBook(stores: ReadonlyMap<string, readonly { pageType: string | null; recipe: CaptureRecipe }[]>, madeAt: Date): RecipeBook {
  return {
    version: 1, madeAt: madeAt.toISOString(),
    recipes: [...stores].flatMap(([host, rows]) => rows.filter((r) => !isEmptyRecipe(r.recipe)).map((r) => ({ host, pageType: r.pageType, recipe: r.recipe }))),
  };
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const type = option("type")?.trim() || null;
    const set = option("set")?.trim().toLowerCase();
    const clear = option("clear")?.trim().toLowerCase();
    if (set) {
      const by = option("by")?.trim();
      if (!by) throw new Error("--by <name> is required: a recipe says who set it");
      const taken = new Set(["--set", "--type", "--by", "--note"].flatMap((f) => { const i = args.indexOf(f); return i >= 0 ? [i, i + 1] : []; }));
      const parsed = parseRecipe(args.filter((_, i) => !taken.has(i)));
      if ("error" in parsed) throw new Error(parsed.error);
      const note = option("note")?.trim() || "Set by hand.";
      await sql`INSERT INTO capture_recipes (host, page_type, recipe, source, note, made_by)
        VALUES (${set}, ${type}, ${sql.json(parsed.recipe as never)}, 'person', ${note}, ${by})
        ON CONFLICT (host, (coalesce(page_type, ''))) DO UPDATE SET recipe = EXCLUDED.recipe, source = 'person', note = EXCLUDED.note,
          made_by = EXCLUDED.made_by, from_review = NULL, updated_at = now()`;
      console.log(`${set}${type ? ` (${type} pages)` : ""}: ${recipeLine(parsed.recipe)}.`);
      return;
    }
    if (clear) {
      const gone = (await sql`DELETE FROM capture_recipes WHERE host = ${clear} AND coalesce(page_type, '') = ${type ?? ""}`).count;
      console.log(gone ? `Removed the recipe of ${clear}${type ? ` for ${type} pages` : ""}.` : `${clear} has no recipe${type ? ` for ${type} pages` : ""}.`);
      return;
    }
    const host = option("host")?.trim().toLowerCase();
    const stores = await storeRecipes(sql, host ? [host] : undefined);
    const out = option("out");
    if (out) {
      const book = recipeBook(stores, new Date());
      await writeFile(resolve(out), JSON.stringify(book, null, 2) + "\n");
      console.log(`Wrote ${book.recipes.length} recipe(s) of ${stores.size} store(s) to ${resolve(out)}. From the repository root:\n  npm run crawl -- --recipes ${resolve(out)} …`);
      return;
    }
    if (!stores.size) { console.log(host ? `${host} has no recipe.` : "No store has a recipe yet."); return; }
    for (const [h, rows] of stores) {
      console.log(`\n${h}`);
      for (const r of rows) console.log(`  ${r.pageType ?? "every page"}: ${recipeLine(r.recipe)}\n    ${r.source === "person" ? "set by" : "learned from a retake, approved by"} ${r.madeBy}, ${r.updatedAt.slice(0, 10)}${r.note ? `. ${r.note}` : ""}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
