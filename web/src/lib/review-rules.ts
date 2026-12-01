// Block reviews (migration 22): the fixed lists and the rules about what a hide may do.
//
// Pure, with no imports: the web app, its tests and platform/src/hide-blocks.ts all read this one
// file, so the app, the script and (later) the MCP tools cannot disagree about what is allowed.
//
// Three things a person might mean by "remove this block", kept apart:
//   - Hide from the wall: allowed for any block. It leaves the Blocks wall and search; its page is
//     untouched. This is blocks.wall_hidden.
//   - Remove a block from its page: never. The page viewer lays every block over the full-page
//     screenshot by its `top`, so a missing one leaves a gap. There is no such action anywhere.
//   - Take the page down: a page decision (reject or retake the capture), not a block one.
// So when a block is so badly captured that the page itself is wrong, the fix is a page retake:
// hiding such a block opens one without the reviewer asking (hideChecks, opensRetake).

/** What is wrong, for people. An agent's own labels are stored as given. */
export const ISSUES = [
  { key: "blank", label: "Blank", hint: "Failed or empty capture" },
  { key: "whole-page", label: "Whole page", hint: "A full page cut as one block" },
  { key: "cut-mid-section", label: "Cut mid-section", hint: "Starts or ends inside a section" },
  { key: "sliver", label: "Sliver", hint: "A strip with no content" },
  { key: "overlay", label: "Overlay", hint: "Cookie banner, popup or bot wall in the shot" },
  { key: "low-value", label: "Low value", hint: "Nothing a user would learn from" },
  { key: "wrong-type", label: "Wrong type", hint: "The block type or tags are wrong" },
  { key: "duplicate", label: "Duplicate", hint: "The same block is already on the wall" },
  { key: "other", label: "Other", hint: "Say what in the comment" },
] as const;
export type Issue = (typeof ISSUES)[number]["key"];
export const isIssue = (value: unknown): value is Issue => ISSUES.some((i) => i.key === value);
export const issueLabel = (key: string | null | undefined) => ISSUES.find((i) => i.key === key)?.label ?? (key === "whole-site" ? "Whole site" : key === "site-review" ? "Site review" : (key ?? ""));

/** With one of these the page itself is probably wrong, not only the block. */
export const PAGE_ISSUES: readonly string[] = ["blank", "whole-page", "cut-mid-section"];
/** A block covering more of its page than this is a page problem too. */
export const PAGE_SHARE = 0.5;

/**
 * What an agent may hide with no person confirming (brief, owner question 3): a failed capture and
 * an empty strip, which leave nothing to judge. Whether a block is worth showing ("low-value") and
 * everything else stays a person's call: the agent marks those "needs a person" with its reason.
 */
export const AGENT_MAY_HIDE: readonly string[] = ["blank", "sliver"];

export type ReviewAction = "keep" | "hide" | "retake" | "retag";
export type ReviewStatus = "open" | "applied" | "rejected" | "needs_person";
/** "site": one hide that took every block of a store off the wall (migration 0025). */
export type ReviewScope = "block" | "section" | "page" | "site";
/** What a site-wide hide or retake records as the block review's issue: not one a person picks for a block. */
export const WHOLE_SITE = "whole-site";
/** What a hide of blocks chosen in a site review records as each block review's issue. */
export const SITE_PICK = "site-review";

/** Where a reviewed block sat: enough to find the matching block of a later capture. */
export type CaptureKey = { host: string; url: string; viewport: string; index: number; top: number; height: number; type: string };

/** One warning raised before a hide. `confirm`: the reviewer must say "anyway". `opensRetake`: a page retake is opened too. */
export type ReviewCheck = { code: "page-fault" | "covers-page" | "empties-store"; message: string; confirm: boolean; opensRetake: boolean; overridden?: boolean };

export type HideFacts = {
  host: string;
  issue: string | null;
  /** The block's and its page's height in CSS pixels; pageHeight null when the capture did not record it. */
  blockHeight: number;
  pageHeight: number | null;
  /** The store keeps at least one other block that can show on the wall after this hide. */
  storeKeepsOthers: boolean;
};

