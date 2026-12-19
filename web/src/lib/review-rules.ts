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
/**
 * What a review is about (block_reviews.about, migration 0050), told to the reviewer on every panel and to the LLMs
 * that read the reviews. Not the same as the scope: a retake is always scope "page", because the crawler captures
 * pages, and one asked for because of a single block is about that block.
 */
export type ReviewAbout = "block" | "page" | "site";
export const isReviewAbout = (value: unknown): value is ReviewAbout => value === "block" || value === "page" || value === "site";
export const ABOUT_LABEL: Record<ReviewAbout, string> = { block: "Block", page: "Full page", site: "Whole site" };
/** The same inside a sentence: "a retake of this block". */
export const ABOUT_WORDS: Record<ReviewAbout, string> = { block: "this block", page: "the full page", site: "the whole site" };
/** What a site-wide hide or retake records as the block review's issue: not one a person picks for a block. */
export const WHOLE_SITE = "whole-site";
/** What a hide of blocks chosen in a site review records as each block review's issue. */
export const SITE_PICK = "site-review";
/** The issue in words, or null when there is none to say: those two only mark where the review was made, which `about` says. */
export const saidIssue = (issue: string | null | undefined) => (issue && issue !== WHOLE_SITE && issue !== SITE_PICK ? issueLabel(issue) : null);

/** Where a reviewed block sat: enough to find the matching block of a later capture. */
export type CaptureKey = { host: string; url: string; viewport: string; index: number; top: number; height: number; type: string };

/** One warning raised before a hide. `confirm`: the reviewer must say "anyway". `opensRetake`: a page retake is opened too. */
export type ReviewCheck = { code: "page-fault" | "covers-page" | "empties-store" | "flow-step" | "page-gone" | "store-gone"; message: string; confirm: boolean; opensRetake: boolean; overridden?: boolean };

/**
 * The page types that are a step in a store's flow, in the order a shopper walks them. The same
 * list as FLOW_STEPS in lib/flows.ts, repeated because this file has no imports (a test holds the
 * two together).
 */
export const FLOW_PAGES: readonly string[] = ["home", "collection", "product", "cart"];
export const isFlowPage = (pageType: string | null | undefined) => Boolean(pageType && FLOW_PAGES.includes(pageType));

export type HideFacts = {
  host: string;
  issue: string | null;
  /** The block's and its page's height in CSS pixels; pageHeight null when the capture did not record it. */
  blockHeight: number;
  pageHeight: number | null;
  /** The store keeps at least one other block that can show on the wall after this hide. */
  storeKeepsOthers: boolean;
  /** The type of the page the block is on (home, product…); absent where the caller does not know it. */
  pageType?: string | null;
};

/**
 * What to tell the reviewer before a block is hidden from the wall. Hiding is always possible: a
 * page fault opens a page retake alongside it, and emptying a store's wall needs a confirmation.
 *
 * A block on a home, collection, product or cart page is part of a step in its store's flow. A
 * hide does not touch the flow (the page keeps every block), so this only says so, naming the
 * step: a reviewer who hid a broken block must not think the flow is clean now. The checks that
 * belong to taking a page down (a flow losing a step, a store losing its last page) come with the
 * approval step, where that action exists.
 */
export function hideChecks(f: HideFacts): ReviewCheck[] {
  const checks: ReviewCheck[] = [];
  if (f.issue && PAGE_ISSUES.includes(f.issue)) {
    checks.push({ code: "page-fault", confirm: false, opensRetake: true,
      message: `"${issueLabel(f.issue)}" usually means the page was captured wrongly. The block is hidden for now and a retake of it is opened.` });
  } else if (f.pageHeight && f.pageHeight > 0 && f.blockHeight / f.pageHeight > PAGE_SHARE) {
    checks.push({ code: "covers-page", confirm: false, opensRetake: true,
      message: `This block is ${Math.round((f.blockHeight / f.pageHeight) * 100)}% of its page, so the page was probably cut wrongly. The block is hidden for now and a retake of it is opened.` });
  }
  if (!f.storeKeepsOthers) {
    checks.push({ code: "empties-store", confirm: true, opensRetake: false, message: `This would leave ${f.host} with no blocks on the wall.` });
  }
  if (isFlowPage(f.pageType)) {
    const retake = checks.some((c) => c.opensRetake);
    checks.push({ code: "flow-step", confirm: false, opensRetake: false,
      message: `It is on the ${f.pageType} page, a step in ${f.host}'s flow, and stays there: a hide only takes it off the wall.${retake ? "" : " If the page looks wrong in the flow, ask for a page retake."}` });
  }
  return checks;
}

