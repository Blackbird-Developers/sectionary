import type postgres from "postgres";
import { anyBlockJoins, blockColumns, LIVE, toBlock, UUID } from "@/server/blocks";
import { database, limited, pgArray } from "@/server/db";
import { contentChanged } from "@/server/content-version";
import { LAYOUT, layoutColumns, layoutOn, proposed, recorded } from "@/server/layout";
import { LAYOUT_KEYS, layoutLabel } from "@/lib/layouts";
import { ALSO, alsoOn, asList, setAlso } from "@/server/also-types";
import { BLOCK_TYPES, STYLE_TAGS } from "@/server/mcp/taxonomy";
import {
  AGENT_MAY_HIDE, cleanRegions, cleanReview, hiddenReason, hideChecks, isIssue, isMachineReviewer, issueLabel, RULES_REVIEWER,
  markedLines, type CaptureKey, type ReviewAbout, type ReviewCheck, type ReviewRecord, type ReviewRegion, type ReviewStatus,
} from "@/lib/review-rules";
import type { AlikeGroup, AlikeTile, QueueAges, QueueItem, QueueSource, RetakeWhen, ReviewListItem, ReviewOutcome } from "@/lib/reviews";
import { cleanRecipe, escalationNote, MAX_ATTEMPTS, recipeLine, RETAKE_RULES } from "@/lib/recipes";
import { pageTries } from "@/server/retake-plan";
import { alikeRun } from "@/lib/review-alike";
import { retryFailed } from "@/server/retake-jobs";

// Block reviews (migration 22): the one place a block is hidden from the wall or brought back by
// the app. The routes under /api/reviews call these after the staff check (server/staff.ts); the
// rules themselves are in lib/review-rules.ts, shared with platform/src/hide-blocks.ts.
//
// A hide only sets blocks.wall_hidden. Nothing here deletes a block or takes it off its page.

type Sql = ReturnType<typeof database>;
type Tx = postgres.TransactionSql;

/** Who is acting: a signed-in staff member, or an agent by name. */
export type Reviewer = { kind: "person"; id: string; label: string } | { kind: "agent"; label: string };

