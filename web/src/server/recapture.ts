// Approving a capture, and the reviews that survive a recapture (block-review brief, sections 6 and 8).
//
// A capture waits as 'pending' after an import (migration 0026) and nothing of it is shown. Approving
// it is the one moment a page changes for users: approveCapture() sets the status through the
// database's set_capture_status(), which moves the page's live capture, and when the capture did
// become the live one it brings over what reviewers decided about the capture it replaces.
//
// That carry used to run in the importer. It moved here with the approval gate: a recapture that is
// only waiting must change nothing about the live page, so its reviews, hides and hand-set types stay
// where they are until someone approves it. If it is rejected, nothing ever moved.
//
// A recapture of a page writes new block rows. What a reviewer decided sits on the old ones: a hide
// (blocks.wall_hidden), a hand-set type (tag_source 'manual', migration 0023), and the reviews
// themselves (block_reviews.block_id). Without the carry the new capture would put every hidden block
// back on the wall, hand every corrected type back to the tagger, and show every block someone
// already looked at as "not yet reviewed", the moment it goes live.
//
// For each block of the capture before that is hidden, typed by hand or reviewed:
//   - the new capture has the same block (placeAfterRecapture in lib/review-rules.ts: same viewport
//     and section, about the same size and place, the same content): the hide and the type move to
//     it, and so do its reviews, so "bring back", undo and a waiting flag all act on the block the
//     wall shows now;
//   - it has not: the new block stays as the capture made it (visible, untagged). The hide's review
//     closes saying so, and a review opens on the block now in that place, saying what was decided
//     before; a flag that was waiting moves there with a note: a person decides again. Never applied
//     by guess: a redesigned page must not lose good blocks to an old hide.
//
// The parts of a block a reviewer marked (block_reviews.regions, migration 0025) go with their
// review. On the same block they are as they were: the boxes are fractions of the block. On a block
// that came back different they are kept and marked `earlier`: the person deciding again sees what
// was pointed at, drawn dashed, and knows the box is where the part was, not where it is.
//
// The old rows keep what they had (a capture is history; if the new one is ever taken down, the old
// one shows again as it was reviewed).
//
// Shared by the app (server/incoming.ts) and the platform's approve script (platform/src/approve.ts),
// so no "@/..." imports here: both hand in their own postgres.js transaction.

import type postgres from "postgres";
import { layoutOn } from "./layout.ts";
import { copyAlso } from "./also-types.ts";
import { cleanRecipe, learned, mergeRecipes, recipeLine } from "../lib/recipes.ts";
import { issueLabel, MODEL_REVIEWER_PATTERN, placeAfterRecapture, RULES_REVIEWER, type Placed } from "../lib/review-rules.ts";

type Tx = postgres.TransactionSql;
type Fragment = postgres.Fragment;

/** A uuid[] parameter as a Postgres array literal (cast with ::uuid[]): with prepare: false a fresh pool sends sql.array() wrong. */
const uuids = (ids: readonly string[]) => `{${ids.join(",")}}`;

export type Carried = {
  /** Hides and hand-set types now on the new capture's blocks. */
  hides: number; types: number;
  /** Reviews waiting for a person on a block that changed: opened here, or a flag moved to it. */
  reopened: number;
  /** Decisions with nothing left to look at: that viewport has no blocks in the new capture. */
  gone: number;
};
export const NOTHING_CARRIED: Carried = { hides: 0, types: 0, reopened: 0, gone: 0 };

type Old = Placed & { hidden: boolean; manual: boolean; reviewed: boolean; blockType: string | null };
type Made = { id: string; issue: string | null; comment: string | null; reviewer_label: string };

/** Marked parts as they read on a block that is not the one they were drawn on: each marked `earlier`. `regions` is the column or value to read. */
const EARLIER = (tx: Tx, regions: Fragment) => tx`(SELECT coalesce(jsonb_agg(part || '{"earlier": true}'::jsonb), '[]'::jsonb) FROM jsonb_array_elements(${regions}) part)`;

