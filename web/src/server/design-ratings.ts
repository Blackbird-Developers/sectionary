import type { StoreDesignProfile } from "@/contracts/design";
import { database, pgArray } from "@/server/db";
import { latestPages, shotOf, toStore } from "@/server/sites";
import { refreshWallSoon } from "@/server/wall";
import { anchorIn, DesignError, DISAGREES, dismissIn, hostOf, pickIn, RATEABLE, rateIn, suggestIn, toDesignRating, toDesignState, undoIn, VERDICT } from "@/server/design-store";
import { tellSettlers } from "@/server/review-day-notice";
import { afterRating, afterUndo, dayOn, MAY_SETTLE } from "@/server/review-day-store";
import { agreement, ANCHORS_PER_TIER, CALIBRATION_STORES, DESIGN_TIERS, reviewerAgreement, type DesignTier } from "@/lib/design-rating";
import { isSiteVerdict } from "@/lib/review-rules";
import type {
  AnchorStore, DesignProfileBrief, DesignQueueCounts, DesignQueueItem, DesignQueueSource, DesignReport, DesignState, PickOutcome, RateOutcome,
} from "@/lib/design-review";

// The team's design rating (design quality ranking brief, migration 0028): the piles, the anchors and
// the calibration report, and the transactions around the writes in server/design-store.ts. The
// routes under /api/reviews/design call these after the staff check (server/staff.ts); the MCP's
// staff tool calls suggestDesignTier. The rules are in lib/design-rating.ts.

type Sql = ReturnType<typeof database>;
type Person = { kind: "person"; id: string; label: string };

/** The stores of the calibration: the first CALIBRATION_STORES ever rated, which two people rate apart. */
const CALIBRATION = (sql: Parameters<typeof MAY_SETTLE>[0]) => sql`(SELECT site_id FROM (SELECT site_id, min(created_at) AS first FROM design_ratings
  WHERE kind='rating' AND status='active' AND site_id IS NOT NULL GROUP BY site_id ORDER BY first, site_id LIMIT ${CALIBRATION_STORES}) c)`;
const RATED_BY = (sql: Parameters<typeof MAY_SETTLE>[0], reviewerId: string) => sql`EXISTS (SELECT 1 FROM design_ratings mr WHERE mr.site_id=s.id AND mr.kind='rating' AND mr.status='active' AND mr.reviewer_id=${reviewerId})`;
/**
 * A store with one rating so far, which this person is to rate without knowing it: a store of the calibration, or a 4
 * (every 4 gets a second opinion). Whatever pile or address it is asked for by, its tier is kept from them until they have.
 */
const KEPT_APART = (sql: Parameters<typeof MAY_SETTLE>[0], me: string) => sql`(s.design_raters=1 AND NOT s.design_settle AND NOT ${RATED_BY(sql, me)} AND (s.design_tier=4 OR s.id IN ${CALIBRATION(sql)}))`;

/** Whether this person may settle store `s`, if it needs settling: with My day on whoever was chosen for it, otherwise anyone but the people who disagree. */
const CAN_SETTLE = (sql: Sql, me: string) => (dayOn() ? MAY_SETTLE(sql, me) : sql`NOT ${DISAGREES(sql, me)}`);

/** How a store stands with everything that says what it was rated left out. */
const withoutTier = (state: DesignState): DesignState => ({ ...state, tier: null, strengths: [], settle: false, ratedAt: null, anchor: false });