/**
 * What to tell the reviewer before a block is hidden from the wall. Hiding is always possible: a
 * page fault opens a page retake alongside it, and emptying a store's wall needs a confirmation.
 * The checks that belong to taking a page down (a flow losing a step, a store losing its last
 * page) come with the approval step, where that action exists.
 */
export function hideChecks(f: HideFacts): ReviewCheck[] {
  const checks: ReviewCheck[] = [];
  if (f.issue && PAGE_ISSUES.includes(f.issue)) {
    checks.push({ code: "page-fault", confirm: false, opensRetake: true,
      message: `"${issueLabel(f.issue)}" usually means the page was captured wrongly. The block is hidden for now and a page retake is opened.` });
  } else if (f.pageHeight && f.pageHeight > 0 && f.blockHeight / f.pageHeight > PAGE_SHARE) {
    checks.push({ code: "covers-page", confirm: false, opensRetake: true,
      message: `This block is ${Math.round((f.blockHeight / f.pageHeight) * 100)}% of its page, so the page was probably cut wrongly. The block is hidden for now and a page retake is opened.` });
  }
  if (!f.storeKeepsOthers) {
    checks.push({ code: "empties-store", confirm: true, opensRetake: false, message: `This would leave ${f.host} with no blocks on the wall.` });
  }
  return checks;
}

/** What a hidden block records as its reason. platform/src/hide-blocks.ts writes the same, and its --status reads the issue back out. */
export function hiddenReason(issue: string | null | undefined, why?: string | null, score?: number | null): string {
  const rated = typeof score === "number" ? ` (${score}/5)` : "";
  const text = (why ?? "").replace(/\s+/g, " ").trim();
  return `review: ${issue || "hide"}${rated}${text ? `: ${text}` : ""}`.slice(0, 300);
}

/**
 * What a marked part of a block is. A closed list, so every reviewer (and the agent that learns
 * from them) uses the same words: "badge" here and "tag" there would be two things to a reader of
 * the reviews. "other" is for what the list lacks; its note says what.
 */
export const ELEMENTS = [
  { key: "heading", label: "Heading", hint: "A title or headline" },
  { key: "text", label: "Text", hint: "A paragraph or line of copy" },
  { key: "button", label: "Button", hint: "A button or call to action" },
  { key: "link", label: "Link", hint: "A text link" },
  { key: "badge", label: "Badge", hint: "A small marker on something: Sale, New, -20%" },
  { key: "label", label: "Label", hint: "A short caption naming something: a field name, a category" },
  { key: "image", label: "Image", hint: "A photo or illustration" },
  { key: "video", label: "Video", hint: "A video or an animation" },
  { key: "icon", label: "Icon", hint: "A small symbol" },
  { key: "logo", label: "Logo", hint: "A brand or partner mark" },
  { key: "price", label: "Price", hint: "A price, with or without the old one struck out" },
  { key: "rating", label: "Rating", hint: "Stars or a review count" },
  { key: "product-card", label: "Product card", hint: "One product in a grid or a row" },
  { key: "card", label: "Card", hint: "Any other boxed item in a set" },
  { key: "form-field", label: "Form field", hint: "An input, a dropdown, a checkbox" },
  { key: "menu", label: "Menu", hint: "Navigation links or a menu" },
  { key: "banner", label: "Banner", hint: "A promo or announcement strip" },
  { key: "slider-control", label: "Slider control", hint: "Arrows, dots or tabs that move a carousel" },
  { key: "popup", label: "Popup", hint: "A cookie banner, a modal, a chat bubble" },
  { key: "other", label: "Other", hint: "Say what in the comment" },
] as const;
export type Element = (typeof ELEMENTS)[number]["key"];
export const isElement = (value: unknown): value is Element => ELEMENTS.some((e) => e.key === value);
export const elementLabel = (key: string | null | undefined) => ELEMENTS.find((e) => e.key === key)?.label ?? key ?? "";