export type TakedownFacts = {
  host: string;
  /** The type of the page (home, product…). */
  pageType: string | null;
  /** The capture is the one users see of its page. A capture that is only waiting, or older than the live one, takes nothing down. */
  live: boolean;
  /** The page has an older approved capture, which becomes the live one again. */
  fallback: boolean;
  /** The store has another page users can see. */
  otherPages: boolean;
};

/**
 * What to tell the reviewer before a capture users see is taken down (rejected, or sent for a
 * retake). A single block can never be taken off its page; the page as a whole can, and then:
 *   - with an older approved capture, that one shows again and nothing is lost: no warning;
 *   - without one the page disappears from its store's profile: said, and the reason the reviewer
 *     gives is required anyway;
 *   - if it is a step of the store's flow (home, collection, product, cart), the flow loses that
 *     step: a second confirmation;
 *   - if it is the store's last page, the store comes off the site: refused unless confirmed.
 */
export function takedownChecks(f: TakedownFacts): ReviewCheck[] {
  if (!f.live || f.fallback) return [];
  const checks: ReviewCheck[] = [{ code: "page-gone", confirm: false, opensRetake: false,
    message: `This is the only approved capture of the page, so the page disappears from ${f.host}'s profile until a new capture is approved.` }];
  if (isFlowPage(f.pageType)) checks.push({ code: "flow-step", confirm: true, opensRetake: false,
    message: `It is the ${f.pageType} page, a step in ${f.host}'s flow: the flow loses that step.` });
  if (!f.otherPages) checks.push({ code: "store-gone", confirm: true, opensRetake: false,
    message: `It is the last page of ${f.host} users can see: the store comes off the site.` });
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
 *
 * `earlier` is set by the importer (platform/src/recapture.ts) on a part that was marked on a
 * capture before the one the review is on now, where the block came back different: the box is
 * where the part was, and may not line up with anything. A person who marks the block again
 * leaves it off.
 */
export type ReviewRegion = { x: number; y: number; w: number; h: number; element: string | null; issue: string | null; note: string | null; earlier?: boolean };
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
    out.push({ x: round(x), y: round(y), w: round(w), h: round(h), element: r.element, issue, note, ...(r.earlier === true && { earlier: true }) });
  }
  return out;
}

/** A marked part in the block's own pixels (the size it was captured at), for a reader that crops the screenshot. */
export function regionBox(r: Pick<ReviewRegion, "x" | "y" | "w" | "h">, block: { width: number; height: number }): { left: number; top: number; width: number; height: number } {
  return { left: Math.round(r.x * block.width), top: Math.round(r.y * block.height), width: Math.max(1, Math.round(r.w * block.width)), height: Math.max(1, Math.round(r.h * block.height)) };
}

/**
 * A marked part in words for whoever runs the retake: what it is, what is wrong with it, and where
 * on the page it was (CSS pixels down the page at that viewport, and how far across the block).
 * "Button, cut off: desktop, 1,840 to 1,930px down the page, 12% to 40% across. Ends mid-word"
 */
export function regionLine(r: ReviewRegion, key: Pick<CaptureKey, "viewport" | "top" | "height">): string {
  const px = (n: number) => Math.round(n).toLocaleString("en-GB");
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const what = [r.element ? elementLabel(r.element) : "Part", r.issue ? elementIssueLabel(r.issue).toLowerCase() : null].filter(Boolean).join(", ");
  return `${what}: ${key.viewport}, ${px(key.top + r.y * key.height)} to ${px(key.top + (r.y + r.h) * key.height)}px down the page, ${pct(r.x)} to ${pct(r.x + r.w)} across${r.note ? `. ${r.note}` : ""}`;
}

/**
 * A review's marked parts in words (regionLine), placed on the page by where its block sat (its
 * capture_key). Parts with no place to give (a malformed row) are left out. For whoever runs a
 * retake (npm run retakes) and for the review learner (server/learner-run.ts).
 */
