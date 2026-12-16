// Shoppers' personal data in captures (docs/briefs/shopper-data.md). Store pages show people who are not the
// store and not our users: reviewers with names and photos, customers in "as worn by" galleries, embedded social
// posts. Designers study how such a section is built, not what a given customer wrote, so for the block types that
// carry most of it we keep a structural note instead of the text, keep a headline only when it is the store's own
// words, and never quote or name a person in an AI description.
//
// One module for every lane, so the importer, the tagger, the backfill, the API, the MCP and the brief agree:
// imported by platform/ with a relative path (no "@/" imports here), and by the web app.

/**
 * The block types that carry most of the personal data (brief: product-reviews, social-proof, ugc-gallery). The
 * brief's "social-proof" is a page role in our taxonomy, not a type: the type in it that shows customers' words and
 * names is testimonials. Founder and team sections stay out (owner's question 2: the store's own publicity).
 */
export const PEOPLE_BLOCK_TYPES = ["product-reviews", "testimonials", "ugc-gallery"] as const;
export type PeopleBlockType = (typeof PEOPLE_BLOCK_TYPES)[number];

/** Every structural note starts with this, so a reader can tell a note from page text (and the database trigger, migration 0039, does too). */
export const LAYOUT_NOTE_PREFIX = "Section layout:";

export const isPeopleType = (blockType: string | null | undefined): blockType is PeopleBlockType =>
  (PEOPLE_BLOCK_TYPES as readonly string[]).includes(blockType ?? "");

/**
 * A theme's section name (the crawler's type_hint) that says reviews, testimonials or a social feed, including
 * the review apps' own names and pieces of such a section ("review-part"). Before the tagger has run this is all we know.
 */
/** As a pattern string too, for Postgres (web/src/server/blocks.ts peopleSql): plain alternation, the same in both. */
export const PEOPLE_HINT_PATTERN = "review|testimonial|instagram|instafeed|ugc|tiktok|social-?feed|jdgm|judge-?me|yotpo|okendo|loox|stamped|junip|trustpilot|as-?worn|customer-?photo";
const PEOPLE_HINT = new RegExp(PEOPLE_HINT_PATTERN);
export function hintLooksLikePeople(typeHint: string | null | undefined): boolean {
  // "preview" is not a review (product-preview), as in the crawler's own keyword search (src/page-script.ts).
  return PEOPLE_HINT.test((typeHint ?? "").toLowerCase().replace(/preview/g, " "));
}

/** The kind of people section a block is, from its type when tagged, else from its section name. Null: not one. */
export function peopleKind(blockType: string | null | undefined, typeHint: string | null | undefined): PeopleBlockType | null {
  if (isPeopleType(blockType)) return blockType;
  // A block a tagger or a person gave another type is that type, whatever the theme called it.
  if (blockType) return null;
  const h = (typeHint ?? "").toLowerCase();
  if (!hintLooksLikePeople(h)) return null;
  if (/testimonial/.test(h)) return "testimonials";
  if (/instagram|instafeed|ugc|tiktok|social-?feed|as-?worn|customer-?photo/.test(h)) return "ugc-gallery";
  return "product-reviews";
}

export const isLayoutNote = (text: string | null | undefined) => (text ?? "").startsWith(LAYOUT_NOTE_PREFIX);

