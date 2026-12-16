// A store's A/B tests seen from one block (A/B test tracking brief, "Show it"): which tests run on the
// block's page or change the block itself, which version our capture shows, and what of each test may
// be shown, in our own words. The block viewer's badge and its "A/B test" panel read the result
// (GET /api/blocks/[id]/tests, server/ab-tests.ts), and so does the store page's "A/B tests" tab, which
// sees every test of the store over time and sums up how the store tests (GET /api/sites/[host]/tests), the
// library's "A/B tests" page, which lists the tests of every store, filtered by industry, platform, kind of
// page, block and type (GET /api/tests), and the wall's A/B test filter (blockState).
//
// The rows come from the view ab_tests_shown (platform migration 0033), which has applied the display
// rules already: content, redirect and theme tests that were live for shoppers, never a price, shipping
// or offer test, never a store with a take-down request. This file checks those rules again and cuts
// down what is left before anything leaves the server: no class names, selectors, addresses or code;
// the audience's own rules are only counted. The pictures of each version, made by our crawler in its
// own browser, come from the view ab_version_shots_shown, with our ids only. What the store kept once a test
// ended is read from our first capture of its pages after the end (outcomeOf), and the MCP server's
// blimp_list_ab_tests says the same as the library's page. Pure, no database: server/ab-tests.test.ts.

import type { AbAudience, AbChange, AbPageRule, AbToolName } from "@/contracts/ab-tests";
import type {
  AbChangeShown, AbOutcome, AbPageKind, AbTestBlock, AbTestKind, AbTestShown, AbTestStore, AbVariationShown, AbWhere, BlockTests, LibraryTestFacet, LibraryTestShown,
  LibraryTests, SiteTestShown, SiteTests, SiteTestsSummary,
} from "@/contracts/api";
import { cleanDescribed, DESCRIBED_KINDS, type DescribedWords } from "./ab-described.ts";

/** A row of ab_tests_shown, read with care: every JSON column is checked, nothing is taken on trust. */
export type ShownTest = {
  id: string;
  tool: string;
  type: AbTestShown["type"];
  status: AbTestShown["status"];
  pages: AbPageRule[];
  audience: AbAudience;
  firstLiveAt: Date;
  lastSeenAt: Date;
  endedAt: Date | null;
  /**
   * id: ours for the variation (not the tool's), which pictures of it carry. described: what it does in plain words
   * (platform's ab-describe), checked again here (lib/ab-described.ts); null when there is none to show.
   */
  variations: { id: string | null; name: string; control: boolean; share: number | null; changes: AbChange[]; described: DescribedWords | null }[];
};

/**
 * A row of ab_version_shots_shown (platform migration 0033): a picture of one version of a test, made by the crawler
 * in its own browser (src/ab-versions.ts), of one block of the capture the viewed block belongs to.
 */
export type VersionShot = {
  blockId: string;
  blockIndex: number;
  /** The pictured block's headline: the test is named from it, from every block of the page alike. */
  blockHeadline: string | null;
  testId: string;
  variationId: string;
  /** The version the capture's own screenshots show. */
  captured: boolean;
  src: string;
  thumb: string | null;
  width: number | null;
  height: number | null;
  /** Where the picture was made, read for the store page (GET /api/sites/[host]/tests): the capture, its page, the width. */
  captureId?: string;
  capturedAt?: string;
  pageUrl?: string;
  pageType?: string;
  viewport?: "desktop" | "mobile";
};

/**
 * What the matching reads of a block. blockId and shots: the block's own id and the pictures of test versions made
 * on its page in its viewport, when there are any: in its own capture, and for the block panel in the page's other
 * approved captures too (each shot's captureId and capturedAt say which). capturedAt: when its capture was made,
 * which says whether it came out of a test that has ended. captureId: its capture's id; without it, every shot is
 * taken as one of its own capture's. counterparts: for another capture of the page, the block that stands for this
 * one in it, as the time machine finds it (the same type first, then the nearest place).
 */
export type BlockFacts = {
  pageUrl: string; pageType: string; headline: string | null; text: string | null; blockId?: string; shots?: VersionShot[]; capturedAt?: string;
  captureId?: string; counterparts?: ReadonlyMap<string, string>;
};

/** Never shown, whatever a test is called (the brief's display rules). */
const HELD_BACK = new Set(["price", "shipping", "offer"]);
const SHOWN_TYPES = new Set(["content", "redirect", "theme"]);
const RULE_ON = new Set(["path", "url", "query", "product", "other"]);
const DEVICES = new Set(["mobile", "desktop", "tablet"]);

