// The team's design rating (design quality ranking brief, migration 0028): the rules, with no
// database and no imports, so the server, the pile, the MCP and the tests share one copy.
//
// A tier is how good a store's design is, as captured, in the team's judgement. Four tiers, not a
// score: people agree far more often on a tier than on a number, and a tier takes seconds. It judges
// visual and interaction design from screenshots; it says nothing about speed, accessibility or
// conversion, and nothing outside this file should claim it does.
//
// Praise, never blame. Tiers 1 and 2 change the order and nothing else: anything a customer or a
// non-staff key can read gets a tier only through publicTier (3 or 4) or praiseMark (4).

export type DesignTier = 1 | 2 | 3 | 4;

export const DESIGN_TIERS: readonly {
  tier: DesignTier;
  label: string;
  meaning: string;
  /** Rough share of the library to aim for. */
  share: string;
  /** The short written guide shown in the pile: what to look for. */
  guide: string[];
}[] = [
  {
    tier: 4, label: "Exceptional", meaning: "A reference. You would show it to a client as the standard.", share: "About 1 in 20",
    guide: [
      "Every page holds the same high standard, the cart included.",
      "A clear idea of its own: type, imagery and layout you would remember.",
      "As good on a phone as on a desktop, not just squeezed.",
      "Say in a line why. A second person looks at every 4.",
    ],
  },
  {
    tier: 3, label: "Strong", meaning: "Well made throughout. Clear, consistent, good on a phone.", share: "About 1 in 4",
    guide: [
      "Consistent type, spacing and colour from page to page.",
      "Clear hierarchy: you know where to look and what to press.",
      "Good on a phone. Maybe a stock theme, but shaped with care.",
    ],
  },
  {
    tier: 2, label: "Standard", meaning: "Competent. A stock theme used sensibly.", share: "Most stores",
    guide: [
      "Nothing broken, nothing memorable.",
      "A stock theme with the store's logo and photos dropped in.",
      "When unsure between 2 and 3, it is a 2.",
    ],
  },
  {
    tier: 1, label: "Weak", meaning: "Cluttered, inconsistent or hard to use.", share: "The rest",
    guide: [
      "Clutter, clashing styles, or pages that do not look like one store.",
      "Hard to read or to use on a phone.",
      "A broken capture is not a weak design: send it back from the Sites tab instead.",
      "Say in a line why.",
    ],
  },
];

export const isDesignTier = (value: unknown): value is DesignTier => value === 1 || value === 2 || value === 3 || value === 4;
export const tierLabel = (tier: DesignTier) => DESIGN_TIERS.find((t) => t.tier === tier)!.label;
/** Tier 4 and tier 1 need a line saying why (the database checks it too). */
export const needsWhy = (tier: DesignTier) => tier === 4 || tier === 1;

/** What a store does best. `key` is the letter that ticks it in the pile. */
export const DESIGN_STRENGTHS = [
  { value: "typography", label: "Typography", key: "t" },
  { value: "imagery", label: "Imagery", key: "i" },
  { value: "layout", label: "Layout", key: "l" },
  { value: "colour", label: "Colour", key: "c" },
  { value: "motion", label: "Motion", key: "m" },
  { value: "product-page", label: "Product page", key: "d" },
  { value: "collection-page", label: "Collection page", key: "g" },
  { value: "cart", label: "Cart", key: "k" },
  { value: "navigation", label: "Navigation", key: "n" },
  { value: "mobile", label: "Mobile", key: "h" },
  { value: "copy", label: "Copy", key: "w" },
] as const;
export type DesignStrength = (typeof DESIGN_STRENGTHS)[number]["value"];
export const STRENGTH_VALUES: readonly string[] = DESIGN_STRENGTHS.map((s) => s.value);
export const isStrength = (value: unknown): value is DesignStrength => typeof value === "string" && STRENGTH_VALUES.includes(value);
export const strengthLabel = (value: string) => DESIGN_STRENGTHS.find((s) => s.value === value)?.label ?? value;

/**
 * What a store does badly: the same areas as the strengths (weak on mobile, a weak cart). Shift and an
 * area's letter ticks it in the pile. Staff only, like tiers 1 and 2: never shown publicly, and it
 * changes no order. An area is a strength or a weak point in one rating, never both.
 */
export const weaknessLabel = (value: string) => `Weak ${strengthLabel(value).toLowerCase()}`;

/** How long a rating's note may be. */
export const MAX_NOTE = 500;