/** The review in force behind a block's hide or hand-set type: its own first (an index finds it), then one that covers it (a section hide). */
async function madeBy(tx: Tx, action: "hide" | "retag", blockId: string): Promise<Made | undefined> {
  const pick = async (where: Fragment) => (await tx`SELECT id, issue, comment, reviewer_label FROM block_reviews
    WHERE action = ${action} AND status = 'applied' AND ${where} ORDER BY created_at DESC LIMIT 1`) as unknown as Made[];
  return (await pick(tx`block_id = ${blockId}`))[0] ?? (await pick(tx`applied_blocks @> ARRAY[${blockId}::uuid]`))[0];
}

/**
 * A review opened for a person on a block of the new capture, with its capture_key built where the block is. Skipped when one like it already waits
 * (a flag the capture rules put on the new block at import does not count: it says what the rules measured, not what was decided before, and
 * settleRuleFlags closes it once this review is there). It takes the parts marked on the review it comes from, as parts of an earlier capture.
 */
const ask = (tx: Tx, v: { blockId: string; oldId: string; parent: string | null; action: "hide" | "retag"; issue: string | null; comment: string }) => tx`
  INSERT INTO block_reviews (block_id, capture_key, scope, parent_id, reviewer_kind, reviewer_label, action, issue, comment, proposed_type, proposed_tags, status, regions)
  SELECT n.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', n.viewport, 'index', n.block_index, 'top', n.top, 'height', n.height,
      'type', coalesce(n.block_type, n.type_hint)),
    'block', ${v.parent}::uuid, 'agent', 'import', ${v.action}::text, ${v.issue}::text, ${v.comment}::text,
    ${v.action === "retag" ? tx`o.block_type, o.tags` : tx`NULL::text, NULL::text[]`}, 'open',
    coalesce((SELECT ${EARLIER(tx, tx`m.regions`)} FROM block_reviews m WHERE m.id = ${v.parent}::uuid), '[]'::jsonb)
  FROM blocks n JOIN captures c ON c.id = n.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id, blocks o
  WHERE n.id = ${v.blockId} AND o.id = ${v.oldId}
    AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = n.id AND r.action = ${v.action}::text AND r.status IN ('open', 'needs_person')
      AND r.reviewer_label <> ${RULES_REVIEWER} AND r.reviewer_label !~ ${MODEL_REVIEWER_PATTERN})`;

/**
 * A hide that could not follow its block no longer hides anything the wall shows: the review lets go
 * of the old block, and closes saying why once it covers none (a section hide may still cover others).
 * Otherwise the queue's Hidden pile would keep listing a block of a capture nobody sees.
 */
const release = (tx: Tx, blockId: string, note: string) => tx`
  UPDATE block_reviews SET applied_blocks = array_remove(applied_blocks, ${blockId}::uuid),
    status = CASE WHEN cardinality(array_remove(applied_blocks, ${blockId}::uuid)) = 0 THEN 'rejected' ELSE status END,
    resolution_note = CASE WHEN cardinality(array_remove(applied_blocks, ${blockId}::uuid)) = 0 THEN concat_ws(' ', resolution_note, ${note}::text) ELSE resolution_note END,
    updated_at = now()
  WHERE action = 'hide' AND status = 'applied' AND applied_blocks @> ARRAY[${blockId}::uuid]`;

/** Where a review's block sits now: its capture_key keeps the store, page and type and takes the new block's place. */
const PLACE = (tx: Tx) => tx`r.capture_key || jsonb_build_object('index', n.block_index, 'top', n.top, 'height', n.height)`;

/**
 * Carry what reviewers decided on capture `from` to capture `to` of the same page. `capturedOn` is
 * the new capture's day, for the note a reviewer reads.
 */
