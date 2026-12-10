// npm test (web): shoppers' personal data never leaves through the blocks API, the MCP or the brief
// (docs/SHOPPER-DATA.md, PD-05). The rules are tested here on their own; the readers are checked by reading
// their source, so a new query that sends block text without the rules fails this test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  cleanDescription, hintLooksLikePeople, isLayoutNote, layoutNote, peopleKind, safeHeadline, scrubPeople, shownDescription, shownHeadline, shownText,
} from "../lib/people-data.ts";

const REVIEWS = "Customer Reviews 4.8 out of 5 Based on 1,204 reviews Write a review Sort by Most recent " +
  "Jane D. Verified Buyer 03/11/2026 ★★★★★ Cleared my eczema in two weeks! Was this helpful? " +
  "Mark Thompson Verified Buyer 02/11/2026 ★★★★ Love it, my wife is pregnant and uses it daily @markt_88 Load more";
const counts = { images: 6, videos: 0, buttons: 3 };

test("a reviews block is stored as a note in fixed words: no name, handle or review sentence comes through", () => {
  const note = layoutNote("product-reviews", REVIEWS, counts);
  assert.ok(isLayoutNote(note));
  assert.match(note, /^Section layout: reviews\. rated 4\.8 out of 5; 1,204 reviews in total; about 2 reviews shown; star ratings; verified badges; photo reviews;/);
  assert.match(note, /write-a-review button/);
  assert.match(note, /1 social handle shown/);
  for (const word of ["Jane", "Mark", "Thompson", "eczema", "pregnant", "wife", "markt_88", "Cleared"]) assert.ok(!note.includes(word), `${word} is not in the note`);
});

test("scrubbing keeps an empty text empty and leaves other blocks as they are", () => {
  const base = { typeHint: "main-product", text: "Add to cart $20", headline: "The serum", images: 1, videos: 0, buttons: 1, host: "brand.com" };
  assert.deepEqual(scrubPeople(base), { text: "Add to cart $20", headline: "The serum", kind: null });
  const empty = scrubPeople({ ...base, typeHint: "judgeme-reviews", text: "  " });
  assert.equal(empty.text, "  ");
  const reviews = scrubPeople({ ...base, typeHint: "judgeme-reviews", text: REVIEWS, headline: "Customer Reviews" });
  assert.ok(isLayoutNote(reviews.text));
  assert.equal(reviews.headline, "Customer Reviews");
  assert.equal(scrubPeople({ ...base, typeHint: "x", blockType: "testimonials", text: reviews.text }).text, reviews.text, "a note stays the note");
});

test("which blocks are people sections: the tagger's type first, the theme's name before it has one", () => {
  assert.equal(peopleKind("product-reviews", "hero"), "product-reviews");
  assert.equal(peopleKind("testimonials", null), "testimonials");
  assert.equal(peopleKind("ugc-gallery", ""), "ugc-gallery");
  assert.equal(peopleKind("hero", "reviews"), null, "a block a tagger or person typed otherwise is that type");
  assert.equal(peopleKind("team", "team"), null, "founders and staff stay out (owner's question 2)");
  assert.equal(peopleKind(null, "testimonial-slider"), "testimonials");
  assert.equal(peopleKind(null, "instafeed-part"), "ugc-gallery");
  assert.equal(peopleKind(null, "okendo-reviews-widget"), "product-reviews");
  assert.equal(hintLooksLikePeople("product-preview"), false, "a preview is not a review");
  assert.equal(peopleKind(null, "image-with-text"), null);
});

test("a headline is kept only when it is the store's own heading", () => {
  assert.equal(safeHeadline("Customer Reviews", "brand.com"), "Customer Reviews");
  assert.equal(safeHeadline("Loved by 10,000+ customers", "brand.com"), "Loved by 10,000+ customers");
  assert.equal(safeHeadline("Follow us @brand_official", "brand.com"), "Follow us @brand_official");
  assert.equal(safeHeadline("Follow @jane.doe", "brand.com"), null, "someone else's handle");
  assert.equal(safeHeadline("“Best serum I've ever used”", "brand.com"), null, "a quote");
  assert.equal(safeHeadline("Jane D. loved it", "brand.com"), null, "a name");
  assert.equal(safeHeadline("Verified Buyer", "brand.com"), null);
  assert.equal(safeHeadline("Life changing!", "brand.com"), null, "a review title, not a heading");
  assert.equal(safeHeadline(null, "brand.com"), null);
});