const KIND_WORDS: Record<PeopleBlockType, string> = {
  "product-reviews": "reviews",
  testimonials: "testimonials",
  "ugc-gallery": "customer photo and social post gallery",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What a designer needs from a people section, in fixed words only: nothing from the page is copied except
 * numbers, so no name, handle or review sentence can come through. "X
 * average; 1,204 reviews in total; about 5 reviews shown; star ratings; verified badges; photo reviews; sort and
 * filter controls; write-a-review button; 12 images, 2 buttons."
 */
export function layoutNote(kind: PeopleBlockType, text: string | null | undefined, counts: { images: number; videos: number; buttons: number }): string {
  const t = (text ?? "").replace(/\s+/g, " ");
  const lower = t.toLowerCase();
  const parts: string[] = [];
  const average = /\b([1-5](?:[.,]\d{1,2})?)\s*(?:out of|\/)\s*5\b/.exec(lower);
  if (average) parts.push(`rated ${average[1].replace(",", ".")} out of 5`);
  const total = /(?:based on|from|of)\s+([\d][\d,.]*k?)\s+(?:reviews|ratings)/.exec(lower) ?? /\b([\d][\d,.]*k?)\s+(?:reviews|ratings)\b/.exec(lower);
  if (total) parts.push(`${total[1]} ${kind === "product-reviews" ? "reviews" : "ratings"} in total`);
  // A review's date is the steadiest mark of one review in a list.
  const dates = (lower.match(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4}\b|\b\d{1,2} (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{4}\b|\b\d+ (?:days?|weeks?|months?|years?) ago\b/g) ?? []).length;
  if (dates >= 2) parts.push(`about ${dates} ${kind === "testimonials" ? "quotes" : kind === "ugc-gallery" ? "posts" : "reviews"} shown`);
  if (/★|☆|\bstars?\b|out of 5|rating/.test(lower)) parts.push("star ratings");
  if (/verified (?:buyer|purchase|reviewer|customer|owner)/.test(lower)) parts.push("verified badges");
  if (kind === "product-reviews" && counts.images > 1) parts.push("photo reviews");
  if (/\b(?:sort|filter|most recent|highest rated|lowest rated|most helpful)\b/.test(lower)) parts.push("sort and filter controls");
  if (/write a review|leave a review|add a review/.test(lower)) parts.push("write-a-review button");
  if (/helpful|thumbs? up|upvote/.test(lower)) parts.push("helpful votes");
  if (/ask a question|\bq ?& ?a\b|questions?\b/.test(lower) && kind === "product-reviews") parts.push("questions tab");
  if (/load more|show more|see more|view more|next page|read more reviews|see all reviews/.test(lower)) parts.push("load more or pagination");
  if (/recommend/.test(lower)) parts.push("recommends-this marks");
  if (/size|fit (?:as expected|true to size|runs)|true to size/.test(lower) && kind === "product-reviews") parts.push("fit or size ratings");
  const handles = (t.match(/(?:^|\s)@[a-z0-9_.]{3,}/gi) ?? []).length;
  if (handles) parts.push(`${plural(handles, "social handle")} shown`);
  if (/shop the look|shop now|shop this|tap to shop/.test(lower) && kind === "ugc-gallery") parts.push("shoppable posts");
  if (/follow us|follow @|#\w{3,}/.test(lower)) parts.push("follow prompt or hashtag");
  const contains = [
    counts.images ? plural(counts.images, "image") : "",
    counts.videos ? plural(counts.videos, "video") : "",
    counts.buttons ? plural(counts.buttons, "button") : "",
  ].filter(Boolean).join(", ");
  if (contains) parts.push(contains);
  return `${LAYOUT_NOTE_PREFIX} ${KIND_WORDS[kind]}.${parts.length ? ` ${parts.join("; ")}.` : ""}`;
}

/** Words of a section heading a store writes about its customers ("Customer reviews", "Loved by 10,000+ customers"). */
const HEADING_WORDS = /\b(?:reviews?|testimonials?|customers?|community|ratings?|rated|stars?|loved|love|say(?:ing)?|said|feedback|results|fans|instagram|tiktok|follow|shop (?:the|our)|as (?:seen|worn)|real (?:people|results|customers)|happy|trusted|wall of|hall of)\b/i;

/**
 * A people section's headline, kept only when it is the store's own words: a section heading in the words stores
 * use for one, with no quotation, no "Jane D." and no handle but the store's own. Anything else is dropped, never
 * guessed at: a reviewer's title or a quoted line is exactly what this is for.
 */
export function safeHeadline(headline: string | null | undefined, host: string | null | undefined): string | null {
  const h = (headline ?? "").replace(/\s+/g, " ").trim();
  if (!h || h.length > 80) return null;
  if (/["“”„«»]|(?:^|\s)['‘’][^'‘’]+['‘’]/.test(h)) return null;
  if (/\b[A-Z][a-z]+ [A-Z]\.(?:\s|$)/.test(h)) return null;
  if (/\bverified\b/i.test(h) && !/\bverified reviews\b/i.test(h)) return null;
  const brand = (host ?? "").toLowerCase().replace(/^www\./, "").split(".")[0];
  for (const m of h.matchAll(/@([a-z0-9_.]{2,})/gi)) if (!brand || !m[1].toLowerCase().replace(/[_.]/g, "").includes(brand.replace(/-/g, ""))) return null;
  return HEADING_WORDS.test(h) ? h : null;
}

/**
 * An AI description of a people section with anything quoted taken out, and handles: the tagger is told to describe
 * the layout only, and this makes sure of it whatever the model wrote.
 */
export function cleanDescription(description: string): string {
  return description
    .replace(/["“„«][^"“”„«»]{2,}["”»]/g, "quoted text")
    .replace(/(^|[\s(])['‘][^'‘’]{3,}['’](?=[\s.,;:)!?]|$)/g, "$1quoted text")
    .replace(/(^|\s)@[a-z0-9_.]{2,}/gi, "$1a handle")
    .replace(/\s+/g, " ")
    .trim();
}

/** A block's text and headline with the people rules applied: what the importer and the backfill store. */
export function scrubPeople(b: { blockType?: string | null; typeHint: string; text: string; headline: string | null; images: number; videos: number; buttons: number; host?: string | null }, kind = peopleKind(b.blockType, b.typeHint)): { text: string; headline: string | null; kind: PeopleBlockType | null } {
  if (!kind) return { text: b.text, headline: b.headline, kind: null };
  // A block with no text keeps none: the capture rules read "no text" as a sign of a blank capture (platform/src/rule-flags.ts).
  const text = !b.text.trim() || isLayoutNote(b.text) ? b.text : layoutNote(kind, b.text, b);
  return { text, headline: safeHeadline(b.headline, b.host), kind };
}

/**
 * What a reader may send of a stored text (blocks API, MCP answers, the brief): for a people section, only a
 * structural note, never page text, whatever the database holds. Belt and braces behind the importer and
 * migration 0039: a row written before them, or by a path nobody thought of, still sends nothing of a person.
 */
export function shownText(blockType: string | null | undefined, typeHint: string | null | undefined, text: string | null | undefined): string {
  if (!peopleKind(blockType, typeHint)) return text ?? "";
  return isLayoutNote(text) ? (text as string) : "";
}

/** The same for a headline: the store's own heading or nothing. */
export function shownHeadline(blockType: string | null | undefined, typeHint: string | null | undefined, headline: string | null | undefined, host?: string | null): string | null {
  if (!peopleKind(blockType, typeHint)) return headline ?? null;
  return safeHeadline(headline, host);
}

/** The same for an AI description. */
export function shownDescription(blockType: string | null | undefined, typeHint: string | null | undefined, description: string | null | undefined): string | null {
  if (description == null) return null;
  return peopleKind(blockType, typeHint) ? cleanDescription(description) : description;
}
