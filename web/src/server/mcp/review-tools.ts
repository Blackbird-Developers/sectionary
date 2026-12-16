import * as z from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { UUID } from "@/server/blocks";
import { database, pgArray } from "@/server/db";
import { byIds, getBlock } from "@/server/mcp/data";
import { decodeCursor, encodeCursor, MAX_ITEMS } from "@/server/mcp/shape";
import { BLOCK_TYPES, STYLE_TAGS } from "@/server/mcp/taxonomy";
import { decideReview, ReviewError, type Reviewer } from "@/server/reviews";
import { suggestDesignTier } from "@/server/design-ratings";
import { DesignError } from "@/server/design-store";
import { DESIGN_TIERS, STRENGTH_VALUES } from "@/lib/design-rating";
import { latestLessons } from "@/server/learner-run";
import {
  DECISION_SOURCES, decisionExamples, decisionLine, designExamples, LESSON_PARTS, lessonsText, lessonsView,
} from "@/server/mcp/learning";
import { ABOUT_WORDS, AGENT_MAY_HIDE, agentMayHide, ELEMENT_ISSUES, ELEMENTS, isMachineReviewer, ISSUES, issueLabel, regionBox, RULES_REVIEWER, type CaptureKey, type ReviewRegion } from "@/lib/review-rules";
import { RETAKE_RULES } from "@/lib/recipes";

// The review tools (block-review brief, section 5): an agent reads the reviews people and other
// agents left, acts on the plain ones and writes back what it did, so the reviewer sees the answer
// under "My reviews".
//
// Staff keys only. They are registered for a key whose account has users.is_staff and for no other
// (blimpServer in tools.ts): a customer's key does not list them and cannot call them. That check
// is the only thing between a customer key and the hide switch, so it is made on the server, per
// request, from the database.
//
// Every write goes through decideReview (server/reviews.ts), the same function the app's queue
// uses, so the hide checks and the page-retake rule cannot differ. It knows the caller is an agent
// and holds it to less than a person: no undo, no "anyway", no whole-section hide, a hide only
// for the issues in AGENT_MAY_HIDE, and no hide at all of a flag a capture rule made.

type Sql = ReturnType<typeof database>;
type Result = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

/** The key's owner and name, for the record of who acted. */
export type StaffKey = { email: string; keyName: string };
/** How a review made or closed through a staff key is signed. */
export const agentLabel = (k: StaffKey) => `agent "${k.keyName}" (${k.email})`;

export const REVIEW_TOOLS = [
  "blimp_list_reviews", "blimp_get_review", "blimp_resolve_review", "blimp_review_summary", "blimp_review_examples",
  "blimp_review_lessons", "blimp_decision_examples", "blimp_design_examples", "blimp_suggest_design_tier",
] as const;

const STATUSES = ["open", "needs_person", "applied", "rejected"] as const;
const ACTIONS = ["hide", "keep", "retake", "retag"] as const;
const ISSUE_KEYS = ISSUES.map((i) => i.key);
const ELEMENT_KEYS = ELEMENTS.map((e) => e.key as string);
const ELEMENT_ISSUE_KEYS = ELEMENT_ISSUES.map((i) => i.key as string);
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));

/**
 * A part of the block the reviewer marked (cropped) in the queue. `element` is what they said it is
 * (a button, a badge, a label…; null on parts marked before that was asked). `issue` is what is
 * wrong with it, null when nothing is: then the part is only a label, "this is a badge". `note` is
 * their comment, usually why it is wrong.
 * `box` is in fractions (0 to 1) of the block's width and height from its top left corner; `pixels`
 * is the same box in the block's own CSS pixels (null when the block row is gone), to crop its
 * screenshot with: the image is `size.width` wide before any 2x scaling.
 * `earlier` is true when the part was marked on a capture before the one the review is on now and
 * the block came back different: the box says where the part was and may not line up, so read the
 * words and do not crop by it.
 */
const regionItem = z.object({
  element: z.string().nullable(), issue: z.string().nullable(), note: z.string().nullable(), earlier: z.boolean(),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  pixels: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() }).nullable(),
});

const reviewItem = z.object({
  id: z.string(), status: z.enum(STATUSES), action: z.enum(ACTIONS), issue: z.string().nullable(), score: z.number().nullable(),
  scope: z.string(),
  /** What the review is about. 'page' and 'site': the block named here is only a stand-in, not what was judged. */
  about: z.enum(["block", "page", "site"]).describe("What the reviewer judged: 'block' that one block, 'page' the full page, 'site' the whole store. For 'page' and 'site', block_id, block_type, viewport and position name a stand-in block of the page: do not judge by it"),
  comment: z.string().nullable(),
  reviewer: z.object({ kind: z.enum(["person", "agent"]), label: z.string() }), created_at: z.string(),
  proposed_type: z.string().nullable(), proposed_tags: z.array(z.string()).nullable(),
  resolved_by: z.string().nullable(), resolved_at: z.string().nullable(), resolution_note: z.string().nullable(),
  parent_id: z.string().nullable(),
  block_id: z.string().nullable(), store: z.string(), page_url: z.string(), viewport: z.string(), block_type: z.string(), position: z.number(),
  /** Whether the block is hidden from the wall now; null when the block row is gone. */
  hidden: z.boolean().nullable(),
  agent_may_hide: z.boolean(),
  /** The parts of the block this review is about; empty when it is about the whole block. */
  regions: z.array(regionItem),
});
type ReviewItem = z.infer<typeof reviewItem>;