export class ReviewError extends Error {
  status: number;
  code: string;
  /** With CONFIRM_REQUIRED: what the reviewer has to confirm. */
  checks?: ReviewCheck[];
  // Fields assigned by hand, not parameter properties: the acceptance script runs this file under Node's type stripping.
  constructor(message: string, status: number, code: string, checks?: ReviewCheck[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.checks = checks;
  }
}
export function reviewErrorResponse(error: unknown) {
  if (!(error instanceof ReviewError)) return null;
  return Response.json({ error: error.message, code: error.code, ...(error.checks && { checks: error.checks }) }, { status: error.status, headers: { "cache-control": "no-store" } });
}

/** What a retag may set: the tagger's own closed lists. */
const TAG_LISTS = { types: BLOCK_TYPES as readonly string[], tags: STYLE_TAGS as readonly string[], layouts: LAYOUT_KEYS as readonly string[] };

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const idOf = (by: Reviewer) => (by.kind === "person" ? by.id : null);
/** A jsonb parameter. Not a JSON string cast in SQL: the driver would encode the string again and store it as one. */
const json = (value: unknown) => database().json(value as never);

export function toReview(r: Record<string, unknown>): ReviewRecord {
  return {
    id: r.id as string, blockId: (r.block_id as string | null) ?? null, key: r.capture_key as CaptureKey,
    scope: r.scope as ReviewRecord["scope"], about: r.about as ReviewRecord["about"], parentId: (r.parent_id as string | null) ?? null,
    reviewer: { kind: r.reviewer_kind as "person" | "agent", label: r.reviewer_label as string },
    action: r.action as ReviewRecord["action"], issue: (r.issue as string | null) ?? null, score: (r.score as number | null) ?? null,
    comment: (r.comment as string | null) ?? null, proposedType: (r.proposed_type as string | null) ?? null,
    proposedTags: Array.isArray(r.proposed_tags) ? (r.proposed_tags as string[]) : null, proposedLayout: (r.proposed_layout as string | null | undefined) ?? null, proposedAlso: asList(r.proposed_also), status: r.status as ReviewStatus,
    resolvedBy: (r.resolved_by as string | null) ?? null, resolvedAt: iso(r.resolved_at), // Stored as "Sent for a page retake instead." (feedback_log and the learner match on it); said of the block it was about.
    resolutionNote: (r.resolution_note as string | null)?.replace(/^Sent for a page retake instead\./, "Sent for a retake of this block instead.") ?? null,
    checks: Array.isArray(r.checks) ? (r.checks as ReviewCheck[]) : [], hid: Array.isArray(r.applied_blocks) ? r.applied_blocks.length : 0,
    regions: Array.isArray(r.regions) ? (r.regions as ReviewRegion[]) : [],
    later: r.retake_later === true,
    attempt: (r.attempt as number | null | undefined) ?? null, recipe: r.recipe ? recipeLine(cleanRecipe(r.recipe)) : null,
    createdAt: iso(r.created_at)!,
  };
}

/** The same section of a store: "product-grid-part" is a "product-grid" (as in wall_shown, migration 18). */
const SECTION = (sql: Sql) => sql`regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', '')`;

type Facts = {
  id: string; viewport: string; index: number; top: number; height: number; hidden: boolean; type: string; section: string;
  url: string; siteId: string; host: string; pageHeight: number | null;
  /** The page's type (home, product…): what step of the store's flow the block is on. */
  pageType: string;
  /** The tagger's or a reviewer's type (null when untagged), its style tags, and whose they are. */
  blockType: string | null; tags: string[]; tagSource: string;
  /** How it is arranged (migration 0059); null when nobody has said, and while BLOCK_LAYOUT is off. */
  layout: string | null;
  /** Its also types (migration 0058); null while ALSO_TYPES is off. */
  also: string[] | null;
};

/**
 * A page's height for the hide rules (hideChecks): the capture's own full height, or where its last block
 * ends when that is lower down; null when neither is known. The queue sends it too, so the review panel
 * can say before Submit that a hide will also open a page retake.
 */
function pageHeightOf(full: unknown, cut: unknown): number | null {
  const f = Number(full);
  const h = Math.max(Number.isFinite(f) ? f : 0, Number(cut) || 0);
  return h > 0 ? h : null;
}

/** What the rules need to know about a block, read inside the transaction that will change it. Any capture's block: staff also review the ones still waiting in Incoming. */
async function factsOf(sql: Sql, tx: Tx, blockId: string): Promise<Facts | null> {
  const [r] = await tx`SELECT b.id, b.viewport, b.block_index, b.top, b.height, b.wall_hidden, coalesce(b.block_type, b.type_hint) AS type, ${SECTION(sql)} AS section,
      p.url, p.type AS page_type, s.id AS site_id, s.host, b.block_type, b.tags, b.tag_source, ${LAYOUT(tx)} AS layout, ${ALSO(tx, tx`b.id`)} AS also,
      (SELECT max(x.top + x.height) FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport) AS cut_height,
      (CASE WHEN b.viewport='mobile' THEN c.mobile ELSE c.desktop END)->>'fullHeight' AS full_height
    FROM ${anyBlockJoins(sql)} WHERE b.id=${blockId}`;
  if (!r) return null;
  const pageHeight = pageHeightOf(r.full_height, r.cut_height);
  return { id: r.id, viewport: r.viewport, index: r.block_index, top: r.top, height: r.height, hidden: r.wall_hidden, type: r.type, section: r.section,
    url: r.url, siteId: r.site_id, host: r.host, pageHeight, pageType: r.page_type as string,
    blockType: (r.block_type as string | null) ?? null, tags: (r.tags as string[] | null) ?? [], tagSource: r.tag_source as string, layout: (r.layout as string | null) ?? null, also: asList(r.also) };
}

const keyOf = (f: Facts): CaptureKey => ({ host: f.host, url: f.url, viewport: f.viewport, index: f.index, top: f.top, height: f.height, type: f.type });

/**
 * Hide a block (or every copy of its section in the store) from the wall, after the checks. Throws
 * CONFIRM_REQUIRED when a check needs the reviewer's "anyway" and `confirmed` does not name it.
 */
async function applyHide(sql: Sql, tx: Tx, f: Facts, issue: string | null, comment: string | null, scope: "block" | "section", confirmed: string[]) {
  let targets = [f.id];
  if (scope === "section") {
    const rows = await tx`SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
      WHERE p.site_id=${f.siteId} AND ${LIVE(sql)} AND b.viewport=${f.viewport} AND ${SECTION(sql)}=${f.section} AND NOT b.wall_hidden`;
    targets = [...new Set([f.id, ...rows.map((r) => r.id as string)])];
  }
  const [{ keeps }] = await tx`SELECT EXISTS (SELECT 1 FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
      WHERE p.site_id=${f.siteId} AND ${LIVE(sql)} AND NOT b.wall_hidden AND b.id <> ALL(${pgArray(targets)}::uuid[])) AS keeps`;
  const checks = hideChecks({ host: f.host, issue, blockHeight: f.height, pageHeight: f.pageHeight, storeKeepsOthers: keeps === true, pageType: f.pageType });
  const unconfirmed = checks.filter((c) => c.confirm && !confirmed.includes(c.code));
  if (unconfirmed.length) throw new ReviewError(unconfirmed.map((c) => c.message).join(" "), 409, "CONFIRM_REQUIRED", checks);
  const hidden = await tx`UPDATE blocks SET wall_hidden=true, wall_hidden_reason=${hiddenReason(issue, comment)}, wall_hidden_at=now(), updated_at=now()
    WHERE id=ANY(${pgArray(targets)}::uuid[]) AND NOT wall_hidden RETURNING id`;
  const ids = hidden.map((r) => r.id as string);
  const note = scope === "section"
    ? `Hid ${ids.length} ${f.section} block${ids.length === 1 ? "" : "s"} of ${f.host} (${f.viewport}) from the wall.`
    : ids.length ? "Hidden from the wall." : "It was already hidden.";
  return { ids, note, checks: checks.map((c) => (c.confirm ? { ...c, overridden: true } : c)) };
}

/**
 * Set a block's type (and style tags, when given) by hand, and lock them: tag_source 'manual' keeps
 * both taggers off it from here on (migration 0023). Returns what it had before, for undo.
 */
async function applyRetag(tx: Tx, f: Facts, type: string, tags: string[] | null, layout?: string | null, also: string[] | null = null) {
  // The layout too (migration 0059), when one was given and it is not the one the block has.
  const layoutChanged = layoutOn() && layout !== undefined && layout !== f.layout;
  await tx`UPDATE blocks SET block_type=${type}, tags=${pgArray(tags ?? f.tags)}::text[], tag_source='manual', tag_locked_at=now(), updated_at=now()${layoutChanged ? tx`, layout=${layout ?? null}` : tx``} WHERE id=${f.id}`;
  // Its also types (migration 0058): the ones given, or the ones it had. Never the main type, which may have just become one of them.
  const had = f.also ?? [];
  const now = f.also ? (also ?? had).filter((t) => t !== type) : [];
  const alsoChanged = f.also !== null && (now.length !== had.length || now.some((t, i) => t !== had[i]));
  if (alsoChanged) await setAlso(tx, f.id, now);
  return {
    note: (f.type === type ? `Type confirmed as ${type}, and kept from the tagger.` : `Type set to ${type} (was ${f.type}).`)
      + (layoutChanged ? (layout ? ` Layout set to ${layoutLabel(layout).toLowerCase()}.` : " Layout cleared.") : "")
      + (alsoChanged ? (now.length ? ` Also: ${now.join(", ")}.` : " No other type any more.") : ""),
    previous: { type: f.blockType, tags: f.tags, source: f.tagSource, layout: f.layout, also: f.also },
    // What the review record keeps: null when the layout was not touched.
    layout: recorded(layoutChanged, layout ?? null),
    // What the review record keeps: null when the also types were not touched.
    also: alsoChanged ? now : null,
    // The wall groups and filters by type: only a changed one needs its set rebuilt.
    changed: f.blockType !== type || alsoChanged,
  };
}

/** The also-type columns of a review (migration 0058), or nothing while the switch is off: the columns may not exist yet. */
const alsoColumns = (sql: Sql, proposed: string[] | null, previous: string[] | null | undefined) => {
  const list = (v: string[] | null | undefined) => (v ? sql`${pgArray(v)}::text[]` : sql`NULL::text[]`);
  return alsoOn() ? { names: sql`, proposed_also, previous_also`, values: sql`, ${list(proposed)}, ${list(previous)}`, set: sql`, proposed_also=${list(proposed)}, previous_also=${list(previous)}` } : { names: sql``, values: sql``, set: sql`` };
};

/** Bring blocks back to the wall, and close the hide reviews that have nothing left hidden. */
async function bringBack(tx: Tx, ids: string[], by: Reviewer): Promise<string[]> {
  if (!ids.length) return [];
  const back = await tx`UPDATE blocks SET wall_hidden=false, wall_hidden_reason=NULL, wall_hidden_at=NULL, updated_at=now()
    WHERE id=ANY(${pgArray(ids)}::uuid[]) AND wall_hidden RETURNING id`;
  const changed = back.map((r) => r.id as string);
  if (changed.length) {
    await tx`UPDATE block_reviews r SET status='rejected', resolution_note=concat_ws(' ', r.resolution_note, ${`Brought back by ${by.label}.`}::text), updated_at=now()
      WHERE r.action='hide' AND r.status='applied' AND r.applied_blocks && ${pgArray(changed)}::uuid[]
        AND NOT EXISTS (SELECT 1 FROM blocks x WHERE x.id=ANY(r.applied_blocks) AND x.wall_hidden)`;
  }
  return changed;
}

/** A second complaint about a page that already waits for a retake, as a line for that retake's comment. Null when it says nothing. */
function alsoAsked(about: ReviewAbout, key: CaptureKey, by: Reviewer, issue: string | null, comment: string | null, regions: ReviewRegion[]): string | null {
  const what = [issue ? issueLabel(issue) : null, comment, ...markedLines(regions, key)].filter(Boolean).join(". ");
  if (!what) return null;
  return `(Also asked by ${by.label} about ${about === "block" ? `its ${key.type} block, ${key.viewport}, ${key.top}px down the page` : "the full page"}: ${what})`;
}

/**
 * A page retake for the crawler, unless one is already waiting for that page (for the crawler or for a person).
 * A page its retakes did not fix MAX_ATTEMPTS times waits for a person instead (migration 0030, lib/recipes.ts).
 *
 * `about`: the block the retake is asked for, or the full page, where `blockId` is only its first block (migration
 * 0050). The crawler captures the page again either way. `said`: the reviewer's own complaint, which is written
 * nowhere else. When the page already waits for a retake it is added to that one, so the crawler and the learner read it.
 */
export async function openRetake(tx: Tx, by: Reviewer, of: { about: "block" | "page"; said?: boolean; blockId: string | null; key: CaptureKey; issue: string | null; comment: string | null; parentId: string | null; regions?: ReviewRegion[];
  /** Wait to be started (migration 0047): by Start all, or the night. */
  later?: boolean }) {
  const [waiting] = await tx`SELECT id, retake_later, comment FROM block_reviews WHERE action='retake' AND status IN ('open', 'needs_person')
    AND capture_key->>'host'=${of.key.host} AND capture_key->>'url'=${of.key.url} LIMIT 1`;
  if (waiting) {
    // Asked for now while the page's retake waits for later: it starts now (clearing retake_later queues its job).
    if (!of.later && waiting.retake_later) await tx`UPDATE block_reviews SET retake_later=false, updated_at=now() WHERE id=${waiting.id}`;
    const also = of.said ? alsoAsked(of.about, of.key, by, of.issue, of.comment, of.regions ?? []) : null;
    if (also && !String(waiting.comment ?? "").includes(also)) {
      await tx`UPDATE block_reviews SET comment=left(concat_ws(' ', comment, ${also}::text), 6000), updated_at=now() WHERE id=${waiting.id}`;
    }
    // Its last try failed: the crawler takes it again, as if Try again was pressed.
    if (!of.later) await retryFailed(tx, of.key.host, of.key.url, idOf(by));
    return null;
  }
  const sql = database();
  const tried = (await pageTries(tx, of.key.host, of.key.url)).length;
  const spent = tried >= MAX_ATTEMPTS;
  const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, parent_id, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment, status, regions,
      resolved_by, resolved_at, resolution_note, retake_later)
    VALUES (${of.blockId}, ${json(of.key)}, 'page', ${of.about}, ${of.parentId}, ${by.kind}, ${idOf(by)}, ${by.label}, 'retake', ${of.issue}, ${of.comment}, ${spent ? "needs_person" : "open"}, ${json(of.regions ?? [])},
      ${spent ? RETAKE_RULES : null}, ${spent ? sql`now()` : null}, ${spent ? escalationNote(tried) : null}, ${Boolean(of.later) && !spent}) RETURNING *`;
  return toReview(row);
}

/**
 * When a page retake that comes with a decision starts (migration 0047): "now" (the default, as before), "later"
 * (it waits for Start all or the night), or "none", for the retake a hide would open by itself (hideChecks): the
 * block is hidden and its page left as it is. A retake asked for in its own right cannot be "none".
 */
export function retakeWhenOf(input: Record<string, unknown>): RetakeWhen {
  return input.retake === "later" || input.retake === "none" ? input.retake : "now";
}

/**
 * A hide or a bring-back changed what visitors see: every server drops its cached lists and the wall's
 * set is rebuilt soon (server/content-version.ts). Not a rebuild per decision: one takes the production
 * database 7 to 26 s, so a reviewer's run of decisions shares one, at most a minute after the first
 * (rebuildWallNow, server/wall.ts).
 */
const wallChanged = contentChanged;

/**
 * The blocks of a block's page that may be kept with it in one go (lib/review-alike.ts): the same section type in an
 * unbroken run around it, about its height, on the wall, with nothing waiting on them and no standing review by this
 * person. Empty when the block itself is hidden or has a flag waiting: that one is decided on its own.
 */
export async function alikeOf(db: Sql | Tx, me: string, blockId: string): Promise<AlikeGroup> {
  if (!UUID.test(blockId)) return { type: "", blocks: [] };
  const rows = await db`SELECT x.id, x.thumbnail_key, x.image_key, x.width, x.height, x.background, x.wall_hidden, coalesce(x.block_type, x.type_hint) AS type,
      regexp_replace(coalesce(x.block_type, x.type_hint), '-part$', '') AS section,
      EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=x.id AND r.status IN ('open', 'needs_person')) AS waiting,
      EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=x.id AND r.reviewer_kind='agent' AND r.score=3 AND r.status<>'rejected'
        AND NOT EXISTS (SELECT 1 FROM block_reviews h WHERE h.block_id=r.block_id AND h.reviewer_kind='person' AND h.created_at>r.created_at)) AS unsure,
      EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=x.id AND r.reviewer_id=${me} AND r.status='applied') AS mine
    FROM blocks b JOIN blocks x ON x.capture_id=b.capture_id AND x.viewport=b.viewport WHERE b.id=${blockId} ORDER BY x.block_index`;
  const source = rows.find((r) => r.id === blockId);
  // A block the crawler gave no name ("unknown") has no type to share: two of them next to each other need not be the same thing.
  if (!source || source.wall_hidden || source.waiting || source.section === "unknown") return { type: (source?.type as string | undefined) ?? "", blocks: [] };
  const ids = new Set(alikeRun(rows.map((r) => ({ id: r.id as string, section: r.section as string, height: r.height as number, free: !r.wall_hidden && !r.waiting && !r.unsure && !r.mine })), blockId));
  const blocks = rows.flatMap((r, i): AlikeTile[] => (ids.has(r.id as string)
    ? [{ id: r.id as string, thumb: (r.thumbnail_key as string | null) ?? null, src: (r.image_key as string | null) ?? "", w: r.width as number, h: r.height as number, bg: r.background as string, type: r.type as string, at: i + 1 }]
    : []));
  return { type: source.section as string, blocks };
}

/**
 * A new review of a block. `apply: false` only records a hide as a flag for someone to decide;
 * otherwise a hide is done at once (it is reversible), a keep brings a hidden block back, and a
 * retake waits for the crawler.
 *
 * A flag may come with nothing at all: one press of the flag on the wall. Pressed for a block that
 * already has a flag waiting, it answers with that flag and writes nothing, so two tabs, two people
 * or a slow first answer never leave the queue with the same block twice.
 */
export async function createReview(by: Reviewer, input: Record<string, unknown>): Promise<ReviewOutcome> {
  const blockId = typeof input.blockId === "string" ? input.blockId : "";
  if (!UUID.test(blockId)) throw new ReviewError("Block not found", 404, "NOT_FOUND");
  const clean = cleanReview(input, TAG_LISTS);
  if ("error" in clean) throw new ReviewError(clean.error, 400, "BAD_REQUEST");
  const apply = input.apply !== false;
  const confirmed = Array.isArray(input.confirm) ? input.confirm.map(String) : [];
  const when = retakeWhenOf(input);
  if (clean.action === "retake" && when === "none") throw new ReviewError('A retake cannot be "none": say now or later.', 400, "BAD_REQUEST");
  const sql = database();
  const outcome = await sql.begin(async (tx): Promise<ReviewOutcome> => {
    const f = await factsOf(sql, tx, blockId);
    if (!f) throw new ReviewError("Block not found", 404, "NOT_FOUND");
    const key = keyOf(f);
    if (clean.action === "hide" && !apply && !clean.issue && !clean.comment && !clean.regions.length) {
      const [waiting] = await tx`SELECT * FROM block_reviews WHERE block_id=${f.id} AND status IN ('open', 'needs_person') AND action<>'retake' ORDER BY created_at LIMIT 1`;
      if (waiting) return { review: toReview(waiting), retake: null, hidden: f.hidden, changed: false };
    }
    // `rules`: the status is the retake rules' doing, not the reviewer's (a page whose tries ran out).
    const insert = async (v: { scope: string; status: ReviewStatus; note: string | null; checks: ReviewCheck[]; ids: string[]; previous?: { type: string | null; tags: string[]; source: string; layout?: string | null; also?: string[] | null }; layout?: string | null; also?: string[] | null; rules?: boolean }) => {
      const done = v.status !== "open";
      // Applied: what it set. Waiting: what it proposes.
      const lay = layoutColumns(sql, v.layout !== undefined ? v.layout : recorded(clean.layout !== undefined, clean.layout ?? null), v.previous?.layout);
      const als = alsoColumns(sql, v.also !== undefined ? v.also : clean.also, v.previous?.also);
      const more = { names: sql`${lay.names}${als.names}`, values: sql`${lay.values}${als.values}` };
      const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment,
          status, resolved_by, resolved_by_id, resolved_at, resolution_note, checks, applied_blocks, regions, proposed_type, proposed_tags, previous_type, previous_tags, previous_source, retake_later${more.names})
        VALUES (${f.id}, ${json(key)}, ${v.scope}, 'block', ${by.kind}, ${idOf(by)}, ${by.label}, ${clean.action}, ${clean.issue}, ${clean.comment},
          ${v.status}, ${done ? (v.rules ? RETAKE_RULES : by.label) : null}, ${done && !v.rules ? idOf(by) : null}, ${done ? sql`now()` : null}, ${v.note}, ${json(v.checks)}, ${pgArray(v.ids)}::uuid[], ${json(clean.regions)},
          ${clean.type}, ${clean.tags ? sql`${pgArray(clean.tags)}::text[]` : null},
          ${v.previous?.type ?? null}, ${v.previous ? sql`${pgArray(v.previous.tags)}::text[]` : null}, ${v.previous?.source ?? null},
          ${clean.action === "retake" && v.status === "open" && when === "later"}${more.values})
        RETURNING *`;
      return toReview(row);
    };

    if (clean.action === "retag" && apply) {
      const done = await applyRetag(tx, f, clean.type!, clean.tags, clean.layout, clean.also);
      const review = await insert({ scope: "block", status: "applied", note: done.note, checks: [], ids: [f.id], previous: done.previous, layout: done.layout, also: done.also });
      return { review, retake: null, hidden: f.hidden, changed: done.changed };
    }

    if (clean.action === "hide" && apply) {
      const done = await applyHide(sql, tx, f, clean.issue, clean.comment, clean.scope, confirmed);
      const review = await insert({ scope: clean.scope, status: "applied", note: done.note, checks: done.checks, ids: done.ids });
      const cause = done.checks.find((c) => c.opensRetake);
      // The parts marked on the hide go to the retake too: they say what the crawler got wrong.
      const retake = cause && when !== "none"
        ? await openRetake(tx, by, { about: "block", blockId: f.id, key, issue: clean.issue, comment: `Opened automatically: ${cause.message}`, parentId: review.id, regions: clean.regions, later: when === "later" })
        : null;
      return { review, retake, hidden: true, changed: done.ids.length > 0 };
    }
    if (clean.action === "keep") {
      // Kept with the blocks like it on its page (alikeOf): a person's only, and only the ones the rule allows right now.
      const me = idOf(by);
      const also = me && Array.isArray(input.alike) ? [...new Set(input.alike.filter((id): id is string => typeof id === "string" && UUID.test(id) && id !== f.id))] : [];
      if (also.length) {
        const allowed = new Set((await alikeOf(tx, me!, f.id)).blocks.map((b) => b.id));
        if (!also.every((id) => allowed.has(id))) throw new ReviewError("Some of these blocks were reviewed or changed in the meantime. Look at the list again.", 409, "ALIKE_CHANGED");
      }
      const back = f.hidden ? await bringBack(tx, [f.id], by) : [];
      const review = await insert({ scope: "block", status: "applied", checks: [], ids: back,
        note: back.length ? "Brought back to the wall." : also.length ? `Kept on the wall, with ${also.length} more ${f.section} block${also.length === 1 ? "" : "s"} like it on its page.` : "Kept on the wall." });
      if (!also.length) return { review, retake: null, hidden: false, changed: back.length > 0 };
      // Each is a review of its own block, marked as a copy by its parent: one judgment, not one per block (the learner skips them).
      const copies = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, parent_id, reviewer_kind, reviewer_id, reviewer_label, action, status, resolved_by, resolved_by_id, resolved_at, resolution_note)
        SELECT b.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index, 'top', b.top, 'height', b.height, 'type', coalesce(b.block_type, b.type_hint)),
          'block', 'block', ${review.id}::uuid, 'person', ${me}::uuid, ${by.label}::text, 'keep', 'applied', ${by.label}::text, ${me}::uuid, now(),
          ${`Kept on the wall: the same decision as the ${f.section} block ${f.top}px down its page, which ${by.label} reviewed.`}::text
        FROM ${anyBlockJoins(sql)} WHERE b.id=ANY(${pgArray(also)}::uuid[]) RETURNING block_id`;
      return { review, retake: null, hidden: false, changed: back.length > 0, copies: copies.map((r) => r.block_id as string) };
    }
    // A hide or a retag recorded as a flag, or a page retake: all wait. A retake of a page its retakes did not fix
    // MAX_ATTEMPTS times waits for a person instead of the crawler (migration 0030, lib/recipes.ts).
    const tried = clean.action === "retake" ? (await pageTries(tx, key.host, key.url)).length : 0;
    const review = tried >= MAX_ATTEMPTS
      ? await insert({ scope: "page", status: "needs_person", note: escalationNote(tried), checks: [], ids: [], rules: true })
      : await insert({ scope: clean.action === "retake" ? "page" : clean.scope, status: "open", note: null, checks: [], ids: [] });
    return { review, retake: null, hidden: f.hidden, changed: false };
  });
  if (outcome.changed) wallChanged(sql);
  return outcome;
}

/**
 * A decision on a review that is waiting: hide, keep, retake instead, or hand it to a person. Also
 * "undo", for the reviewer's last action: `to` says whether the review was waiting before it
 * ("open") or was made by that action ("rejected").
 *
 * "detail" is not a decision: it says what is wrong on a flag that came with nothing (one press on
 * the wall) and leaves it waiting. `regions` on any of them are the parts of the block the reviewer
 * marked; they are kept on the review, and on the page retake a "retake" or a hide opens.
 */
export async function decideReview(by: Reviewer, id: string, input: Record<string, unknown>): Promise<ReviewOutcome> {
  if (!UUID.test(id)) throw new ReviewError("Review not found", 404, "NOT_FOUND");
  const decision = input.decision;
  const note = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim().slice(0, 2000) || null : null;
  // An agent (the MCP review tools) cannot say "anyway" to a check, undo, or hide a whole section: those are a person's.
  const agent = by.kind === "agent";
  const confirmed = !agent && Array.isArray(input.confirm) ? input.confirm.map(String) : [];
  if (agent && decision === "undo") throw new ReviewError("An agent cannot undo a review. A person does that in the review queue.", 403, "AGENT_NOT_ALLOWED");
  const marked = cleanRegions(input.regions);
  if ("error" in marked) throw new ReviewError(marked.error, 400, "BAD_REQUEST");
  const sql = database();
  // The marked parts ride on whatever the decision writes; none given leaves the review's own.
  const withRegions = marked.length ? sql`, regions=${json(marked)}` : sql``;
  const when = retakeWhenOf(input);
  if (decision === "retake" && when === "none") throw new ReviewError('A retake cannot be "none": say now or later.', 400, "BAD_REQUEST");
  let undoneCopies: string[] = [];
  const outcome = await sql.begin(async (tx): Promise<ReviewOutcome> => {
    const [row] = await tx`SELECT * FROM block_reviews WHERE id=${id} FOR UPDATE`;
    if (!row) throw new ReviewError("Review not found", 404, "NOT_FOUND");
    const blockId = (row.block_id as string | null) ?? null;
    const hiddenNow = async () => (blockId ? (await tx`SELECT wall_hidden FROM blocks WHERE id=${blockId}`)[0]?.wall_hidden === true : false);
    const close = async (status: ReviewStatus, text: string | null, more: postgres.Fragment = sql``) => {
      const open = status === "open";
      const [next] = await tx`UPDATE block_reviews SET status=${status}, resolved_by=${open ? null : by.label}, resolved_by_id=${open ? null : idOf(by)},
          resolved_at=${open ? null : sql`now()`}, resolution_note=${text}, updated_at=now() ${more} WHERE id=${id} RETURNING *`;
      return toReview(next);
    };

    if (decision === "undo") {
      const to: ReviewStatus = input.to === "open" ? "open" : "rejected";
      const undone = to === "open" ? null : `Undone by ${by.label}.`;
      const applied = (row.applied_blocks as string[] | null) ?? [];
      // A retake this review opened goes with it.
      await tx`UPDATE block_reviews SET status='rejected', resolution_note='Undone with the review that opened it.', updated_at=now()
        WHERE parent_id=${id} AND action='retake' AND status IN ('open', 'needs_person')`;
      // So do the copies of a Keep made for the blocks like it.
      const copies = await tx`UPDATE block_reviews SET status='rejected', resolution_note=${`Undone by ${by.label}, with the review it was copied from.`}, updated_at=now()
        WHERE parent_id=${id} AND action='keep' AND status='applied' RETURNING block_id`;
      undoneCopies = copies.map((r) => r.block_id as string);
      // "One more try" taken back. Sending it back is the one decision that leaves a retake open, so a retake undone to
      // waiting from open waits for a person again, as before (with the retake rules' note when its page's tries ran out).
      if (row.action === "retake" && row.status === "open" && to === "open") {
        const key = row.capture_key as CaptureKey;
        const tried = (await pageTries(tx, key.host, key.url)).length;
        const rules = tried >= MAX_ATTEMPTS;
        const [next] = await tx`UPDATE block_reviews SET status='needs_person', resolved_by=${rules ? RETAKE_RULES : by.label}, resolved_by_id=${rules ? null : idOf(by)}, resolved_at=now(),
            resolution_note=${rules ? escalationNote(tried) : `Waiting for a person again: ${by.label} took back sending it to the crawler.`}, attempt=NULL, updated_at=now()
          WHERE id=${id} RETURNING *`;
        return { review: toReview(next), retake: null, hidden: await hiddenNow(), changed: false };
      }
      if (row.action === "hide" && row.status === "applied") {
        const back = await tx`UPDATE blocks SET wall_hidden=false, wall_hidden_reason=NULL, wall_hidden_at=NULL, updated_at=now()
          WHERE id=ANY(${pgArray(applied)}::uuid[]) AND wall_hidden RETURNING id`;
        const review = await close(to, undone, sql`, applied_blocks='{}', checks='[]'`);
        return { review, retake: null, hidden: await hiddenNow(), changed: back.length > 0 };
      }
      if (row.action === "retag" && row.status === "applied") {
        // Back to the type, the tags and the owner (the tagger, or an earlier correction) it had before.
        const source = (row.previous_source as string | null) ?? "ai";
        await tx`UPDATE blocks SET block_type=${(row.previous_type as string | null) ?? null}, tags=${pgArray((row.previous_tags as string[] | null) ?? [])}::text[],
            tag_source=${source}, tag_locked_at=${source === "manual" ? sql`tag_locked_at` : null}, updated_at=now()${layoutOn() && row.proposed_layout != null ? sql`, layout=${(row.previous_layout as string | null) ?? null}` : sql``}
          WHERE id=ANY(${pgArray(applied)}::uuid[])`;
        // And to the also types it had, when this retag changed them.
        if (alsoOn() && asList(row.proposed_also)) for (const id of applied) await setAlso(tx, id, asList(row.previous_also) ?? []);
        const review = await close(to, undone, sql`, applied_blocks='{}'`);
        return { review, retake: null, hidden: await hiddenNow(), changed: true };
      }
      if (row.action === "keep" && row.status === "applied" && applied.length) {
        // It brought blocks back: hide them again, for the reason the hide it reversed gave.
        const [was] = await tx`SELECT id, issue, comment, score FROM block_reviews WHERE action='hide' AND applied_blocks && ${pgArray(applied)}::uuid[] ORDER BY created_at DESC LIMIT 1`;
        await tx`UPDATE blocks SET wall_hidden=true, wall_hidden_reason=${hiddenReason(was?.issue, was?.comment, was?.score)}, wall_hidden_at=now(), updated_at=now()
          WHERE id=ANY(${pgArray(applied)}::uuid[]) AND NOT wall_hidden`;
        if (was) await tx`UPDATE block_reviews SET status='applied', resolution_note='Hidden from the wall.', updated_at=now() WHERE id=${was.id} AND status='rejected'`;
        const review = await close("rejected", undone);
        return { review, retake: null, hidden: await hiddenNow(), changed: true };
      }
      const review = await close(to, undone);
      return { review, retake: null, hidden: await hiddenNow(), changed: false };
    }

    if (row.status !== "open" && row.status !== "needs_person") throw new ReviewError("This review has already been decided.", 409, "ALREADY_DECIDED");
    // A page its retakes did not fix waits for a person (the retake rules): whether it gets another try is theirs to say.
    if (agent && row.action === "retake" && row.status === "needs_person" && row.resolved_by === RETAKE_RULES) {
      throw new ReviewError("This page's retakes did not fix it, so a person decides whether it gets another try. Leave it for them.", 403, "AGENT_NOT_ALLOWED");
    }
    if (decision === "detail") {
      if (row.action === "retake") throw new ReviewError("A page retake has nothing to add to. Flag the block itself.", 400, "BAD_REQUEST");
      if (input.issue != null && input.issue !== "" && !isIssue(input.issue)) throw new ReviewError("Unknown issue.", 400, "BAD_REQUEST");
      const issue = isIssue(input.issue) ? input.issue : ((row.issue as string | null) ?? null);
      const comment = typeof input.comment === "string" ? input.comment.replace(/\s+/g, " ").trim().slice(0, 2000) || null : ((row.comment as string | null) ?? null);
      if (issue === "other" && !comment) throw new ReviewError('"Other" needs a comment saying what is wrong.', 400, "BAD_REQUEST");
      const [next] = await tx`UPDATE block_reviews SET issue=${issue}, comment=${comment}, updated_at=now() ${withRegions} WHERE id=${id} RETURNING *`;
      return { review: toReview(next), retake: null, hidden: await hiddenNow(), changed: false };
    }
    if (decision === "hide") {
      if (row.action === "retake") throw new ReviewError("A page retake cannot be turned into a hide. Flag the block itself.", 400, "BAD_REQUEST");
      const f = blockId ? await factsOf(sql, tx, blockId) : null;
      if (!f) throw new ReviewError("The block was replaced by a newer capture.", 409, "BLOCK_GONE");
      if (input.issue != null && input.issue !== "" && !isIssue(input.issue)) throw new ReviewError("Unknown issue.", 400, "BAD_REQUEST");
      const issue = isIssue(input.issue) ? input.issue : ((row.issue as string | null) ?? null);
      // A flag made with one press says nothing: whoever hides it says what is wrong.
      if (!issue) throw new ReviewError("Say what is wrong: pick an issue.", 400, "BAD_REQUEST");
      // A machine's flag, a capture rule's or Blimp's model's, is a suspicion nobody has looked at: a person hides it,
      // not a machine and an agent between them.
      const flaggedBy = row.reviewer_label as string | null;
      if (agent && isMachineReviewer(flaggedBy)) {
        const who = flaggedBy === RULES_REVIEWER ? "a capture rule" : `Blimp's model (${flaggedBy})`;
        throw new ReviewError(`This flag was made by ${who}, and a person decides those: an agent cannot hide it. Keep it, send its page for a retake, or mark it needs_person and say what you see.`, 403, "AGENT_NOT_ALLOWED");
      }
      if (agent && !(issue && AGENT_MAY_HIDE.includes(issue))) {
        throw new ReviewError(`An agent may hide only ${AGENT_MAY_HIDE.map((i) => issueLabel(i).toLowerCase()).join(" and ")} blocks without a person. ` +
          `This one is "${issue ? issueLabel(issue) : "no issue"}": mark it needs_person and say what you found.`, 403, "AGENT_NOT_ALLOWED");
      }
      const scope = input.scope === "section" && !agent ? "section" : "block";
      // The flag's own words, or the decider's when the flag came with none (one press on the wall).
      const done = await applyHide(sql, tx, f, issue, (row.comment as string | null) ?? note, scope, confirmed);
      const review = await close("applied", note ? `${done.note} ${note}` : done.note,
        sql`, action='hide', issue=${issue}, scope=${scope}, checks=${json(done.checks)}, applied_blocks=${pgArray(done.ids)}::uuid[] ${withRegions}`);
      const cause = done.checks.find((c) => c.opensRetake);
      const retake = cause && when !== "none"
        ? await openRetake(tx, by, { about: "block", blockId: f.id, key: keyOf(f), issue, comment: `Opened automatically: ${cause.message}`, parentId: id, regions: review.regions, later: when === "later" })
        : null;
      return { review, retake, hidden: true, changed: done.ids.length > 0 };
    }
    if (decision === "retag") {
      if (row.action === "retake") throw new ReviewError("A page retake cannot be turned into a type correction. Flag the block itself.", 400, "BAD_REQUEST");
      const f = blockId ? await factsOf(sql, tx, blockId) : null;
      if (!f) throw new ReviewError("The block was replaced by a newer capture.", 409, "BLOCK_GONE");
      // The decider's own pick, or what the flag proposed.
      const clean = cleanReview({ action: "retag", type: input.type ?? row.proposed_type, tags: input.tags ?? row.proposed_tags ?? undefined, layout: input.layout !== undefined ? input.layout : proposed(row.proposed_layout), also: input.also ?? row.proposed_also ?? undefined, issue: row.issue }, TAG_LISTS);
      if ("error" in clean) throw new ReviewError(clean.error, 400, "BAD_REQUEST");
      const done = await applyRetag(tx, f, clean.type!, clean.tags, clean.layout, clean.also);
      const review = await close("applied", note ? `${done.note} ${note}` : done.note,
        sql`, action='retag', issue=${clean.issue}, scope='block', proposed_type=${clean.type}, proposed_tags=${clean.tags ? sql`${pgArray(clean.tags)}::text[]` : null},
          previous_type=${done.previous.type}, previous_tags=${pgArray(done.previous.tags)}::text[], previous_source=${done.previous.source}, applied_blocks=${pgArray([f.id])}::uuid[] ${layoutColumns(sql, done.layout, done.previous.layout).set} ${alsoColumns(sql, done.also, done.previous.also).set} ${withRegions}`);
      return { review, retake: null, hidden: f.hidden, changed: done.changed };
    }
    if (decision === "keep") {
      const review = await close("rejected", note ?? (row.action === "retake" ? "No retake needed." : row.action === "retag" ? "Type left as it is." : "Kept on the wall."), withRegions);
      return { review, retake: null, hidden: await hiddenNow(), changed: false };
    }
    if (decision === "retake") {
      if (row.action === "retake") {
        if (row.status !== "needs_person") throw new ReviewError("This is already a page retake.", 400, "BAD_REQUEST");
        // A retake waiting for a person goes back to the crawler for one more try. Its try's number lets it past the
        // retake rules once (lib/recipes.ts, planRetakes): the planner sends a page whose try is above its failed ones.
        if (agent) throw new ReviewError("A person decides whether a retake waiting for them goes back to the crawler. Leave it for them.", 403, "AGENT_NOT_ALLOWED");
        const key = row.capture_key as CaptureKey;
        const attempt = (await pageTries(tx, key.host, key.url)).length + 1;
        const review = await close("open", `Sent back to the crawler for one more try (try ${attempt}) by ${by.label}${note ? `: ${note}` : "."}`, sql`, attempt=${attempt}, retake_later=${when === "later"}`);
        return { review, retake: null, hidden: await hiddenNow(), changed: false };
      }
      if (input.issue != null && input.issue !== "" && !isIssue(input.issue)) throw new ReviewError("Unknown issue.", 400, "BAD_REQUEST");
      // What the decider said is wrong, or what the flag said.
      const issue = isIssue(input.issue) ? input.issue : ((row.issue as string | null) ?? null);
      const review = await close("rejected", note ? `Sent for a page retake instead. ${note}` : "Sent for a page retake instead.", withRegions);
      const retake = await openRetake(tx, by, { about: "block", said: true, blockId, key: row.capture_key as CaptureKey, issue, comment: (row.comment as string | null) ?? note, parentId: id,
        regions: marked.length ? marked : (Array.isArray(row.regions) ? (row.regions as ReviewRegion[]) : []), later: when === "later" });
      return { review, retake, hidden: await hiddenNow(), changed: false };
    }
    if (decision === "needs_person") {
      if (!note) throw new ReviewError("Say why a person needs to look.", 400, "BAD_REQUEST");
      const review = await close("needs_person", note, withRegions);
      return { review, retake: null, hidden: await hiddenNow(), changed: false };
    }
    throw new ReviewError("decision must be hide, keep, retake, retag, needs_person, detail or undo", 400, "BAD_REQUEST");
  });
  if (outcome.changed) wallChanged(sql);
  return undoneCopies.length ? { ...outcome, copies: undoneCopies } : outcome;
}

