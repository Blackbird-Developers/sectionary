// The Rate design pile's shapes and its calls to /api/reviews/design (staff only). Client-safe: no
// server imports. The rules are in lib/design-rating.ts.

import type { Store } from "@/contracts/store";
import type { SiteProfile } from "@/contracts/api";
import type { DesignTier } from "@/lib/design-rating";
export type { DesignRatingRecord, DesignState, PickOutcome, RateOutcome } from "@/lib/design-rating";
import type { DesignRatingRecord, DesignState, PickOutcome, RateOutcome, ReviewerAgreement } from "@/lib/design-rating";
import type { SiteVerdict } from "@/lib/review-rules";



export type DesignQueueSource = "rate" | "second" | "settle" | "check" | "suggested" | "rated";
export type DesignQueueCounts = Record<DesignQueueSource, number>;

/** The store design profile in brief, shown beside the pages while rating. */
export type DesignProfileBrief = {
  summary: string;
  fonts: { heading: string | null; body: string | null; ui: string | null };
  palette: { role: string; colour: string }[];
  shape: string | null;
  consistency: { families: number; sizes: number; textColours: number; buttonVariants: number } | null;
};

export type DesignQueueItem = {
  store: Store;
  pages: SiteProfile["pages"];
  profile: DesignProfileBrief | null;
  state: DesignState;
  /** Raters disagree on it, and this reviewer may settle it: their rating decides, whatever pile it is opened from. */
  canSettle: boolean;
  /** The verdict from the Sites tab in force: only stores judged of value, or not judged yet, are rated. */
  verdict: SiteVerdict | null;
  /** The signed-in reviewer's own latest rating of the store, if any. */
  mine: DesignRatingRecord | null;
  /** Other people's latest ratings. Empty while they are kept apart (calibration): see othersHidden. */
  others: DesignRatingRecord[];
  /** How many other people rated it, when their ratings are kept apart until this reviewer rates it. */
  othersHidden: number;
  /** Agents' suggested tiers waiting for a person. Never a rating. */
  suggestions: DesignRatingRecord[];
  /** The store's blocks marked staff picks. */
  picks: string[];
};


export type AnchorStore = { host: string; brand: string; tier: DesignTier; cover: string | null; mobile: boolean };

export type DesignReport = {
  rated: number;
  raters: number;
  /** Agreement between the first two raters of each store, on the calibration stores and on all. */
  calibration: { stores: number; exact: number; withinOne: number; apart: number; target: number };
  all: { stores: number; exact: number; withinOne: number; apart: number };
  /** Each reviewer against colleagues who rated the same stores (lib/design-rating.ts reviewerAgreement). */
  reviewers: ReviewerAgreement[];
  /** How many stores each tier holds, against the share the brief aims for. */
  tiers: { tier: DesignTier; stores: number; share: number; aim: string }[];
  /** Per industry: stores rated, and how many of them are 3 or 4. */
  industries: { industry: string; rated: number; strong: number }[];
  /** Saves and opens per 100 blocks on the wall, by the store's tier now: the 30 days before the first rating, and the last 30. */
  usage: { tier: DesignTier | null; shown: number; before: { saves: number; opens: number }; after: { saves: number; opens: number } }[];
  usageSince: string | null;
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...init, headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}.`);
  return body as T;
}

const post = <T>(body: Record<string, unknown>) => call<T>("/api/reviews/design", { method: "POST", body: JSON.stringify(body) });

export const designReviewApi = {
  queue: (params: URLSearchParams) => call<{ items: DesignQueueItem[]; total: number }>(`/api/reviews/design/queue?${params}`),
  counts: () => call<{ counts: DesignQueueCounts }>("/api/reviews/design/queue?counts=1").then((r) => r.counts),
  anchors: () => call<{ anchors: AnchorStore[] }>("/api/reviews/design?anchors=1").then((r) => r.anchors),
  report: () => call<DesignReport>("/api/reviews/design/report"),
  rate: (body: { host: string; tier: DesignTier; strengths: string[]; weaknesses: string[]; note?: string; settle?: boolean }) => post<RateOutcome>({ action: "rate", ...body }),
  undo: (id: string) => post<{ state: DesignState | null; pick?: PickOutcome }>({ action: "undo", id }),
  pick: (blockId: string, pick: boolean) => post<PickOutcome>({ action: "pick", blockId, pick }),
  anchor: (host: string, anchor: boolean) => post<{ state: DesignState }>({ action: "anchor", host, anchor }),
  dismiss: (id: string) => post<{ ok: true }>({ action: "dismiss", id }),
};
