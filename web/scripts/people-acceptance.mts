// Shoppers' personal data acceptance (docs/SHOPPER-DATA.md, migration 0039), deterministic:
//
//   npm run people:acceptance                          # from web/: a made-up store page with reviews and testimonials
//   npm run people:acceptance -- ../_tmp/blur-check/blurred   # also every capture under a folder (npm run blur-check makes one)
//
// A throwaway Postgres (PGlite, platform/src/local-db.ts) with every migration. The real importer (npm run import) reads a
// store page made here, with reviewers' names, a handle and health details in it, plus any captures given; the captures
// are approved (npm run approve). Then, with the app's own code in process:
//
//  1. the importer stored the reviews and testimonials blocks as layout notes: no name, handle or review sentence; a block
//     it cannot tell (a vague name, no review words) becomes a note when the AI tagger names it;
//  2. the store's own heading was kept, a reviewer's title was not;
//  3. a reviewer correcting a block's type to reviews (any other path) leaves no page text on it (migration 0039);
//  4. an old row that still holds page text (written before any of this) reaches nobody: not the blocks API, not a
//     search for a reviewer's name, not the block detail, not the MCP, not the brief;
//  5. npm run scrub-people counts it on a dry run, and --write turns it into a note and takes the name out of search_terms.
// Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");
const extra = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => resolve(process.cwd(), a));

const local = await startLocalDb();
Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", PLAN_GATES: "off", AUTH_ENCRYPTION_KEY: "acceptance-key", DESIGN_REBUILD_DELAY_MS: "3600000" });

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const rows = async <T,>(text: string, params: unknown[] = []) => (await local.db.query<T>(text, params)).rows;
const one = async <T,>(text: string, params: unknown[] = []) => (await rows<T>(text, params))[0];

// The people in the made-up page: none of these may come back from anywhere.
const PEOPLE = ["Priya", "Okonkwo", "Henrik", "Lindqvist", "priya.makes", "eczema", "pregnancy", "Marguerite"];
const REVIEWS = "Customer Reviews 4.8 out of 5 Based on 1,204 reviews Write a review Sort by Most recent " +
  "Priya Okonkwo Verified Buyer 03/11/2026 ★★★★★ Cleared my eczema in two weeks! Was this helpful? " +
  "Henrik Lindqvist Verified Buyer 02/11/2026 ★★★★ Gentle enough during my pregnancy @priya.makes Load more";
const TESTIMONIALS = "What our customers say “The only serum my skin likes” — Marguerite B. “Changed my routine” — Henrik L.";

async function madeUpStore(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "people-acceptance-"));
  const page = join(dir, "glow.test", "products-serum");
  await mkdir(page, { recursive: true });
  const block = (index: number, typeHint: string, text: string, headline: string | null, extra: Record<string, unknown> = {}) => ({
    ref: `b${index}`, index, typeHint, parentType: null, tag: "section", id: null, classes: null, top: index * 600, height: 600, width: 1440,
    text, textLength: text.length, headline, buttons: 2, images: 3, videos: 0, bg: "rgb(255, 255, 255)", viewport: "desktop", file: null, ...extra,
  });
  const manifest = {
    site: { host: "glow.test", origin: "https://glow.test", platform: "shopify", theme: null, builder: null, apps: ["Judge.me"], currency: "USD", locale: "en-US" },
    page: { url: "https://glow.test/products/serum", type: "product", slug: "products-serum", capturedAt: "2026-12-09T10:00:00.000Z", title: "Glow serum" },
    viewports: { desktop: { file: "desktop.jpg", width: 1440, fullHeight: 3600, strategy: "shopify-sections", status: 200, ms: 1000 } },
    blocks: [
      block(1, "main-product", "Glow serum $40 Add to cart Rated 4.8 out of 5 (1,204 reviews)", "Glow serum"),
      block(2, "judgeme-reviews", REVIEWS, "Customer Reviews"),
      block(3, "testimonial-slider", TESTIMONIALS, "“The only serum my skin likes”"),
      block(4, "image-with-text", "Made in Copenhagen by our founder", "Our story"),
      block(5, "section", "Henrik Lindqvist Verified Buyer 01/12/2026 Great product, would buy again", null),
      block(6, "footer", "© 2026 Glow. Privacy policy", null),
    ],
  };
  await writeFile(join(page, "manifest.json"), JSON.stringify(manifest));
  return dir;
}

