// Reviews that survive a recapture (block-review brief, section 6).
//
// A recapture of a page writes new block rows. What a reviewer decided sits on the old ones: a hide
// (blocks.wall_hidden), a hand-set type (tag_source 'manual', migration 0023), and the reviews
// themselves (block_reviews.block_id). Without this the new capture would put every hidden block
// back on the wall, hand every corrected type back to the tagger, and show every block someone
// already looked at as "not yet reviewed", the moment it is imported.
//
// For each block of the capture before that is hidden, typed by hand or reviewed:
//   - the new capture has the same block (placeAfterRecapture in web/src/lib/review-rules.ts: same
//     viewport and section, about the same size and place, the same content): the hide and the type
//     move to it, and so do its reviews, so "bring back", undo and a waiting flag all act on the
//     block the wall shows now;
//   - it has not: the new block stays as the capture made it (visible, untagged). The hide's review
//     closes saying so, and a review opens on the block now in that place, saying what was decided
//     before; a flag that was waiting moves there with a note: a person decides again. Never applied
//     by guess: a redesigned page must not lose good blocks to an old hide.
//
// The parts of a block a reviewer marked (block_reviews.regions, migration 0025) go with their
// review. On the same block they are as they were: the boxes are fractions of the block. On a block
// that came back different they are kept and marked `earlier`: the person deciding again sees what
// was pointed at, drawn dashed, and knows the box is where the part was, not where it is. The
// review that asks about a hide or a hand-set type that could not follow takes the marked parts of
// the review it comes from, the same way.
//
// The old rows keep what they had (a capture is history; if the new one is ever deleted, the old one
// shows again as it was reviewed).
//
// Called by the importer inside the capture's transaction, once, when the capture is new and the
// newest of its page. Replaying a manifest carries nothing: a block brought back since would be
// hidden again.

import { sql, type SQL } from "drizzle-orm";
import { issueLabel, placeAfterRecapture, type Placed } from "../../web/src/lib/review-rules.js";

type Tx = { execute: (query: SQL) => PromiseLike<unknown> };
const rows = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[] & { count: number };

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
const EARLIER = (regions: SQL) => sql`(SELECT coalesce(jsonb_agg(part || '{"earlier": true}'::jsonb), '[]'::jsonb) FROM jsonb_array_elements(${regions}) part)`;

/** The review in force behind a block's hide or hand-set type: its own first (an index finds it), then one that covers it (a section hide). */
async function madeBy(tx: Tx, action: "hide" | "retag", blockId: string): Promise<Made | undefined> {
  const pick = (where: SQL) => rows<Made>(tx, sql`SELECT id, issue, comment, reviewer_label FROM block_reviews
    WHERE action = ${action} AND status = 'applied' AND ${where} ORDER BY created_at DESC LIMIT 1`);
  return (await pick(sql`block_id = ${blockId}`))[0] ?? (await pick(sql`applied_blocks @> ARRAY[${blockId}::uuid]`))[0];
}

/**
 * A review opened for a person on a block of the new capture, with its capture_key built where the block is. Skipped when one like it already waits.
 * With `regions` (migration 0025 applied) it takes the parts marked on the review it comes from, as parts of an earlier capture.
 */
const ask = (tx: Tx, v: { blockId: string; oldId: string; parent: string | null; action: "hide" | "retag"; issue: string | null; comment: string; regions: boolean }) => rows(tx, sql`
  INSERT INTO block_reviews (block_id, capture_key, scope, parent_id, reviewer_kind, reviewer_label, action, issue, comment, proposed_type, proposed_tags, status${v.regions ? sql`, regions` : sql``})
  SELECT n.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', n.viewport, 'index', n.block_index, 'top', n.top, 'height', n.height,
      'type', coalesce(n.block_type, n.type_hint)),
    'block', ${v.parent}::uuid, 'agent', 'import', ${v.action}, ${v.issue}, ${v.comment},
    ${v.action === "retag" ? sql`o.block_type, o.tags` : sql`NULL::text, NULL::text[]`}, 'open'${v.regions
      ? sql`, coalesce((SELECT ${EARLIER(sql`m.regions`)} FROM block_reviews m WHERE m.id = ${v.parent}::uuid), '[]'::jsonb)` : sql``}
  FROM blocks n JOIN captures c ON c.id = n.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id, blocks o
  WHERE n.id = ${v.blockId} AND o.id = ${v.oldId}
    AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = n.id AND r.action = ${v.action} AND r.status IN ('open', 'needs_person'))`);