test("an AI description of a people section loses quotes and handles", () => {
  assert.equal(cleanDescription('Review list with "Cleared my eczema" headline quote and stars'), "Review list with quoted text headline quote and stars");
  assert.equal(cleanDescription("Instagram grid tagged @jane.doe with shop buttons"), "Instagram grid tagged a handle with shop buttons");
  assert.equal(cleanDescription("Testimonial card ‘Best purchase ever’ with avatar"), "Testimonial card quoted text with avatar");
  assert.equal(cleanDescription("Star summary, photo reviews and verified badges"), "Star summary, photo reviews and verified badges");
});

test("readers send a people section's note, never its page text, whatever the database holds", () => {
  assert.equal(shownText("product-reviews", "x", REVIEWS), "", "raw review text left by an old row goes nowhere");
  const note = layoutNote("product-reviews", REVIEWS, counts);
  assert.equal(shownText("product-reviews", "x", note), note);
  assert.equal(shownText(null, "judgeme-reviews", REVIEWS), "", "untagged, known by its section name");
  assert.equal(shownText("hero", "hero", "Shop the sale"), "Shop the sale", "other blocks are untouched");
  assert.equal(shownHeadline("testimonials", "x", "“Changed my life” — Sam", "brand.com"), null);
  assert.equal(shownHeadline("hero", "x", "“Changed my life”", "brand.com"), "“Changed my life”");
  assert.equal(shownDescription("ugc-gallery", "x", "Grid of posts by @sam"), "Grid of posts by a handle");
  assert.equal(shownDescription("ugc-gallery", "x", null), null);
});

// ---------------------------------------------------------------- the readers themselves

const SERVER = join(import.meta.dirname);
const filesUnder = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? filesUnder(path) : /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
});

test("every public reader of block text, headline or description goes through the people rules", () => {
  const readers: Record<string, RegExp[]> = {
    "blocks.ts": [/text: shownText\(/, /headline: shownHeadline\(/, /description: shownDescription\(/, /wordlessOutline\(/],
    "mcp/data.ts": [/shownText\(/, /shownHeadline\(/, /shownDescription\(/, /wordlessOutline\(/],
    "brief.ts": [/const block = withoutPeople\(original\);[\s\S]*const block = withoutPeople\(original\);/, /shownText\(/, /shownHeadline\(/],
    "design.ts": [/shownHeadline\(/],
    "ab-tests.ts": [/shownTextSql\(/, /shownHeadlineSql\(/],
  };
  for (const [file, needs] of Object.entries(readers)) {
    const src = readFileSync(join(SERVER, file), "utf8");
    for (const re of needs) assert.match(src, re, `${file} applies ${re}`);
  }
});

test("the A/B tests readers select no raw block text or headline", () => {
  const src = readFileSync(join(SERVER, "ab-tests.ts"), "utf8");
  assert.doesNotMatch(src, /left\(b\.text|b\.text\s*(?:,|\n|FROM)|SELECT[^`]*\bb\.headline\b/);
});

test("no other server file selects block text, headline or description: a new one must use the people rules and be listed above", () => {
  // The readers above; recapture.ts, which only compares texts to match blocks and answers nobody; and two files where
  // `b` is not a block row (learner-run.ts: a model's message part; mcp/tools.ts: an McpBlock already through the rules).
  const known = new Set(["blocks.ts", "mcp/data.ts", "design.ts", "ab-tests.ts", "recapture.ts", "learner-run.ts", "mcp/tools.ts"]);
  const select = /\bb\.(?:text|headline|ai_description)\b|left\(b\.text/;
  const offenders = filesUnder(SERVER).map((f) => relative(SERVER, f).split("\\").join("/"))
    .filter((f) => !known.has(f) && select.test(readFileSync(join(SERVER, f), "utf8")));
  assert.deepEqual(offenders, []);
});
