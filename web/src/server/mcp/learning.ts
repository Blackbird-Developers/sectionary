// What the team's own reviews teach, for agents through the MCP's staff tools (review-tools.ts):
//
//   - the review learner's lessons (lib/learner.ts, learner_runs): the team rules, the causes of bad
//     blocks, the tagger fixes and the notes on single stores that the daily learner wrote from
//     people's decisions (blimp_review_lessons);
//   - the pages people approved or rejected in Incoming and the verdicts they gave stores in the
//     Sites tab, as worked examples (blimp_decision_examples). Block reviews have their own,
//     blimp_review_examples;
//   - people's design ratings: the tier, strengths, weak points and why, store by store, and the
//     anchors of each tier (blimp_design_examples), so an agent's suggested tier follows the team's.
//
// People's decisions only: an agent's own reviews and suggestions are never examples. All of it is
// staff only, tiers 1 and 2 and weak points included: these tools are registered for staff keys alone.
//
// Relative imports with their extension, and the database handed in: the tests load this file
// without the app's aliases.

import type { Sql } from "postgres";
import { assetUrl } from "../../lib/data-source.ts";
import type { Lessons } from "../../lib/learner.ts";
import { isDesignTier, type DesignTier } from "../../lib/design-rating.ts";

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
/** A store's domain as typed: lower case, no scheme, no path, no "www.". */
export const cleanHost = (value: string | undefined) =>
  (value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
const sameStore = (a: string, b: string) => cleanHost(a) === cleanHost(b);

// ---------------------------------------------------------------- the learner's lessons

export const LESSON_PARTS = ["team_rules", "causes", "tagger_fixes", "store_notes", "questions"] as const;
export type LessonPart = (typeof LESSON_PARTS)[number];

/** At most this many causes, store notes and the rest in one answer: the most seen first. */
export const MAX_LESSONS = 40;

export type LessonsView = {
  /** False until the learner has finished a run: everything below is then empty. */
  learned: boolean;
  updated_at: string | null;
  /** The newest decision the learner has read: decisions after it are not in these lessons yet. */
  learned_through: string | null;
  learned_from: number;
  summary: string;
  team_rules: { rule: string; seen: number; last_seen: string; examples: string[] }[];
  causes: {
    title: string; issue: string; what_goes_wrong: string; likely_cause: string; fix_where: string; fix_change: string;
    stores: string[]; seen: number; confidence: string; last_seen: string; examples: string[];
  }[];
  tagger_fixes: { from: string; to: string; suggestion: string; seen: number; examples: string[] }[];
  store_notes: { host: string; note: string; for_retake: string; updated_at: string }[];
  questions: string[];
};

/**
 * The lessons an agent is given: every part, or one; with `host`, only what is about that store (its
 * note, and the causes seen on it) beside the team rules and tagger fixes, which hold everywhere.
 * Examples are decision ids: a block review's id (blimp_get_review), or c:/s: for a page decided in
 * Incoming or a site review (blimp_decision_examples).
 */
export function lessonsView(l: Lessons | null, o: { host?: string; part?: LessonPart } = {}): LessonsView {
  const want = (p: LessonPart) => !o.part || o.part === p;
  const host = o.host ? cleanHost(o.host) : "";
  const bySeen = <T extends { seen: number }>(a: T, b: T) => b.seen - a.seen;
  if (!l) return { learned: false, updated_at: null, learned_through: null, learned_from: 0, summary: "", team_rules: [], causes: [], tagger_fixes: [], store_notes: [], questions: [] };
  return {
    learned: true, updated_at: l.updatedAt, learned_through: l.learnedThrough, learned_from: l.learnedFrom, summary: l.summary,
    team_rules: want("team_rules") ? [...l.teamRules].sort(bySeen).slice(0, MAX_LESSONS).map((r) => ({ rule: r.rule, seen: r.seen, last_seen: r.lastSeen, examples: r.examples.slice(0, 3) })) : [],
    causes: want("causes")
      ? [...l.causes].filter((c) => !host || c.stores.some((s) => sameStore(s, host))).sort(bySeen).slice(0, MAX_LESSONS).map((c) => ({
          title: c.title, issue: c.issue, what_goes_wrong: c.whatGoesWrong, likely_cause: c.likelyCause, fix_where: c.fix.where, fix_change: c.fix.change,
          stores: c.stores.slice(0, 10), seen: c.seen, confidence: c.confidence, last_seen: c.lastSeen, examples: c.examples.slice(0, 3),
        }))
      : [],
    tagger_fixes: want("tagger_fixes") ? [...l.taggerFixes].sort(bySeen).slice(0, MAX_LESSONS).map((t) => ({ from: t.from, to: t.to, suggestion: t.suggestion, seen: t.seen, examples: t.examples.slice(0, 3) })) : [],
    store_notes: want("store_notes")
      ? [...l.storeNotes].filter((n) => !host || sameStore(n.host, host)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, MAX_LESSONS)
          .map((n) => ({ host: n.host, note: n.note, for_retake: n.forRetake, updated_at: n.updatedAt }))
      : [],
    questions: want("questions") ? l.questions.slice(0, MAX_LESSONS) : [],
  };
}

/** The lessons as lines of text, for the answer's text half. */
export function lessonsText(v: LessonsView, origin: string): string {
  if (!v.learned) return `The review learner has not finished a run yet, so there are no lessons. Use blimp_review_examples and blimp_decision_examples for the team's decisions themselves. Lessons appear at ${origin}/review/lessons once it has run.`;
  const out = [`Lessons from ${v.learned_from} decisions people made, read up to ${v.learned_through ?? "–"} (updated ${v.updated_at}).`];
  if (v.summary) out.push(v.summary);
  if (v.team_rules.length) out.push("", "How the team decides:", ...v.team_rules.map((r) => `- ${r.rule} (seen ${r.seen}×)`));
  if (v.causes.length) out.push("", "Why blocks come out bad:", ...v.causes.map((c) => `- ${c.title} [${c.issue}, ${c.confidence}, seen ${c.seen}×]: ${c.what_goes_wrong} Likely: ${c.likely_cause}`));
  if (v.tagger_fixes.length) out.push("", "Types people correct:", ...v.tagger_fixes.map((t) => `- ${t.from} → ${t.to} (seen ${t.seen}×): ${t.suggestion}`));
  if (v.store_notes.length) out.push("", "Store notes:", ...v.store_notes.map((n) => `- ${n.host}: ${n.note}${n.for_retake ? ` Retake: ${n.for_retake}` : ""}`));
  if (v.questions.length) out.push("", "Where the team disagrees (a person settles these, not an agent):", ...v.questions.map((q) => `- ${q}`));
  return out.join("\n");
}

// ---------------------------------------------------------------- pages decided in Incoming, and site verdicts

export const DECISION_SOURCES = ["page", "site"] as const;
export type DecisionSource = (typeof DECISION_SOURCES)[number];

export type PageShot = { thumbnail_url: string; full_url: string | null } | null;
export type DecisionExample = {
  /** 'c:<capture id>' for a page decided in Incoming, 's:<site review id>' for a site verdict: the ids the learner's examples use. */
  id: string;
  source: DecisionSource;
  at: string;
  store: string;
  brand: string;
  /** The page decided, or the page a site verdict is about; null for a verdict on the whole store. */
  page_url: string | null;
  page_type: string | null;
  /** Incoming: approved or rejected. Sites tab: valuable, problem or not-valuable. */
  decision: string;
  /** What it teaches: fine (approved, valuable) or problem (rejected, problem, not valuable). */
  label: "fine" | "problem";
  issue: string | null;
  /** Why, in the person's words. */
  note: string | null;
  by: string;
  /** The page's screenshots as decided (Incoming only): the thumbnail, and the full capture (when that is cut into slices, _s000.webp onward instead). */
  desktop: PageShot;
  mobile: PageShot;
  blimp_url: string;
};

/** The full capture beside a page's thumbnail ("…/desktop_thumb.webp" → "…/desktop.webp"), as captureFiles in lib/blocks.ts, which this file cannot import. */
const fullOf = (thumb: string) => {
  const found = /^(.*)_thumb(\.webp(?:\?.*)?)$/.exec(thumb);
  return found ? `${found[1]}${found[2]}` : null;
};

const shot = (thumb: unknown): PageShot => {
  if (typeof thumb !== "string" || !thumb) return null;
  const full = fullOf(thumb);
  return { thumbnail_url: assetUrl(thumb), full_url: full ? assetUrl(full) : null };
};

export function toDecisionExample(r: Record<string, unknown>, origin: string): DecisionExample {
  const source = r.source as DecisionSource;
  const decision = String(r.decision);
  const host = String(r.host);
  return {
    id: `${source === "page" ? "c" : "s"}:${r.id}`, source, at: iso(r.at)!, store: host, brand: String(r.brand ?? host),
    page_url: (r.page_url as string | null) ?? null, page_type: (r.page_type as string | null) ?? null,
    decision, label: decision === "approved" || decision === "valuable" ? "fine" : "problem",
    issue: (r.issue as string | null) ?? null, note: (r.note as string | null) ?? null, by: String(r.by ?? ""),
    desktop: shot(r.desktop_thumb), mobile: shot(r.mobile_thumb), blimp_url: `${origin}/sites/${encodeURIComponent(host)}`,
  };
}

/**
 * People's decisions on pages and stores, newest first: pages approved or rejected in Incoming (not
 * migration 26's own approval of what was live, nor the importer giving way to a newer capture; a
 * retake there is a block review already), and verdicts given in the Sites tab (a verdict taken back
 * teaches nothing, and a flag still waiting is not a decision).
 */
export async function decisionExamples(
  sql: Sql,
  o: { source?: DecisionSource; label?: "fine" | "problem"; host?: string; limit: number; offset: number; origin: string },
): Promise<{ items: DecisionExample[]; total: number }> {
  const host = o.host ? cleanHost(o.host) : null;
  const pages = sql`SELECT 'page'::text AS source, c.id::text AS id, c.reviewed_at AS at, s.host, s.brand, p.url AS page_url,
      coalesce(c.incoming->'page'->>'type', p.type) AS page_type, c.review_status AS decision, NULL::text AS issue, c.review_note AS note,
      c.reviewed_by AS by, c.desktop->'image'->>'thumbnail' AS desktop_thumb, c.mobile->'image'->>'thumbnail' AS mobile_thumb
    FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    WHERE c.review_status IN ('approved', 'rejected') AND c.reviewed_at IS NOT NULL AND c.reviewed_by IS NOT NULL
      AND c.reviewed_by NOT IN ('migration 26', 'import')`;
  const sites = sql`SELECT 'site'::text AS source, v.id::text AS id, coalesce(v.resolved_at, v.created_at) AS at, v.host, s.brand, v.page_url,
      pp.type AS page_type, v.verdict AS decision, v.issue, concat_ws(' · ', v.comment, v.resolution_note) AS note,
      coalesce(v.resolved_by, v.reviewer_label) AS by, NULL::text AS desktop_thumb, NULL::text AS mobile_thumb
    FROM site_reviews v LEFT JOIN sites s ON s.id = v.site_id LEFT JOIN pages pp ON pp.site_id = v.site_id AND pp.url = v.page_url
    WHERE v.action IS NULL AND v.verdict IS NOT NULL AND v.status <> 'rejected' AND (v.reviewer_kind = 'person' OR v.resolved_by_id IS NOT NULL)`;
  const both = o.source === "page" ? pages : o.source === "site" ? sites : sql`${pages} UNION ALL ${sites}`;
  const fine = sql`d.decision IN ('approved', 'valuable')`;
  const rows = await sql`SELECT d.*, count(*) OVER()::int AS total FROM (${both}) d
    WHERE true ${host ? sql`AND (d.host = ${host} OR d.host = ${`www.${host}`})` : sql``}
      ${o.label === "fine" ? sql`AND ${fine}` : o.label === "problem" ? sql`AND NOT ${fine}` : sql``}
    ORDER BY d.at DESC, d.id LIMIT ${o.limit} OFFSET ${o.offset}`;
  return { items: rows.map((r) => toDecisionExample(r, o.origin)), total: (rows[0]?.total as number | undefined) ?? 0 };
}

export const decisionLine = (d: DecisionExample) =>
  `- ${d.id} · ${d.source === "page" ? "Incoming" : "Sites tab"} · ${d.store}${d.page_url ? ` · ${d.page_type ?? "page"} ${d.page_url}` : " · whole store"} → ${d.decision}` +
  `${d.issue ? ` (${d.issue})` : ""}${d.note ? ` · "${d.note.slice(0, 200)}"` : ""} · by ${d.by}`;

// ---------------------------------------------------------------- people's design ratings

export type DesignExample = {
  id: string;
  store: string;
  brand: string;
  industry: string | null;
  platform: string | null;
  /** This person's tier for the store: 1 Weak, 2 Standard, 3 Strong, 4 Exceptional. */
  tier: DesignTier;
  strengths: string[];
  /** What this person found weak (staff only). */
  weaknesses: string[];
  /** Why, in their words (optional; always there for a 4 or a 1 rated before Dec 2026). */
  note: string | null;
  by: string;
  rated_at: string;
  /** The rating that settled a disagreement between two raters. */
  settles: boolean;
  /** The store's tier now, worked out from every rater; and whether it is shown as what its tier looks like. */
  store_tier: DesignTier | null;
  anchor: boolean;
  /** The top of its home page (or its first page), desktop. */
  cover_url: string | null;
  blimp_url: string;
};

export function toDesignExample(r: Record<string, unknown>, origin: string): DesignExample {
  const host = String(r.host);
  return {
    id: String(r.id), store: host, brand: String(r.brand ?? host), industry: (r.industry as string | null) ?? null, platform: (r.platform as string | null) ?? null,
    tier: r.tier as DesignTier, strengths: (r.strengths as string[] | null) ?? [], weaknesses: (r.weaknesses as string[] | null) ?? [],
    note: (r.note as string | null) ?? null, by: String(r.reviewer_label), rated_at: iso(r.created_at)!, settles: Boolean(r.settles),
    store_tier: isDesignTier(r.design_tier) ? r.design_tier : null, anchor: r.design_anchor === true,
    cover_url: typeof r.cover === "string" && r.cover ? assetUrl(r.cover) : null, blimp_url: `${origin}/sites/${encodeURIComponent(host)}`,
  };
}

/**
 * Each person's latest rating of each store (a person's, never an agent's suggestion), newest first,
 * or the anchors first with `anchors`. Filters: a tier, a strength or a weak point ticked, one store.
 */
export async function designExamples(
  sql: Sql,
  o: { tier?: DesignTier; strength?: string; weakness?: string; anchors?: boolean; host?: string; limit: number; offset: number; origin: string },
): Promise<{ items: DesignExample[]; total: number }> {
  const host = o.host ? cleanHost(o.host) : null;
  const rows = await sql`SELECT d.*, s.brand, s.industry, s.platform, s.design_tier, s.design_anchor,
      (SELECT c.desktop->'image'->>'thumbnail' FROM pages p JOIN captures c ON c.id = p.live_capture_id
        WHERE p.site_id = s.id AND c.desktop->'image'->>'thumbnail' IS NOT NULL ORDER BY (p.type = 'home') DESC, p.url LIMIT 1) AS cover,
      count(*) OVER()::int AS total
    FROM (
      SELECT DISTINCT ON (r.site_id, coalesce(r.reviewer_id::text, r.reviewer_label)) r.*
      FROM design_ratings r
      WHERE r.kind = 'rating' AND r.status = 'active' AND r.reviewer_kind = 'person' AND r.site_id IS NOT NULL
      ORDER BY r.site_id, coalesce(r.reviewer_id::text, r.reviewer_label), r.created_at DESC
    ) d JOIN sites s ON s.id = d.site_id
    WHERE true
      ${o.tier ? sql`AND d.tier = ${o.tier}` : sql``}
      ${o.strength ? sql`AND ${o.strength} = ANY(d.strengths)` : sql``}
      ${o.weakness ? sql`AND ${o.weakness} = ANY(d.weaknesses)` : sql``}
      ${o.anchors ? sql`AND s.design_anchor` : sql``}
      ${host ? sql`AND (d.host = ${host} OR d.host = ${`www.${host}`})` : sql``}
    ORDER BY ${o.anchors ? sql`s.design_tier DESC NULLS LAST,` : sql``} d.created_at DESC, d.id
    LIMIT ${o.limit} OFFSET ${o.offset}`;
  return { items: rows.map((r) => toDesignExample(r, o.origin)), total: (rows[0]?.total as number | undefined) ?? 0 };
}