function toItem(r: Record<string, unknown>): ReviewItem {
  const key = r.capture_key as CaptureKey;
  const issue = (r.issue as string | null) ?? null;
  return {
    id: r.id as string, status: r.status as ReviewItem["status"], action: r.action as ReviewItem["action"], issue, score: (r.score as number | null) ?? null,
    scope: r.scope as string, about: r.about as ReviewItem["about"], comment: (r.comment as string | null) ?? null,
    reviewer: { kind: r.reviewer_kind as "person" | "agent", label: r.reviewer_label as string }, created_at: iso(r.created_at)!,
    proposed_type: (r.proposed_type as string | null) ?? null, proposed_tags: Array.isArray(r.proposed_tags) ? (r.proposed_tags as string[]) : null,
    resolved_by: (r.resolved_by as string | null) ?? null, resolved_at: iso(r.resolved_at), resolution_note: (r.resolution_note as string | null) ?? null,
    parent_id: (r.parent_id as string | null) ?? null,
    block_id: (r.block_id as string | null) ?? null, store: key.host, page_url: key.url, viewport: key.viewport, block_type: key.type, position: key.index,
    hidden: typeof r.wall_hidden === "boolean" ? r.wall_hidden : null,
    agent_may_hide: agentMayHide({ issue, reviewer: r.reviewer_label as string }),
    regions: (Array.isArray(r.regions) ? (r.regions as ReviewRegion[]) : []).map((p) => ({
      element: p.element ?? null, issue: p.issue ?? null, note: p.note ?? null, earlier: p.earlier === true, box: { x: p.x, y: p.y, w: p.w, h: p.h },
      pixels: typeof r.block_width === "number" && typeof r.block_height === "number" ? regionBox(p, { width: r.block_width, height: r.block_height }) : null,
    })),
  };
}

/** Reviews with their block's wall state and size. `r.` is block_reviews in every condition. */
const REVIEWS = (sql: Sql) => sql`block_reviews r LEFT JOIN blocks b ON b.id=r.block_id`;
/** What toItem reads beside the review's own columns. */
const WITH_BLOCK = (sql: Sql) => sql`b.wall_hidden, b.width AS block_width, b.height AS block_height`;

/** What a review is about, with where that is: "about one block: hero, desktop, on store/path". */
const aboutWords = (r: ReviewItem) =>
  r.about === "site" ? `about the whole site ${r.store}${r.action === "retake" ? ` (its page ${r.page_url})` : ""}`
    : r.about === "page" ? `about the full page ${r.page_url}`
    : `about one block: ${r.scope === "section" ? "every " : ""}${r.block_type}, ${r.viewport}, on ${r.page_url}`;
const line = (r: ReviewItem) =>
  `- ${r.id} · ${r.status} · ${r.action}${r.issue ? ` (${r.issue})` : ""} · ${aboutWords(r)} · by ${r.reviewer.label}${r.comment ? ` · "${r.comment.slice(0, 120)}"` : ""}` +
  (r.regions.length ? ` · ${r.regions.length} part${r.regions.length === 1 ? "" : "s"} marked` : "");
/** The marked parts of a review, one per line, for the text answer. */
const partLines = (r: ReviewItem) =>
  r.regions.map((p, n) => `  part ${n + 1}: ${p.element ?? "unnamed"}${p.issue ? ` (${p.issue})` : ""} · ${p.pixels ? `${p.pixels.width}×${p.pixels.height} at (${p.pixels.left}, ${p.pixels.top})` : `x ${p.box.x}, y ${p.box.y}, w ${p.box.w}, h ${p.box.h} of the block`}${p.note ? ` · "${p.note}"` : ""}${p.earlier ? " · marked on an earlier capture, the block has changed since" : ""}`);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
// Reversible (a person brings a block back in the queue, or `npm run hide-blocks -- --unhide`), so not destructive.
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

