// What a design rating writes (design quality ranking brief, migration 0028), on a connection or a
// transaction it is given. Relative imports only, like server/recapture.ts, so the platform's tests
// run it against a real Postgres as the app's role (platform/src/design-ratings.test.ts).
// server/design-ratings.ts opens the transactions, and the routes call that.
//
// A rating is written once and never changed: an undo marks it 'undone'. After every write the
// store's tier, strengths, raters and Settle state are worked out again from what stands
// (storeTier in lib/design-rating.ts) and written on the store (sites.design_*), where the wall,
// Sites, Flows, search and the MCP read them.

import type postgres from "postgres";
import { ANCHORS_PER_TIER, cleanRating, isDesignTier, isStrength, MAX_NOTE, storeTier, tierLabel, type CountedRating, type DesignRatingRecord, type DesignState, type DesignTier, type PickOutcome, type RateOutcome } from "../lib/design-rating.ts";

type Sql = postgres.Sql | postgres.TransactionSql;
type Person = { kind: "person"; id: string; label: string };
type Agent = { kind: "agent"; label: string };

/** A refusal with the HTTP status and code the routes answer with. Fields assigned by hand: tests run this file under type stripping. */
export class DesignError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function designErrorResponse(error: unknown) {
  if (!(error instanceof DesignError)) return null;
  return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: { "cache-control": "no-store" } });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