/**
 * A hide that could not follow its block no longer hides anything the wall shows: the review lets go
 * of the old block, and closes saying why once it covers none (a section hide may still cover others).
 * Otherwise the queue's Hidden pile would keep listing a block of a capture nobody sees.
 */
const release = (tx: Tx, blockId: string, note: string) => tx.execute(sql`
  UPDATE block_reviews SET applied_blocks = array_remove(applied_blocks, ${blockId}::uuid),
    status = CASE WHEN cardinality(array_remove(applied_blocks, ${blockId}::uuid)) = 0 THEN 'rejected' ELSE status END,
    resolution_note = CASE WHEN cardinality(array_remove(applied_blocks, ${blockId}::uuid)) = 0 THEN concat_ws(' ', resolution_note, ${note}::text) ELSE resolution_note END,
    updated_at = now()
  WHERE action = 'hide' AND status = 'applied' AND applied_blocks @> ARRAY[${blockId}::uuid]`);

/** Where a review's block sits now: its capture_key keeps the store, page and type and takes the new block's place. */
const PLACE = sql`r.capture_key || jsonb_build_object('index', n.block_index, 'top', n.top, 'height', n.height)`;

/**
 * Carry what reviewers decided on capture `from` to capture `to` of the same page. `capturedOn` is
 * the new capture's day, for the note a reviewer reads. `manualTags` is false on a database before
 * migration 0023, where there are no hand-set types to carry; `regions` is false before migration
 * 0025, where there are no marked parts.
 */