export function markedLines(regions: unknown, key: Partial<CaptureKey> | null): string[] {
  if (!Array.isArray(regions) || !key || typeof key.top !== "number" || typeof key.height !== "number") return [];
  const at = { viewport: key.viewport ?? "desktop", top: key.top, height: key.height };
  return (regions as ReviewRegion[]).filter((r) => r && [r.x, r.y, r.w, r.h].every((n) => typeof n === "number")).map((r) => regionLine(r, at));
}

// ---------------------------------------------------------------- rules that flag a capture's suspects
//
// Three faults a rule can see without a person (block-review brief, section 7): a blank capture, a
// whole page cut as one block, and an empty strip. The importer runs them on every new capture
// (platform/src/rule-flags.ts) and writes each suspect as a flag: a review from an agent, waiting in
// the Flagged pile. A flag hides nothing and opens no retake, so a wrong rule costs a reviewer one
// press of K.
//
// Measured on 1 Dec 2026 against the AI review of 26 Nov (Claude Haiku, 25,153 blocks then on the
// wall, each with its screenshot; platform/eval/reports/rule-flags-2026-12-01-haiku.md), and tuned
// from it:
//   blank       The brief's rule (under 1% differing, and no text) flagged 20 blocks and the review
//               kept none. But a failed capture usually has its text in the page and nothing in
//               the screenshot: a screenshot of one flat colour (under 0.1% differing), text or
//               not, is 230 blocks, of which the review hid or sent for a retake 216 and kept 14,
//               and all 14 are blank when looked at (it kept them from their text). So both count.
//               With text the line cannot go higher: from 0.36% up the flat blocks are designed
//               empty carts, which are kept.
//   sliver      Under 40px with no text, image or video is one block in 25,153. Under 60px it is
//               nine, all hidden by the review; at 80px a kept block comes in. So 60. A sliver
//               with a word or a logo in it (the review's "tiny fragment", 1,121 hidden) is a
//               judgement about content that no height can make: allowing any text at all makes
//               the rule wrong about a third of the time.
//   whole-page  Over three screens is 748 blocks, and the review kept 605 of them (81%): most are
//               long product grids, which it was told to keep, and it also kept whole pages cut
//               as one block, which the brief calls a fault. No height separates the two (over
//               fifteen screens it still kept 63%). So the review cannot say this rule is right,
//               and the rule must never hide: it flags, and people's decisions on its flags are
//               what it is measured by from here on (npm run rule-flags -- --measure).

/** How tall one screen is taken to be, in CSS pixels: what the crawler's viewports are. */
export const SCREEN_HEIGHT: Record<string, number> = { desktop: 900, mobile: 812 };
/** Where the rules stand after the measurement above. Change them from a measurement, not by eye. */
export const RULE_LIMITS = {
  /** blank: a block with no text whose screenshot has under this share of pixels differing from its dominant colour. */
  blankShare: 0.01,
  /** blank: a screenshot of one flat colour, under this share differing, whatever text the page has there. */
  flatShare: 0.001,
  /** whole-page: taller than this many screens of its viewport. */
  tallScreens: 3,
  /** sliver: under this many CSS pixels tall. */
  sliverHeight: 60,
};
/** Who a rule's flag is from. One name, so the queue, the importer and the measurement find them. */
export const RULES_REVIEWER = "capture rules";
/**
 * Who Blimp's own model flags and hides as, version by version: "Blimp 1.0" (npm run ai -- check, docs/AI.md).
 * Like the rules' work, what it did to a capture is withdrawn when the page is captured again (recapture.ts), and
 * feedback_log counts its decisions as an AI's: they teach it nothing until a person decides on them.
 */
export const modelReviewer = (version: string) => `Blimp ${version}`;
/** Any version's name as a reviewer, as a Postgres regular expression: reviewer_label ~ MODEL_REVIEWER_PATTERN. */
export const MODEL_REVIEWER_PATTERN = "^Blimp [0-9]+(\\.[0-9]+)*$";
const MODEL_REVIEWER = new RegExp(MODEL_REVIEWER_PATTERN);
/** A version of Blimp's model as a reviewer (modelReviewer). An agent on the MCP is never named like one. */
export const isModelReviewer = (reviewer: string | null | undefined) => typeof reviewer === "string" && MODEL_REVIEWER.test(reviewer);
/** A machine that flags what it measured or predicted, with no person behind it: the capture rules, or Blimp's model. */
export const isMachineReviewer = (reviewer: string | null | undefined) => reviewer === RULES_REVIEWER || isModelReviewer(reviewer);
export type RuleIssue = "blank" | "whole-page" | "sliver";
/**
 * The rules that may hide what they find, when the run that applies them asks for it (the importer's
 * --rule-hides, npm run rule-flags -- --hide): the two the measurement found no wrong answer for,
 * and the same two an agent may hide without a person (AGENT_MAY_HIDE). Never whole-page. Without
 * that ask every rule only flags.
 */