export const hostOf = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").slice(0, 255) : "");
/** A Postgres array literal (see pgArray in server/db.ts, which this file cannot import). */
const arrayOf = (values: readonly string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;

export function toDesignRating(r: Record<string, unknown>, hideTier = false): DesignRatingRecord {
  return {
    id: r.id as string, host: r.host as string, kind: r.kind as DesignRatingRecord["kind"],
    reviewer: { kind: r.reviewer_kind as "person" | "agent", label: r.reviewer_label as string },
    tier: !hideTier && isDesignTier(r.tier) ? r.tier : null, strengths: hideTier ? [] : ((r.strengths as string[] | null) ?? []),
    weaknesses: hideTier ? [] : ((r.weaknesses as string[] | null) ?? []),
    note: hideTier ? null : ((r.note as string | null) ?? null), settles: Boolean(r.settles), status: r.status as DesignRatingRecord["status"],
    blockId: (r.block_id as string | null) ?? null, createdAt: iso(r.created_at)!,
  };
}

export function toDesignState(s: Record<string, unknown>): DesignState {
  return {
    host: s.host as string, tier: isDesignTier(s.design_tier) ? s.design_tier : null, strengths: (s.design_strengths as string[] | null) ?? [],
    raters: Number(s.design_raters ?? 0), settle: Boolean(s.design_settle), ratedAt: iso(s.design_rated_at),
    checkAgainAt: iso(s.design_check_again_at), anchor: Boolean(s.design_anchor),
  };
}

/** The verdict from the Sites tab in force for a site (`alias`.id): its latest review that gave one. */
export const VERDICT = (sql: Sql, alias = "s") => sql`(SELECT r.verdict FROM site_reviews r WHERE r.site_id=${sql(alias)}.id AND r.status='applied' AND r.verdict IS NOT NULL AND r.page_url IS NULL
  ORDER BY r.resolved_at DESC NULLS LAST, r.created_at DESC LIMIT 1)`;
/** A store that may be rated: judged of value or not judged yet, with a page users see. A store with capture problems is fixed first. */
export const RATEABLE = (sql: Sql, alias = "s") => sql`coalesce(${VERDICT(sql, alias)}, 'valuable')='valuable'
  AND EXISTS (SELECT 1 FROM pages lp WHERE lp.site_id=${sql(alias)}.id AND lp.live_capture_id IS NOT NULL)`;

/** Whether this person is one of those who disagree on store `s`: their latest rating is an opinion, not a settlement. Someone who settled it once may settle it again. */
export const DISAGREES = (sql: Sql, userId: string) => sql`coalesce((SELECT NOT r.settles FROM design_ratings r WHERE r.site_id=s.id AND r.kind='rating' AND r.status='active' AND r.reviewer_id=${userId}
  ORDER BY r.created_at DESC LIMIT 1), false)`;

/** Work out the store's tier again from the ratings that stand, and write it on the store. `clearCheck`: a new rating answers "check again". */
async function settleStore(tx: Sql, siteId: string, clearCheck: boolean): Promise<Record<string, unknown>> {
  const rows = await tx`SELECT coalesce(reviewer_id::text, reviewer_label) AS reviewer, tier, strengths, settles, created_at
    FROM design_ratings WHERE site_id=${siteId} AND kind='rating' AND status='active'`;
  const counted: CountedRating[] = rows.map((r) => ({ reviewer: r.reviewer as string, tier: r.tier as DesignTier, strengths: (r.strengths as string[]) ?? [], settles: Boolean(r.settles), at: iso(r.created_at)! }));
  const t = storeTier(counted);
  const [site] = await tx`UPDATE sites SET design_tier=${t.tier}, design_strengths=${arrayOf(t.strengths)}::text[], design_raters=${t.raters}, design_settle=${t.settle},
      design_rated_at=${t.ratedAt}, ${clearCheck ? tx`design_check_again_at=NULL,` : tx``}
      design_anchor=(design_anchor AND ${t.tier}::smallint IS NOT NULL), updated_at=now()
    WHERE id=${siteId} RETURNING *`;
  return site;
}

/** Other people's latest active ratings of a store, oldest first. */
async function othersOf(sql: Sql, siteId: string, me: string): Promise<DesignRatingRecord[]> {
  const rows = await sql`SELECT DISTINCT ON (coalesce(reviewer_id::text, reviewer_label)) * FROM design_ratings
    WHERE site_id=${siteId} AND kind='rating' AND status='active' AND reviewer_id IS DISTINCT FROM ${me}::uuid
    ORDER BY coalesce(reviewer_id::text, reviewer_label), created_at DESC`;
  return rows.map((r) => toDesignRating(r)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * A person rates a store's design, in a transaction. While two raters are two tiers or more apart, the rating of
 * anyone who is not one of them decides it, from whichever pile it is made: otherwise a third person could join the
 * disagreement and leave nobody to settle it. `chosen`: they were chosen to settle, and may even if they rated it. The captures it was made from are the
 * store's live ones now. A suggestion an agent made for the store is confirmed when the tier is the
 * same, and dismissed when it is not.
 */
export async function rateIn(tx: Sql, by: Person, input: Record<string, unknown>, chosen = false): Promise<RateOutcome> {
  const host = hostOf(input.host);
  const clean = cleanRating(input);
  if ("error" in clean) throw new DesignError(clean.error, 400, "BAD_REQUEST");
  const [site] = host ? await tx`SELECT s.*, ${VERDICT(tx)} AS verdict FROM sites s WHERE s.host=${host} LIMIT 1 FOR UPDATE OF s` : [];
  if (!site) throw new DesignError("Site not found", 404, "NOT_FOUND");
  if (site.verdict && site.verdict !== "valuable") {
    throw new DesignError("Only stores judged of value, or not judged yet, are rated. A store with capture problems is fixed first (Sites tab).", 409, "NOT_RATEABLE");
  }
  const captures = await tx`SELECT live_capture_id AS id FROM pages WHERE site_id=${site.id} AND live_capture_id IS NOT NULL ORDER BY type, url`;
  if (!captures.length) throw new DesignError("No page of this store is live yet: there is nothing to rate.", 409, "NOT_RATEABLE");
  // Two people are two tiers apart: a third one decides. Neither of them may, by settling it or by rating again to agree.
  if (site.design_settle && !chosen && (await tx`SELECT ${DISAGREES(tx, by.id)} AS side FROM sites s WHERE s.id=${site.id}`)[0].side) {
    throw new DesignError("You are one of the people who disagree on this store: someone else settles it.", 403, "OWN_DISAGREEMENT");
  }
  const settles = Boolean(site.design_settle);
  const [row] = await tx`INSERT INTO design_ratings (subject, site_id, host, kind, reviewer_kind, reviewer_id, reviewer_label, tier, strengths, weaknesses, note, capture_ids, settles)
    VALUES ('site', ${site.id}, ${site.host}, 'rating', 'person', ${by.id}, ${by.label}, ${clean.tier}, ${arrayOf(clean.strengths)}::text[], ${arrayOf(clean.weaknesses)}::text[], ${clean.note},
      ${arrayOf(captures.map((c) => c.id as string))}::uuid[], ${settles}) RETURNING *`;
  await tx`UPDATE design_ratings SET status=CASE WHEN tier=${clean.tier} THEN 'confirmed' ELSE 'dismissed' END, updated_at=now()
    WHERE site_id=${site.id} AND kind='suggestion' AND status='active'`;
  const after = await settleStore(tx, site.id as string, true);
  return { rating: toDesignRating(row), state: toDesignState(after), others: await othersOf(tx, site.id as string, by.id) };
}

/** Mark a block a staff pick or take the mark off. `record`: write (or close) the pick's own row, attributed. */
async function setPick(tx: Sql, blockId: string, pick: boolean, by: Person, record: boolean): Promise<PickOutcome> {
  const [block] = await tx`SELECT b.id, b.staff_pick, s.id AS site_id, s.host FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
    WHERE b.id=${blockId} FOR UPDATE OF b`;
  if (!block) throw new DesignError("Block not found", 404, "NOT_FOUND");
  if (pick) {
    if (block.staff_pick) {
      const [had] = await tx`SELECT id FROM design_ratings WHERE block_id=${blockId} AND kind='pick' AND status='active' ORDER BY created_at DESC LIMIT 1`;
      return { blockId, pick: true, ratingId: (had?.id as string | undefined) ?? null };
    }
    const [row] = await tx`INSERT INTO design_ratings (subject, site_id, block_id, host, kind, reviewer_kind, reviewer_id, reviewer_label)
      VALUES ('block', ${block.site_id}, ${blockId}, ${block.host}, 'pick', 'person', ${by.id}, ${by.label}) RETURNING id`;
    await tx`UPDATE blocks SET staff_pick=true, staff_pick_at=now(), updated_at=now() WHERE id=${blockId}`;
    return { blockId, pick: true, ratingId: row.id as string };
  }
  if (record) await tx`UPDATE design_ratings SET status='undone', updated_at=now() WHERE block_id=${blockId} AND kind='pick' AND status='active'`;
  const [still] = await tx`SELECT 1 FROM design_ratings WHERE block_id=${blockId} AND kind='pick' AND status='active' LIMIT 1`;
  if (!still) await tx`UPDATE blocks SET staff_pick=false, staff_pick_at=NULL, updated_at=now() WHERE id=${blockId} AND staff_pick`;
  return { blockId, pick: Boolean(still), ratingId: null };
}

/** Mark one block a staff pick, whatever its store's tier, or take the mark off. */
export async function pickIn(tx: Sql, by: Person, blockId: unknown, pick: unknown): Promise<PickOutcome> {
  if (typeof blockId !== "string" || !UUID.test(blockId)) throw new DesignError("blockId must be a block id.", 400, "BAD_REQUEST");
  return setPick(tx, blockId, pick !== false, by, true);
}

/** Take back one of your own ratings or picks. The store's tier is worked out again from what stands. */
export async function undoIn(tx: Sql, by: Person, id: string): Promise<{ state: DesignState | null; pick?: PickOutcome }> {
  if (!UUID.test(id)) throw new DesignError("Rating not found", 404, "NOT_FOUND");
  const [row] = await tx`SELECT * FROM design_ratings WHERE id=${id} FOR UPDATE`;
  if (!row || row.kind === "suggestion") throw new DesignError("Rating not found", 404, "NOT_FOUND");
  if (row.reviewer_id !== by.id) throw new DesignError("Only the person who made a rating takes it back. Rate the store again instead.", 403, "NOT_YOURS");
  if (row.status !== "active") throw new DesignError("This has already been taken back.", 409, "ALREADY_UNDONE");
  await tx`UPDATE design_ratings SET status='undone', updated_at=now() WHERE id=${id}`;
  if (row.kind === "pick") return { state: null, pick: row.block_id ? await setPick(tx, row.block_id as string, false, by, false) : undefined };
  const site = row.site_id ? await settleStore(tx, row.site_id as string, false) : null;
  return { state: site ? toDesignState(site) : null };
}

/** Show a rated store in the pile as one of its tier's anchors ("what a 3 looks like"), or stop. */
export async function anchorIn(tx: Sql, host: unknown, anchor: unknown): Promise<DesignState> {
  const h = hostOf(host);
  const [site] = h ? await tx`SELECT * FROM sites WHERE host=${h} FOR UPDATE` : [];
  if (!site) throw new DesignError("Site not found", 404, "NOT_FOUND");
  if (anchor !== false) {
    if (!isDesignTier(site.design_tier)) throw new DesignError("Rate the store first: an anchor shows what its tier looks like.", 409, "NOT_RATED");
    const [{ n }] = await tx`SELECT count(*)::int AS n FROM sites WHERE design_anchor AND design_tier=${site.design_tier} AND id<>${site.id}`;
    if (n >= ANCHORS_PER_TIER) throw new DesignError(`${tierLabel(site.design_tier)} already has ${ANCHORS_PER_TIER} anchors. Take one off first.`, 409, "TOO_MANY_ANCHORS");
  }
  const [next] = await tx`UPDATE sites SET design_anchor=${anchor !== false}, updated_at=now() WHERE id=${site.id} RETURNING *`;
  return toDesignState(next);
}

/**
 * An agent suggests a tier with its reasons (the MCP's staff tool). A suggestion is never a rating:
 * it waits in the Suggested pile, and a person's rating confirms or dismisses it.
 */
export async function suggestIn(sql: Sql, by: Agent, input: Record<string, unknown>): Promise<DesignRatingRecord> {
  const host = hostOf(input.host);
  const tier = typeof input.tier === "string" ? Number(input.tier) : input.tier;
  if (!isDesignTier(tier)) throw new DesignError("tier must be 1, 2, 3 or 4.", 400, "BAD_REQUEST");
  const reasons = typeof input.reasons === "string" ? input.reasons.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE) : "";
  if (reasons.length < 10) throw new DesignError("Say why, in a sentence or two: a person reads the reasons before deciding.", 400, "BAD_REQUEST");
  const given = Array.isArray(input.strengths) ? input.strengths : [];
  if (given.some((s) => !isStrength(s))) throw new DesignError("Unknown strength.", 400, "BAD_REQUEST");
  const weak = Array.isArray(input.weaknesses) ? input.weaknesses : [];
  if (weak.some((s) => !isStrength(s))) throw new DesignError("Unknown weak point.", 400, "BAD_REQUEST");
  if (weak.some((s) => given.includes(s))) throw new DesignError("An area cannot be both a strength and a weak point.", 400, "BAD_REQUEST");
  const [site] = host ? await sql`SELECT s.id, s.host FROM sites s WHERE s.host=${host} AND ${RATEABLE(sql)} LIMIT 1` : [];
  if (!site) throw new DesignError("No store by that host that can be rated (it must be live, and judged of value or not judged yet).", 404, "NOT_FOUND");
  const [row] = await sql`INSERT INTO design_ratings (subject, site_id, host, kind, reviewer_kind, reviewer_label, tier, strengths, weaknesses, note)
    VALUES ('site', ${site.id}, ${site.host}, 'suggestion', 'agent', ${by.label}, ${tier}, ${arrayOf(given as string[])}::text[], ${arrayOf(weak as string[])}::text[], ${reasons}) RETURNING *`;
  return toDesignRating(row);
}

/** Dismiss an agent's suggestion without rating the store. */
export async function dismissIn(sql: Sql, id: string): Promise<void> {
  if (!UUID.test(id)) throw new DesignError("Suggestion not found", 404, "NOT_FOUND");
  const rows = await sql`UPDATE design_ratings SET status='dismissed', updated_at=now() WHERE id=${id} AND kind='suggestion' AND status='active' RETURNING id`;
  if (!rows.length) throw new DesignError("Suggestion not found, or already decided.", 404, "NOT_FOUND");
}
