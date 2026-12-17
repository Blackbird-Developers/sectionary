// npm test: shoppers' personal data in stored blocks (docs/SHOPPER-DATA.md, PD-02 to PD-04). The importer's scrub
// is pure; the trigger of migration 0039 and the tagger's own scrub run against a real Postgres (PGlite).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import type { ManifestAbVersion, ManifestBlock } from "../../web/src/contracts/manifest.js";
import { isLayoutNote } from "../../web/src/lib/people-data.ts";
import { scrubManifest } from "./people-scrub.js";
import { storedPeopleKind, tallyBlock } from "./scrub-people.js";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { applyOutcome, recordBatch } from "./tagger-store.js";
import { customIdOf } from "./tagging.js";
import { validateTags, type BlockTags } from "./taxonomy.js";

const REVIEWS = "Customer Reviews 4.9 out of 5 Based on 312 reviews Write a review Sarah K. Verified Buyer 01/12/2026 ★★★★★ " +
  "This cream fixed my psoriasis! Tom Baker Verified Buyer 28/11/2026 ★★★★★ Great for my son @tombaker";

const block = (over: Partial<ManifestBlock>): ManifestBlock => ({
  ref: "r0", index: 0, typeHint: "main-product", parentType: null, tag: "section", id: null, classes: null, top: 0, height: 600, width: 1440,
  text: "Add to cart", textLength: 11, headline: null, buttons: 1, images: 1, videos: 0, bg: "#fff", viewport: "desktop", file: "blocks/d-00.jpg", ...over,
});

test("the importer stores a reviews block found by its section name as a layout note", () => {
  const blocks = [
    block({ ref: "a", index: 0, typeHint: "main-product", text: "Serum $40 Add to cart", headline: "The serum" }),
    block({ ref: "b", index: 1, typeHint: "judgeme-reviews", text: REVIEWS, headline: "Customer Reviews", images: 4, outline: [{ type: "heading", text: "Sarah K.", children: [{ type: "button", text: "Tom" }] }] as never }),
    block({ ref: "c", index: 2, typeHint: "footer", text: "© 2026 Brand" }),
  ];
  const versions: ManifestAbVersion[] = [{ tool: "intelligems", experimentId: "e", variationId: "v", viewport: "desktop", ref: "b", captured: true, file: "v.jpg", width: 1, height: 1, text: REVIEWS }];
  const out = scrubManifest(blocks, versions, "product", "brand.com");
  assert.equal(out.scrubbed, 1);
  assert.equal(out.blocks[0].text, "Serum $40 Add to cart", "other blocks are as captured");
  assert.ok(isLayoutNote(out.blocks[1].text));
  for (const w of ["Sarah", "Tom", "psoriasis", "son", "tombaker"]) assert.ok(!out.blocks[1].text.includes(w), `${w} is gone`);
  assert.equal(out.blocks[1].headline, "Customer Reviews");
  assert.equal(out.blocks[1].textLength, 11, "the length stays a number from the page");
  assert.deepEqual(out.blocks[1].outline, [{ type: "heading", children: [{ type: "button" }] }], "the outline loses its words");
  assert.equal(out.abVersions[0].text, out.blocks[1].text, "its A/B version picture carries the note too");
});

test("the importer also catches a reviews block the theme gave a vague name, from the rule tagger", () => {
  const vague = block({ ref: "x", index: 5, typeHint: "section", text: REVIEWS, top: 3000 });
  const out = scrubManifest([block({}), vague, block({ ref: "z", index: 8 })], [], "product", "brand.com");
  assert.ok(isLayoutNote(out.blocks[1].text));
});

test("the backfill counts what it finds without printing it", () => {
  const t = { blocks: 0, notes: 0, withText: 0, name: 0, handle: 0, sensitive: 0, verified: 0, photos: 0 };
  tallyBlock(t, { text: REVIEWS, headline: null, images: 3 });
  tallyBlock(t, { text: "Section layout: reviews.", headline: null, images: 3 });
  assert.deepEqual(t, { blocks: 2, notes: 1, withText: 1, name: 1, handle: 1, sensitive: 1, verified: 1, photos: 1 });
  const row = { block_type: null, type_hint: "section", page_type: "product", block_index: 5, last_index: 8, top: 3000, height: 600, text: REVIEWS, headline: null, buttons: 1, images: 1, videos: 0 };
  assert.equal(storedPeopleKind(row), "product-reviews");
  assert.equal(storedPeopleKind({ ...row, block_type: "faq" }), null, "a type someone gave wins");
});