export async function carryReviews(tx: Tx, o: { from: string; to: string; capturedOn: string; manualTags: boolean; regions?: boolean }): Promise<Carried> {
  const marked = o.regions === true;
  const manual = o.manualTags ? sql`(b.tag_source = 'manual' AND b.block_type IS NOT NULL)` : sql`false`;
  // A page retake belongs to the page, not to the block that prompted it: the importer answers those itself.
  const reviewed = sql`EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id AND r.action <> 'retake')`;
  const was = (await rows<Record<string, unknown>>(tx, sql`
    SELECT b.id, b.viewport, b.top, b.height, b.type_hint, b.text, b.wall_hidden, b.block_type, ${manual} AS manual, ${reviewed} AS reviewed
    FROM blocks b WHERE b.capture_id = ${o.from} AND (b.wall_hidden OR ${manual} OR ${reviewed})`)).map((r): Old => ({
      id: r.id as string, viewport: r.viewport as string, top: r.top as number, height: r.height as number, typeHint: r.type_hint as string,
      text: (r.text as string | null) ?? "", hidden: r.wall_hidden === true, manual: r.manual === true, reviewed: r.reviewed === true,
      blockType: (r.block_type as string | null) ?? null,
    }));
  if (!was.length) return NOTHING_CARRIED;
  const now = (await rows<Record<string, unknown>>(tx, sql`SELECT id, viewport, top, height, type_hint, text FROM blocks WHERE capture_id = ${o.to}`))
    .map((r): Placed => ({ id: r.id as string, viewport: r.viewport as string, top: r.top as number, height: r.height as number, typeHint: r.type_hint as string, text: (r.text as string | null) ?? "" }));
  const placed = placeAfterRecapture(was, now);
  const again = `this page was captured again on ${o.capturedOn}`;
  const unplaced = "The new capture has no block that is clearly the same one; this is the block now in its place.";
  const done = { ...NOTHING_CARRIED };

  for (const old of was) {
    const { same, near } = placed.get(old.id)!;

    if (same) {
      if (old.hidden || old.manual) {
        await tx.execute(sql`UPDATE blocks n SET
            wall_hidden = o.wall_hidden, wall_hidden_reason = o.wall_hidden_reason, wall_hidden_at = CASE WHEN o.wall_hidden THEN now() END,
            ${old.manual ? sql`block_type = o.block_type, tags = o.tags, tag_source = 'manual', tag_locked_at = coalesce(o.tag_locked_at, now()),` : sql``}
            updated_at = now()
          FROM blocks o WHERE n.id = ${same.id} AND o.id = ${old.id}`);
        // The reviews in force cover the new block in place of the old one: bringing it back or undoing reaches the block on the wall.
        const covering = await rows(tx, sql`UPDATE block_reviews SET applied_blocks = array_replace(applied_blocks, ${old.id}::uuid, ${same.id}::uuid), updated_at = now()
          WHERE applied_blocks @> ARRAY[${old.id}::uuid] RETURNING id, action, status`) as unknown as { action: string; status: string }[];
        // A hide with no review behind it (made by hand in SQL) gets one, so the queue's Hidden pile counts it.
        if (old.hidden && !covering.some((r) => r.action === "hide" && r.status === "applied")) await tx.execute(sql`
          INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, comment, status, resolved_by, resolved_at, resolution_note, applied_blocks)
          SELECT n.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', n.viewport, 'index', n.block_index, 'top', n.top, 'height', n.height,
              'type', coalesce(n.block_type, n.type_hint)),
            'agent', 'import', 'hide', substring(n.wall_hidden_reason FROM '^review: ([a-z-]+)'), n.wall_hidden_reason, 'applied', 'import', now(),
            ${`Hidden before ${again}, and still hidden.`}, ARRAY[n.id]
          FROM blocks n JOIN captures c ON c.id = n.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id WHERE n.id = ${same.id}`);
        if (old.hidden) done.hides++;
        if (old.manual) done.types++;
      }
      // Its reviews follow it: it is not "not yet reviewed" again, and a flag still waiting is decided on this block.
      if (old.reviewed) await tx.execute(sql`UPDATE block_reviews r SET block_id = n.id, capture_key = ${PLACE}, updated_at = now()
        FROM blocks n WHERE r.block_id = ${old.id} AND r.action <> 'retake' AND n.id = ${same.id}`);
      continue;
    }

    if (!near) {
      // Nothing of that viewport was captured this time. A flag still waiting has nothing to be decided on.
      await tx.execute(sql`UPDATE block_reviews SET status = 'rejected', resolved_by = 'import', resolved_at = now(),
          resolution_note = ${`Closed when ${again}: the new capture has no block there.`}, updated_at = now()
        WHERE block_id = ${old.id} AND status IN ('open', 'needs_person') AND action <> 'retake'`);
      if (old.hidden) {
        await release(tx, old.id, `No longer in force: ${again} and the new capture has no block there.`);
        done.gone++;
      }
      if (old.manual) done.gone++;
      continue;
    }

    // The block changed or moved. A flag that was waiting moves to the block now in its place, saying so.
    done.reopened += (await rows(tx, sql`UPDATE block_reviews r SET block_id = n.id, capture_key = ${PLACE},
        comment = concat_ws(' ', r.comment, ${`(Flagged before ${again}. ${unplaced})`}::text),${marked ? sql` regions = ${EARLIER(sql`r.regions`)},` : sql``} updated_at = now()
      FROM blocks n WHERE r.block_id = ${old.id} AND r.status IN ('open', 'needs_person') AND r.action <> 'retake' AND n.id = ${near.id}`)).count;
    if (old.hidden) {
      const made = await madeBy(tx, "hide", old.id);
      await release(tx, old.id, `No longer in force: ${again} and the block came back different, so it is on the wall until someone decides again.`);
      const why = [made?.issue ? issueLabel(made.issue) : null, made?.comment ? `"${made.comment}"` : null].filter(Boolean).join(", ");
      const said = `Hidden from the wall before ${again}${made ? ` (${made.reviewer_label}${why ? `: ${why}` : ""})` : ""}. ${unplaced} Hide it again or keep it.`;
      done.reopened += (await ask(tx, { blockId: near.id, oldId: old.id, parent: made?.id ?? null, action: "hide", issue: made?.issue ?? null, comment: said.slice(0, 2000), regions: marked })).count;
    }
    if (old.manual) {
      const made = await madeBy(tx, "retag", old.id);
      if (made) await tx.execute(sql`UPDATE block_reviews SET resolution_note = concat_ws(' ', resolution_note,
          ${`Not carried: ${again} and the block came back different, so the tagger has it until someone decides again.`}::text), updated_at = now() WHERE id = ${made.id}`);
      const said = `Typed by hand as ${old.blockType}${made ? ` by ${made.reviewer_label}` : ""} before ${again}. ${unplaced} Set the type again or leave it to the tagger.`;
      done.reopened += (await ask(tx, { blockId: near.id, oldId: old.id, parent: made?.id ?? null, action: "retag", issue: "wrong-type", comment: said, regions: marked })).count;
    }
  }
  return done;
}

/** What the importer prints after its run, or nothing when no decision met a recapture. */
export function carriedLine(c: Carried): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    c.hides || c.types ? `${[c.hides ? n(c.hides, "hide", "hides") : "", c.types ? n(c.types, "hand-set type", "hand-set types") : ""].filter(Boolean).join(" and ")} carried to the new captures` : "",
    c.reopened ? `${n(c.reopened, "review", "reviews")} waiting on blocks that changed` : "",
    c.gone ? `${n(c.gone, "decision", "decisions")} with no block left to look at` : "",
  ].filter(Boolean).join(", ");
}