export async function carryReviews(tx: Tx, o: { from: string; to: string; capturedOn: string }): Promise<Carried> {
  const manual = tx`(b.tag_source = 'manual' AND b.block_type IS NOT NULL)`;
  // A page retake belongs to the page, not to the block that prompted it: the importer answers those itself.
  const reviewed = tx`EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id AND r.action <> 'retake')`;
  const was = (await tx`
    SELECT b.id, b.viewport, b.top, b.height, b.type_hint, b.text, b.wall_hidden, b.block_type, ${manual} AS manual, ${reviewed} AS reviewed
    FROM blocks b WHERE b.capture_id = ${o.from} AND (b.wall_hidden OR ${manual} OR ${reviewed})`).map((r): Old => ({
      id: r.id as string, viewport: r.viewport as string, top: r.top as number, height: r.height as number, typeHint: r.type_hint as string,
      text: (r.text as string | null) ?? "", hidden: r.wall_hidden === true, manual: r.manual === true, reviewed: r.reviewed === true,
      blockType: (r.block_type as string | null) ?? null,
    }));
  if (!was.length) return NOTHING_CARRIED;
  const now = (await tx`SELECT id, viewport, top, height, type_hint, text FROM blocks WHERE capture_id = ${o.to}`)
    .map((r): Placed => ({ id: r.id as string, viewport: r.viewport as string, top: r.top as number, height: r.height as number, typeHint: r.type_hint as string, text: (r.text as string | null) ?? "" }));
  const placed = placeAfterRecapture(was, now);
  const again = `this page was captured again on ${o.capturedOn}`;
  const unplaced = "The new capture has no block that is clearly the same one; this is the block now in its place.";
  const done = { ...NOTHING_CARRIED };

  for (const old of was) {
    const { same, near } = placed.get(old.id)!;

    if (same) {
      if (old.hidden || old.manual) {
        await tx`UPDATE blocks n SET
            wall_hidden = o.wall_hidden, wall_hidden_reason = o.wall_hidden_reason, wall_hidden_at = CASE WHEN o.wall_hidden THEN now() END,
            ${old.manual ? tx`block_type = o.block_type, tags = o.tags, tag_source = 'manual', tag_locked_at = coalesce(o.tag_locked_at, now()),` : tx``}
            ${old.manual && layoutOn() ? tx`layout = o.layout,` : tx``}
            updated_at = now()
          FROM blocks o WHERE n.id = ${same.id} AND o.id = ${old.id}`;
        // The reviews in force cover the new block in place of the old one: bringing it back or undoing reaches the block on the wall.
        const covering = (await tx`UPDATE block_reviews SET applied_blocks = array_replace(applied_blocks, ${old.id}::uuid, ${same.id}::uuid), updated_at = now()
          WHERE applied_blocks @> ARRAY[${old.id}::uuid] RETURNING id, action, status`) as unknown as { action: string; status: string }[];
        // A hide with no review behind it (made by hand in SQL) gets one, so the queue's Hidden pile counts it.
        if (old.hidden && !covering.some((r) => r.action === "hide" && r.status === "applied")) await tx`
          INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, comment, status, resolved_by, resolved_at, resolution_note, applied_blocks)
          SELECT n.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', n.viewport, 'index', n.block_index, 'top', n.top, 'height', n.height,
              'type', coalesce(n.block_type, n.type_hint)),
            'agent', 'import', 'hide', substring(n.wall_hidden_reason FROM '^review: ([a-z-]+)'), n.wall_hidden_reason, 'applied', 'import', now(),
            ${`Hidden before ${again}, and still hidden.`}::text, ARRAY[n.id]
          FROM blocks n JOIN captures c ON c.id = n.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id WHERE n.id = ${same.id}`;
        // Its also types (migration 0058) go with a hand-set type.
        if (old.manual) await copyAlso(tx, old.id, same.id);
        if (old.hidden) done.hides++;
        if (old.manual) done.types++;
      }
      // Its reviews follow it: it is not "not yet reviewed" again, and a flag still waiting is decided on this block.
      if (old.reviewed) await tx`UPDATE block_reviews r SET block_id = n.id, capture_key = ${PLACE(tx)}, updated_at = now()
        FROM blocks n WHERE r.block_id = ${old.id} AND r.action <> 'retake' AND n.id = ${same.id}`;
      continue;
    }

    if (!near) {
      // Nothing of that viewport was captured this time. A flag still waiting has nothing to be decided on.
      await tx`UPDATE block_reviews SET status = 'rejected', resolved_by = 'import', resolved_at = now(),
          resolution_note = ${`Closed when ${again}: the new capture has no block there.`}::text, updated_at = now()
        WHERE block_id = ${old.id} AND status IN ('open', 'needs_person') AND action <> 'retake'`;
      if (old.hidden) {
        await release(tx, old.id, `No longer in force: ${again} and the new capture has no block there.`);
        done.gone++;
      }
      if (old.manual) done.gone++;
      continue;
    }

    // The block changed or moved. A flag that was waiting moves to the block now in its place, saying so.
    done.reopened += (await tx`UPDATE block_reviews r SET block_id = n.id, capture_key = ${PLACE(tx)},
        comment = concat_ws(' ', r.comment, ${`(Flagged before ${again}. ${unplaced})`}::text), regions = ${EARLIER(tx, tx`r.regions`)}, updated_at = now()
      FROM blocks n WHERE r.block_id = ${old.id} AND r.status IN ('open', 'needs_person') AND r.action <> 'retake' AND n.id = ${near.id}`).count;
    if (old.hidden) {
      const made = await madeBy(tx, "hide", old.id);
      await release(tx, old.id, `No longer in force: ${again} and the block came back different, so it is on the wall until someone decides again.`);
      const why = [made?.issue ? issueLabel(made.issue) : null, made?.comment ? `"${made.comment}"` : null].filter(Boolean).join(", ");
      const said = `Hidden from the wall before ${again}${made ? ` (${made.reviewer_label}${why ? `: ${why}` : ""})` : ""}. ${unplaced} Hide it again or keep it.`;
      done.reopened += (await ask(tx, { blockId: near.id, oldId: old.id, parent: made?.id ?? null, action: "hide", issue: made?.issue ?? null, comment: said.slice(0, 2000) })).count;
    }
    if (old.manual) {
      const made = await madeBy(tx, "retag", old.id);
      if (made) await tx`UPDATE block_reviews SET resolution_note = concat_ws(' ', resolution_note,
          ${`Not carried: ${again} and the block came back different, so the tagger has it until someone decides again.`}::text), updated_at = now() WHERE id = ${made.id}`;
      const said = `Typed by hand as ${old.blockType}${made ? ` by ${made.reviewer_label}` : ""} before ${again}. ${unplaced} Set the type again or leave it to the tagger.`;
      done.reopened += (await ask(tx, { blockId: near.id, oldId: old.id, parent: made?.id ?? null, action: "retag", issue: "wrong-type", comment: said })).count;
    }
  }
  return done;
}