test("the tagger takes quotes and handles out of a people section's description, and only there", () => {
  const answer = (block_type: string, description: string) => ({
    block_type, page_role: "social-proof", style_tags: ["minimal"], industry: "beauty-skincare", description, patterns: [], has_price: false, has_reviews: true, has_video: false,
  });
  const r = validateTags(answer("testimonials", 'Carousel of quotes like "Best cream ever" by @sarahk'));
  assert.ok(r.ok && r.tags.description === "Carousel of quotes like quoted text by a handle");
  const h = validateTags(answer("hero", 'Hero with "Shop now" button'));
  assert.ok(h.ok && h.tags.description === 'Hero with "Shop now" button');
});

// ---------------------------------------------------------------- against Postgres

let local: LocalDb;
let sql: postgres.Sql;
let captureId: string;
const insertBlock = async (index: number, typeHint: string, text: string, headline: string | null = null) => {
  const [b] = await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, top, height, width, text, text_length, headline, buttons, images, videos, background, image_key)
    VALUES (${captureId}, ${`b${index}`}, ${index}, 'desktop', ${typeHint}, ${index * 500}, 500, 1440, ${text}, ${text.length}, ${headline}, 2, 4, 0, '#fff', ${`/x/${index}.webp`}) RETURNING id`;
  return b.id as string;
};

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 2, prepare: false, onnotice: () => {} });
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES ('brand.com', 'https://brand.com') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, 'https://brand.com/products/x', 'product', 'products-x') RETURNING id`;
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at, review_status) VALUES (${page.id}, now(), 'approved') RETURNING id`;
  captureId = capture.id;
});
after(async () => { await sql?.end(); await local?.stop(); });

test("migration 0039: any path that gives a block a people type leaves no page text on it", async () => {
  const id = await insertBlock(0, "section", REVIEWS, "Life changing!");
  // A reviewer correcting the type by hand (web/src/server/reviews.ts) knows nothing of notes.
  await sql`UPDATE blocks SET block_type = 'product-reviews', tag_source = 'manual' WHERE id = ${id}`;
  const [b] = await sql`SELECT text, headline FROM blocks WHERE id = ${id}`;
  assert.equal(b.text, "Section layout: reviews. 4 images, 2 buttons.");
  assert.equal(b.headline, null);
  // A full note written by the importer or the backfill is kept as it is.
  const note = "Section layout: reviews. rated 4.9 out of 5; star ratings.";
  await sql`UPDATE blocks SET text = ${note} WHERE id = ${id}`;
  assert.equal((await sql`SELECT text FROM blocks WHERE id = ${id}`)[0].text, note);
  // Other types and empty texts are left alone.
  const hero = await insertBlock(1, "hero", "Big sale", "Shop now");
  await sql`UPDATE blocks SET block_type = 'hero' WHERE id = ${hero}`;
  assert.equal((await sql`SELECT text FROM blocks WHERE id = ${hero}`)[0].text, "Big sale");
  const empty = await insertBlock(2, "section", "");
  await sql`UPDATE blocks SET block_type = 'ugc-gallery' WHERE id = ${empty}`;
  assert.equal((await sql`SELECT text FROM blocks WHERE id = ${empty}`)[0].text, "");
});

test("the AI tagger stores a full layout note when it calls a block reviews", async () => {
  const id = await insertBlock(3, "section", REVIEWS, "Customer Reviews");
  const customId = customIdOf(id);
  await recordBatch(sql, { id: "msgbatch_people", runLabel: "default", model: "m", estimatedUsd: 0.01 }, [{ blockId: id, customId, inputHash: "h", estimatedUsd: 0.01 }]);
  const tags: BlockTags = {
    block_type: "product-reviews", page_role: "social-proof", style_tags: ["minimal"], industry: "beauty-skincare",
    description: "Review list with star summary and photo reviews", patterns: [], has_price: false, has_reviews: true, has_video: false,
  };
  await applyOutcome(sql, "msgbatch_people", customId, { status: "succeeded", tags, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }, 0.01, "m");
  const [b] = await sql`SELECT text, headline, block_type FROM blocks WHERE id = ${id}`;
  assert.equal(b.block_type, "product-reviews");
  assert.match(b.text, /^Section layout: reviews\. rated 4\.9 out of 5; 312 reviews in total;/);
  assert.ok(!/Sarah|Tom|psoriasis/.test(b.text));
  assert.equal(b.headline, "Customer Reviews");
});