/** What is wrong with a marked part, when anything is. The block's own words where they fit (blank, overlay), so the two read alike. */
export const ELEMENT_ISSUES = [
  { key: "blank", label: "Blank", hint: "Empty or failed to load" },
  { key: "cut-off", label: "Cut off", hint: "The block ends in the middle of it" },
  { key: "overlay", label: "Overlay", hint: "Something covers it, or it covers the block" },
  { key: "broken", label: "Broken", hint: "It rendered wrongly: overlapping, squashed, out of place" },
  { key: "misplaced", label: "Not this block's", hint: "It belongs to the block above or below" },
  { key: "low-value", label: "Low value", hint: "Nothing a user would learn from" },
  { key: "other", label: "Other", hint: "Say what in the comment" },
] as const;
export type ElementIssue = (typeof ELEMENT_ISSUES)[number]["key"];
export const isElementIssue = (value: unknown): value is ElementIssue => ELEMENT_ISSUES.some((i) => i.key === value);
export const elementIssueLabel = (key: string | null | undefined) => ELEMENT_ISSUES.find((i) => i.key === key)?.label ?? key ?? "";

/**
 * A part of a block a reviewer marked (cropped) in the queue: a box in fractions (0 to 1) of the
 * block's own width and height, from its top left corner. First what it is (`element`), then, only
 * when something is wrong with it, what (`issue`) and why (`note`). A part with no issue is a label
 * and nothing more: "this is a badge". Fractions, so the box holds whatever size the screenshot is
 * drawn or stored at.
 *
 * `element` is null only on parts marked before it existed.
 */
export type ReviewRegion = { x: number; y: number; w: number; h: number; element: string | null; issue: string | null; note: string | null };
/** How many parts one review may mark, and the smallest side of one (1% of the block). */
export const MAX_REGIONS = 8;
const MIN_REGION = 0.01;

/**
 * Marked parts, checked: boxes kept inside the block, rounded to a ten-thousandth, notes trimmed.
 * Each says what it is; "Other", as an element or as an issue, needs its comment. Null or absent is none.
 */
export function cleanRegions(value: unknown): ReviewRegion[] | { error: string } {
  if (value == null) return [];
  if (!Array.isArray(value)) return { error: "regions must be a list of boxes." };
  if (value.length > MAX_REGIONS) return { error: `Mark at most ${MAX_REGIONS} parts in one review.` };
  const out: ReviewRegion[] = [];
  const round = (n: number) => Math.round(n * 10_000) / 10_000;
  for (const item of value) {
    const r = item as Record<string, unknown> | null;
    if (!r || typeof r !== "object" || ![r.x, r.y, r.w, r.h].every((n) => typeof n === "number" && Number.isFinite(n))) return { error: "Each marked part needs x, y, w and h as numbers from 0 to 1." };
    const x = Math.min(Math.max(r.x as number, 0), 1), y = Math.min(Math.max(r.y as number, 0), 1);
    const w = Math.min(r.w as number, 1 - x), h = Math.min(r.h as number, 1 - y);
    if (w < MIN_REGION || h < MIN_REGION) return { error: "A marked part is too small, or outside the block." };
    const note = typeof r.note === "string" ? r.note.replace(/\s+/g, " ").trim().slice(0, 500) || null : null;
    if (!isElement(r.element)) return { error: "Say what each marked part is: a button, a badge, a label…" };
    if (r.issue != null && r.issue !== "" && !isElementIssue(r.issue)) return { error: `A marked part's issue must be one of: ${ELEMENT_ISSUES.map((i) => i.key).join(", ")}` };
    const issue = isElementIssue(r.issue) ? r.issue : null;
    if ((r.element === "other" || issue === "other") && !note) return { error: 'A marked part set to "Other" needs a comment saying what.' };
    out.push({ x: round(x), y: round(y), w: round(w), h: round(h), element: r.element, issue, note });
  }
  return out;
}

/** A marked part in the block's own pixels (the size it was captured at), for a reader that crops the screenshot. */
export function regionBox(r: Pick<ReviewRegion, "x" | "y" | "w" | "h">, block: { width: number; height: number }): { left: number; top: number; width: number; height: number } {
  return { left: Math.round(r.x * block.width), top: Math.round(r.y * block.height), width: Math.max(1, Math.round(r.w * block.width)), height: Math.max(1, Math.round(r.h * block.height)) };
}