const STATUSES: readonly string[] = ["open", "applied", "rejected", "needs_person"];

/** Reviews, newest first: one account's ("My reviews"), one block's history, or by status. */
export async function listReviews(q: { reviewerId?: string; blockId?: string; status?: string; limit?: number; offset?: number }): Promise<{ items: ReviewListItem[]; total: number }> {
  const sql = database();
  if (q.blockId && !UUID.test(q.blockId)) return { items: [], total: 0 };
  const where = [
    q.reviewerId ? sql`r.reviewer_id=${q.reviewerId}` : null,
    q.blockId ? sql`(r.block_id=${q.blockId} OR r.applied_blocks @> ${pgArray([q.blockId])}::uuid[])` : null,
    q.status && STATUSES.includes(q.status) ? sql`r.status=${q.status}` : null,
  ].reduce((all, next) => (next ? sql`${all} AND ${next}` : all), sql`true`);
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const rows = await sql`SELECT r.*, b.thumbnail_key, b.image_key, b.width AS block_w, b.height AS block_h, b.background, b.wall_hidden, count(*) OVER()::int AS total
    FROM block_reviews r LEFT JOIN blocks b ON b.id=r.block_id WHERE ${where} ORDER BY r.created_at DESC, r.id LIMIT ${limit} OFFSET ${offset}`;
  return {
    total: (rows[0]?.total as number | undefined) ?? 0,
    items: rows.map((r) => ({
      review: toReview(r),
      shot: r.image_key ? { thumb: (r.thumbnail_key as string | null) ?? null, src: r.image_key as string, w: r.block_w as number, h: r.block_h as number, bg: r.background as string } : null,
      hidden: r.wall_hidden === true,
    })),
  };
}