const leaks = (s: unknown) => PEOPLE.filter((p) => JSON.stringify(s ?? "").toLowerCase().includes(p.toLowerCase()));

try {
  const store = await madeUpStore();
  for (const dir of [store, ...extra]) {
    const out = (await run("npm", ["run", "-s", "import", "--", dir], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
    console.log(`imported ${dir}: ${out.trim().split("\n").find((l) => l.startsWith("Done:")) ?? out.trim().split("\n").pop()}`);
  }
  await run("npm", ["run", "-s", "approve", "--", "--all", "--by", "acceptance", "--apply"], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  await local.db.query("SELECT refresh_wall_shown()").catch(() => {});

  // ------------------------------------------------------------ 1-2. the importer
  const stored = await rows<{ block_index: number; type_hint: string; text: string; headline: string | null }>(
    "SELECT b.block_index, b.type_hint, b.text, b.headline FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.url='https://glow.test/products/serum' ORDER BY b.block_index");
  const at = (i: number) => stored.find((b) => b.block_index === i)!;
  check("1. reviews block stored as a layout note", at(2).text.startsWith("Section layout: reviews.") && leaks(at(2).text).length === 0, at(2).text);
  check("1. testimonials block stored as a layout note", at(3).text.startsWith("Section layout: testimonials.") && leaks(at(3).text).length === 0, at(3).text);
  // Block 5 has a vague theme name and no review words (no "out of 5", no "write a review"), so neither the importer nor the
  // rule tagger can tell; the AI tagger names it later, and naming it a reviews block replaces its text (applyOutcome, and the
  // 0039 trigger beneath it). Stood in for here by setting the type the way the tagger's UPDATE does.
  check("1. a reviews block with no review words keeps its text at import (left to the AI tagger)", at(5).text.startsWith("Henrik"), at(5).text);
  await local.db.query("UPDATE blocks b SET block_type='product-reviews', tag_source='ai' FROM captures c, pages p WHERE c.id=b.capture_id AND p.id=c.page_id AND p.url='https://glow.test/products/serum' AND b.block_index=5");
  const named = await one<{ text: string }>("SELECT b.text FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.url='https://glow.test/products/serum' AND b.block_index=5");
  check("1. once the tagger names it a reviews block, its text becomes a note", named!.text.startsWith("Section layout: reviews.") && leaks(named).length === 0, named!.text);
  check("1. other blocks are stored as captured", at(1).text.startsWith("Glow serum $40") && at(4).text === "Made in Copenhagen by our founder");
  check("2. the store's own heading is kept", at(2).headline === "Customer Reviews", String(at(2).headline));
  check("2. a quoted line as heading is dropped", at(3).headline === null, String(at(3).headline));
  for (const dir of extra) {
    const raw = await one<{ n: number }>(`SELECT count(*)::int AS n FROM blocks WHERE (block_type IN ('product-reviews','testimonials','ugc-gallery') OR type_hint ~* 'review|testimonial|instagram|ugc') AND text <> '' AND NOT starts_with(text, 'Section layout:')`);
    check(`1. captures under ${dir}: no review or customer block keeps page text`, raw!.n === 0, `${raw!.n} block(s)`);
  }

  // ------------------------------------------------------------ 3. the trigger
  const footer = await one<{ id: string }>("SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.url='https://glow.test/products/serum' AND b.block_index=6");
  await local.db.query("UPDATE blocks SET text=$1, block_type='product-reviews', tag_source='manual' WHERE id=$2", [REVIEWS, footer!.id]);
  const corrected = await one<{ text: string; headline: string | null }>("SELECT text, headline FROM blocks WHERE id=$1", [footer!.id]);
  check("3. a type corrected to reviews by hand leaves no page text (migration 0039)", corrected!.text.startsWith("Section layout: reviews.") && leaks(corrected).length === 0, corrected!.text);

  // ------------------------------------------------------------ 4. an old row reaches nobody
  const old = await one<{ id: string }>("SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.url='https://glow.test/products/serum' AND b.block_index=2");
  await local.db.query("ALTER TABLE blocks DISABLE TRIGGER blocks_people_text");
  await local.db.query("UPDATE blocks SET text=$1, headline='Life changing!', ai_description=$2, block_type='product-reviews' WHERE id=$3",
    [REVIEWS, 'Review list quoting "Cleared my eczema" by @priya.makes', old!.id]);
  await local.db.query("ALTER TABLE blocks ENABLE TRIGGER blocks_people_text");
  await local.db.query("REFRESH MATERIALIZED VIEW search_terms");
  await local.db.query("SELECT refresh_wall_shown()").catch(() => {});

  const base = "http://app.test";
  const blocksRoute = await import("@/app/api/blocks/route");
  const blockRoute = await import("@/app/api/blocks/[id]/route");
  const { database } = await import("@/server/db");
  const { byIds } = await import("@/server/mcp/data");
  const { findBlock } = await import("@/server/blocks");
  const { briefUserText, templateBrief } = await import("@/server/brief");
  let asked = 0;
  const get = async (path: string) => (await blocksRoute.GET(new Request(`${base}${path}${path.includes("?") ? "&" : "?"}t=${++asked}`))).json();

  const wall = await get("/api/blocks?limit=200&vp=desktop");
  const mine = (wall.items ?? wall.blocks ?? []).find((b: { id: string }) => b.id === old!.id);
  check("4. the blocks API holds the block but none of its people", Boolean(mine) && leaks(mine).length === 0, mine ? leaks(mine).join(",") : "block not on the wall");
  const search = await get("/api/blocks?limit=50&q=Okonkwo");
  check("4. a search for a reviewer's name sends none of their words back", leaks(search.items ?? search.blocks ?? []).length === 0, leaks(search).join(","));
  const detail = await (await blockRoute.GET(new Request(`${base}/api/blocks/${old!.id}`), { params: Promise.resolve({ id: old!.id }) })).json();
  check("4. the block detail (text, headline, description, outline)", leaks(detail).length === 0 && !/eczema/.test(String(detail.description)), leaks(detail).join(","));
  const mcp = await byIds(database(), [old!.id], base, true);
  check("4. the MCP's full block", mcp.length === 1 && leaks(mcp).length === 0, leaks(mcp).join(","));
  const block = await findBlock(old!.id, base);
  const prompts = block ? [briefUserText(block, "claude-code"), templateBrief(block, "designer"), templateBrief(block, "cursor")] : [];
  check("4. the brief's prompt and its template", prompts.length === 3 && leaks(prompts).length === 0, leaks(prompts).join(","));

  // ------------------------------------------------------------ 5. the backfill
  const dry = (await run("npm", ["run", "-s", "scrub-people"], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
  check("5. scrub-people dry run counts the old row and writes nothing", /product-reviews/.test(dry) && (await one<{ text: string }>("SELECT text FROM blocks WHERE id=$1", [old!.id]))!.text === REVIEWS);
  await run("npm", ["run", "-s", "scrub-people", "--", "--write"], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  const after = await one<{ text: string; headline: string | null; ai_description: string }>("SELECT text, headline, ai_description FROM blocks WHERE id=$1", [old!.id]);
  check("5. --write turns it into a note, drops the reviewer's title and cleans the description", after!.text.startsWith("Section layout: reviews.") && after!.headline === null && leaks(after).length === 0, JSON.stringify(after));
  const terms = await rows<{ term: string }>("SELECT term FROM search_terms WHERE term IN ('okonkwo', 'lindqvist', 'eczema', 'priya')");
  check("5. no reviewer's name is left in the search vocabulary", terms.length === 0, terms.map((t) => t.term).join(","));
} catch (e) {
  failed++;
  console.error("FAIL  acceptance stopped:", (e as Error).message);
} finally {
  await local.stop();
}
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