export type ReviewInput = { action?: unknown; issue?: unknown; comment?: unknown; scope?: unknown; type?: unknown; tags?: unknown; apply?: unknown; regions?: unknown };
export type CleanReview = {
  action: ReviewAction; issue: Issue | null; comment: string | null; scope: "block" | "section";
  /** For a retag: the type to set, and the style tags to set with it (null leaves the block's tags as they are). */
  type: string | null; tags: string[] | null;
  /** The parts of the block the review is about; empty for the whole block. */
  regions: ReviewRegion[];
};
/** The closed lists a retag picks from: the tagger's own (platform/src/taxonomy.ts). Passed in, so this file stays without imports. */
export type TagLists = { types: readonly string[]; tags: readonly string[] };

/** A person's review, checked: the cleaned values, or what is wrong with it. A retag needs the lists to check against. */
export function cleanReview(input: ReviewInput, lists?: TagLists): CleanReview | { error: string } {
  const { action } = input;
  if (action !== "keep" && action !== "hide" && action !== "retake" && action !== "retag") return { error: "action must be keep, hide, retake or retag" };
  const comment = typeof input.comment === "string" ? input.comment.replace(/\s+/g, " ").trim().slice(0, 2000) || null : null;
  if (input.issue != null && input.issue !== "" && !isIssue(input.issue)) return { error: `issue must be one of: ${ISSUES.map((i) => i.key).join(", ")}` };
  let issue = isIssue(input.issue) ? input.issue : null;
  let type: string | null = null, tags: string[] | null = null;
  if (action === "retag") {
    if (!lists) return { error: "A retag needs the list of block types to check against." };
    if (typeof input.type !== "string" || !lists.types.includes(input.type)) return { error: "Pick the block type from the list." };
    type = input.type;
    if (input.tags != null) {
      if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== "string" || !lists.tags.includes(t))) return { error: "Style tags must come from the list." };
      tags = [...new Set(input.tags as string[])];
    }
    // Correcting a type is saying the type was wrong: no need to make the reviewer say so twice.
    issue ??= "wrong-type";
  }
  // A flag (a hide that is not applied) may come with nothing: one press on the wall puts the block
  // in the queue, and whoever decides it there says what is wrong.
  const flag = action === "hide" && input.apply === false;
  if (action !== "keep" && !issue && !flag) return { error: "Say what is wrong: pick an issue." };
  if (issue === "other" && !comment) return { error: '"Other" needs a comment saying what is wrong.' };
  const scope = input.scope === "section" ? "section" : "block";
  if (scope === "section" && action !== "hide") return { error: "Only a hide can cover a whole section." };
  const regions = cleanRegions(input.regions);
  if ("error" in regions) return regions;
  return { action, issue, comment, scope, type, tags, regions };
}

/** A review as the app shows it. */
export type ReviewRecord = {
  id: string;
  blockId: string | null;
  key: CaptureKey;
  scope: ReviewScope;
  parentId: string | null;
  reviewer: { kind: "person" | "agent"; label: string };
  action: ReviewAction;
  issue: string | null;
  score: number | null;
  comment: string | null;
  /** For a retag: the type (and style tags, when given) the reviewer set or proposes. */
  proposedType: string | null;
  proposedTags: string[] | null;
  status: ReviewStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  checks: ReviewCheck[];
  /** How many blocks this review hid (a section hide covers several). */
  hid: number;
  /** The parts of the block the reviewer marked; empty when the review is of the whole block. */
  regions: ReviewRegion[];
  createdAt: string;
};

// ---------------------------------------------------------------- a page captured again
//
// A recapture writes new block rows: a hide or a hand-set type sits on the old ones. The importer
// (platform/src/recapture.ts) carries each to the block of the new capture that is the same block,
// by the rule below, and asks a person about the ones it cannot place. The rule errs towards
// asking: a hide carried to the wrong block takes good content off the wall with nobody looking.

/** What says where a block sat and what it held, on either side of a recapture. */
export type Placed = { id: string; viewport: string; top: number; height: number; typeHint: string; text: string };