/** A block as the flag panel needs it: hidden from the wall or not, its type and style tags, and whose those are. Null when there is no such block. */
export async function blockState(blockId: string): Promise<{ hidden: boolean; reason: string | null; type: string; blockType: string | null; tags: string[]; tagSource: "ai" | "manual"; layout?: string | null; alsoTypes?: string[] } | null> {
  if (!UUID.test(blockId)) return null;
  const sql = database();
  const [r] = await sql`SELECT wall_hidden, wall_hidden_reason, block_type, type_hint, tags, tag_source, ${LAYOUT(sql, "blocks")} AS layout, ${ALSO(sql, sql`blocks.id`)} AS also FROM blocks WHERE id=${blockId}`;
  return r ? {
    hidden: r.wall_hidden === true, reason: (r.wall_hidden_reason as string | null) ?? null, type: (r.block_type as string | null) ?? (r.type_hint as string),
    blockType: (r.block_type as string | null) ?? null, tags: (r.tags as string[] | null) ?? [], tagSource: r.tag_source === "manual" ? "manual" : "ai",
    // Sent only while BLOCK_LAYOUT is on: its absence tells the screen not to offer the layout step.
    ...(layoutOn() && { layout: (r.layout as string | null) ?? null }),
    ...(asList(r.also) && { alsoTypes: asList(r.also)! }),
  } : null;
}