/** What a run says its approvals did to reviews, or nothing when no decision met a recapture. */
export function carriedLine(c: Carried): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    c.hides || c.types ? `${[c.hides ? n(c.hides, "hide", "hides") : "", c.types ? n(c.types, "hand-set type", "hand-set types") : ""].filter(Boolean).join(" and ")} carried to the new captures` : "",
    c.reopened ? `${n(c.reopened, "review", "reviews")} waiting on blocks that changed` : "",
    c.gone ? `${n(c.gone, "decision", "decisions")} with no block left to look at` : "",
  ].filter(Boolean).join(", ");
}

/** A review by the capture rules or by a version of Blimp's model (`r.` is block_reviews): the machine's, not a person's. */
const BY_MACHINE = (tx: Tx) => tx`(r.reviewer_label = ${RULES_REVIEWER} OR r.reviewer_label ~ ${MODEL_REVIEWER_PATTERN})`;

/**
 * What the capture rules did to a capture is withdrawn when a newer capture of its page goes live:
 * it was about that capture, and the rules looked at the new one when it was imported. Their flags
 * still waiting are closed; their own hides are taken back (a hide a person decided on a rule's flag
 * is that person's, and is carried like any other). Before carryReviews, so nothing of the rules' is
 * moved to a block they never saw. The same goes for what Blimp's model did (modelReviewer): it looks
 * at the new capture in its next daily check. Returns how many reviews were withdrawn.
 */