/** How far a block may have grown or shrunk and still be itself: 15% of its height, and never less than 24px. */
export const SAME_HEIGHT = { share: 0.15, min: 24 };
/** How far it may have moved: 15% of how far down the page it was, and never less than 400px (a banner added above moves everything). */
export const SAME_TOP = { share: 0.15, min: 400 };
/** How much of their words two blocks must share when they have any: half, counted over both. */
export const SAME_WORDS = 0.5;
/** Under this many characters a block has no text to compare (an image, a spacer, a failed capture). */
const WORDLESS = 20;

const words = (text: string) => new Set(text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 4000).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1));
const sectionOf = (typeHint: string) => typeHint.replace(/-part$/, "");

/** Whether two blocks hold the same thing: both without text, or sharing half their words. A blank block that now has text does not. */
export function sameContent(a: string, b: string): boolean {
  const short = (t: string) => t.replace(/\s+/g, " ").trim().length < WORDLESS;
  if (short(a) || short(b)) return short(a) && short(b);
  const x = words(a), y = words(b);
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  const all = x.size + y.size - shared;
  return all > 0 && shared / all >= SAME_WORDS;
}

/** Whether `now` is `was` after a recapture: same viewport and section name, about the same size and place, the same content. */
export function sameBlock(was: Placed, now: Placed): boolean {
  return was.viewport === now.viewport && sectionOf(was.typeHint) === sectionOf(now.typeHint)
    && Math.abs(now.height - was.height) <= Math.max(SAME_HEIGHT.min, was.height * SAME_HEIGHT.share)
    && Math.abs(now.top - was.top) <= Math.max(SAME_TOP.min, was.top * SAME_TOP.share)
    && sameContent(was.text, now.text);
}

/**
 * Where each old block went in the new capture. `same` is the new block that is it (never two old
 * blocks to one new one: the nearest pair is taken first). Without one, `near` is the new block now
 * at that place, for a person to look at; null when the viewport has no blocks at all.
 */
export function placeAfterRecapture(was: Placed[], now: Placed[]): Map<string, { same: Placed | null; near: Placed | null }> {
  const pairs: { old: Placed; fresh: Placed; apart: number }[] = [];
  for (const old of was) for (const fresh of now) if (sameBlock(old, fresh)) pairs.push({ old, fresh, apart: Math.abs(fresh.top - old.top) });
  pairs.sort((a, b) => a.apart - b.apart || a.fresh.top - b.fresh.top);
  const taken = new Set<string>(), placed = new Map<string, Placed>();
  for (const { old, fresh } of pairs) {
    if (placed.has(old.id) || taken.has(fresh.id)) continue;
    placed.set(old.id, fresh);
    taken.add(fresh.id);
  }
  const out = new Map<string, { same: Placed | null; near: Placed | null }>();
  for (const old of was) {
    const same = placed.get(old.id) ?? null;
    let near: Placed | null = null;
    if (!same) {
      // The block covering most of where it was; failing any overlap, the closest one.
      const overlap = (b: Placed) => Math.min(b.top + b.height, old.top + old.height) - Math.max(b.top, old.top);
      for (const b of now) {
        if (b.viewport !== old.viewport) continue;
        if (!near || overlap(b) > overlap(near) || (overlap(b) === overlap(near) && Math.abs(b.top - old.top) < Math.abs(near.top - old.top))) near = b;
      }
    }
    out.set(old.id, { same, near });
  }
  return out;
}

export const STATUS_LABEL: Record<ReviewStatus, string> = { open: "Open", applied: "Done", rejected: "Not done", needs_person: "Needs a person" };
export const ACTION_LABEL: Record<ReviewAction, string> = { keep: "Keep", hide: "Hide", retake: "Retake page", retag: "Correct type" };

// ---------------------------------------------------------------- reviews of a whole site
//
// A site (a store) is flagged like a block, from the Sites page or its profile, and then judged:
// is it worth having in the library, and is anything wrong with how it was captured. A verdict is
// a record only (migration 0025). Two actions do something: hiding the whole site from the wall,
// and asking for every page of it to be captured again. Both are reversible, and neither removes
// the site from Sites or a block from its page.