/** A rating as sent, checked: the tier, known strengths and weak points only (each once, in list order), and the note. */
export function cleanRating(input: Record<string, unknown>): { tier: DesignTier; strengths: DesignStrength[]; weaknesses: DesignStrength[]; note: string | null } | { error: string } {
  const tier = typeof input.tier === "string" ? Number(input.tier) : input.tier;
  if (!isDesignTier(tier)) return { error: "tier must be 1, 2, 3 or 4." };
  const given = input.strengths ?? [];
  if (!Array.isArray(given) || given.some((s) => !isStrength(s))) return { error: `strengths must come from: ${STRENGTH_VALUES.join(", ")}.` };
  const strengths = DESIGN_STRENGTHS.map((s) => s.value).filter((v) => given.includes(v));
  const weak = input.weaknesses ?? [];
  if (!Array.isArray(weak) || weak.some((s) => !isStrength(s))) return { error: `weaknesses must come from: ${STRENGTH_VALUES.join(", ")}.` };
  const weaknesses = DESIGN_STRENGTHS.map((s) => s.value).filter((v) => weak.includes(v));
  const both = weaknesses.filter((v) => strengths.includes(v));
  if (both.length) return { error: `${strengthLabel(both[0])} cannot be both a strength and a weak point.` };
  const note = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim().slice(0, MAX_NOTE) || null : null;
  if (needsWhy(tier) && !note) return { error: `A ${tierLabel(tier).toLowerCase()} rating needs a line saying why.` };
  return { tier, strengths, weaknesses, note };
}

/** One person's rating of a store, as the tier is worked out from it. */
export type CountedRating = { reviewer: string; tier: DesignTier; strengths: readonly string[]; settles: boolean; at: string };

export type StoreTier = {
  tier: DesignTier | null;
  strengths: string[];
  /** How many people's ratings count. */
  raters: number;
  /** Two raters are two tiers or more apart, and nobody has settled it. */
  settle: boolean;
  /** When the latest rating that counts was made. */
  ratedAt: string | null;
};

/**
 * A store's tier from the ratings that stand (none undone): each person's latest counts once. The
 * tier is their middle value, the lower of the two middles for an even count, so two people who
 * say 3 and 4 give a 3: praise is shown, so it is the cautious one. Two people two tiers or more
 * apart send the store to the Settle pile, and a rating made there decides the tier until someone
 * rates it again. A strength counts when at least half the raters ticked it.
 */
export function storeTier(ratings: readonly CountedRating[]): StoreTier {
  const latest = new Map<string, CountedRating>();
  for (const r of ratings) {
    const had = latest.get(r.reviewer);
    if (!had || r.at > had.at) latest.set(r.reviewer, r);
  }
  const counted = [...latest.values()].sort((a, b) => a.at.localeCompare(b.at));
  if (!counted.length) return { tier: null, strengths: [], raters: 0, settle: false, ratedAt: null };
  const newest = counted[counted.length - 1];
  const tiers = counted.map((r) => r.tier).sort((a, b) => a - b);
  const settled = newest.settles;
  const tier = settled ? newest.tier : tiers[Math.floor((tiers.length - 1) / 2)];
  const spread = tiers[tiers.length - 1] - tiers[0];
  const half = Math.ceil(counted.length / 2);
  const strengths = STRENGTH_VALUES.filter((v) => counted.filter((r) => r.strengths.includes(v)).length >= half);
  return { tier, strengths, raters: counted.length, settle: !settled && spread >= 2, ratedAt: newest.at };
}

/** The tier anyone may read: 3 or 4. Tiers 1 and 2, and unrated, are null. */
export const publicTier = (tier: number | null | undefined): 3 | 4 | null => (tier === 3 || tier === 4 ? tier : null);
/**
 * A row's design fields as an agent or customer may read them: the tier only when it is praise, and
 * strengths only beside it (a strength on a tier 2 store would hint at the tier). The MCP's copy.
 */
export function designFields(r: Record<string, unknown>): { design_tier: 3 | 4 | null; design_strengths: string[] } {
  const tier = publicTier(r.design_tier as number | null);
  return { design_tier: tier, design_strengths: tier ? ((r.design_strengths as string[] | null) ?? []).filter((s) => STRENGTH_VALUES.includes(s)) : [] };
}

/** The public mark on a store: only tier 4. */
export const praiseMark = (tier: number | null | undefined) => tier === 4;

/**
 * Where a tier sorts, smallest first: 4, 3, then stores not rated yet (so new stores are not
 * buried), then 2, then 1. The same key as wall_shown's store_order (migration 0028).
 */
export const tierOrder = (tier: number | null | undefined) => (tier === 4 ? 1 : tier === 3 ? 2 : tier === 2 ? 4 : tier === 1 ? 5 : 3);

/**
 * The lift search gives a block for its store's tier and for being a staff pick: a share of its
 * relevance weight, capped. Applied only between blocks that match as many of the query's words, so
 * relevance still leads: a looser match from a top store never beats a closer match from a standard
 * one (server/search.ts).
 */
export const SEARCH_LIFT = { tier4: 0.06, tier3: 0.03, pick: 0.06, cap: 0.1 } as const;
export const searchLift = (tier: number | null | undefined, pick: boolean) =>
  Math.min(SEARCH_LIFT.cap, (tier === 4 ? SEARCH_LIFT.tier4 : tier === 3 ? SEARCH_LIFT.tier3 : 0) + (pick ? SEARCH_LIFT.pick : 0));