export const RULES_MAY_HIDE: readonly RuleIssue[] = ["blank", "sliver"];
/**
 * A flag a capture rule or Blimp's model made is decided by a person: an agent may keep it, send it
 * for a retake or hand it on, but not hide it, even as blank or sliver. Otherwise a machine's
 * suspicion and an agent's agreement would take a block off the wall with nobody having looked:
 * hiding by rule, or by model, under another name. Flag-only (owner, 1 Dec 2026) means a person hides.
 */
export const agentMayHide = (review: { issue: string | null; reviewer: string }) =>
  Boolean(review.issue && AGENT_MAY_HIDE.includes(review.issue)) && !isMachineReviewer(review.reviewer);

export type RuleFacts = {
  viewport: string;
  /** CSS pixels. */
  height: number;
  text: string | null;
  images: number;
  videos: number;
  /** The share of the screenshot's pixels that differ from its dominant colour (0 to 1); null when the screenshot was not read. */
  differing: number | null;
};

/** Whether a block has any words at all: a letter or a digit. */
export const hasWords = (text: string | null | undefined) => /[\p{L}\p{N}]/u.test(text ?? "");

/**
 * What a rule suspects of a block, or null. At most one: a strip is a sliver whatever its colour,
 * and a blank screenshot is blank however tall. `why` is what the rule measured, for the reviewer.
 */
export function ruleFlag(f: RuleFacts, limits = RULE_LIMITS): { issue: RuleIssue; why: string } | null {
  const wordless = !hasWords(f.text);
  const px = (n: number) => `${Math.round(n).toLocaleString("en-GB")}px`;
  const share = (n: number) => `${+(n * 100).toFixed(2)}%`;
  if (f.height < limits.sliverHeight && wordless && f.images === 0 && f.videos === 0) {
    return { issue: "sliver", why: `${px(f.height)} tall with no text, image or video (rule: under ${limits.sliverHeight}px).` };
  }
  if (f.differing != null && f.differing < limits.flatShare) {
    return { issue: "blank", why: `The screenshot is one flat colour: ${share(f.differing)} of it differs (rule: under ${share(limits.flatShare)})${wordless ? "." : ", though the page has text there, so it did not render."}` };
  }
  if (wordless && f.differing != null && f.differing < limits.blankShare) {
    return { issue: "blank", why: `No text, and ${share(f.differing)} of the screenshot differs from its main colour (rule: under ${share(limits.blankShare)}).` };
  }
  const screen = SCREEN_HEIGHT[f.viewport] ?? SCREEN_HEIGHT.desktop;
  if (f.height > screen * limits.tallScreens) {
    return { issue: "whole-page", why: `${px(f.height)} tall, ${(f.height / screen).toFixed(1)} screens (rule: over ${limits.tallScreens}).` };
  }
  return null;
}

/**
 * The share of pixels that differ from the dominant colour, from raw pixels (`channels` bytes
 * each, the first three red, green and blue). The dominant colour is the fullest of 4,096 coarse
 * colours; a pixel differs when any channel is more than `tolerance` levels from that colour's
 * average, which lets through what JPEG and WebP do to a flat area. 1 for an empty image.
 */
export function differingShare(pixels: Uint8Array | Uint8ClampedArray, channels: number, tolerance = 12): number {
  const count = Math.floor(pixels.length / channels);
  if (count === 0 || channels < 3) return 1;
  const filled = new Uint32Array(4096);
  for (let i = 0; i < count; i++) filled[((pixels[i * channels] >> 4) << 8) | ((pixels[i * channels + 1] >> 4) << 4) | (pixels[i * channels + 2] >> 4)]++;
  let main = 0;
  for (let b = 1; b < 4096; b++) if (filled[b] > filled[main]) main = b;
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < count; i++) {
    const o = i * channels;
    if ((((pixels[o] >> 4) << 8) | ((pixels[o + 1] >> 4) << 4) | (pixels[o + 2] >> 4)) !== main) continue;
    r += pixels[o]; g += pixels[o + 1]; b += pixels[o + 2];
  }
  r /= filled[main]; g /= filled[main]; b /= filled[main];
  let differing = 0;
  for (let i = 0; i < count; i++) {
    const o = i * channels;
    if (Math.abs(pixels[o] - r) > tolerance || Math.abs(pixels[o + 1] - g) > tolerance || Math.abs(pixels[o + 2] - b) > tolerance) differing++;
  }
  return differing / count;
}