export async function withdrawRuleFlags(tx: Tx, captureId: string, capturedOn: string): Promise<number> {
  const note = tx`CASE WHEN r.reviewer_label = ${RULES_REVIEWER}
    THEN ${`Withdrawn: this page was captured again on ${capturedOn}, and the rules looked at the new capture.`}::text
    ELSE ${`Withdrawn: this page was captured again on ${capturedOn}, and the model looks at the new capture in its daily check.`}::text END`;
  const flags = (await tx`UPDATE block_reviews r SET status = 'rejected', resolved_by = 'import', resolved_at = now(), resolution_note = ${note}, updated_at = now()
    FROM blocks b WHERE b.id = r.block_id AND b.capture_id = ${captureId}
      AND r.reviewer_kind = 'agent' AND ${BY_MACHINE(tx)} AND r.action = 'hide' AND r.status = 'open'`).count;
  const hides = await tx`UPDATE block_reviews r SET status = 'rejected', resolved_by = 'import', resolved_at = now(), resolution_note = ${note},
      applied_blocks = '{}', updated_at = now()
    FROM blocks b WHERE b.id = r.block_id AND b.capture_id = ${captureId}
      AND r.reviewer_kind = 'agent' AND ${BY_MACHINE(tx)} AND r.action = 'hide' AND r.status = 'applied' AND r.resolved_by = r.reviewer_label
    RETURNING r.block_id`;
  if (hides.length) {
    // Unless another hide in force still covers the block (a person hid its whole section, or its site).
    await tx`UPDATE blocks b SET wall_hidden = false, wall_hidden_reason = NULL, wall_hidden_at = NULL, updated_at = now()
      WHERE b.id = ANY(${uuids(hides.map((h) => h.block_id as string))}::uuid[]) AND b.wall_hidden
        AND NOT EXISTS (SELECT 1 FROM block_reviews x WHERE x.action = 'hide' AND x.status = 'applied' AND x.applied_blocks @> ARRAY[b.id])`;
  }
  return flags + hides.length;
}

/**
 * After the carry: a rule's flag still waiting on a block of the new capture that a decision just
 * came to (a hide, a type, a review that followed the block) is closed. The rules flagged the block
 * at import, before anyone knew it was the one already decided; the decision stands. So does a flag
 * the model raised on the new capture while it waited in Incoming.
 */
async function settleRuleFlags(tx: Tx, captureId: string): Promise<number> {
  return (await tx`UPDATE block_reviews r SET status = 'rejected', resolved_by = 'import', resolved_at = now(),
      resolution_note = 'Withdrawn: this block was decided before its page was captured again, and that decision came with it.', updated_at = now()
    FROM blocks b WHERE b.id = r.block_id AND b.capture_id = ${captureId}
      AND r.reviewer_kind = 'agent' AND ${BY_MACHINE(tx)} AND r.action = 'hide' AND r.status = 'open'
      AND (b.wall_hidden OR EXISTS (SELECT 1 FROM block_reviews o WHERE o.block_id = b.id AND o.id <> r.id AND o.action <> 'retake'
        AND NOT ((o.reviewer_label = ${RULES_REVIEWER} OR o.reviewer_label ~ ${MODEL_REVIEWER_PATTERN}) AND o.status = 'rejected' AND o.resolved_by = 'import')))`).count;
}

/** What became of a capture that may have answered page retakes: how settleRetakes reads a decision on it. */
export type RetakeAnswer = "approved" | "rejected" | "retaken" | "reopened";

/**
 * Whether the page retakes a capture answered worked (migration 0029). A retake closes at import, as
 * soon as a newer capture of its page comes in (platform/src/import.ts); whether that capture was any
 * good is only known when someone decides it, here:
 *   approved             'worked'
 *   rejected, retaken    'failed', with the reason (it is also the capture's review_note)
 *   reopened             undecided again: back in Incoming
 * The retakes it answered are its page's ones the importer closed, asked before it was made, with no
 * outcome yet, or with this capture's own outcome (approved, then taken down). One answered by another
 * capture keeps that one's outcome. updated_at moves, so the review learner reads the retake again with
 * its outcome. Returns how many retakes were settled.
 */
