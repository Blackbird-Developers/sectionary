// npm test (web): an approved capture replaces its page everywhere (migration 0045), on a throwaway Postgres with every
// migration (platform/src/local-db.ts). The rule lives in the database; these check it directly:
//   page_match_key       one page under several addresses (locale prefix, query string, trailing slash, case);
//   refresh_live_capture only the newest approved capture of those addresses is live, and a takedown brings the older back;
//   live_block_for       an old block id stands for the block in its place in the live capture, or for nothing;
//   follow_board_items   boards move to the blocks in their place; two items landing on one block become one, keeping its note.
// The routes on top of it (redirects, boards, search, the MCP, the time machine) are checked end to end in
// scripts/review-acceptance.mts, section 27.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startLocalDb } from "../../../platform/src/local-db.ts";

type Local = Awaited<ReturnType<typeof startLocalDb>>;
let local: Local;
const q = async <T,>(text: string, params: unknown[] = []) => (await local.db.query<T>(text, params)).rows;
const one = async <T,>(text: string, params: unknown[] = []) => (await q<T>(text, params))[0];

before(async () => { local = await startLocalDb(); });
after(async () => { await local?.stop(); });

test("page_match_key: one page under its other addresses, and nothing more", async () => {
  const key = async (url: string) => (await one<{ k: string }>("SELECT page_match_key($1) AS k", [url]))!.k;
  assert.equal(await key("https://skims.com/"), "/");
  assert.equal(await key("https://skims.com/en-ie"), "/");
  assert.equal(await key("https://skims.com/en-ie/products/x?variant=1"), "/products/x");
  assert.equal(await key("https://skims.com/products/x/"), "/products/x");
  assert.equal(await key("https://shop.test/fr_ca/Collections//All#top"), "/collections/all");
  assert.equal(await key("https://shop.test/us/products/y"), "/products/y");
  assert.equal(await key("https://store.dji.com/shop/camera-drones?from=store_footer"), "/shop/camera-drones");
  // Not a language or a market: kept.
  assert.equal(await key("https://shop.test/go/x"), "/go/x");
  assert.equal(await key("https://shop.test/eng/x"), "/eng/x");
  assert.notEqual(await key("https://shop.test/products/a"), await key("https://shop.test/products/b"));
});

/** A store with one page under three addresses, a capture of each (oldest first), and two blocks per capture. */
async function store(host: string) {
  const [site] = await q<{ id: string }>("INSERT INTO sites (host, origin) VALUES ($1, $2) RETURNING id", [host, `https://${host}`]);
  const page = async (url: string) => (await one<{ id: string }>("INSERT INTO pages (site_id, url, type, slug) VALUES ($1, $2, 'product', 'x') RETURNING id", [site.id, url]))!.id;
  const capture = async (pageId: string, at: string) => (await one<{ id: string }>(
    "INSERT INTO captures (page_id, captured_at, review_status) VALUES ($1, $2, 'pending') RETURNING id", [pageId, at]))!.id;
  const block = async (captureId: string, index: number, type: string, top: number) => (await one<{ id: string }>(
    `INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, buttons, images, videos, background)
     VALUES ($1, $2, $3, 'desktop', $4, $5, 300, 1280, '', 0, 0, 0, 0, '#fff') RETURNING id`, [captureId, `r${index}`, index, type, top]))!.id;
  const pages = { plain: await page(`https://${host}/products/x`), locale: await page(`https://${host}/en-ie/products/x`), query: await page(`https://${host}/en-ie/products/x?ref=1`) };
  const caps = { plain: await capture(pages.plain, "2026-12-01T10:00:00Z"), locale: await capture(pages.locale, "2026-12-05T10:00:00Z"), query: await capture(pages.query, "2026-12-09T10:00:00Z") };
  const blocks = {
    plain: { hero: await block(caps.plain, 0, "hero", 0), reviews: await block(caps.plain, 1, "product-reviews", 300) },
    locale: { hero: await block(caps.locale, 0, "hero", 0), reviews: await block(caps.locale, 1, "product-reviews", 300) },
    // The newest has no reviews section where the old one had it.
    query: { hero: await block(caps.query, 0, "hero", 0), faq: await block(caps.query, 1, "faq", 300) },
  };
  return { site: site.id, pages, caps, blocks };
}
const approve = (id: string) => q("SELECT set_capture_status($1::uuid, 'approved', 'test', NULL, NULL)", [id]);
const reject = (id: string) => q("SELECT set_capture_status($1::uuid, 'rejected', 'test', NULL, 'no')", [id]);
const liveOf = async (pageId: string) => (await one<{ id: string | null }>("SELECT live_capture_id AS id FROM pages WHERE id=$1", [pageId]))!.id;
const drift = async () => (await one<{ n: number }>("SELECT live_capture_drift() AS n"))!.n;