/** What is wrong with a site, for people. An agent's own labels are stored as given. */
export const SITE_ISSUES = [
  { key: "broken-capture", label: "Broken capture", hint: "Pages are blank, cut wrongly or missing" },
  { key: "blocked", label: "Blocked", hint: "A bot wall, cookie wall or password page instead of the store" },
  { key: "not-a-store", label: "Not a store", hint: "Not an e-commerce site" },
  { key: "duplicate", label: "Duplicate", hint: "The same store is in the library under another host" },
  { key: "offline", label: "Offline", hint: "The store is closed, parked or gone" },
  { key: "wrong-details", label: "Wrong details", hint: "Its name, platform or industry is wrong" },
  { key: "low-quality", label: "Low quality", hint: "A weak or unfinished design" },
  { key: "other", label: "Other", hint: "Say what in the comment" },
] as const;
export type SiteIssue = (typeof SITE_ISSUES)[number]["key"];
export const isSiteIssue = (value: unknown): value is SiteIssue => SITE_ISSUES.some((i) => i.key === value);
export const siteIssueLabel = (key: string | null | undefined) => SITE_ISSUES.find((i) => i.key === key)?.label ?? key ?? "";

/** What a reviewer says about a site. */
export const SITE_VERDICTS = [
  { key: "valuable", label: "Of value", hint: "Worth having in the library, nothing wrong" },
  { key: "problem", label: "Has problems", hint: "Worth having, but something is wrong: say what" },
  { key: "not-valuable", label: "Not of value", hint: "Nothing a user would learn from" },
] as const;
export type SiteVerdict = (typeof SITE_VERDICTS)[number]["key"];
export const isSiteVerdict = (value: unknown): value is SiteVerdict => SITE_VERDICTS.some((v) => v.key === value);
export const siteVerdictLabel = (key: string | null | undefined) => SITE_VERDICTS.find((v) => v.key === key)?.label ?? "Flagged";

/** What can be done to a whole site, beside judging it. */
export type SiteAction = "hide" | "retake";
export const isSiteAction = (value: unknown): value is SiteAction => value === "hide" || value === "retake";
export const SITE_ACTION_LABEL: Record<SiteAction, string> = { hide: "Hide from wall", retake: "Retake site" };

export type CleanSiteReview = { verdict: SiteVerdict | null; issue: SiteIssue | null; comment: string | null };

/**
 * A person's review of a site, checked. With no verdict it is a flag, and may come with nothing
 * (one press on a site). "Has problems" must say which problem; "Other" needs a comment.
 */
export function cleanSiteReview(input: { verdict?: unknown; issue?: unknown; comment?: unknown }): CleanSiteReview | { error: string } {
  if (input.verdict != null && input.verdict !== "" && !isSiteVerdict(input.verdict)) return { error: `verdict must be one of: ${SITE_VERDICTS.map((v) => v.key).join(", ")}` };
  const verdict = isSiteVerdict(input.verdict) ? input.verdict : null;
  if (input.issue != null && input.issue !== "" && !isSiteIssue(input.issue)) return { error: `issue must be one of: ${SITE_ISSUES.map((i) => i.key).join(", ")}` };
  const issue = isSiteIssue(input.issue) ? input.issue : null;
  const comment = typeof input.comment === "string" ? input.comment.replace(/\s+/g, " ").trim().slice(0, 2000) || null : null;
  if (verdict === "problem" && !issue) return { error: "Say what the problem is: pick an issue." };
  if (issue === "other" && !comment) return { error: '"Other" needs a comment saying what is wrong.' };
  return { verdict, issue, comment };
}

/** A site review as the app shows it. */
export type SiteReviewRecord = {
  id: string;
  host: string;
  /** Null for a review of the whole site; set, the review is about that one page of it. */
  pageUrl: string | null;
  reviewer: { kind: "person" | "agent"; label: string };
  /** Null while it is only a flag. */
  verdict: SiteVerdict | null;
  /** Set when the review did something to the site: hid it from the wall, or sent its pages for a retake. */
  action: SiteAction | null;
  issue: string | null;
  comment: string | null;
  status: ReviewStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
};