/** The blocks with a review waiting, for the marker staff see on the wall. */
export async function flaggedBlockIds(): Promise<string[]> {
  const rows = await database()`SELECT DISTINCT block_id FROM block_reviews WHERE status IN ('open', 'needs_person') AND block_id IS NOT NULL LIMIT 20000`;
  return rows.map((r) => r.block_id as string);
}

export const QUEUE_SOURCES: readonly QueueSource[] = ["open", "retakes", "hidden", "unreviewed", "ai-unsure"];
export type QueueQuery = { source: QueueSource; host?: string; page?: string; block?: string; issue?: string; vp?: string; by?: string; limit?: number; offset?: number;
  /** One block by its id, whatever pile it is in (or none): opened from a site's review to review that block alone. With its waiting flag, if it has one. */
  id?: string };

// The queue never reads the blocks table to decide what is in a pile. On production one pass over
// blocks takes 3 to 19 s (the notes in migration 0018), and the first version made up to three at
// once for every request, on a pool of five connections: the page hung and so did the hides queued
// behind it (30 Nov 2026). A pile is picked from block_reviews or from wall_shown, both narrow, and
// blocks is read by id for the twenty blocks on screen.

/**
 * An agent's answer it was not sure of, with no person's review of the block since. A retake the retake rules
 * handed to a person is in Retakes waiting instead: no agent was unsure of it.
 */
