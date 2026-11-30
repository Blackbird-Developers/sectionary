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
export const issueLabel = (key: string | null | undefined) => ISSUES.find((i) => i.key === key)?.label ?? key ?? "";

/** With one of these the page itself is probably wrong, not only the block. */
export const PAGE_ISSUES: readonly string[] = ["blank", "whole-page", "cut-mid-section"];
/** A block covering more of its page than this is a page problem too. */
export const PAGE_SHARE = 0.5;

export type ReviewAction = "keep" | "hide" | "retake" | "retag";
export type ReviewStatus = "open" | "applied" | "rejected" | "needs_person";
export type ReviewScope = "block" | "section" | "page";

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

export type ReviewInput = { action?: unknown; issue?: unknown; comment?: unknown; scope?: unknown; type?: unknown; tags?: unknown };
export type CleanReview = {
  action: ReviewAction; issue: Issue | null; comment: string | null; scope: "block" | "section";
  /** For a retag: the type to set, and the style tags to set with it (null leaves the block's tags as they are). */
  type: string | null; tags: string[] | null;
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
  if (action !== "keep" && !issue) return { error: "Say what is wrong: pick an issue." };
  if (issue === "other" && !comment) return { error: '"Other" needs a comment saying what is wrong.' };
  const scope = input.scope === "section" ? "section" : "block";
  if (scope === "section" && action !== "hide") return { error: "Only a hide can cover a whole section." };
  return { action, issue, comment, scope, type, tags };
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
  createdAt: string;
};

export const STATUS_LABEL: Record<ReviewStatus, string> = { open: "Open", applied: "Done", rejected: "Not done", needs_person: "Needs a person" };
export const ACTION_LABEL: Record<ReviewAction, string> = { keep: "Keep", hide: "Hide", retake: "Retake page", retag: "Correct type" };