/** A person rates a store (server/design-store.ts rateIn), and the wall is asked to pick up the new order. */
export async function rateSite(by: Person, input: Record<string, unknown>): Promise<RateOutcome> {
  const sql = database();
  let gave: string | null = null;
  const out = await sql.begin(async (tx) => {
    let settler = false;
    // With My day on, a disagreement is settled only by someone chosen for it, from whichever pile they come.
    // That person gives no ratings of their own, or a store they rated would have nobody left to settle it.
    if (dayOn()) {
      settler = (await tx`SELECT ${MAY_SETTLE(tx, by.id)} AS settler`)[0].settler as boolean;
      const [store] = await tx`SELECT s.design_settle, ${RATED_BY(tx, by.id)} AS mine FROM sites s WHERE s.host=${hostOf(String(input.host ?? ""))} FOR UPDATE`;
      if (!settler && (input.settle === true || store?.design_settle)) throw new DesignError("Only the person chosen to settle disagreements can settle this store.", 403, "NOT_SETTLER");
      if (settler && store && !store.mine && !store.design_settle) {
        throw new DesignError("You settle disagreements, so you do not rate stores yourself.", 403, "SETTLER_ONLY");
      }
    }
    const rated = await rateIn(tx, by, input, settler);
    if (dayOn()) {
      const [row] = await tx`SELECT site_id FROM design_ratings WHERE id=${rated.rating.id}`;
      gave = await afterRating(tx, by.id, row.site_id as string, rated.rating);
    }
    return rated;
  });
  refreshWallSoon(sql);
  // Two people now disagree: whoever settles it is told, without keeping this reviewer waiting.
  if (gave) void tellSettlers([gave], by.id);
  return out;
}

/** Take back one of your own ratings or picks. */
export async function undoDesign(by: Person, id: string): Promise<{ state: DesignState | null; pick?: PickOutcome }> {
  const sql = database();
  const out = await sql.begin(async (tx) => {
    const undone = await undoIn(tx, by, id);
    const [row] = dayOn() && !undone.pick ? await tx`SELECT site_id FROM design_ratings WHERE id=${id} AND kind='rating'` : [];
    if (row?.site_id) await afterUndo(tx, by.id, row.site_id as string, id);
    return undone;
  });
  refreshWallSoon(sql);
  return out;
}

/** Mark one block a staff pick, or take the mark off. */
export async function pickBlock(by: Person, blockId: unknown, pick: unknown): Promise<PickOutcome> {
  const sql = database();
  const out = await sql.begin((tx) => pickIn(tx, by, blockId, pick));
  refreshWallSoon(sql);
  return out;
}

/** An anchor says its tier, so a store this person is still to rate apart answers as one nobody has rated. */
export const setAnchor = (me: string, host: unknown, anchor: unknown) => database().begin(async (tx) => {
  const [apart] = await tx`SELECT 1 FROM sites s WHERE s.host=${hostOf(String(host ?? ""))} AND ${KEPT_APART(tx, me)}`;
  if (apart) throw new DesignError("Rate the store first: an anchor shows what its tier looks like.", 409, "NOT_RATED");
  return anchorIn(tx, host, anchor);
});
export const suggestDesignTier = (by: { kind: "agent"; label: string }, input: Record<string, unknown>) => suggestIn(database(), by, input);
export const dismissSuggestion = (id: string) => dismissIn(database(), id);

/** The anchors of every tier, with the top of each one's home page: without a store this person is still to rate apart. */
export async function designAnchors(me: string): Promise<AnchorStore[]> {
  const sql = database();
  const rows = await sql`SELECT s.host, s.brand, s.design_tier, c.desktop, c.mobile FROM sites s
    LEFT JOIN LATERAL (SELECT c.desktop, c.mobile FROM pages p JOIN captures c ON c.id=p.live_capture_id WHERE p.site_id=s.id
      ORDER BY array_position(ARRAY['home','collection','product','cart']::text[], p.type) NULLS LAST, p.url LIMIT 1) c ON true
    WHERE s.design_anchor AND s.design_tier IS NOT NULL AND NOT ${KEPT_APART(sql, me)} ORDER BY s.design_tier DESC, s.host LIMIT ${ANCHORS_PER_TIER * 4 * 2}`;
  return rows.map((r) => {
    const desktop = shotOf(r.desktop), mobile = shotOf(r.mobile);
    return { host: r.host as string, brand: (r.brand as string | null) ?? (r.host as string), tier: r.design_tier as DesignTier, cover: desktop ?? mobile, mobile: !desktop && Boolean(mobile) };
  });
}

export const DESIGN_QUEUE_SOURCES: readonly DesignQueueSource[] = ["rate", "second", "settle", "check", "suggested", "rated"];