const UNSURE = (sql: Sql) => sql`r.reviewer_kind='agent' AND (r.status='needs_person' OR (r.score=3 AND r.status<>'rejected'))
  AND r.resolved_by IS DISTINCT FROM ${RETAKE_RULES}
  AND NOT EXISTS (SELECT 1 FROM block_reviews h WHERE h.block_id=r.block_id AND h.reviewer_kind='person' AND h.created_at>r.created_at)`;
const WAITING = (sql: Sql) => sql`r.status IN ('open', 'needs_person') AND r.action<>'retake'`;
/** Page retakes waiting: for the crawler, or for a person (their page's tries ran out, migration 0030; or an agent passed one on). */
const RETAKES = (sql: Sql) => sql`r.status IN ('open', 'needs_person') AND r.action='retake'`;
/** The hides in force. Their applied_blocks are the hidden blocks: the app and hide-blocks keep the two in step. */
const HIDES = (sql: Sql) => sql`r.action='hide' AND r.status='applied'`;

/** How many blocks each pile holds. Cheap enough to ask after every decision. */
export async function reviewCounts(): Promise<Record<QueueSource, number>> {
  const sql = database();
  const [c] = await sql`SELECT
    (SELECT count(*)::int FROM block_reviews r WHERE r.block_id IS NOT NULL AND ${WAITING(sql)}) AS open,
    (SELECT count(*)::int FROM block_reviews r WHERE r.block_id IS NOT NULL AND ${RETAKES(sql)}) AS retakes,
    (SELECT count(DISTINCT x)::int FROM block_reviews r CROSS JOIN LATERAL unnest(r.applied_blocks) x WHERE ${HIDES(sql)}) AS hidden,
    (SELECT count(*)::int FROM wall_shown w WHERE NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=w.id)) AS unreviewed,
    (SELECT count(*)::int FROM block_reviews r WHERE r.block_id IS NOT NULL AND ${UNSURE(sql)}) AS unsure`;
  return { open: c.open, retakes: c.retakes, hidden: c.hidden, unreviewed: c.unreviewed, "ai-unsure": c.unsure };
}