export async function settleRetakes(tx: Tx, captureId: string, answer: RetakeAnswer, reason?: string | null): Promise<number> {
  if (answer === "reopened") {
    return (await tx`UPDATE block_reviews SET outcome = NULL, answer_capture_id = NULL,
        resolution_note = concat_ws(' ', resolution_note, 'The new capture was put back in Incoming.'), updated_at = now()
      WHERE action = 'retake' AND answer_capture_id = ${captureId}`).count;
  }
  const outcome = answer === "approved" ? "worked" : "failed";
  const why = reason?.replace(/\s+/g, " ").trim().slice(0, 300) || null;
  const said = answer === "approved" ? "The new capture was approved: the retake worked."
    : `The new capture was ${answer === "retaken" ? "sent for another retake" : "rejected"}, so the retake did not fix the page${why ? `: ${why}` : ""}.`;
  return (await tx`UPDATE block_reviews r SET outcome = ${outcome}, answer_capture_id = c.id,
      resolution_note = concat_ws(' ', r.resolution_note, ${said}::text), updated_at = now()
    FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    WHERE c.id = ${captureId}
      AND r.action = 'retake' AND r.status = 'applied' AND r.resolved_by = 'import'
      AND r.capture_key->>'host' = s.host AND r.capture_key->>'url' = p.url AND r.created_at < c.captured_at
      AND (r.answer_capture_id = c.id OR (r.outcome IS NULL AND r.answer_capture_id IS NULL))`).count;
}

export type Approver = { label: string; id?: string | null };
export type Approved = {
  /** The status the capture had. 'approved' means there was nothing to do. */
  was: string;
  /** It is the capture users see now: its page had none, or an older one. False for a capture older than the live one (history only). */
  live: boolean;
  /** The capture it replaced as the live one, when there was one: of its page, or of the same page under another address (migration 0045). */
  replaced: string | null;
  /** That capture's page address, when it was another one than this capture's (a locale prefix, a query string): that page is shown no more. */
  replacedUrl: string | null;
  /**
   * Other pages of the store that stopped showing with this approval (migration 0046): product or collection pages of an
   * older crawl, which a newer crawl's page of that type replaces. Their addresses.
   */
  retired: string[];
  /** Board items that moved from the replaced capture's blocks to the blocks now in their place (follow_board_items). */
  boards: number;
  carried: Carried;
  /** Rule flags and rule hides of the replaced capture that were withdrawn. */
  withdrawn: number;
  /** Page retakes this capture answered, now marked as having worked (settleRetakes). */
  retakes: number;
  /** Those retakes taught the store something: its recipe for this type of page changed (keepRecipe). */
  learned: boolean;
  host: string; url: string;
};

/**
 * A page retake that worked teaches its store (migration 0030): the recipe the approved capture was made
 * with, but for the places on that one page (learned, lib/recipes.ts), becomes the store's recipe for
 * that type of page, merged into what it had (a later recipe that worked adds to it; npm run recipes
 * shows and changes them). A capture made without a recipe teaches nothing. Returns whether the
 * store's recipe changed.
 */
async function keepRecipe(tx: Tx, captureId: string, by: Approver): Promise<boolean> {
  const [c] = await tx`SELECT c.settings->'recipe' AS recipe, p.type AS page_type, p.url, s.host, r.id AS review, r.attempt
    FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    JOIN LATERAL (SELECT id, attempt FROM block_reviews WHERE action = 'retake' AND answer_capture_id = c.id AND outcome = 'worked'
      ORDER BY attempt DESC NULLS LAST, created_at DESC LIMIT 1) r ON true
    WHERE c.id = ${captureId}`;
  const recipe = c ? learned(c.recipe) : null;
  if (!c || !recipe) return false;
  const note = `Kept from a retake of ${c.url as string} that worked${c.attempt ? ` (try ${c.attempt as number})` : ""}: ${recipeLine(recipe)}.`;
  const [made] = await tx`INSERT INTO capture_recipes (host, page_type, recipe, source, note, made_by, from_review)
    VALUES (${c.host as string}, ${(c.page_type as string | null) ?? null}, ${tx.json(recipe as never)}, 'retake', ${note}, ${by.label}, ${c.review as string})
    ON CONFLICT (host, (coalesce(page_type, ''))) DO NOTHING RETURNING id`;
  if (made) return true;
  const [had] = await tx`SELECT id, recipe FROM capture_recipes WHERE host = ${c.host as string} AND coalesce(page_type, '') = ${(c.page_type as string | null) ?? ""} FOR UPDATE`;
  const merged = mergeRecipes(had.recipe, recipe);
  if (JSON.stringify(merged) === JSON.stringify(cleanRecipe(had.recipe))) return false;
  await tx`UPDATE capture_recipes SET recipe = ${tx.json(merged as never)}, source = 'retake', note = ${note}, made_by = ${by.label},
      from_review = ${c.review as string}, updated_at = now()
    WHERE id = ${had.id as string}`;
  return true;
}