/** The stores in each pile, for one reviewer, with the order the pile is worked in. */
function pileOf(sql: Sql, source: DesignQueueSource, me: string) {
  // Whoever settles disagreements is given nothing to rate (rateSite).
  const rates = dayOn() ? sql`NOT ${MAY_SETTLE(sql, me)}` : sql`true`;
  switch (source) {
    // Unrated stores with the most traffic first, so the stores users see most are rated first.
    case "rate": return { where: sql`s.design_tier IS NULL AND ${RATEABLE(sql)} AND NOT ${RATED_BY(sql, me)} AND ${rates}`, order: sql`s.rank ASC NULLS LAST, s.host` };
    // One rating so far, not yours: a store of the calibration, or a 4 (every 4 gets a second opinion).
    case "second": return {
      where: sql`${KEPT_APART(sql, me)} AND ${RATEABLE(sql)} AND ${rates}`,
      order: sql`s.design_rated_at ASC, s.host`,
    };
    // Two people disagreed: someone else settles it (rateSite and rateIn refuse the rest).
    case "settle": return { where: sql`s.design_settle AND ${CAN_SETTLE(sql, me)}`, order: sql`s.design_rated_at ASC, s.host` };
    case "check": return { where: sql`s.design_check_again_at IS NOT NULL AND ${RATEABLE(sql)}`, order: sql`s.design_check_again_at ASC, s.host` };
    case "suggested": return {
      where: sql`EXISTS (SELECT 1 FROM design_ratings g WHERE g.site_id=s.id AND g.kind='suggestion' AND g.status='active') AND ${RATEABLE(sql)}`,
      order: sql`(SELECT min(g.created_at) FROM design_ratings g WHERE g.site_id=s.id AND g.kind='suggestion' AND g.status='active'), s.host`,
    };
    case "rated": return { where: sql`s.design_tier IS NOT NULL`, order: sql`s.design_rated_at DESC NULLS LAST, s.host` };
  }
}