/** How long a review may wait before it counts as overdue, in days. */
export const OVERDUE_DAYS = 7;
/** How far back "came in" and "decided" are counted, in days. */
const FLOW_DAYS = 14;

/**
 * How old the waiting piles are, and whether they grow: for each, the oldest review still waiting
 * and how many have waited over a week; and over the last fortnight, how many flags came in and
 * how many were decided. Read from block_reviews alone (its status index), with no table of its own:
 * a review keeps when it was made and when it was closed.
 *
 * "Came in" is a review that had to wait: one decided the moment it was made (a hide from the
 * queue, the 26 Nov AI review) is neither in nor out.
 */
export async function reviewAges(): Promise<QueueAges> {
  const sql = database();
  const waited = sql`(r.resolved_at IS NULL OR r.resolved_at > r.created_at)`;
  const pile = (cond: postgres.Fragment) => sql`(SELECT jsonb_build_object('oldest', min(r.created_at), 'overdue', count(*) FILTER (WHERE r.created_at < now() - make_interval(days => ${OVERDUE_DAYS})))
    FROM block_reviews r WHERE r.block_id IS NOT NULL AND ${cond})`;
  const [a] = await sql`SELECT ${pile(WAITING(sql))} AS open, ${pile(RETAKES(sql))} AS retakes, ${pile(UNSURE(sql))} AS unsure,
    (SELECT count(*)::int FROM block_reviews r WHERE r.action<>'retake' AND r.created_at > now() - make_interval(days => ${FLOW_DAYS}) AND ${waited}) AS came_in,
    (SELECT count(*)::int FROM block_reviews r WHERE r.action<>'retake' AND r.status IN ('applied', 'rejected')
      AND r.resolved_at > now() - make_interval(days => ${FLOW_DAYS}) AND r.resolved_at > r.created_at) AS decided,
    (SELECT count(*)::int FROM block_reviews r WHERE r.block_id IS NOT NULL AND r.action='retake' AND r.status='needs_person') AS need_person`;
  const age = (v: { oldest: string | null; overdue: number }) => ({ oldest: iso(v.oldest ? new Date(v.oldest) : null), overdue: Number(v.overdue) || 0 });
  return { open: age(a.open), retakes: age(a.retakes), "ai-unsure": age(a.unsure), overdueDays: OVERDUE_DAYS, flow: { days: FLOW_DAYS, cameIn: a.came_in, decided: a.decided },
    retakesNeedPerson: a.need_person };
}

/**
 * The review queue: blocks to look at one at a time, each with the block above and below it on its
 * page and its earlier reviews.
 *   open        flags waiting for a decision (an agent's "needs a person" included)
 *   retakes     page retakes waiting for the crawler, or for a person when their page's tries ran out (lib/recipes.ts)
 *   hidden      blocks hidden from the wall, newest first: where one is brought back
 *   unreviewed  blocks on the wall nobody has reviewed, in the wall's own order
 *   ai-unsure   an agent's answers it was not sure of (a middle score, or "needs a person") with no person's review since
 *
 * `by` ("agent" or "person") keeps one kind of reviewer's reviews: on the hidden pile, "agent" is
 * what an AI review hid. Filters read what the pile is picked from: a review's capture_key (where the reviewed block
 * sat), or wall_shown's own columns. A section hide covers blocks on several pages; the page-type
 * filter goes by the page of the block that was flagged.
 */