/** How many more types a block may have next to its main one (migration 0058). */
export const MAX_ALSO_TYPES = 2;

export type ReviewInput = { action?: unknown; issue?: unknown; comment?: unknown; scope?: unknown; type?: unknown; tags?: unknown; layout?: unknown; also?: unknown; apply?: unknown; regions?: unknown };
export type CleanReview = {
  action: ReviewAction; issue: Issue | null; comment: string | null; scope: "block" | "section";
  /** For a retag: the type to set, and the style tags to set with it (null leaves the block's tags as they are). */
  type: string | null; tags: string[] | null;
  /** For a retag: the block's also types, the other kinds of section it is, in order (null leaves them as they are). Never the main type. */
  also: string[] | null;
  /** The parts of the block the review is about; empty for the whole block. */
  regions: ReviewRegion[];
  /** For a retag: the layout to set (migration 0059), or null to clear it. Left out: the block keeps the layout it has. */
  layout?: string | null;
};
/** The closed lists a retag picks from: the tagger's own (platform/src/taxonomy.ts). Passed in, so this file stays without imports. */
export type TagLists = { types: readonly string[]; tags: readonly string[]; layouts?: readonly string[] };

/** A person's review, checked: the cleaned values, or what is wrong with it. A retag needs the lists to check against. */
export function cleanReview(input: ReviewInput, lists?: TagLists): CleanReview | { error: string } {
  const { action } = input;
  if (action !== "keep" && action !== "hide" && action !== "retake" && action !== "retag") return { error: "action must be keep, hide, retake or retag" };
  const comment = typeof input.comment === "string" ? input.comment.replace(/\s+/g, " ").trim().slice(0, 2000) || null : null;
  if (input.issue != null && input.issue !== "" && !isIssue(input.issue)) return { error: `issue must be one of: ${ISSUES.map((i) => i.key).join(", ")}` };
  let issue = isIssue(input.issue) ? input.issue : null;
  let type: string | null = null, tags: string[] | null = null, also: string[] | null = null;
  let layout: string | null | undefined;
  if (action === "retag") {
    if (!lists) return { error: "A retag needs the list of block types to check against." };
    if (typeof input.type !== "string" || !lists.types.includes(input.type)) return { error: "Pick the block type from the list." };
    type = input.type;
    if (input.tags != null) {
      if (!Array.isArray(input.tags) || input.tags.some((t) => typeof t !== "string" || !lists.tags.includes(t))) return { error: "Style tags must come from the list." };
      tags = [...new Set(input.tags as string[])];
    }
    // "" and null both clear the layout; undefined leaves it alone.
    if (input.layout !== undefined) {
      if (input.layout === null || input.layout === "") layout = null;
      else if (typeof input.layout === "string" && lists.layouts?.includes(input.layout)) layout = input.layout;
      else return { error: "Pick the layout from the list." };
    }
    if (input.also != null) {
      if (!Array.isArray(input.also) || input.also.some((t) => typeof t !== "string" || !lists.types.includes(t))) return { error: "The other types must come from the list of block types." };
      also = [...new Set(input.also as string[])].filter((t) => t !== type);
      if (also.length > MAX_ALSO_TYPES) return { error: `A block can have ${MAX_ALSO_TYPES} more types at most, next to its main one.` };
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
  return { action, issue, comment, scope, type, tags, also, regions, ...(layout !== undefined && { layout }) };
}

/** A review as the app shows it. */
export type ReviewRecord = {
  id: string;
  blockId: string | null;
  key: CaptureKey;
  scope: ReviewScope;
  /** One block, a full page or a whole site. Page and site: `blockId` and `key` name a stand-in block of the page. */
  about: ReviewAbout;
  parentId: string | null;
  reviewer: { kind: "person" | "agent"; label: string };
  action: ReviewAction;
  issue: string | null;
  score: number | null;
  comment: string | null;
  /** For a retag: the type (and style tags, when given) the reviewer set or proposes. */
  proposedType: string | null;
  proposedTags: string[] | null;
  /** For a retag that set the block's layout (migration 0059): the layout, or "none" when it cleared it; null when it left it alone. */
  proposedLayout?: string | null;
  /** For a retag that set or proposes the block's also types (migration 0058); null when it left them alone. */
  proposedAlso?: string[] | null;
  status: ReviewStatus;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  checks: ReviewCheck[];
  /** How many blocks this review hid (a section hide covers several). */
  hid: number;
  /** The parts of the block the reviewer marked; empty when the review is of the whole block. */
  regions: ReviewRegion[];
  /** A page retake that waits to be started: by Start all in Retakes, or at 02:00 UTC (migration 0047). */
  later: boolean;
  /** A page retake's try at its page (migration 0030): 1, then 2 after one that did not work; null until it is planned. */
  attempt: number | null;
  /** What that try tells the crawler to do differently, in words (lib/recipes.ts, recipeLine); null until it is planned. */
  recipe: string | null;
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
export const ACTION_LABEL: Record<ReviewAction, string> = { keep: "Keep", hide: "Hide", retake: "Retake", retag: "Correct type" };
/** A review's action with what it is about: "Retake block", "Retake full page", "Hide full page". */
export const actionLabel = (r: Pick<ReviewRecord, "action" | "about" | "scope">) =>
  r.action === "retag" ? ACTION_LABEL.retag : `${ACTION_LABEL[r.action]} ${r.scope === "section" ? "section" : ABOUT_LABEL[r.about].toLowerCase()}`;
/** What opening a retake did, in a sentence: one whose page's tries ran out waits for a person, not the crawler (lib/recipes.ts). */
export const retakeOpened = (retake: Pick<ReviewRecord, "status"> & { later?: boolean; about?: ReviewAbout }) => {
  const of = `A retake of ${ABOUT_WORDS[retake.about ?? "page"]}`;
  return retake.status === "needs_person" ? `${of} was opened. It waits for a person: this page's earlier retakes did not fix it.`
    // 02:00 UTC is LATER_HOUR_UTC (lib/retake-progress.ts); this file has no imports.
    : retake.later ? `${of} was added to Retakes on Review. It starts with Start all there, or by itself at 02:00 UTC.` : `${of} was opened.`;
};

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
export const SITE_ACTION_LABEL: Record<SiteAction, string> = { hide: "Hide from wall", retake: "Retake whole site" };

/**
 * How far a site retake reaches. Stores like nike.com came through with only their home and cart page, as the
 * crawler did not recognise their other pages' addresses. "pages" captures the pages the site has again; the others
 * retake its home page and have the crawler find pages the site does not have yet, from the home page's links, the
 * store's sitemap and, on Shopify, its catalogue, each checked before it is captured (src/discover.ts): shop pages
 * (collections and products, none on a template it has), landing pages (campaigns, about, lookbooks…), or both. The choice rides
 * on the home page's retake (block_reviews.capture_key.explore) and reaches the crawler in the retake plan
 * (RetakePlanPage.explore, contracts/manifest.ts).
 */
export const RETAKE_REACH = [
  { key: "pages", label: "Pages it has", hint: "Captures every page it already has again" },
  { key: "more", label: "More pages", hint: "Finds collection and product pages it does not have yet, none on a template it has" },
  { key: "landing", label: "Landing pages", hint: "Finds campaign, about and other landing pages it does not have yet, from the home page and the sitemap" },
  { key: "whole", label: "Whole site", hint: "The whole site was not captured: finds more shop pages and landing pages" },
] as const;
export type RetakeReach = (typeof RETAKE_REACH)[number]["key"];
/** A reach that looks for new pages. */
export type RetakeExplore = Exclude<RetakeReach, "pages">;
export const isRetakeExplore = (value: unknown): value is RetakeExplore => value === "more" || value === "landing" || value === "whole";
/** Two asks for new pages of one site, as one: shop and landing pages together are the whole site. */
export const joinExplore = (a: RetakeExplore | null | undefined, b: RetakeExplore): RetakeExplore => (!a || a === b ? b : "whole");
/** What a reach looks for, in words: "more shop pages". */
export const EXPLORE_WORDS: Record<RetakeExplore, string> = { more: "more shop pages", landing: "landing pages", whole: "more shop pages and landing pages" };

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