/**
 * Approve a capture: the one way one goes live. Sets the status through set_capture_status() (which
 * moves the page's live capture and publishes the capture's store and page facts), and when it became
 * the live capture, carries the reviews of the one it replaced. Null when there is no such capture.
 * Approving one already approved changes nothing.
 */
export async function approveCapture(tx: Tx, captureId: string, by: Approver, note?: string | null): Promise<Approved | null> {
  const [first] = await tx`SELECT page_id FROM captures WHERE id = ${captureId}`;
  if (!first) return null;
  // One decision at a time per page: two approvals of the same page must not both carry from the same capture.
  await tx`SELECT pg_advisory_xact_lock(hashtext(${first.page_id as string}::text))`;
  // And one at a time per store: an approval can move other pages of it (the same page under other addresses, migration
  // 0045; older pages of the same type, migration 0046).
  await tx`SELECT pg_advisory_xact_lock(hashtext('store ' || p.site_id::text)) FROM pages p WHERE p.id = ${first.page_id as string}`;
  // What users see of the page now: its live capture, or the live capture of the same page under another address,
  // which an approval of a newer capture replaces as well (refresh_live_capture keeps one live per match_key).
  const [c] = await tx`SELECT c.id, c.page_id, c.captured_at, c.review_status, p.url, p.site_id, p.match_key, s.host, g.live_capture_id, g.url AS live_url
    FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    LEFT JOIN LATERAL (SELECT o.live_capture_id, o.url FROM pages o WHERE o.site_id = p.site_id AND o.match_key = p.match_key AND o.live_capture_id IS NOT NULL
      ORDER BY (o.id = p.id) DESC LIMIT 1) g ON true
    WHERE c.id = ${captureId}`;
  if (!c) return null;
  const before = (c.live_capture_id as string | null) ?? null;
  const out: Approved = { was: c.review_status as string, live: before === c.id, replaced: null, replacedUrl: null, retired: [], boards: 0, carried: { ...NOTHING_CARRIED }, withdrawn: 0, retakes: 0, learned: false, host: c.host as string, url: c.url as string };
  if (c.review_status === "approved") return out;
  // The store's other pages shown now, to tell which this approval retires.
  const shownBefore = await tx`SELECT id, url FROM pages WHERE site_id = ${c.site_id as string} AND match_key <> ${c.match_key as string} AND live_capture_id IS NOT NULL`;
  await tx`SELECT set_capture_status(${captureId}::uuid, 'approved', ${by.label}::text, ${by.id ?? null}::uuid, ${note ?? null}::text)`;
  out.retakes = await settleRetakes(tx, captureId, "approved");
  if (out.retakes) out.learned = await keepRecipe(tx, captureId, by);
  const [{ live }] = await tx`SELECT live_capture_id AS live FROM pages WHERE id = ${c.page_id as string}`;
  out.live = live === c.id;
  if (out.live && before && before !== c.id) {
    const capturedOn = new Date(c.captured_at as string | Date).toISOString().slice(0, 10);
    out.replaced = before;
    out.replacedUrl = c.live_url && c.live_url !== c.url ? (c.live_url as string) : null;
    out.withdrawn = await withdrawRuleFlags(tx, before, capturedOn);
    out.carried = await carryReviews(tx, { from: before, to: captureId, capturedOn });
    await settleRuleFlags(tx, captureId);
  }
  if (shownBefore.length) {
    const still = new Set((await tx`SELECT id FROM pages WHERE id = ANY(${shownBefore.map((r) => r.id as string)}::uuid[]) AND live_capture_id IS NOT NULL`).map((r) => r.id as string));
    out.retired = shownBefore.filter((r) => !still.has(r.id as string)).map((r) => r.url as string);
  }
  // Boards saved on the blocks it replaced now hold the blocks in their place (migration 0045): saved state on the wall
  // and the board agree, and nothing on a board shows a replaced picture.
  if (out.live || out.retired.length) out.boards = Number((await tx`SELECT follow_board_items(${c.page_id as string}::uuid) AS n`)[0].n);
  return out;
}