export async function reviewQueue(q: QueueQuery): Promise<{ items: QueueItem[]; total: number }> {
  const sql = database();
  const all = (parts: (postgres.Fragment | null)[]) => parts.reduce<postgres.Fragment>((every, next) => (next ? sql`${every} AND ${next}` : every), sql`true`);
  const vp = q.vp === "desktop" || q.vp === "mobile" ? q.vp : null;
  const host = q.host?.trim().toLowerCase() || null;
  const byReview = all([
    host ? sql`r.capture_key->>'host'=${host}` : null,
    vp ? sql`r.capture_key->>'viewport'=${vp}` : null,
    q.block ? sql`regexp_replace(r.capture_key->>'type', '-part$', '')=${q.block}` : null,
    q.page ? sql`EXISTS (SELECT 1 FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=r.capture_key->>'host' AND p.url=r.capture_key->>'url' AND p.type=${q.page})` : null,
    q.issue ? sql`r.issue=${q.issue}` : null,
    // Whose review it is. On the hidden pile, "agent" is what an AI review hid.
    q.by === "agent" || q.by === "person" ? sql`r.reviewer_kind=${q.by}` : null,
  ]);
  const reviews = (cond: postgres.Fragment) => ({
    from: sql`FROM block_reviews r WHERE r.block_id IS NOT NULL AND ${cond} AND ${byReview}`,
    pick: sql`r.block_id, r.id AS review_id`, order: sql`r.created_at, r.id`,
  });
  const pile = {
    open: reviews(WAITING(sql)),
    // The ones that need a person (their tries ran out) first: the rest wait for the crawler, not for anyone here.
    retakes: { ...reviews(RETAKES(sql)), order: sql`(r.status='needs_person') DESC, r.created_at, r.id` },
    "ai-unsure": reviews(UNSURE(sql)),
    hidden: {
      from: sql`FROM block_reviews r CROSS JOIN LATERAL unnest(r.applied_blocks) x WHERE ${HIDES(sql)} AND ${byReview}`,
      pick: sql`x AS block_id, NULL::uuid AS review_id`, order: sql`r.created_at DESC, r.id, x`,
    },
    unreviewed: {
      from: sql`FROM wall_shown w WHERE NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=w.id) AND ${all([
        host ? sql`w.host=${host}` : null, vp ? sql`w.viewport=${vp}` : null, q.page ? sql`w.page_type=${q.page}` : null,
        q.block ? sql`regexp_replace(w.block, '-part$', '')=${q.block}` : null,
      ])}`,
      pick: sql`w.id AS block_id, NULL::uuid AS review_id`, order: sql`w.turn, w.store_order, w.id`,
    },
  }[q.source];
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 20), 1), 50), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const one = q.id;
  if (one !== undefined && !UUID.test(one)) return { items: [], total: 0 };
  const [picked, [{ total }]] = one
    ? await (async () => {
        const row = await sql`SELECT b.id AS block_id,
            (SELECT r.id FROM block_reviews r WHERE r.block_id=b.id AND ${WAITING(sql)} ORDER BY r.created_at, r.id LIMIT 1) AS review_id
          FROM blocks b WHERE b.id=${one}::uuid`;
        return [row, [{ total: row.length }]] as const;
      })()
    : await Promise.all([
        limited(sql`SELECT ${pile.pick} ${pile.from} ORDER BY ${pile.order} LIMIT ${limit} OFFSET ${offset}`),
        limited(sql`SELECT count(*)::int AS total ${pile.from}`),
      ]);
  const ids = [...new Set(picked.map((r) => r.block_id as string))];
  if (!ids.length) return { items: [], total: total as number };

  const near = (side: "above" | "below") => sql`LEFT JOIN LATERAL (
      SELECT x.id, x.thumbnail_key, x.image_key, x.width, x.height, x.background, coalesce(x.block_type, x.type_hint) AS type FROM blocks x
      WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND ${side === "above" ? sql`x.block_index < b.block_index ORDER BY x.block_index DESC` : sql`x.block_index > b.block_index ORDER BY x.block_index`}
      LIMIT 1) ${sql(side)} ON true`;
  const [rows, history] = await Promise.all([
    sql`SELECT ${blockColumns(sql)}, b.top, b.wall_hidden, b.wall_hidden_reason, coalesce(b.block_type, b.type_hint) AS type, b.tags, b.tag_source, ${LAYOUT(sql)} AS layout, ${ALSO(sql, sql`b.id`)} AS also, c.captured_at,
        (SELECT count(*)::int FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport) AS page_blocks,
        (SELECT count(*)::int FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND x.block_index<=b.block_index) AS page_at,
        (SELECT max(x.top + x.height) FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport) AS page_cut,
        (CASE WHEN b.viewport='mobile' THEN c.mobile ELSE c.desktop END)->>'fullHeight' AS page_full,
        above.id AS a_id, above.thumbnail_key AS a_thumb, above.image_key AS a_src, above.width AS a_w, above.height AS a_h, above.background AS a_bg, above.type AS a_type,
        below.id AS z_id, below.thumbnail_key AS z_thumb, below.image_key AS z_src, below.width AS z_w, below.height AS z_h, below.background AS z_bg, below.type AS z_type
      FROM ${anyBlockJoins(sql)} ${near("above")} ${near("below")} WHERE b.id=ANY(${pgArray(ids)}::uuid[])`,
    sql`SELECT * FROM block_reviews WHERE block_id=ANY(${pgArray(ids)}::uuid[]) OR applied_blocks && ${pgArray(ids)}::uuid[] ORDER BY created_at DESC LIMIT 400`,
  ]);
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  const mini = (r: Record<string, unknown>, k: "a" | "z") => r[`${k}_id`]
    ? { id: r[`${k}_id`] as string, thumb: (r[`${k}_thumb`] as string | null) ?? null, src: (r[`${k}_src`] as string | null) ?? "", w: r[`${k}_w`] as number, h: r[`${k}_h`] as number,
        bg: r[`${k}_bg`] as string, type: r[`${k}_type`] as string }
    : null;
  const seen = new Set<string>();
  const items: QueueItem[] = [];
  // In the pile's order; a block picked twice (hidden by two reviews) or gone since is left out.
  for (const k of picked) {
    const r = byId.get(k.block_id as string);
    const key = `${k.block_id}:${k.review_id ?? ""}`;
    if (!r || seen.has(key)) continue;
    seen.add(key);
    items.push({
      block: { ...toBlock(r), top: r.top as number },
      type: r.type as string,
      blockType: (r.block_type as string | null) ?? null,
      tags: (r.tags as string[] | null) ?? [],
      tagSource: r.tag_source === "manual" ? "manual" : "ai",
      ...(layoutOn() && { layout: (r.layout as string | null) ?? null }),
      ...(asList(r.also) && { alsoTypes: asList(r.also)! }),
      hidden: r.wall_hidden === true,
      hiddenReason: (r.wall_hidden_reason as string | null) ?? null,
      capturedAt: iso(r.captured_at),
      reviewId: (k.review_id as string | null) ?? null,
      reviews: history.filter((h) => h.block_id === r.id || ((h.applied_blocks as string[] | null) ?? []).includes(r.id as string)).slice(0, 8).map(toReview),
      page: { at: r.page_at as number, of: r.page_blocks as number, height: pageHeightOf(r.page_full, r.page_cut), above: mini(r, "a"), below: mini(r, "z") },
    });
  }
  return { items, total: total as number };
}