/** What the MCP's instructions say about the tiers, so an agent repeats them as a judgement and not as fact. */
export const DESIGN_TIER_NOTE =
  "design_tier is Blimp's team's judgement of a store's visual and interaction design as captured: 4 Exceptional (a reference), 3 Strong (well made throughout). " +
  "Lower tiers and unrated stores are null. It is taste, made from screenshots: it does not measure speed, accessibility or conversion, and no plan or payment changes it. " +
  "Say \"rated exceptional by Blimp's team\", never that a store is the best. staff_pick marks a single block the team picked as a standout, whatever its store's tier.";

/** Agreement between two raters on the same stores, for the calibration report. */
export function agreement(pairs: readonly [DesignTier, DesignTier][]): { stores: number; exact: number; withinOne: number; apart: number } {
  const exact = pairs.filter(([a, b]) => a === b).length;
  const withinOne = pairs.filter(([a, b]) => Math.abs(a - b) <= 1).length;
  return { stores: pairs.length, exact, withinOne, apart: pairs.length - withinOne };
}

/** One person's latest standing rating of one store, for reviewerAgreement. */
export type ReviewerRating = { store: string; reviewer: string; label: string; tier: DesignTier };

export type ReviewerAgreement = {
  reviewer: string;
  label: string;
  /** Stores this person has rated. */
  rated: number;
  /** Comparisons with a colleague's rating of the same store: one per colleague per store. */
  compared: number;
  /** Of those, how many gave the same tier, and how many were within one tier. */
  exact: number;
  withinOne: number;
  /** Their tier minus the colleague's, averaged over the comparisons: above 0 rates higher than the team, below 0 lower. Null with nothing to compare. */
  lean: number | null;
};

/** Below this many comparisons a person's agreement is too thin to read much into. */
export const FEW_COMPARISONS = 10;

/**
 * How each reviewer agrees with the rest of the team, for the calibration report. Takes each person's
 * latest standing rating per store (one row per store and person) and compares every person with every
 * colleague who rated the same store. Busiest reviewers first.
 */
export function reviewerAgreement(ratings: readonly ReviewerRating[]): ReviewerAgreement[] {
  const byStore = new Map<string, ReviewerRating[]>();
  for (const r of ratings) byStore.set(r.store, [...(byStore.get(r.store) ?? []), r]);
  const people = new Map<string, ReviewerAgreement & { diff: number }>();
  const personOf = (r: ReviewerRating) => {
    const had = people.get(r.reviewer);
    if (had) return had;
    const fresh = { reviewer: r.reviewer, label: r.label, rated: 0, compared: 0, exact: 0, withinOne: 0, lean: null, diff: 0 };
    people.set(r.reviewer, fresh);
    return fresh;
  };
  for (const store of byStore.values()) {
    for (const r of store) {
      const me = personOf(r);
      me.rated++;
      for (const other of store) {
        if (other.reviewer === r.reviewer) continue;
        const d = r.tier - other.tier;
        me.compared++;
        if (d === 0) me.exact++;
        if (Math.abs(d) <= 1) me.withinOne++;
        me.diff += d;
      }
    }
  }
  return [...people.values()]
    .map(({ diff, ...p }) => ({ ...p, lean: p.compared ? Math.round((diff / p.compared) * 100) / 100 : null }))
    .sort((a, b) => b.rated - a.rated || a.label.localeCompare(b.label));
}

/** How many anchors each tier shows in the pile ("what a 3 looks like"). */
export const ANCHORS_PER_TIER = 5;
/** How many stores the calibration covers: two people rate the first ones apart, then compare. */
export const CALIBRATION_STORES = 50;

// ---------------------------------------------------------------- shapes the routes answer with
// Here, beside the rules, so the server store (shared with the platform tests) needs no alias.

export type DesignRatingRecord = {
  id: string;
  host: string;
  kind: "rating" | "suggestion" | "pick";
  reviewer: { kind: "person" | "agent"; label: string };
  /** Null for a pick, and for another person's rating while it is kept apart (see DesignQueueItem.othersHidden). */
  tier: DesignTier | null;
  strengths: string[];
  /** What the rater found weak (staff only). */
  weaknesses: string[];
  note: string | null;
  settles: boolean;
  status: "active" | "undone" | "confirmed" | "dismissed";
  blockId: string | null;
  createdAt: string;
};

/** A store's rating as it stands, worked out from the ratings. */
export type DesignState = {
  host: string;
  tier: DesignTier | null;
  strengths: string[];
  raters: number;
  settle: boolean;
  ratedAt: string | null;
  checkAgainAt: string | null;
  anchor: boolean;
};

export type RateOutcome = { rating: DesignRatingRecord; state: DesignState; others: DesignRatingRecord[] };

export type PickOutcome = { blockId: string; pick: boolean; ratingId: string | null };