test("refresh_live_capture: the newest approved capture of a page's addresses is the only live one", async () => {
  const s = await store("replace-rule.test");
  await approve(s.caps.plain);
  assert.equal(await liveOf(s.pages.plain), s.caps.plain);
  await approve(s.caps.query);
  // The newer capture under another address replaces the old one: one live page, the old address has none.
  assert.deepEqual([await liveOf(s.pages.plain), await liveOf(s.pages.locale), await liveOf(s.pages.query)], [null, null, s.caps.query]);
  // An older capture approved late is history: nothing moves.
  await approve(s.caps.locale);
  assert.deepEqual([await liveOf(s.pages.plain), await liveOf(s.pages.locale), await liveOf(s.pages.query)], [null, null, s.caps.query]);
  // Taking the newest down brings back the newest left, whichever address it is under.
  await reject(s.caps.query);
  assert.deepEqual([await liveOf(s.pages.plain), await liveOf(s.pages.locale), await liveOf(s.pages.query)], [null, s.caps.locale, null]);
  await reject(s.caps.locale);
  assert.equal(await liveOf(s.pages.plain), s.caps.plain);
  assert.equal(await drift(), 0);
  // The stores whose live pages moved are listed for a design rebuild (migration 0027).
  assert.ok(await one("SELECT 1 FROM design_stale WHERE site_id=$1", [s.site]));
});

test("a page that moves to another address leaves its group, and the group is refreshed", async () => {
  const s = await store("replace-move.test");
  await approve(s.caps.plain);
  await approve(s.caps.query);
  assert.equal(await liveOf(s.pages.plain), null);
  await q("UPDATE pages SET url=$2 WHERE id=$1", [s.pages.query, "https://replace-move.test/products/other"]);
  // Now a page of its own: both are live.
  assert.equal(await liveOf(s.pages.query), s.caps.query);
  assert.equal(await liveOf(s.pages.plain), s.caps.plain);
  assert.equal(await drift(), 0);
});

test("live_block_for: an old block stands for the block in its place, or for nothing", async () => {
  const s = await store("replace-blocks.test");
  await approve(s.caps.plain);
  const forId = async (id: string) => (await one<{ id: string | null }>("SELECT live_block_for($1) AS id", [id]))!.id;
  assert.equal(await forId(s.blocks.plain.hero), s.blocks.plain.hero, "a live block stands for itself");
  await approve(s.caps.query);
  assert.equal(await forId(s.blocks.plain.hero), s.blocks.query.hero, "same section in the new capture");
  assert.equal(await forId(s.blocks.plain.reviews), null, "the new capture has no reviews section");
  assert.equal(await forId(s.blocks.locale.hero), s.blocks.query.hero, "a capture never live follows too");
});

test("follow_board_items: boards move to the blocks in their place, one item per block, notes kept", async () => {
  const s = await store("replace-boards.test");
  await approve(s.caps.plain);
  await approve(s.caps.locale);
  const [board] = await q<{ id: string }>("INSERT INTO boards (name, share_slug) VALUES ('b', 'replace-boards') RETURNING id");
  const add = (blockId: string, position: number, note: string | null) =>
    q("INSERT INTO board_items (board_id, block_id, position, note) VALUES ($1, $2, $3, $4)", [board.id, blockId, position, note]);
  // Two heroes of two older captures (both land on the new hero), and a reviews block with no place in the new capture.
  await add(s.blocks.plain.hero, 0, null);
  await add(s.blocks.locale.hero, 1, "the second one");
  await add(s.blocks.plain.reviews, 2, null);
  await approve(s.caps.query);
  const changed = (await one<{ n: number }>("SELECT follow_board_items($1) AS n", [s.pages.query]))!.n;
  const items = await q<{ block_id: string; note: string | null; position: number }>("SELECT block_id, note, position FROM board_items WHERE board_id=$1 ORDER BY position", [board.id]);
  assert.equal(changed, 2, "one moved, one merged into it");
  assert.deepEqual(items.map((i) => i.block_id), [s.blocks.query.hero, s.blocks.plain.reviews]);
  assert.equal(items[0].note, "the second one", "the item with a note is the one kept");
  // Run again: nothing left to do.
  assert.equal((await one<{ n: number }>("SELECT follow_board_items($1) AS n", [s.pages.plain]))!.n, 0);
});