export async function designQueueCounts(me: string): Promise<DesignQueueCounts> {
  const sql = database();
  const out = await Promise.all(DESIGN_QUEUE_SOURCES.map(async (source) => {
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM sites s WHERE ${pileOf(sql, source, me).where}`;
    return [source, n as number] as const;
  }));
  return Object.fromEntries(out) as DesignQueueCounts;
}

function profileBrief(value: unknown): DesignProfileBrief | null {
  const p = value as StoreDesignProfile | null;
  if (!p || typeof p !== "object" || !p.typography) return null;
  return {
    summary: p.summary ?? "",
    fonts: { heading: p.typography.heading ?? null, body: p.typography.body ?? null, ui: p.typography.ui ?? null },
    palette: (p.palette ?? []).slice(0, 8).map((c) => ({ role: String(c.role), colour: String(c.colour) })),
    shape: p.shape?.label ?? null,
    consistency: p.consistency ?? null,
  };
}

/**
 * A pile of stores to rate, one at a time, each with its pages, its design profile, how it stands and
 * its ratings. Where two people rate apart (to rate, second opinion, and a store of those found in any
 * other pile), nothing sent says another person's tier until the reviewer has rated the store themselves.
 */
export async function designQueue(q: { source: DesignQueueSource; me: string; host?: string; limit?: number; offset?: number }): Promise<{ items: DesignQueueItem[]; total: number }> {
  const sql = database();
  const host = hostOf(q.host ?? "") || null;
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 10), 1), 30), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const pile = pileOf(sql, q.source, q.me);
  const where = sql`${pile.where} AND ${host ? sql`s.host=${host}` : sql`true`}`;
  const [sites, [{ total }]] = await Promise.all([
    sql`SELECT s.*, ${VERDICT(sql)} AS verdict, ${KEPT_APART(sql, q.me)} AS kept_apart, (s.design_settle AND ${CAN_SETTLE(sql, q.me)}) AS can_settle FROM sites s WHERE ${where} ORDER BY ${pile.order} LIMIT ${limit} OFFSET ${offset}`,
    sql`SELECT count(*)::int AS total FROM sites s WHERE ${where}`,
  ]);
  if (!sites.length) return { items: [], total: total as number };
  const ids = sites.map((s) => s.id as string);
  const [pages, ratings, picks] = await Promise.all([
    latestPages(sql, ids),
    sql`SELECT * FROM design_ratings WHERE site_id=ANY(${pgArray(ids)}::uuid[]) AND subject='site' AND status IN ('active') ORDER BY created_at DESC LIMIT 2000`,
    sql`SELECT b.id, p.site_id FROM pages p JOIN blocks b ON b.capture_id=p.live_capture_id WHERE p.site_id=ANY(${pgArray(ids)}::uuid[]) AND b.staff_pick`,
  ]);
  const apart = q.source === "rate" || q.source === "second";
  return {
    total: total as number,
    items: sites.map((s): DesignQueueItem => {
      const mineRows = ratings.filter((r) => r.site_id === s.id && r.kind === "rating" && r.reviewer_id === q.me);
      const mine = mineRows[0] ? toDesignRating(mineRows[0]) : null;
      const seen = new Set<string>();
      const otherRows = ratings.filter((r) => {
        if (r.site_id !== s.id || r.kind !== "rating" || r.reviewer_id === q.me) return false;
        const who = (r.reviewer_id as string | null) ?? (r.reviewer_label as string);
        if (seen.has(who)) return false;
        seen.add(who);
        return true;
      });
      const hide = (apart || Boolean(s.kept_apart)) && !mine;
      const store = toStore(s), state = toDesignState(s);
      if (hide) delete store.designTier;
      return {
        store, pages: pages.get(s.id as string) ?? [], profile: profileBrief(s.design_profile), state: hide ? withoutTier(state) : state, canSettle: !hide && Boolean(s.can_settle),
        verdict: isSiteVerdict(s.verdict) ? s.verdict : null, mine,
        others: hide ? [] : otherRows.map((r) => toDesignRating(r)).reverse(), othersHidden: hide ? otherRows.length : 0,
        suggestions: ratings.filter((r) => r.site_id === s.id && r.kind === "suggestion").map((r) => toDesignRating(r, hide)),
        picks: picks.filter((p) => p.site_id === s.id).map((p) => p.id as string),
      };
    }),
  };
}

/** The tier a store stands at, for one host (null when there is no such store), left out while this person is to rate it apart. */
export async function designStateOf(value: string, me: string): Promise<DesignState | null> {
  const host = hostOf(value);
  if (!host) return null;
  const sql = database();
  const [site] = await sql`SELECT s.*, ${KEPT_APART(sql, me)} AS kept_apart FROM sites s WHERE s.host=${host} LIMIT 1`;
  return site ? (site.kept_apart ? withoutTier(toDesignState(site)) : toDesignState(site)) : null;
}

const USAGE_DAYS = 30;

/**
 * The calibration report (and DQ-14): how often the first two raters of a store agree, how the tiers
 * spread against the shares the brief aims for, the tiers by industry, and saves and opens per block
 * shown by tier, before the first rating and now. Opens are what block_views records: the Free plan's
 * daily count, so a sample, not every open.
 */
export async function designReport(): Promise<DesignReport> {
  const sql = database();
  const [firstTwo, [{ rated, raters }], tiers, industries, [{ first }], latest] = await Promise.all([
    sql`SELECT site_id, array_agg(tier ORDER BY at) AS tiers, bool_or(site_id IN ${CALIBRATION(sql)}) AS calibration FROM (
        SELECT site_id, tier, created_at AS at, row_number() OVER (PARTITION BY site_id ORDER BY created_at) AS n FROM (
          SELECT DISTINCT ON (site_id, coalesce(reviewer_id::text, reviewer_label)) site_id, tier, created_at FROM design_ratings
          WHERE kind='rating' AND status='active' AND site_id IS NOT NULL ORDER BY site_id, coalesce(reviewer_id::text, reviewer_label), created_at DESC) latest) ranked
      WHERE n <= 2 GROUP BY site_id HAVING count(*) = 2`,
    sql`SELECT (SELECT count(*)::int FROM sites WHERE design_tier IS NOT NULL) AS rated,
      (SELECT count(DISTINCT reviewer_id)::int FROM design_ratings WHERE kind='rating' AND status='active') AS raters`,
    sql`SELECT design_tier AS tier, count(*)::int AS n FROM sites WHERE design_tier IS NOT NULL GROUP BY design_tier`,
    sql`SELECT industry, count(*)::int AS rated, count(*) FILTER (WHERE design_tier >= 3)::int AS strong FROM sites WHERE design_tier IS NOT NULL GROUP BY industry ORDER BY rated DESC, industry`,
    sql`SELECT min(created_at) AS first FROM design_ratings WHERE kind='rating'`,
    // Each person's latest standing rating per store, for how each reviewer agrees with the rest.
    sql`SELECT DISTINCT ON (site_id, reviewer_id) site_id, reviewer_id, reviewer_label, tier FROM design_ratings
      WHERE kind='rating' AND status='active' AND reviewer_kind='person' AND site_id IS NOT NULL AND reviewer_id IS NOT NULL
      ORDER BY site_id, reviewer_id, created_at DESC`,
  ]);
  const pairs = (rows: readonly Record<string, unknown>[]) => rows.map((r) => r.tiers as [DesignTier, DesignTier]);
  const calibration = agreement(pairs(firstTwo.filter((r) => r.calibration)));
  const total = tiers.reduce((n, r) => n + (r.n as number), 0);

  // Saves and opens per block shown, by the store's tier now. Before: the USAGE_DAYS before the first rating. After: the last USAGE_DAYS.
  const since = first ? new Date(first as Date) : null;
  const usageRows = since
    ? await sql`WITH shown AS (SELECT w.design_tier AS tier, count(*)::int AS shown FROM wall_shown w GROUP BY 1),
        saves AS (SELECT s.design_tier AS tier,
            count(*) FILTER (WHERE i.created_at >= ${since}::timestamptz - ${`${USAGE_DAYS} days`}::interval AND i.created_at < ${since}::timestamptz)::int AS before,
            count(*) FILTER (WHERE i.created_at >= now() - ${`${USAGE_DAYS} days`}::interval)::int AS after
          FROM board_items i JOIN blocks b ON b.id=i.block_id JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
          WHERE i.created_at >= ${since}::timestamptz - ${`${USAGE_DAYS} days`}::interval GROUP BY 1),
        opens AS (SELECT s.design_tier AS tier,
            count(*) FILTER (WHERE v.day >= (${since}::timestamptz - ${`${USAGE_DAYS} days`}::interval)::date AND v.day < ${since}::date)::int AS before,
            count(*) FILTER (WHERE v.day >= current_date - ${USAGE_DAYS}::int)::int AS after
          FROM block_views v JOIN blocks b ON b.id=v.block_id JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
          WHERE v.day >= (${since}::timestamptz - ${`${USAGE_DAYS} days`}::interval)::date GROUP BY 1)
      SELECT shown.tier, shown.shown, coalesce(saves.before, 0) AS saves_before, coalesce(saves.after, 0) AS saves_after,
        coalesce(opens.before, 0) AS opens_before, coalesce(opens.after, 0) AS opens_after
      FROM shown LEFT JOIN saves ON saves.tier IS NOT DISTINCT FROM shown.tier LEFT JOIN opens ON opens.tier IS NOT DISTINCT FROM shown.tier`
    : [];
  const per100 = (n: number, shown: number) => (shown > 0 ? Math.round((n / shown) * 10000) / 100 : 0);
  return {
    rated: rated as number, raters: raters as number,
    calibration: { ...calibration, target: CALIBRATION_STORES },
    all: agreement(pairs(firstTwo)),
    reviewers: reviewerAgreement(latest.map((r) => ({
      store: r.site_id as string, reviewer: r.reviewer_id as string, label: r.reviewer_label as string, tier: r.tier as DesignTier,
    }))),
    tiers: DESIGN_TIERS.map((t) => {
      const n = (tiers.find((r) => r.tier === t.tier)?.n as number | undefined) ?? 0;
      return { tier: t.tier, stores: n, share: total ? Math.round((n / total) * 1000) / 10 : 0, aim: t.share };
    }),
    industries: industries.map((r) => ({ industry: r.industry as string, rated: r.rated as number, strong: r.strong as number })),
    usage: [4, 3, null, 2, 1].map((tier) => {
      const r = usageRows.find((u) => (u.tier ?? null) === tier);
      const shown = (r?.shown as number | undefined) ?? 0;
      return {
        tier: tier as DesignTier | null, shown,
        before: { saves: per100((r?.saves_before as number) ?? 0, shown), opens: per100((r?.opens_before as number) ?? 0, shown) },
        after: { saves: per100((r?.saves_after as number) ?? 0, shown), opens: per100((r?.opens_after as number) ?? 0, shown) },
      };
    }),
    usageSince: since ? since.toISOString() : null,
  };
}