export function registerReviewTools(
  server: McpServer,
  o: { origin: string; by: StaffKey; blockItem: z.ZodType; ok: (structured: Record<string, unknown>, text: string) => Result; fail: (text: string) => Result },
): void {
  const { origin, ok, fail } = o;
  const by: Reviewer = { kind: "agent", label: agentLabel(o.by) };
  const mayHide = AGENT_MAY_HIDE.join(", ");

  server.registerTool(
    "blimp_list_reviews",
    {
      title: "List block reviews",
      description:
        "Staff only. Reviews of blocks left by people and agents: a flag waiting for a decision, a retake waiting for the crawler, a hide in force, or one already closed. " +
        "`about` says what each is about: one block, the full page, or the whole site. A retake of one block is still done by capturing its page again, but only that block was judged wrong. " +
        "A flag from the reviewer '" + RULES_REVIEWER + "' is a rule's suspicion from what it measured (blank, whole-page or sliver), not a judgement. You cannot hide one, whatever its issue: " +
        "if the rule is right, mark it needs_person and say what you see; if it is wrong, keep it. " +
        "The same goes for a flag from Blimp's own model, a reviewer named 'Blimp' and its version (such as 'Blimp 1.0'): a person decides those too. " +
        "By default the ones waiting (open, and needs_person: an agent was unsure). Oldest first. At most 20; page on with `cursor`. " +
        "Open one with blimp_get_review before deciding it.",
      inputSchema: z.object({
        status: z.enum(["waiting", ...STATUSES]).default("waiting").describe("'waiting' is open and needs_person together"),
        about: z.enum(["block", "page", "site"]).optional().describe("Only reviews about one block, about a full page, or about a whole site"),
        action: z.enum(ACTIONS).optional().describe("What the reviewer asked for. 'retake' has the crawler capture the page again, for one block or the full page (see `about`)"),
        issue: z.string().optional().describe(`What is wrong: ${ISSUE_KEYS.join(", ")}. An agent's own labels are kept as given`),
        store: z.string().optional().describe("A store's host, e.g. 'myzoobox.com'"),
        reviewer_kind: z.enum(["person", "agent"]).optional(),
        limit: z.number().int().min(1).max(MAX_ITEMS).default(20),
        cursor: z.string().optional(),
      }),
      outputSchema: z.object({ items: z.array(reviewItem), total: z.number(), has_more: z.boolean(), cursor: z.string().nullable() }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const offset = decodeCursor(a.cursor);
      if (offset === null) return fail("That cursor is not one this server gave out. Repeat the call without it.");
      const sql = database();
      const host = a.store?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const where = [
        a.status === "waiting" ? sql`r.status IN ('open', 'needs_person')` : sql`r.status=${a.status}`,
        a.action ? sql`r.action=${a.action}` : null,
        a.issue ? sql`r.issue=${a.issue.trim().toLowerCase()}` : null,
        host ? sql`r.capture_key->>'host'=${host}` : null,
        a.about ? sql`r.about=${a.about}` : null,
        a.reviewer_kind ? sql`r.reviewer_kind=${a.reviewer_kind}` : null,
      ].reduce((all, next) => (next ? sql`${all} AND ${next}` : all), sql`true`);
      const rows = await sql`SELECT r.*, ${WITH_BLOCK(sql)}, count(*) OVER()::int AS total FROM ${REVIEWS(sql)} WHERE ${where}
        ORDER BY r.created_at, r.id LIMIT ${a.limit} OFFSET ${offset}`;
      const total = (rows[0]?.total as number | undefined) ?? 0;
      const items = rows.map(toItem);
      const cursor = offset + items.length < total ? encodeCursor(offset + items.length) : null;
      return ok({ items, total, has_more: cursor !== null, cursor },
        [items.length ? `${total} reviews; showing ${offset + 1}-${offset + items.length}.` : "No reviews match.", ...items.map(line),
          cursor ? `More: pass cursor "${cursor}".` : ""].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "blimp_get_review",
    {
      title: "Get one block review",
      description:
        "Staff only. One review with everything needed to decide it: the block (type, text, screenshot URL), the blocks cut just above and below it on its page " +
        "(a bad cut shows against its neighbours), and the earlier reviews of the same block. " +
        "When `review.about` is 'page' or 'site' the reviewer judged the full page or the whole site: `block` is then only the page's first block, given so you can open the page. Do not decide from it. `block` is null when the capture it was on has been deleted. " +
        "`regions` are the parts of the block the reviewer marked: what each is (`element`), what is wrong with it if anything (`issue`), and why (`note`).",
      inputSchema: z.object({ id: z.string().describe("A review id from blimp_list_reviews") }),
      outputSchema: z.object({
        review: reviewItem, block: o.blockItem.nullable(),
        page: z.object({ position: z.number(), of: z.number(), above: o.blockItem.nullable(), below: o.blockItem.nullable() }).nullable(),
        earlier: z.array(reviewItem),
        decisions: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async ({ id }) => {
      const wanted = id.trim();
      if (!UUID.test(wanted)) return fail(`No review with id '${id}'. Ids come from blimp_list_reviews.`);
      const sql = database();
      const [row] = await sql`SELECT r.*, ${WITH_BLOCK(sql)} FROM ${REVIEWS(sql)} WHERE r.id=${wanted}`;
      if (!row) return fail(`No review with id '${id}'. Ids come from blimp_list_reviews.`);
      const review = toItem(row);
      const block = review.block_id ? await getBlock(review.block_id, origin) : null;
      let page = null;
      if (review.block_id) {
        const [near] = await sql`SELECT
            (SELECT count(*)::int FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport) AS total,
            (SELECT count(*)::int FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND x.block_index<=b.block_index) AS at,
            (SELECT x.id FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND x.block_index<b.block_index ORDER BY x.block_index DESC LIMIT 1) AS above,
            (SELECT x.id FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND x.block_index>b.block_index ORDER BY x.block_index LIMIT 1) AS below
          FROM blocks b WHERE b.id=${review.block_id}`;
        if (near) {
          const neighbours = await byIds(sql, [near.above, near.below].filter(Boolean) as string[], origin, false);
          page = { position: near.at as number, of: near.total as number,
            above: neighbours.find((n) => n.id === near.above) ?? null, below: neighbours.find((n) => n.id === near.below) ?? null };
        }
      }
      // About a page or a site: what else was said of that page, not of the stand-in block.
      const earlier = review.about !== "block"
        ? (await sql`SELECT r.*, ${WITH_BLOCK(sql)} FROM ${REVIEWS(sql)}
            WHERE r.id<>${wanted} AND r.about<>'block' AND r.capture_key->>'host'=${review.store} AND r.capture_key->>'url'=${review.page_url}
            ORDER BY r.created_at DESC LIMIT 10`).map(toItem)
        : review.block_id
        ? (await sql`SELECT r.*, ${WITH_BLOCK(sql)} FROM ${REVIEWS(sql)}
            WHERE r.id<>${wanted} AND (r.block_id=${review.block_id} OR r.applied_blocks @> ${pgArray([review.block_id])}::uuid[] OR r.id=${review.parent_id})
            ORDER BY r.created_at DESC LIMIT 10`).map(toItem)
        : [];
      const waiting = review.status === "open" || review.status === "needs_person";
      // A page its retakes did not fix waits for a person (the retake rules, lib/recipes.ts): nothing for an agent to decide.
      const forPerson = review.action === "retake" && review.status === "needs_person" && review.resolved_by === RETAKE_RULES;
      const decisions = !waiting || forPerson ? []
        : review.action === "retake" ? ["keep (no retake needed)", "needs_person"]
        : isMachineReviewer(review.reviewer.label) ? ["keep", "retake", "retag",
          `needs_person (${review.reviewer.label === RULES_REVIEWER ? "a capture rule's flag" : "a flag from Blimp's model"} is hidden only by a person)`]
        : [review.agent_may_hide ? "hide" : `hide (only after you set issue to one of: ${mayHide}; otherwise a person decides)`, "keep", "retake", "retag", "needs_person"];
      return ok({ review, block, page, earlier, decisions },
        [line(review).slice(2), ...partLines(review),
          review.about === "block" ? "" : `The reviewer judged ${ABOUT_WORDS[review.about]}, not one block. The block below only stands in for it.`,
          block ? `${review.about === "block" ? "Block" : "Stand-in block"}: ${block.block_type ?? `${block.type_hint} (untagged)`} · ${block.size.width}×${block.size.height} · ${review.hidden ? "hidden from the wall" : "on the wall"}\nImage: ${block.image_url ?? "none"}${block.text ? `\nText: ${block.text}` : ""}` : "Block: gone (its capture was deleted).",
          page ? `On its page: ${page.position} of ${page.of}. Above: ${page.above ? `${page.above.block_type ?? page.above.type_hint} ${page.above.size.height}px` : "nothing"}. Below: ${page.below ? `${page.below.block_type ?? page.below.type_hint} ${page.below.size.height}px` : "nothing"}.` : "",
          earlier.length ? `Earlier reviews:\n${earlier.map(line).join("\n")}` : `No earlier review of this ${review.about}.`,
          forPerson ? "Waits for a person: this page's retakes did not fix it, and a person decides whether it gets another try. Nothing to do."
            : waiting ? `You may: ${decisions.join("; ")}.` : "Already decided: nothing to do."].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "blimp_resolve_review",
    {
      title: "Decide a block review",
      description:
        "Staff only. Decide a review that is waiting, and say what you did: the reviewer reads `note` under their reviews. " +
        "hide: take the block off the wall (it stays on its page). An agent may hide only when the issue is one of: " + mayHide + "; pass `issue` if the reviewer gave another and you are sure. " +
        "A flag made by '" + RULES_REVIEWER + "' or by Blimp's model ('Blimp 1.0' and so on) is never yours to hide. Hiding a blank block also opens a page retake by itself. A hidden block stays on its page and in its store's flow: the answer says so when it is on a flow page. " +
        "keep: nothing is wrong; the flag closes. retake: this block was captured wrongly; the crawler captures its page again to fix it, and the retake is kept as being about this block (on a review about the full page, about the page) (a page whose retakes did not fix it twice waits for a person instead, and only a person sends it back). " +
        "retag: set the block's type (and style tags) from blimp_list_taxonomy; left out, the type the reviewer proposed. The type is then kept from the tagger. " +
        "needs_person: you are not sure, or the fix is not yours to make; say why. " +
        "Never guess: a wrong hide takes good content off the wall. Every decision here can be reversed by a person in the review queue.",
      inputSchema: z.object({
        id: z.string().describe("A review id from blimp_list_reviews"),
        decision: z.enum(["hide", "keep", "retake", "retag", "needs_person"]),
        note: z.string().min(3).max(1000).describe("What you found and did, in a sentence. The reviewer reads it"),
        issue: z.enum(ISSUE_KEYS as [string, ...string[]]).optional().describe("For hide: what is wrong, when it is not what the reviewer picked"),
        type: z.string().optional().describe("For retag: a block type from blimp_list_taxonomy"),
        tags: z.array(z.string()).max(8).optional().describe("For retag: style tags from blimp_list_taxonomy; left out, the block keeps its tags"),
      }),
      outputSchema: z.object({ review: reviewItem, retake_opened: reviewItem.nullable(), hidden: z.boolean() }),
      annotations: WRITES,
    },
    async (a) => {
      const id = a.id.trim();
      if (a.decision === "retag") {
        if (a.type && !BLOCK_TYPES.includes(a.type as never)) return fail(`'${a.type}' is not a block type. Take one from blimp_list_taxonomy.`);
        const bad = a.tags?.find((t) => !STYLE_TAGS.includes(t as never));
        if (bad) return fail(`'${bad}' is not a style tag. Take them from blimp_list_taxonomy.`);
      }
      try {
        const out = await decideReview(by, id, { decision: a.decision, note: a.note, ...(a.issue && { issue: a.issue }), ...(a.type && { type: a.type }), ...(a.tags && { tags: a.tags }) });
        const sql = database();
        const rows = await sql`SELECT r.*, ${WITH_BLOCK(sql)} FROM ${REVIEWS(sql)} WHERE r.id=ANY(${pgArray([out.review.id, ...(out.retake ? [out.retake.id] : [])])}::uuid[])`;
        const review = toItem(rows.find((r) => r.id === out.review.id)!);
        const retake = out.retake ? toItem(rows.find((r) => r.id === out.retake!.id)!) : null;
        return ok({ review, retake_opened: retake, hidden: out.hidden },
          [`${review.status}: ${review.resolution_note ?? ""}`.trim(), retake ? `A retake was opened, ${aboutWords(retake)} (${retake.id}).` : "",
            `The block is ${out.hidden ? "hidden from the wall" : "on the wall"}.`,
            // On a home, collection, product or cart page: off the wall, and still a part of that step of the store's flow.
            out.review.checks.find((c) => c.code === "flow-step")?.message ?? ""].filter(Boolean).join("\n"));
      } catch (error) {
        if (!(error instanceof ReviewError)) throw error;
        if (error.code === "CONFIRM_REQUIRED") return fail(`${error.message} That needs a person's confirmation: mark the review needs_person and say so.`);
        if (error.code === "NOT_FOUND") return fail(`No review with id '${a.id}'. Ids come from blimp_list_reviews.`);
        return fail(error.message);
      }
    },
  );

  server.registerTool(
    "blimp_review_examples",
    {
      title: "Reviews people decided, to learn from",
      description:
        "Staff only. Reviews a person decided, newest first, each with its block (type, text, screenshot URL) and the parts of the block the person marked: " +
        "worked examples of what the team hides, keeps, sends for a retake or retypes, and where in the block they looked. " +
        "`review.about` says whether the person judged one block, the full page or the whole site. For a page or a site `block` is null: no one block was judged. " +
        "Read a batch before deciding reviews yourself, and judge new blocks the way these were judged; blimp_review_lessons has the rules these decisions add up to, " +
        "and blimp_decision_examples the pages and stores people decided. `regions` hold the marked parts: `pixels` crops the block's screenshot, " +
        "`element` is what the person said it is (" + ELEMENT_KEYS.join(", ") + "), `issue` what is wrong with it (" + ELEMENT_ISSUE_KEYS.join(", ") + "; null when nothing is: the part is then only named), `note` why. " +
        "`with_regions` keeps only reviews that marked a part; `element` and `element_issue` only those that marked such a part. Reviews a person undid are left out. At most 20; page on with `cursor`.",
      inputSchema: z.object({
        action: z.enum(ACTIONS).optional().describe("Only examples of one decision"),
        about: z.enum(["block", "page", "site"]).optional().describe("Only decisions about one block, about a full page, or about a whole site"),
        issue: z.string().optional().describe(`Only one issue: ${ISSUE_KEYS.join(", ")}`),
        block_type: z.string().optional().describe("Only blocks of one type from blimp_list_taxonomy, e.g. 'hero'"),
        with_regions: z.boolean().default(false).describe("Only reviews where the person marked a part of the block"),
        element: z.enum(ELEMENT_KEYS as [string, ...string[]]).optional().describe("Only reviews that marked a part of this kind, e.g. 'badge'"),
        element_issue: z.enum(ELEMENT_ISSUE_KEYS as [string, ...string[]]).optional().describe("Only reviews that marked a part with this fault, e.g. 'blank'"),
        limit: z.number().int().min(1).max(MAX_ITEMS).default(10),
        cursor: z.string().optional(),
      }),
      outputSchema: z.object({
        items: z.array(z.object({ review: reviewItem, block: o.blockItem.nullable(), outcome: z.string() })),
        total: z.number(), has_more: z.boolean(), cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const offset = decodeCursor(a.cursor);
      if (offset === null) return fail("That cursor is not one this server gave out. Repeat the call without it.");
      const sql = database();
      // What a person decided and left standing: their own review, or their decision on someone's flag. An undone one is 'rejected' with an "Undone" note.
      const where = [
        sql`(r.resolved_by_id IS NOT NULL OR (r.reviewer_kind='person' AND r.status='applied'))`,
        sql`r.status IN ('applied', 'rejected')`,
        sql`coalesce(r.resolution_note, '') NOT LIKE 'Undone%'`,
        a.action ? sql`r.action=${a.action}` : null,
        a.issue ? sql`r.issue=${a.issue.trim().toLowerCase()}` : null,
        a.about ? sql`r.about=${a.about}` : null,
        // A page or a site names only a stand-in block: its type is not what was decided.
        a.block_type ? sql`r.about='block' AND regexp_replace(r.capture_key->>'type', '-part$', '')=${a.block_type.trim().toLowerCase()}` : null,
        a.with_regions ? sql`jsonb_array_length(r.regions) > 0` : null,
        // One part that is both, when both are asked for: a blank badge, not a badge beside a blank image.
        a.element || a.element_issue ? sql`r.regions @> ${sql.json([{ ...(a.element && { element: a.element }), ...(a.element_issue && { issue: a.element_issue }) }])}` : null,
      ].reduce((all, next) => (next ? sql`${all} AND ${next}` : all), sql`true`);
      const rows = await sql`SELECT r.*, ${WITH_BLOCK(sql)}, count(*) OVER()::int AS total FROM ${REVIEWS(sql)} WHERE ${where}
        ORDER BY coalesce(r.resolved_at, r.created_at) DESC, r.id LIMIT ${a.limit} OFFSET ${offset}`;
      const total = (rows[0]?.total as number | undefined) ?? 0;
      const reviews = rows.map(toItem);
      const blocks = await byIds(sql, reviews.map((r) => (r.about === "block" ? r.block_id : null)).filter(Boolean) as string[], origin, false);
      // In words, what the person did: a flag closed without a hide was kept.
      const outcome = (r: ReviewItem) =>
        r.status === "applied" ? (r.action === "hide" ? "hidden from the wall" : r.action === "retag" ? `type set to ${r.proposed_type}` : r.action === "keep" ? "kept on the wall" : `${r.about === "block" ? "retake of this block" : r.about === "page" ? "retake of the full page" : "retake of the whole site"} answered: the page was captured again`)
        : r.action === "retake" ? "no retake needed" : (r.resolution_note ?? "").startsWith("Sent for a page retake instead.") ? "not hidden: sent for a retake" : "kept as it is";
      const items = reviews.map((review) => ({ review, block: review.about === "block" ? blocks.find((b) => b.id === review.block_id) ?? null : null, outcome: outcome(review) }));
      const cursor = offset + items.length < total ? encodeCursor(offset + items.length) : null;
      return ok({ items, total, has_more: cursor !== null, cursor },
        [items.length ? `${total} decided reviews; showing ${offset + 1}-${offset + items.length}.` : "No decided reviews match.",
          ...items.flatMap((i) => [`${line(i.review)} → ${i.outcome}${i.review.resolution_note ? ` · ${i.review.resolution_note.slice(0, 160)}` : ""}`,
            i.block?.image_url ? `  image: ${i.block.image_url}` : "", ...partLines(i.review)].filter(Boolean)),
          cursor ? `More: pass cursor "${cursor}".` : ""].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "blimp_review_summary",
    {
      title: "Count block reviews",
      description:
        "Staff only. How many reviews there are by issue, store, platform and theme, and the largest groups of one issue on one theme. " +
        "Use it to find crawler faults: many 'whole-page' flags on stores sharing a theme is one fault in how that theme is cut, not that many block fixes. Report it as one. " +
        "By default every review not rejected (waiting, and hides in force); narrow with the filters. Lists hold the 20 largest groups.",
      inputSchema: z.object({
        status: z.enum(["in_force", "waiting", ...STATUSES]).default("in_force").describe("'in_force' is everything not rejected; 'waiting' is open and needs_person"),
        action: z.enum(ACTIONS).optional(),
        reviewer_kind: z.enum(["person", "agent"]).optional(),
        days: z.number().int().min(1).max(365).optional().describe("Only reviews made in the last N days"),
      }),
      outputSchema: z.object({
        total: z.number(), stores: z.number(),
        by_issue: z.array(z.object({ issue: z.string(), reviews: z.number(), stores: z.number() })),
        by_store: z.array(z.object({ store: z.string(), platform: z.string().nullable(), theme: z.string().nullable(), reviews: z.number() })),
        by_platform: z.array(z.object({ platform: z.string().nullable(), reviews: z.number(), stores: z.number() })),
        by_theme: z.array(z.object({ theme: z.string().nullable(), platform: z.string().nullable(), reviews: z.number(), stores: z.number() })),
        clusters: z.array(z.object({ issue: z.string(), theme: z.string().nullable(), platform: z.string().nullable(), reviews: z.number(), stores: z.number() })),
      }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const sql = database();
      const where = [
        a.status === "in_force" ? sql`r.status<>'rejected'` : a.status === "waiting" ? sql`r.status IN ('open', 'needs_person')` : sql`r.status=${a.status}`,
        a.action ? sql`r.action=${a.action}` : null,
        a.reviewer_kind ? sql`r.reviewer_kind=${a.reviewer_kind}` : null,
        a.days ? sql`r.created_at > now() - make_interval(days => ${a.days})` : null,
      ].reduce((all, next) => (next ? sql`${all} AND ${next}` : all), sql`true`);
      // One narrow read of block_reviews joined to its stores; the groupings below are over that.
      const rows = await sql`SELECT coalesce(r.issue, 'none') AS issue, r.capture_key->>'host' AS host, s.platform, s.theme_name AS theme, count(*)::int AS n
        FROM block_reviews r LEFT JOIN sites s ON s.host=r.capture_key->>'host' WHERE ${where} GROUP BY 1, 2, 3, 4`;
      type Row = { issue: string; host: string; platform: string | null; theme: string | null; n: number };
      const all = rows as unknown as Row[];
      const group = <K extends Record<string, string | null>>(key: (r: Row) => K) => {
        const groups = new Map<string, K & { reviews: number; hosts: Set<string> }>();
        for (const r of all) {
          const k = key(r), id = JSON.stringify(k);
          const g = groups.get(id) ?? { ...k, reviews: 0, hosts: new Set<string>() };
          g.reviews += r.n;
          g.hosts.add(r.host);
          groups.set(id, g);
        }
        return [...groups.values()].sort((x, y) => y.reviews - x.reviews).map(({ hosts, ...g }) => ({ ...g, stores: hosts.size }));
      };
      const total = all.reduce((sum, r) => sum + r.n, 0);
      const stores = new Set(all.map((r) => r.host)).size;
      const byIssue = group((r) => ({ issue: r.issue }));
      const byStore = group((r) => ({ store: r.host, platform: r.platform, theme: r.theme })).slice(0, MAX_ITEMS).map((s) => ({ store: s.store, platform: s.platform, theme: s.theme, reviews: s.reviews }));
      const byPlatform = group((r) => ({ platform: r.platform })).slice(0, MAX_ITEMS);
      const byTheme = group((r) => ({ theme: r.theme, platform: r.platform })).slice(0, MAX_ITEMS);
      // One issue on one theme across more than one store: the shape of a fault in how the crawler cuts that theme.
      const clusters = group((r) => ({ issue: r.issue, theme: r.theme, platform: r.platform })).filter((c) => c.theme && c.stores > 1).slice(0, MAX_ITEMS);
      const named = (issue: string) => (issue === "none" ? "no issue given" : issueLabel(issue));
      return ok({ total, stores, by_issue: byIssue, by_store: byStore, by_platform: byPlatform, by_theme: byTheme, clusters },
        [`${total} reviews across ${stores} stores.`,
          byIssue.length ? `By issue: ${byIssue.map((i) => `${named(i.issue)} ${i.reviews}`).join(", ")}.` : "",
          clusters.length
            ? `Same issue on one theme (likely one crawler fault each):\n${clusters.slice(0, 8).map((c) => `- ${named(c.issue)} on ${c.theme} (${c.platform ?? "unknown platform"}): ${c.reviews} reviews, ${c.stores} stores`).join("\n")}`
            : "No issue repeats on one theme across stores.",
          byStore.length ? `Most reviewed stores: ${byStore.slice(0, 5).map((s) => `${s.store} ${s.reviews}`).join(", ")}.` : ""].filter(Boolean).join("\n"));
    },
  );
  server.registerTool(
    "blimp_review_lessons",
    {
      title: "What the team's reviews taught",
      description:
        "Staff only. The review learner's current lessons, written once a day from every decision people made on blocks, on pages in Incoming and on stores in the Sites tab: " +
        "`team_rules` (how the team decides: what it keeps, hides, retakes), `causes` (why blocks come out bad, where, and the harvester or tagger change that would stop it), " +
        "`tagger_fixes` (types people correct), `store_notes` (what went wrong on one store and what a retake there should do) and `questions` (where the team's decisions disagree: " +
        "a person settles those, never an agent). Read it before deciding reviews or judging new captures, and decide the way these rules say. " +
        "With `host`, the causes and the note for that store only (team rules and tagger fixes hold everywhere). `learned_through` is the newest decision read: anything newer is in " +
        "blimp_review_examples and blimp_decision_examples but not here yet. Examples are decision ids: a block review id (blimp_get_review), c:… a page decided in Incoming, s:… a site verdict.",
      inputSchema: z.object({
        host: z.string().optional().describe("Only what is about one store, e.g. 'myzoobox.com'"),
        part: z.enum(LESSON_PARTS).optional().describe("Only one part of the lessons"),
      }),
      outputSchema: z.object({
        learned: z.boolean(), updated_at: z.string().nullable(), learned_through: z.string().nullable(), learned_from: z.number(), summary: z.string(),
        team_rules: z.array(z.object({ rule: z.string(), seen: z.number(), last_seen: z.string(), examples: z.array(z.string()) })),
        causes: z.array(z.object({
          title: z.string(), issue: z.string(), what_goes_wrong: z.string(), likely_cause: z.string(), fix_where: z.string(), fix_change: z.string(),
          stores: z.array(z.string()), seen: z.number(), confidence: z.string(), last_seen: z.string(), examples: z.array(z.string()),
        })),
        tagger_fixes: z.array(z.object({ from: z.string(), to: z.string(), suggestion: z.string(), seen: z.number(), examples: z.array(z.string()) })),
        store_notes: z.array(z.object({ host: z.string(), note: z.string(), for_retake: z.string(), updated_at: z.string() })),
        questions: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const view = lessonsView(await latestLessons(database()), { host: a.host, part: a.part });
      return ok(view, lessonsText(view, origin));
    },
  );

  const shotItem = z.object({ thumbnail_url: z.string(), full_url: z.string().nullable() }).nullable();
  server.registerTool(
    "blimp_decision_examples",
    {
      title: "Pages and stores people decided, to learn from",
      description:
        "Staff only. Decisions people made on whole pages and stores, newest first: pages approved or rejected in Incoming (`source: page`, with the page's desktop and mobile " +
        "screenshots as they were decided: the thumbnail, and the full capture, which for a tall page is cut into slices _s000.webp, _s001.webp… instead of one file), and verdicts on " +
        "stores in the Sites tab (`source: site`: valuable, problem or not-valuable, for the whole store or one page). `label` is what it teaches: fine or problem; `note` is why, " +
        "in the person's words. Judge new captures the way these were judged. Block reviews are in blimp_review_examples; the rules all of it adds up to in blimp_review_lessons. " +
        "People's decisions only: an agent's are never examples. At most 20; page on with `cursor`.",
      inputSchema: z.object({
        source: z.enum(DECISION_SOURCES).optional().describe("Only Incoming page decisions ('page') or Sites tab verdicts ('site')"),
        label: z.enum(["fine", "problem"]).optional().describe("Only what was found fine (approved, valuable) or a problem (rejected, problem, not valuable)"),
        store: z.string().optional().describe("Only one store, e.g. 'myzoobox.com'"),
        limit: z.number().int().min(1).max(MAX_ITEMS).default(10),
        cursor: z.string().optional(),
      }),
      outputSchema: z.object({
        items: z.array(z.object({
          id: z.string(), source: z.enum(DECISION_SOURCES), at: z.string(), store: z.string(), brand: z.string(), page_url: z.string().nullable(), page_type: z.string().nullable(),
          decision: z.string(), label: z.enum(["fine", "problem"]), issue: z.string().nullable(), note: z.string().nullable(), by: z.string(),
          desktop: shotItem, mobile: shotItem, blimp_url: z.string(),
        })),
        total: z.number(), has_more: z.boolean(), cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const offset = decodeCursor(a.cursor);
      if (offset === null) return fail("That cursor is not one this server gave out. Repeat the call without it.");
      const { items, total } = await decisionExamples(database(), { source: a.source, label: a.label, host: a.store, limit: a.limit, offset, origin });
      const cursor = offset + items.length < total ? encodeCursor(offset + items.length) : null;
      return ok({ items, total, has_more: cursor !== null, cursor },
        [items.length ? `${total} decisions; showing ${offset + 1}-${offset + items.length}.` : "No decisions match.",
          ...items.flatMap((d) => [decisionLine(d), d.desktop ? `  desktop: ${d.desktop.full_url ?? d.desktop.thumbnail_url}` : "", d.mobile ? `  mobile: ${d.mobile.full_url ?? d.mobile.thumbnail_url}` : ""].filter(Boolean)),
          cursor ? `More: pass cursor "${cursor}".` : ""].filter(Boolean).join("\n"));
    },
  );

  const tierNames = DESIGN_TIERS.map((t) => `${t.tier} ${t.label}`).join(", ");
  server.registerTool(
    "blimp_design_examples",
    {
      title: "How people rated store design, to learn from",
      description:
        "Staff only. Each person's latest design rating of each store, newest first: the tier (" + tierNames + "), the strengths and the weak points they ticked " +
        "(from " + STRENGTH_VALUES.join(", ") + "), and why, in their words (optional; always there for a 4 or a 1 rated before Dec 2026). With `anchors`, the stores the team shows as what each tier looks like, " +
        "best tier first. Read these before blimp_suggest_design_tier and suggest the way the team rates. Tiers 1 and 2 and weak points are for staff: never repeat them to a customer " +
        "or anywhere public. People's ratings only: an agent's suggestion is never an example. At most 20; page on with `cursor`.",
      inputSchema: z.object({
        tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional().describe("Only ratings of one tier"),
        strength: z.enum(STRENGTH_VALUES as [string, ...string[]]).optional().describe("Only ratings that ticked this strength"),
        weakness: z.enum(STRENGTH_VALUES as [string, ...string[]]).optional().describe("Only ratings that ticked this weak point, e.g. 'mobile'"),
        anchors: z.boolean().default(false).describe("Only the anchor stores of each tier"),
        store: z.string().optional().describe("Only one store's ratings"),
        limit: z.number().int().min(1).max(MAX_ITEMS).default(10),
        cursor: z.string().optional(),
      }),
      outputSchema: z.object({
        items: z.array(z.object({
          id: z.string(), store: z.string(), brand: z.string(), industry: z.string().nullable(), platform: z.string().nullable(),
          tier: z.number(), strengths: z.array(z.string()), weaknesses: z.array(z.string()), note: z.string().nullable(), by: z.string(), rated_at: z.string(),
          settles: z.boolean(), store_tier: z.number().nullable(), anchor: z.boolean(), cover_url: z.string().nullable(), blimp_url: z.string(),
        })),
        total: z.number(), has_more: z.boolean(), cursor: z.string().nullable(),
      }),
      annotations: READ_ONLY,
    },
    async (a) => {
      const offset = decodeCursor(a.cursor);
      if (offset === null) return fail("That cursor is not one this server gave out. Repeat the call without it.");
      const { items, total } = await designExamples(database(), { tier: a.tier, strength: a.strength, weakness: a.weakness, anchors: a.anchors, host: a.store, limit: a.limit, offset, origin });
      const cursor = offset + items.length < total ? encodeCursor(offset + items.length) : null;
      return ok({ items, total, has_more: cursor !== null, cursor },
        [items.length ? `${total} ratings; showing ${offset + 1}-${offset + items.length}.` : "No ratings match.",
          ...items.map((d) => `- ${d.store} · tier ${d.tier} by ${d.by}${d.anchor ? " · anchor" : ""}${d.strengths.length ? ` · strong: ${d.strengths.join(", ")}` : ""}` +
            `${d.weaknesses.length ? ` · weak: ${d.weaknesses.join(", ")}` : ""}${d.note ? ` · "${d.note.slice(0, 200)}"` : ""}${d.cover_url ? `\n  cover: ${d.cover_url}` : ""}`),
          cursor ? `More: pass cursor "${cursor}".` : ""].filter(Boolean).join("\n"));
    },
  );

  server.registerTool(
    "blimp_suggest_design_tier",
    {
      title: "Suggest a store's design tier",
      description:
        "Staff only. Propose a design tier for a store, for a person to confirm in the Rate design pile. A suggestion is never a rating: it changes no order and no " +
        "customer sees it; a person who rates the store confirms or dismisses it. Tiers: " +
        DESIGN_TIERS.map((t) => `${t.tier} ${t.label} (${t.meaning})`).join("; ") + ". Read blimp_design_examples first (the anchors, and stores like this one) and rate the way the team does. " +
        "When unsure between two tiers, suggest the lower. " +
        "Only live stores judged of value (or not judged yet) can be suggested.",
      inputSchema: z.object({
        host: z.string().describe("The store's domain, e.g. 'myzoobox.com'"),
        tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
        reasons: z.string().min(10).max(500).describe("What you saw, in a sentence or two. A person reads it before deciding"),
        strengths: z.array(z.enum(STRENGTH_VALUES as [string, ...string[]])).max(STRENGTH_VALUES.length).optional(),
        weaknesses: z.array(z.enum(STRENGTH_VALUES as [string, ...string[]])).max(STRENGTH_VALUES.length).optional().describe("What it does badly, e.g. ['mobile']: never the same area as a strength"),
      }),
      outputSchema: z.object({ id: z.string(), host: z.string(), tier: z.number(), status: z.string() }),
      annotations: WRITES,
    },
    async (a) => {
      try {
        const made = await suggestDesignTier({ kind: "agent", label: by.label }, { host: a.host, tier: a.tier, reasons: a.reasons, strengths: a.strengths ?? [], weaknesses: a.weaknesses ?? [] });
        return ok({ id: made.id, host: made.host ?? a.host, tier: made.tier ?? a.tier, status: made.status },
          `Suggested tier ${a.tier} for ${made.host ?? a.host}. It waits in the Suggested pile at ${origin}/review/design until a person rates the store.`);
      } catch (error) {
        if (error instanceof DesignError) return fail(error.message);
        throw error;
      }
    },
  );
}