export const TOOL_LABEL: Record<AbToolName, string> = {
  intelligems: "Intelligems", optimizely: "Optimizely", vwo: "VWO", convert: "Convert",
  "ab-tasty": "AB Tasty", kameleoon: "Kameleoon", "dynamic-yield": "Dynamic Yield", monetate: "Monetate",
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const dateOf = (v: unknown): Date | null => {
  const d = v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** One row of the view, or null when it breaks a display rule or cannot be read. */
export function shownTest(row: Record<string, unknown>): ShownTest | null {
  const { type, status } = row;
  if (typeof type !== "string" || !SHOWN_TYPES.has(type)) return null;
  if (status !== "live" && status !== "ended") return null;
  const firstLiveAt = dateOf(row.first_live_at), lastSeenAt = dateOf(row.last_seen_at);
  if (!firstLiveAt || !lastSeenAt) return null;
  const pages: AbPageRule[] = (Array.isArray(row.pages) ? row.pages : []).filter(isObj).map((p) => ({
    on: typeof p.on === "string" && RULE_ON.has(p.on) ? (p.on as AbPageRule["on"]) : "other",
    match: typeof p.match === "string" ? p.match : "equals",
    value: typeof p.value === "string" ? p.value : "",
  }));
  const a = isObj(row.audience) ? row.audience : {};
  const audience: AbAudience = { countries: strs(a.countries), excludedCountries: strs(a.excludedCountries), devices: strs(a.devices), rules: strs(a.rules) };
  const variations = (Array.isArray(row.variations) ? row.variations : []).filter(isObj).map((v) => ({
    id: typeof v.id === "string" && v.id ? v.id : null,
    name: typeof v.name === "string" ? v.name : "",
    control: v.control === true,
    share: typeof v.share === "number" && Number.isFinite(v.share) ? v.share : null,
    changes: (Array.isArray(v.changes) ? v.changes : []).filter((c): c is AbChange => isObj(c) && typeof c.kind === "string"),
    described: cleanDescribed(v.described),
  }));
  if (variations.some((v) => v.changes.some((c) => HELD_BACK.has(c.kind)))) return null;
  return {
    id: String(row.id), tool: typeof row.tool === "string" ? row.tool : "", type: type as ShownTest["type"], status,
    pages, audience, firstLiveAt, lastSeenAt, endedAt: dateOf(row.ended_at), variations,
  };
}

const whole = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);

/** One row of ab_version_shots_shown, or null when it cannot be read. */
export function versionShot(row: Record<string, unknown>): VersionShot | null {
  const { block_id, test_id, variation_id, image_key, thumbnail_key } = row;
  if (typeof block_id !== "string" || typeof test_id !== "string" || typeof variation_id !== "string" || typeof image_key !== "string" || !image_key) return null;
  const shot: VersionShot = {
    blockId: block_id, blockIndex: whole(row.block_index) ?? 0, blockHeadline: typeof row.block_headline === "string" && row.block_headline ? row.block_headline : null,
    testId: test_id, variationId: variation_id, captured: row.captured === true,
    src: image_key, thumb: typeof thumbnail_key === "string" && thumbnail_key ? thumbnail_key : null, width: whole(row.image_width), height: whole(row.image_height),
  };
  // Where it was made: the store page's query asks for it, the block panel's does not.
  const capturedAt = iso(row.captured_at), viewport = widthOf(row.viewport);
  if (typeof row.capture_id === "string") shot.captureId = row.capture_id;
  if (capturedAt) shot.capturedAt = capturedAt;
  if (typeof row.page_url === "string") shot.pageUrl = row.page_url;
  if (typeof row.page_type === "string") shot.pageType = row.page_type;
  if (viewport) shot.viewport = viewport;
  return shot;
}

/**
 * The pictures of a test's versions to show from this block, all from one capture: the block's own capture when it
 * pictured them, else the newest other capture of the page that did (the page was captured again since, or the test is
 * over: `picturedAt` then says when they were made). Of the block itself, or of the block standing for it in that
 * capture, when the test changes it; else of the first block of the page it changes. `captured`: the version the
 * block's own capture recorded it showed, when it pictured them (another capture's record says nothing of this block's
 * screenshot). `headline`: the pictured block's headline.
 */
export function picturesFor(test: ShownTest, block: BlockFacts): {
  byVariation: Map<string, VersionShot>; onBlock: boolean; captured: number | null; headline: string | null; picturedAt: string | null;
} {
  const all = (block.shots ?? []).filter((s) => s.testId === test.id);
  if (!all.length) return { byVariation: new Map(), onBlock: false, captured: null, headline: null, picturedAt: null };
  let mine = all.filter((s) => block.captureId === undefined || !s.captureId || s.captureId === block.captureId);
  let picturedAt: string | null = null;
  let here = block.blockId;
  if (!mine.length) {
    const newest = all.reduce((a, s) => ((s.capturedAt ?? "") > (a.capturedAt ?? "") ? s : a));
    mine = all.filter((s) => s.captureId === newest.captureId);
    picturedAt = newest.capturedAt ?? null;
    here = newest.captureId ? block.counterparts?.get(newest.captureId) : undefined;
  }
  const onBlock = here !== undefined && mine.some((s) => s.blockId === here);
  const at = onBlock ? here : mine.reduce((a, s) => (s.blockIndex < a.blockIndex ? s : a)).blockId;
  const chosen = mine.filter((s) => s.blockId === at);
  const seen = picturedAt === null ? chosen.find((s) => s.captured)?.variationId : undefined;
  const captured = seen ? test.variations.findIndex((v) => v.id === seen) : -1;
  return {
    byVariation: new Map(chosen.map((s) => [s.variationId, s])), onBlock, captured: captured >= 0 ? captured : null, headline: chosen[0].blockHeadline, picturedAt,
  };
}

// ---- Where a test runs, seen from the block's page ----

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") || "/" : p || "/");
const decoded = (s: string) => {
  try { return decodeURIComponent(s); } catch { return s; }
};
/** An address as compared: no scheme, no www., no query or fragment, no trailing slash, lower case. */
const plainUrl = (u: string) => u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
/** The path of a rule's address: "https://x.com/a/" and "x.com/a" are "/a"; a bare host is the home page. */
export function pathOf(value: string): string {
  const v = value.trim().replace(/^https?:\/\//i, "").replace(/[?#].*$/, "");
  const at = v.indexOf("/");
  return trimSlash(at < 0 ? "/" : v.slice(at));
}
const NEGATIVE = new Set(["not-equals", "not-contains", "not-starts-with", "not-ends-with"]);

/** Whether one rule holds for the page: true, false, or null when its address cannot tell. */
function ruleHolds(rule: AbPageRule, url: URL, pageType: string): boolean | null {
  let subject: string, value: string;
  if (rule.on === "path") {
    subject = trimSlash(decoded(url.pathname).toLowerCase());
    value = decoded(rule.value.trim()).toLowerCase();
    if (rule.match === "equals" || rule.match === "not-equals") value = trimSlash(value.replace(/[?#].*$/, ""));
  } else if (rule.on === "url") {
    subject = plainUrl(decoded(url.href));
    value = plainUrl(decoded(rule.value));
  } else if (rule.on === "product") {
    return pageType === "product" ? null : false; // chosen products: which ones, the configuration does not say
  } else {
    return null; // a query (visitors arriving from certain links) or a rule the address does not show
  }
  let holds: boolean;
  switch (rule.match) {
    case "equals": case "not-equals": holds = subject === value; break;
    case "contains": case "not-contains": holds = value !== "" && subject.includes(value); break;
    case "starts-with": holds = subject.startsWith(value); break;
    case "ends-with": holds = subject.endsWith(value); break;
    case "not-starts-with": holds = value !== "" && subject.startsWith(value); break;
    case "not-ends-with": holds = value !== "" && subject.endsWith(value); break;
    default: return null; // a pattern ("matches") from a store's configuration is never run here
  }
  return NEGATIVE.has(rule.match) ? !holds : holds;
}

/**
 * Whether a test runs on the page: true, false, or null when its rules cannot tell. No rule: every page.
 * As the tests pass reads them, a page that meets any one rule takes part (src/ab-describe.ts says "or"),
 * and a "not" rule leaves its pages out whatever the others say.
 */
export function pageMatch(rules: AbPageRule[], pageUrl: string, pageType: string): boolean | null {
  if (!rules.length) return true;
  let url: URL;
  try { url = new URL(pageUrl); } catch { return null; }
  let positive = false, hit = false, unsure = false;
  for (const rule of rules) {
    const holds = ruleHolds(rule, url, pageType);
    if (NEGATIVE.has(rule.match)) {
      if (holds === false) return false;
      if (holds === null) unsure = true;
    } else {
      positive = true;
      if (holds) hit = true;
      else if (holds === null) unsure = true;
    }
  }
  if (positive && !hit) return unsure ? null : false;
  return unsure ? null : true;
}

// ---- Whether a test changes the block, and which version our capture shows ----

/** Text as compared: one kind of quote, single spaces, lower case. */
export function plainText(s: string): string {
  return s.normalize("NFKC").replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();
}
/** Shorter changed text proves nothing: "Shop" is on every page. */
export const MIN_MATCH = 4;

/**
 * Which variation the block shows, by the longest changed text it holds: a variation's own text ("to"),
 * or the text the variations replace ("from"), which is what the control shows. `found` is false when
 * the block holds none of it; `index` is null when two versions match as well as each other, or the
 * original text matched and no variation is marked control.
 */
export function versionShown(test: ShownTest, blockText: string): { found: boolean; index: number | null } {
  const control = test.variations.findIndex((v) => v.control);
  const best = new Map<number, number>(); // variation (-1: the original, no control marked) -> longest text matched
  const note = (at: number, s: string) => {
    const t = plainText(s);
    if (t.length >= MIN_MATCH && blockText.includes(t)) best.set(at, Math.max(best.get(at) ?? 0, t.length));
  };
  test.variations.forEach((v, i) => {
    for (const c of v.changes) {
      if (c.kind !== "text") continue;
      for (const s of strs(c.to)) note(i, s);
      for (const s of strs(c.from)) note(control, s);
    }
  });
  if (!best.size) return { found: false, index: null };
  const top = Math.max(...best.values());
  const at = [...best].filter(([, n]) => n === top).map(([i]) => i);
  return { found: true, index: at.length === 1 && at[0] >= 0 ? at[0] : null };
}

/** Whether a changed text is (in) the block's headline. */
function inHeadline(test: ShownTest, headline: string): boolean {
  if (headline.length < MIN_MATCH) return false;
  return test.variations.some((v) => v.changes.some((c) => c.kind === "text" && [...strs(c.from), ...strs(c.to)].some((s) => {
    const t = plainText(s);
    return t.length >= MIN_MATCH && (headline.includes(t) || t.includes(headline));
  })));
}

/** Where the test is, seen from the block. A test on another page is "store" even when the block holds its text. */
export function whereFor(test: ShownTest, block: BlockFacts): { where: AbWhere; captured: number | null; headline: boolean } {
  const page = pageMatch(test.pages, block.pageUrl, block.pageType);
  if (page === false) return { where: "store", captured: null, headline: false };
  const shown = versionShown(test, plainText(`${block.headline ?? ""} ${block.text ?? ""}`));
  if (shown.found) return { where: "block", captured: shown.index, headline: inHeadline(test, plainText(block.headline ?? "")) };
  return { where: page ? "page" : "store", captured: null, headline: false };
}

// ---- What of a test may be shown, in our words ----

/** Every change but text, said in a sentence of ours. Class names say nothing; price, shipping and offer never show. */
const NOTES: Partial<Record<AbChange["kind"], string>> = {
  image: "Swaps an image",
  hide: "Hides part of the page",
  redirect: "Sends visitors to a different page",
  theme: "Shows a different theme",
  template: "Shows a different page template",
  script: "Changes the page with its own code",
  style: "Restyles part of the page",
  other: "Changes part of the page",
};
const line = (s: string) => clip(s.replace(/\s+/g, " ").trim(), 240);

export function changesShown(changes: AbChange[]): AbChangeShown[] {
  const out: AbChangeShown[] = [];
  const said = new Set<string>();
  for (const c of changes) {
    if (c.kind === "text") {
      const from = strs(c.from).map(line).filter(Boolean).slice(0, 4), to = strs(c.to).map(line).filter(Boolean).slice(0, 4);
      if (from.length || to.length) out.push({ kind: "text", from, to });
      continue;
    }
    const note = NOTES[c.kind];
    if (note && !said.has(note)) {
      said.add(note);
      out.push({ kind: "note", text: note });
    }
  }
  return out.slice(0, 8);
}

/** Pages a store's own address scheme names: a rule on everything under /products/ is a test on product pages. */
const SECTIONS: Record<string, string> = { products: "product", collections: "collection", blogs: "blog" };
const sectionOf = (rule: AbPageRule) => {
  const under = (rule.on === "url" ? pathOf(rule.value) : rule.value.trim()).toLowerCase();
  return SECTIONS[/^\/([a-z]+)\/?$/.exec(under)?.[1] ?? ""] ?? null;
};

function ruleWords(rule: AbPageRule): string {
  if (rule.on === "product") return "Chosen products";
  if (rule.on === "query") return "Pages opened from certain links";
  if (rule.on !== "path" && rule.on !== "url") return "Some pages";
  const path = clip(rule.on === "url" ? pathOf(rule.value) : trimSlash(rule.value.trim()), 80);
  const value = clip(rule.value.trim(), 80);
  switch (rule.match) {
    case "equals": return path === "/" ? "Home page" : path;
    case "not-equals": return `Every page but ${path === "/" ? "the home page" : path}`;
    case "starts-with": {
      const section = sectionOf(rule);
      return section ? `${section[0].toUpperCase()}${section.slice(1)} pages` : `Pages under ${rule.on === "path" ? value : path}`;
    }
    case "ends-with": return `Pages ending in “${value}”`;
    case "contains": return `Pages with “${value}” in the address`;
    case "not-contains": return `Pages without “${value}” in the address`;
    case "not-starts-with": return `Every page but those under ${rule.on === "path" ? value : path}`;
    case "not-ends-with": return `Pages not ending in “${value}”`;
    default: return "Pages matching a pattern";
  }
}

/** Where a test runs, in plain words. */
export function pagesShown(rules: AbPageRule[]): string[] {
  if (!rules.length) return ["Every page"];
  return [...new Set(rules.map(ruleWords))].slice(0, 5);
}

function placeOf(rules: AbPageRule[]): string {
  if (!rules.length || rules.every((r) => NEGATIVE.has(r.match))) return "across the store";
  if (rules.length === 1) {
    const [r] = rules;
    if (r.on === "product") return "on product pages";
    if ((r.on === "path" || r.on === "url") && r.match === "equals") {
      const path = r.on === "url" ? pathOf(r.value) : trimSlash(r.value.trim());
      return path === "/" ? "on the home page" : `on ${clip(path, 60)}`;
    }
    const section = (r.on === "path" || r.on === "url") && r.match === "starts-with" ? sectionOf(r) : null;
    if (section) return `on ${section} pages`;
  }
  return "on some pages";
}

/** What a test changes: the first word of our name for it. `headline`: a text it changes is (in) its block's headline. */
export function kindOf(test: ShownTest, headline: boolean): AbTestKind {
  const kinds = new Set(test.variations.flatMap((v) => v.changes.map((c) => c.kind)));
  return test.type === "theme" ? "theme" : test.type === "redirect" ? "page"
    : headline ? "headline" : kinds.has("text") ? "copy" : kinds.has("image") ? "image" : kinds.has("hide") ? "layout" : "content";
}

/** Each kind as our name for a test says it. */
export const KIND_WORD: Record<AbTestKind, string> = {
  headline: "Headline", copy: "Copy", image: "Image", layout: "Layout", content: "Content", theme: "Theme", page: "Page",
};

/** Our name for a test: what it changes, and where. */
export function titleOf(test: ShownTest, headline: boolean): string {
  return `${KIND_WORD[kindOf(test, headline)]} test ${placeOf(test.pages)}`;
}

const DAY = 86_400_000;
/** Days from one date to another, both counted (UTC days): seen today only is 1. */
export const daysSeen = (from: Date, to: Date) => Math.max(1, Math.floor(to.getTime() / DAY) - Math.floor(from.getTime() / DAY) + 1);

const toolLabel = (tool: string) => TOOL_LABEL[tool as AbToolName] ?? (tool ? tool[0].toUpperCase() + tool.slice(1) : "A testing tool");

/**
 * Each version as it may be shown, with the picture Blimp made of it when there is one. A description in plain words
 * stands in for the notes it says more than ("Restyles part of the page"); text changes and another theme stay.
 */
function variationsShown(test: ShownTest, pictures: Map<string, VersionShot>): AbVariationShown[] {
  return test.variations.map((v, i) => {
    const shot = v.id ? pictures.get(v.id) : undefined;
    return {
      name: clip(v.name.replace(/\s+/g, " ").trim(), 80) || (v.control ? "Control" : `Variation ${String.fromCharCode(65 + (i % 26))}`),
      control: v.control,
      share: v.share,
      changes: changesShown(v.described ? v.changes.filter((c) => !DESCRIBED_KINDS.has(c.kind)) : v.changes),
      picture: shot ? { src: shot.src, thumb: shot.thumb, width: shot.width, height: shot.height } : null,
      described: v.described,
    };
  });
}

/** Who takes part: countries and devices as codes we know; any other rule only counted. */
function audienceShown(a: AbAudience): AbTestShown["audience"] {
  const countries = (xs: string[]) => [...new Set(xs.map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))].slice(0, 30);
  return {
    countries: countries(a.countries),
    excludedCountries: countries(a.excludedCountries),
    devices: [...new Set(a.devices.map((d) => d.toLowerCase()).filter((d) => DEVICES.has(d)))],
    otherRules: a.rules.length,
  };
}

/** When it was seen live, and for how many days. */
function timesShown(test: ShownTest, now: Date): Pick<AbTestShown, "firstLiveAt" | "lastSeenAt" | "endedAt" | "days"> {
  return {
    firstLiveAt: test.firstLiveAt.toISOString(),
    lastSeenAt: test.lastSeenAt.toISOString(),
    endedAt: test.endedAt?.toISOString() ?? null,
    days: daysSeen(test.firstLiveAt, test.status === "live" ? now : test.lastSeenAt),
  };
}

/** The test seen from the block. `after`: the blocks of our first capture of its pages after it ended (outcomeOf). */
export function testShown(test: ShownTest, block: BlockFacts, now: Date, after: StoreBlock[] = []): AbTestShown {
  const found = whereFor(test, block);
  // Pictures the capture made of this block prove the test changes it, and the capture's own record of the version
  // it saw beats reading the block's text.
  const pictures = picturesFor(test, block);
  const where = pictures.onBlock ? "block" : found.where;
  const captured = pictures.captured ?? found.captured;
  // Named from the block it changes when that is known, so the test has one name on every block of the page.
  const headline = found.headline || (pictures.headline !== null && inHeadline(test, plainText(pictures.headline)));
  return {
    id: test.id,
    tool: toolLabel(test.tool),
    type: test.type,
    status: test.status,
    where,
    title: titleOf(test, headline),
    pages: pagesShown(test.pages),
    audience: audienceShown(test.audience),
    ...timesShown(test, now),
    variations: variationsShown(test, pictures.byVariation),
    captured,
    outcome: outcomeOf(test, after),
    ...(pictures.picturedAt ? { picturedAt: pictures.picturedAt } : {}),
  };
}

// ---- Seen from the store: the store page's "A/B tests" tab ----

/**
 * A block of one of the store's live pages (its newest approved capture), as the store page's tab reads it to find
 * the block a test changes when no picture says. In page order, desktop first.
 */
export type StoreBlock = { id: string; index: number; viewport: "desktop" | "mobile"; pageUrl: string; pageType: string; headline: string | null; text: string | null; capturedAt: string };

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const widthOf = (v: unknown) => (v === "desktop" || v === "mobile" ? v : null);

/** One row of the store's live blocks, or null when it cannot be read. */
export function storeBlock(row: Record<string, unknown>): StoreBlock | null {
  const { id, page_url, page_type } = row;
  const viewport = widthOf(row.viewport), capturedAt = iso(row.captured_at), index = whole(row.block_index);
  if (typeof id !== "string" || typeof page_url !== "string" || typeof page_type !== "string" || !viewport || !capturedAt || index === null) return null;
  return {
    id, index, viewport, pageUrl: page_url, pageType: page_type, capturedAt,
    headline: typeof row.headline === "string" ? row.headline : null, text: typeof row.text === "string" ? row.text : null,
  };
}

/**
 * The block a test changes, seen from the store, and what it says of the test: the block Blimp pictured the versions
 * on in the newest approved capture that has pictures of it (a desktop one when that capture has both), its first
 * such block on the page; else the first live block that holds a text the test changes, on a page the test may run on.
 */
export function storeBlockFor(test: ShownTest, shots: VersionShot[], blocks: StoreBlock[]): {
  block: AbTestBlock | null; pictures: Map<string, VersionShot>; captured: number | null; headline: string | null;
} {
  const mine = shots.filter((s) => s.testId === test.id && s.captureId && s.capturedAt && s.pageUrl && s.pageType && s.viewport);
  if (mine.length) {
    const newest = mine.reduce((a, s) => (s.capturedAt! > a.capturedAt! ? s : a)).captureId;
    const inCapture = mine.filter((s) => s.captureId === newest);
    const width = inCapture.some((s) => s.viewport === "desktop") ? "desktop" : "mobile";
    const first = inCapture.filter((s) => s.viewport === width).reduce((a, s) => (s.blockIndex < a.blockIndex ? s : a));
    const chosen = inCapture.filter((s) => s.blockId === first.blockId);
    const seen = chosen.find((s) => s.captured)?.variationId;
    const captured = seen ? test.variations.findIndex((v) => v.id === seen) : -1;
    return {
      block: { blockId: first.blockId, pageUrl: first.pageUrl!, pageType: first.pageType!, viewport: width, capturedAt: first.capturedAt! },
      pictures: new Map(chosen.map((s) => [s.variationId, s])),
      captured: captured >= 0 ? captured : null,
      headline: first.blockHeadline,
    };
  }
  for (const b of blocks) {
    if (pageMatch(test.pages, b.pageUrl, b.pageType) === false) continue;
    const shown = versionShown(test, plainText(`${b.headline ?? ""} ${b.text ?? ""}`));
    if (!shown.found) continue;
    return {
      block: { blockId: b.id, pageUrl: b.pageUrl, pageType: b.pageType, viewport: b.viewport, capturedAt: b.capturedAt },
      pictures: new Map(), captured: shown.index, headline: b.headline,
    };
  }
  return { block: null, pictures: new Map(), captured: null, headline: null };
}

/** A test as the store page's tab shows it, with what it changes and the kinds of page it runs on, for the store's summary. */
type SiteTestParts = { shown: SiteTestShown; kind: AbTestKind; pages: AbPageKind[] };

function siteTestParts(test: ShownTest, shots: VersionShot[], blocks: StoreBlock[], now: Date, after: StoreBlock[] = []): SiteTestParts {
  const at = storeBlockFor(test, shots, blocks);
  // Named from the block it changes, as the block panel names it from that block.
  const headline = at.headline !== null && inHeadline(test, plainText(at.headline));
  const shown: SiteTestShown = {
    id: test.id,
    tool: toolLabel(test.tool),
    type: test.type,
    status: test.status,
    title: titleOf(test, headline),
    pages: pagesShown(test.pages),
    audience: audienceShown(test.audience),
    ...timesShown(test, now),
    variations: variationsShown(test, at.pictures),
    captured: at.captured,
    outcome: outcomeOf(test, after),
    block: at.block,
  };
  return { shown, kind: kindOf(test, headline), pages: pageKindsOf(test.pages) };
}

export function siteTestShown(test: ShownTest, shots: VersionShot[], blocks: StoreBlock[], now: Date, after: StoreBlock[] = []): SiteTestShown {
  return siteTestParts(test, shots, blocks, now, after).shown;
}

/** The store page's tab lists no more than this. */
export const MAX_SITE_TESTS = 50;

/**
 * The store's tests over time: live ones first, the newest first, then ended ones, the most recently seen first; and
 * how the store tests, from those (storeSummary). `after`: by test, the blocks of our first capture of its pages after it ended.
 */
export function testsForSite(
  host: string, tests: ShownTest[], shots: VersionShot[], blocks: StoreBlock[], now: Date, after: ReadonlyMap<string, StoreBlock[]> = new Map(),
): SiteTests & { tests: SiteTestShown[] } {
  const listed = tests
    .map((t) => siteTestParts(t, shots, blocks, now, after.get(t.id)))
    .sort(({ shown: a }, { shown: b }) => Number(b.status === "live") - Number(a.status === "live")
      || (a.status === "live" ? b.firstLiveAt.localeCompare(a.firstLiveAt) : b.lastSeenAt.localeCompare(a.lastSeenAt)))
    .slice(0, MAX_SITE_TESTS);
  const shown = listed.map((l) => l.shown);
  return { host, count: shown.length, live: shown.filter((t) => t.status === "live").length, tests: shown, summary: storeSummary(listed, now) };
}

// ---- How a store tests: the brief's "testing intensity per store" ----

/** The summary's quarters go back this far at most: two years. */
export const SUMMARY_QUARTERS = 8;

/** A date's calendar quarter (UTC): "2026-Q4". */
export const quarterOf = (d: Date) => `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;

/** The quarters from one date's to another's, both counted, oldest first, the last `most` of them. */
function quartersBetween(from: Date, to: Date, most: number): string[] {
  const out: string[] = [];
  const end = to.getUTCFullYear() * 4 + Math.floor(to.getUTCMonth() / 3);
  for (let at = Math.max(from.getUTCFullYear() * 4 + Math.floor(from.getUTCMonth() / 3), end - most + 1); at <= end; at++) {
    out.push(`${Math.floor(at / 4)}-Q${(at % 4) + 1}`);
  }
  return out;
}

/** The middle value, the mean of the two middle ones rounded for an even count. */
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** How many tests carry each value (once per test), in `order` when given, else the commonest first. */
function count<T extends string>(values: T[][], order?: readonly T[]): LibraryTestFacet[] {
  const n = new Map<string, number>();
  for (const list of values) for (const v of new Set(list)) n.set(v, (n.get(v) ?? 0) + 1);
  const out = [...n].map(([value, c]) => ({ value, count: c }));
  return order
    ? out.sort((a, b) => order.indexOf(a.value as T) - order.indexOf(b.value as T))
    : out.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * How the store tests, from the tests its tab lists: since when we have seen it test, how many tests went live each
 * quarter, how long its ended tests ran and what it kept, what its tests change and where they run. Null with none.
 */
export function storeSummary(listed: { shown: SiteTestShown; kind: AbTestKind; pages: AbPageKind[] }[], now: Date): SiteTestsSummary | null {
  if (!listed.length) return null;
  const starts = listed.map((l) => new Date(l.shown.firstLiveAt));
  const since = new Date(Math.min(...starts.map((d) => d.getTime())));
  const started = count(starts.map((d) => [quarterOf(d)]));
  const ended = listed.map((l) => l.shown).filter((t) => t.status === "ended");
  return {
    since: since.toISOString(),
    quarters: quartersBetween(since, now, SUMMARY_QUARTERS).map((quarter) => ({ quarter, started: started.find((s) => s.value === quarter)?.count ?? 0 })),
    ended: {
      count: ended.length,
      medianDays: ended.length ? median(ended.map((t) => t.days)) : null,
      shipped: ended.filter((t) => t.outcome?.kind === "shipped").length,
      kept: ended.filter((t) => t.outcome?.kind === "kept").length,
    },
    kinds: count(listed.map((l) => [l.kind])),
    pages: count(listed.map((l) => l.pages), PAGE_KINDS),
  };
}

// ---- What the store kept once a test ended (the brief's "shipped variation") ----

/** Our first capture of a page this long after a test ended still says what the store kept; a later one, too little. */
export const OUTCOME_WITHIN_DAYS = 90;

/**
 * The versions a block's shown text holds: a variation by its own text ("to"), the original by the text the variations
 * replace ("from"); -1 is the original when no variation is marked control. A text inside a longer one that another
 * version holds is that version's ("Free shipping" inside "Free shipping over €40"), so it is not counted twice.
 */
export function versionsIn(test: ShownTest, shownText: string): Set<number> {
  const control = test.variations.findIndex((v) => v.control);
  const found: { at: number; text: string }[] = [];
  const note = (at: number, s: string) => {
    const t = plainText(s);
    if (t.length >= MIN_MATCH && shownText.includes(t)) found.push({ at, text: t });
  };
  test.variations.forEach((v, i) => {
    for (const c of v.changes) {
      if (c.kind !== "text") continue;
      for (const s of strs(c.to)) note(i, s);
      for (const s of strs(c.from)) note(control, s);
    }
  });
  const inLonger = (f: { at: number; text: string }) => found.some((g) => g.at !== f.at && g.text.length > f.text.length && g.text.includes(f.text));
  return new Set(found.filter((f) => !inLonger(f)).map((f) => f.at));
}

const blockOf = (b: StoreBlock): AbTestBlock => ({ blockId: b.id, pageUrl: b.pageUrl, pageType: b.pageType, viewport: b.viewport, capturedAt: b.capturedAt });

/**
 * What the store kept once the test ended, from the blocks of our first approved capture of each page after the end
 * (within OUTCOME_WITHIN_DAYS): the one version that every block of a page the test ran on shows, by the text it shows
 * (never its headline, which can hold a hidden version as well). Null while no such capture says, and when blocks
 * disagree or one shows two versions. Only text changes can tell. An observation, never a result: "shipped" says the
 * page showed a variation once the test was over, not that it won.
 */
export function outcomeOf(test: ShownTest, after: StoreBlock[]): AbOutcome | null {
  if (test.status !== "ended" || !test.endedAt) return null;
  const end = test.endedAt.getTime(), late = end + OUTCOME_WITHIN_DAYS * DAY;
  const inTime = after.filter((b) => Date.parse(b.capturedAt) > end && Date.parse(b.capturedAt) <= late);
  // Each page's first capture after the end: a later one may show what the store did next.
  const first = new Map<string, string>();
  for (const b of inTime) if (!first.has(b.pageUrl) || b.capturedAt < first.get(b.pageUrl)!) first.set(b.pageUrl, b.capturedAt);
  let version: number | null = null, seen: StoreBlock | null = null;
  for (const b of inTime) {
    if (b.capturedAt !== first.get(b.pageUrl) || pageMatch(test.pages, b.pageUrl, b.pageType) === false) continue;
    const held = versionsIn(test, plainText(b.text ?? ""));
    if (!held.size) continue;
    const [v] = held;
    if (held.size > 1 || (seen && v !== version)) return null;
    version = v;
    seen ??= b;
  }
  if (!seen || version === null) return null;
  const kept = version < 0 || test.variations[version].control;
  return { kind: kept ? "kept" : "shipped", variation: version < 0 ? null : version, block: blockOf(seen) };
}

/** Whether the block came out of the test: the store shipped a variation, and the block, captured after the end, shows it. */
function cameOutOf(test: ShownTest, outcome: AbOutcome | null, block: BlockFacts): boolean {
  if (outcome?.kind !== "shipped" || outcome.variation === null || !test.endedAt || !block.capturedAt) return false;
  if (Date.parse(block.capturedAt) <= test.endedAt.getTime() || pageMatch(test.pages, block.pageUrl, block.pageType) === false) return false;
  const held = versionsIn(test, plainText(block.text ?? ""));
  return held.size === 1 && held.has(outcome.variation);
}

// ---- Seen from the library: the "A/B tests" page ----

/**
 * A shown test with the store it belongs to (`host` as the store's own row has it, for its page's address). `platform`, the
 * store's, filters the library's page and is never shown with a test.
 */
export type LibraryRow = { test: ShownTest; store: AbTestStore & { siteId: string; platform?: string | null } };

/**
 * What the page asks for: live or ended tests, its filters, and where its page starts. `host`, one store's tests only (its host
 * less www.), is the MCP server's; the page has the store's own tab for that. `platform` and `block` are the page's filters too.
 */
export type LibraryQuery = {
  status: "live" | "ended"; industry: string | null; page: AbPageKind | null; type: AbTestShown["type"] | null; offset: number; host?: string | null;
  platform?: string | null; block?: string | null;
};

/** Ended tests are listed for this long after they ended (the store page's tab and the library's page). */
export const ENDED_LISTED_DAYS = 180;
/** The page lists this many at a time, of no more than MAX_LIBRARY_TESTS read. */
export const LIBRARY_PAGE = 24;
export const MAX_LIBRARY_TESTS = 1000;

/** The page filter's kinds, in the order a shopper walks a store. */
export const PAGE_KINDS = ["home", "collection", "product", "cart", "other", "every"] as const satisfies readonly AbPageKind[];
/** The page kinds as the library's page filter and the charts name them. */
export const PAGE_KIND_LABEL: Record<AbPageKind, string> = {
  home: "Home page", collection: "Collection pages", product: "Product pages", cart: "Cart", other: "Other pages", every: "Every page",
};
/** The kinds of test that may be shown (the display rules): never price, shipping or offer tests. */
export const TEST_TYPES = ["content", "redirect", "theme"] as const satisfies readonly AbTestShown["type"][];
/** An address of each kind of page, for reading a test's rules as pageMatch reads them for a real page. */
const KIND_SAMPLE = { home: "/", collection: "/collections/sample", product: "/products/sample", cart: "/cart" } as const;
/** The store's host in a rule on whole addresses ("https://www.x.com/cart"), which the sample addresses then use. */
const RULE_HOST = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z0-9-]+)(?=[/?#:]|$)/i;

/**
 * The kinds of page a test runs on: those whose sample address its rules take in, read as pageMatch reads them
 * for a block's page. Every page when they take in every kind, or there is no rule; other pages when none. A rule
 * on chosen products is a test on product pages.
 */
export function pageKindsOf(rules: AbPageRule[]): AbPageKind[] {
  if (!rules.length) return ["every"];
  const host = rules.map((r) => (r.on === "url" ? RULE_HOST.exec(r.value.trim())?.[1] : undefined)).find(Boolean) ?? "store.test";
  const sampled = Object.keys(KIND_SAMPLE) as (keyof typeof KIND_SAMPLE)[];
  const kinds: AbPageKind[] = sampled.filter((k) => pageMatch(rules, `https://${host}${KIND_SAMPLE[k]}`, k) === true);
  if (kinds.length === sampled.length) return ["every"];
  if (!kinds.includes("product") && rules.some((r) => r.on === "product")) kinds.push("product");
  return kinds.length ? kinds : ["other"];
}

/** The page's query from its address, anything unknown left out: live tests, no filter, from the start. */
export function libraryQuery(params: URLSearchParams): LibraryQuery {
  const page = params.get("page"), type = params.get("type");
  const text = (key: string) => (params.get(key) ?? "").trim().slice(0, 60) || null;
  return {
    status: params.get("status") === "ended" ? "ended" : "live",
    industry: text("industry"),
    platform: text("platform"),
    page: PAGE_KINDS.includes(page as AbPageKind) ? (page as AbPageKind) : null,
    block: text("block"),
    type: TEST_TYPES.includes(type as AbTestShown["type"]) ? (type as AbTestShown["type"]) : null,
    offset: Math.min(MAX_LIBRARY_TESTS, Math.max(0, Math.floor(Number(params.get("offset")) || 0))),
  };
}

/** One row of the library's query (ab_tests_shown with its store), or null when it breaks a display rule or cannot be read. */
export function libraryRow(row: Record<string, unknown>): LibraryRow | null {
  const test = shownTest(row);
  const { site_id, site_host, brand, industry, platform } = row;
  if (!test || typeof site_id !== "string" || typeof site_host !== "string" || !site_host.trim()) return null;
  const host = site_host.trim().toLowerCase();
  return {
    test,
    store: {
      siteId: site_id, host, brand: typeof brand === "string" && brand.trim() ? brand.trim() : host, industry: typeof industry === "string" && industry ? industry : null,
      platform: typeof platform === "string" && platform ? platform : null,
    },
  };
}

type FacetKey = keyof LibraryTests["facets"];

/** How many rows carry each value (a row counts once per value), in `order` when given, else the commonest first. */
function tally(rows: LibraryRow[], values: (r: LibraryRow) => string[], chosen: string | null, order?: readonly string[]): LibraryTestFacet[] {
  const n = new Map<string, number>();
  for (const r of rows) for (const v of new Set(values(r))) n.set(v, (n.get(v) ?? 0) + 1);
  // The value chosen stays in its list with what it leaves, none included, so the filter still shows it.
  if (chosen && !n.has(chosen)) n.set(chosen, 0);
  const list = [...n].map(([value, count]) => ({ value, count }));
  return order
    ? list.sort((a, b) => order.indexOf(a.value) - order.indexOf(b.value))
    : list.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * The page's list before it is cut into pages: the tests of the status asked for that pass every filter, live ones
 * the newest first and ended ones the most recently seen first; the switch's totals, live and ended, that pass every
 * filter; and each filter's values, counted with the other filters as they are. `blockTypes`: by test, the type of the
 * block it changes on the wall (server/ab-tests.ts, abIndex), for the block filter; a test without one never passes it.
 */
export function libraryList(rows: LibraryRow[], q: LibraryQuery, blockTypes: ReadonlyMap<string, string> = new Map()): Pick<LibraryTests, "totals" | "count" | "facets"> & { matched: LibraryRow[] } {
  const kinds = new Map(rows.map((r) => [r.test.id, pageKindsOf(r.test.pages)]));
  const ofStatus = rows.filter((r) => r.test.status === q.status);
  const store = q.host ? q.host.trim().toLowerCase().replace(/^www\./, "") : null;
  const passes = (r: LibraryRow, skip?: FacetKey) =>
    (!store || r.store.host.replace(/^www\./, "") === store)
    && (skip === "industry" || !q.industry || r.store.industry === q.industry)
    && (skip === "platform" || !q.platform || r.store.platform === q.platform)
    && (skip === "page" || !q.page || (kinds.get(r.test.id) ?? []).includes(q.page))
    && (skip === "block" || !q.block || blockTypes.get(r.test.id) === q.block)
    && (skip === "type" || !q.type || r.test.type === q.type);
  const one = (v: string | null | undefined) => (v ? [v] : []);
  const facets: LibraryTests["facets"] = {
    industry: tally(ofStatus.filter((r) => passes(r, "industry")), (r) => one(r.store.industry), q.industry),
    platform: tally(ofStatus.filter((r) => passes(r, "platform")), (r) => one(r.store.platform), q.platform ?? null),
    page: tally(ofStatus.filter((r) => passes(r, "page")), (r) => kinds.get(r.test.id) ?? [], q.page, PAGE_KINDS),
    block: tally(ofStatus.filter((r) => passes(r, "block")), (r) => one(blockTypes.get(r.test.id)), q.block ?? null),
    type: tally(ofStatus.filter((r) => passes(r, "type")), (r) => [r.test.type], q.type, TEST_TYPES),
  };
  const at = (r: LibraryRow) => (q.status === "live" ? r.test.firstLiveAt : r.test.lastSeenAt).getTime();
  const matched = ofStatus.filter((r) => passes(r)).sort((a, b) => at(b) - at(a) || a.store.brand.localeCompare(b.store.brand) || a.test.id.localeCompare(b.test.id));
  return {
    totals: { live: rows.filter((r) => r.test.status === "live" && passes(r)).length, ended: rows.filter((r) => r.test.status === "ended" && passes(r)).length },
    count: matched.length,
    facets,
    matched,
  };
}

/** One test of the page: as the store page's tab shows it (its store's pictures and blocks, what it kept), with its store. */
export function libraryTestShown(row: LibraryRow, shots: VersionShot[], blocks: StoreBlock[], now: Date, after: StoreBlock[] = []): LibraryTestShown {
  return { ...siteTestShown(row.test, shots, blocks, now, after), store: { host: row.store.host, brand: row.store.brand, industry: row.store.industry } };
}

// ---- Seen from the wall: its "A/B test" filter ----

/**
 * What the A/B test filter on the wall says of a block: "live", a live test changes it; "ended", only a test that has
 * ended did (the version it shows may be the one the store shipped: the block viewer's badge says so).
 */
export type AbBlockState = "live" | "ended";

/**
 * What the store's tests are to one block of the wall, as the block viewer has it for the block itself (testShown's
 * `where`: Blimp pictured the test's versions on it, or it holds a text the test changes on a page the test runs on).
 * Null: no test changes it. `block.shots`: the pictures of test versions made in its capture, at its width.
 */
export function blockState(tests: ShownTest[], block: BlockFacts): AbBlockState | null {
  let ended = false;
  for (const test of tests) {
    if (!changesBlock(test, block)) continue;
    if (test.status === "live") return "live";
    ended = true;
  }
  return ended ? "ended" : null;
}

/** Whether the test changes the block, as testShown says "block". */
export function changesBlock(test: ShownTest, block: BlockFacts): boolean {
  return picturesFor(test, block).onBlock || whereFor(test, block).where === "block";
}

const NEAR: Record<AbWhere, number> = { block: 0, page: 1, store: 2 };
/** The panel lists no more than this. */
export const MAX_TESTS = 12;

/**
 * The store's tests seen from the block: this block's first, then its page's, then the rest of the
 * store; live before ended; the most recently seen first. The badge shows for a live test anywhere on
 * the store, or an ended one on this block or its page; without a badge, nothing is listed. A block
 * that came out of a test (captured after it ended, showing the variation the store shipped) says so,
 * unless a live test changes the block itself. `after`: by test, the blocks of our first capture of its
 * pages after it ended.
 */
export function testsForBlock(
  tests: ShownTest[], block: BlockFacts, now: Date, after: ReadonlyMap<string, StoreBlock[]> = new Map(),
): Omit<BlockTests, "blockId"> & { tests: AbTestShown[] } {
  const seen = tests.map((t) => ({ test: t, shown: testShown(t, block, now, after.get(t.id)) }));
  const shown = seen.map((s) => s.shown).sort((a, b) =>
    NEAR[a.where] - NEAR[b.where] || Number(b.status === "live") - Number(a.status === "live") || b.lastSeenAt.localeCompare(a.lastSeenAt));
  const live = shown.find((t) => t.status === "live");
  const shipped = seen.some((s) => cameOutOf(s.test, s.shown.outcome, block));
  const near = shown.find((t) => t.status === "ended" && t.where !== "store");
  const badge = live?.where === "block" ? { state: "live" as const, where: live.where }
    : shipped ? { state: "shipped" as const, where: "block" as const }
    : live ? { state: "live" as const, where: live.where }
    : near ? { state: "ended" as const, where: near.where } : null;
  if (!badge) return { badge: null, count: 0, tests: [] };
  const listed = shown.slice(0, MAX_TESTS);
  return { badge, count: listed.length, tests: listed };
}

// ---- For the panel ----

/**
 * The words two versions of a text share at the start and at the end, and what differs between them,
 * so the panel can mark the change: "Doctor Formulated [Supplement] for Women".
 */
export function wordDiff(a: string, b: string): { head: string; a: string; b: string; tail: string } {
  const x = a.split(/(\s+)/), y = b.split(/(\s+)/);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  let j = 0;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  return { head: x.slice(0, i).join(""), a: x.slice(i, x.length - j).join(""), b: y.slice(i, y.length - j).join(""), tail: x.slice(x.length - j).join("") };
}
