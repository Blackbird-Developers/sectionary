import { useSyncExternalStore } from "react";
import type { Block } from "@/contracts/block";
import { typeOf } from "@/lib/blocks";
import type { Store } from "@/contracts/store";
import type { SiteProfile } from "@/contracts/api";
import type { RetakeReach, ReviewAbout, ReviewCheck, ReviewRecord, ReviewRegion, SiteAction, SiteReviewRecord, SiteVerdict } from "@/lib/review-rules";

// Block reviews in the browser (staff only): the shapes /api/reviews answers with, and the calls.
// Every route answers 404 to anyone who is not staff (server/staff.ts).

/** What a create or a decision did. `hidden` is the block's state on the wall afterwards. */
export type ReviewOutcome = { review: ReviewRecord; retake: ReviewRecord | null; hidden: boolean; changed: boolean;
  /** The blocks a Keep was copied to (kept with the ones like it), or whose copies an undo took back. */
  copies?: string[] };

export type Shot = { thumb: string | null; src: string; w: number; h: number; bg: string };
export type ReviewListItem = { review: ReviewRecord; shot: Shot | null; hidden: boolean };

export type QueueSource = "open" | "retakes" | "hidden" | "unreviewed" | "ai-unsure";
/** The block next to the reviewed one on its page. */
export type Neighbour = { id: string; thumb: string | null; src: string; w: number; h: number; bg: string; type: string };
/** A block that can be kept with the one being reviewed: `at` is where it sits on its page (1-based). */
export type AlikeTile = Neighbour & { at: number };
/** The blocks of a page that may share the reviewed block's Keep (lib/review-alike.ts), and the section type they all are. */
export type AlikeGroup = { type: string; blocks: AlikeTile[] };
export type QueueItem = {
  block: Block & { top: number; thumb?: string; slices?: { src: string; w: number; h: number }[] };
  /** Its section type: the tagger's block_type, or the capture's type hint. */
  type: string;
  /** The tagger's or a reviewer's type alone (null while untagged), its style tags, and whose they are. */
  blockType: string | null;
  tags: string[];
  tagSource: "ai" | "manual";
  /** How it is arranged (migration 0059, lib/layouts.ts); null when nobody has said. Absent while BLOCK_LAYOUT is off: the screen then offers no layout step. */
  layout?: string | null;
  /** The other kinds of section it is, next to its type (migration 0058). Absent while ALSO_TYPES is off: the screen then offers none. */
  alsoTypes?: string[];
  hidden: boolean;
  hiddenReason: string | null;
  capturedAt: string | null;
  /** The waiting review this item is in the queue for; null when the block itself is (hidden, unreviewed). */
  reviewId: string | null;
  /** Every review of the block, newest first. */
  reviews: ReviewRecord[];
  /** Where it sits on its page (1-based) and what is cut above and below it. */
  page: { at: number; of: number;
    /** The page's height (what the hide rules measure a block against); null when the capture did not record it. */
    height: number | null;
    above: Neighbour | null; below: Neighbour | null };
};
export type QueueResponse = { items: QueueItem[]; total: number };
export type QueueCounts = Record<QueueSource, number>;
/** How long one waiting pile has waited: its oldest review (null when the pile is empty) and how many are over `overdueDays` old. */
export type PileAge = { oldest: string | null; overdue: number };
/** The age of the three piles that wait for someone, and whether the flags grow: how many came in and were decided in the last `flow.days`. */
export type QueueAges = {
  open: PileAge; retakes: PileAge; "ai-unsure": PileAge; overdueDays: number; flow: { days: number; cameIn: number; decided: number };
  /** Page retakes whose tries ran out (or an agent passed on): they wait for a person, not for the crawler. */
  retakesNeedPerson: number;
};

/** An error from /api/reviews, with the checks that need a confirmation when code is CONFIRM_REQUIRED. */
export class ReviewApiError extends Error {
  constructor(message: string, readonly code: string, readonly checks: ReviewCheck[] = []) { super(message); }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...init, headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ReviewApiError(body.error ?? `The server answered ${res.status}.`, body.code ?? "ERROR", body.checks ?? []);
  return body as T;
}

export type NewReview = {
  blockId: string; action: "keep" | "hide" | "retake" | "retag"; issue?: string | null; comment?: string; scope?: "block" | "section"; apply?: boolean; confirm?: string[];
  /** For a retag: the block type to set, and the style tags to set with it (left out, the block keeps its tags). */
  type?: string; tags?: string[]; also?: string[];
  /** For a retag: the layout to set, or null to clear it (left out, the block keeps its layout). */
  layout?: string | null;
  /** The parts of the block the review is about (marked in the queue). */
  regions?: ReviewRegion[];
  /** When the page retake that comes with it starts (migration 0047): now (the default), later, or none (a hide only). */
  retake?: RetakeWhen;
  /** For a keep: the blocks like it on its page to keep with it, from `reviewApi.alike`. */
  alike?: string[];
};
/** When a page retake starts: now, later (Start all, or 02:00 UTC), or none, for the one a hide would open by itself. */
export type RetakeWhen = "now" | "later" | "none";
export type Decision =
  | { decision: "hide" | "keep" | "retake" | "retag" | "needs_person"; issue?: string | null; note?: string; scope?: "block" | "section"; confirm?: string[]; type?: string; tags?: string[]; layout?: string | null; also?: string[]; regions?: ReviewRegion[]; retake?: RetakeWhen }
  /** Say what is wrong on a flag and leave it waiting. */
  | { decision: "detail"; issue?: string | null; comment?: string; regions?: ReviewRegion[] }
  | { decision: "undo"; to: "open" | "rejected" };
/** A block as the flag panel shows it. */
export type BlockState = { hidden: boolean; reason: string | null; type: string; blockType: string | null; tags: string[]; tagSource: "ai" | "manual"; layout?: string | null; alsoTypes?: string[]; items: ReviewListItem[] };

export const reviewApi = {
  create: (body: NewReview) => call<ReviewOutcome>("/api/reviews", { method: "POST", body: JSON.stringify(body) }),
  decide: (id: string, body: Decision) => call<ReviewOutcome>(`/api/reviews/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  /** One block: whether it is hidden now, and its reviews, newest first. */
  ofBlock: (blockId: string) => call<BlockState>(`/api/reviews?block=${encodeURIComponent(blockId)}`),
  /** The blocks of this block's page that can be kept with it in one go. */
  alike: (blockId: string) => call<AlikeGroup>(`/api/reviews/alike?block=${encodeURIComponent(blockId)}`),
  mine: (offset = 0) => call<{ items: ReviewListItem[]; total: number }>(`/api/reviews?mine=1&limit=50&offset=${offset}`),
  queue: (params: URLSearchParams, signal?: AbortSignal) => call<QueueResponse>(`/api/reviews/queue?${params}`, { signal }),
  /** One block as the queue shows it (its page context and its waiting flag, if any), opened on its own from a site's review. Null when it is gone. */
  queueItem: (blockId: string) => call<QueueResponse>(`/api/reviews/queue?id=${encodeURIComponent(blockId)}`).then((r) => r.items[0] ?? null),
  /** How many blocks each pile holds, and how long the waiting ones have waited: its own request, so the pills and the blocks never wait for each other. */
  counts: () => call<{ counts: QueueCounts; ages?: QueueAges }>("/api/reviews/queue?counts=1"),
  flagged: () => call<{ ids: string[]; sites?: string[] }>("/api/reviews/flags"),
  /** Retakes to start: the page retakes left for later, oldest first. */
  later: () => call<{ retakes: LaterRetake[] }>("/api/reviews/retakes/later").then((r) => r.retakes),
  /** Start all: every retake left for later is queued now. How many started. */
  startLater: () => call<{ started: number }>("/api/reviews/retakes/later", { method: "POST" }).then((r) => r.started),
};
/** A page retake left for later (GET /api/reviews/retakes/later). */
export type LaterRetake = {
  reviewId: string; host: string; url: string; issue: string | null; by: string; createdAt: string;
  /** What it was asked for: one block of the page (`block` names it), the full page, or the whole site. */
  about: ReviewAbout; block: { type: string; viewport: string } | null;
};

// ---------------------------------------------------------------- sites

/** What a site flag, verdict or action did. `flagged`: the site still has a review waiting. `hidden`: it is hidden from the wall now. */
export type SiteReviewOutcome = { review: SiteReviewRecord; flagged: boolean; hidden: boolean };
/** A site as the flag popup shows it. `hiddenBlocks`: how many of its blocks a site-wide hide keeps off the wall. `retakes`: its pages waiting for the crawler after a site retake. `failed`: its pages whose last retake failed, which nothing tries again until a person asks. */
export type SiteState = { host: string; flagged: boolean; hiddenBlocks: number; retakes: number; failed: number; verdict: SiteReviewRecord | null; items: SiteReviewRecord[] };
export type SiteQueueSource = "open" | "unreviewed" | "hidden" | "retakes" | "problem" | "not-valuable" | "valuable";
export type SiteQueueItem = {
  store: Store;
  /** Every page of the site at its latest capture. */
  pages: SiteProfile["pages"];
  /** The waiting review this site is in the queue for; null when the site itself is (judged, unreviewed). */
  reviewId: string | null;
  /** Every review of the site, newest first. */
  reviews: SiteReviewRecord[];
  /** Its verdict in force, if it has one. */
  verdict: SiteVerdict | null;
  /** How its blocks stand: captured, on the wall, hidden by a review, flagged and waiting. */
  blocks: { captured: number; onWall: number; hidden: number; flagged: number };
  /** The whole site is hidden from the wall. */
  hidden: boolean;
  /** How many of its pages wait for the crawler. */
  retakes: number;
};
export type SiteQueueCounts = Record<SiteQueueSource, number>;
/** A block of a site that can show on the wall, as the picker draws it. */
export type SiteBlock = { id: string; type: string; viewport: string; pageUrl: string; pageType: string; /** What the page is when its type does not say (lib/page-names.ts). */ pageName?: string; thumb: string | null; src: string | null; w: number; h: number; bg: string };
/** `action`: "hide" from the wall (every block, or only those in `blocks`), "retake" every page, or "show" to bring a hidden site back. */
export type NewSiteReview = { host: string; /** A page's URL: the review is about that one page of the site. */ page?: string; verdict?: SiteVerdict; action?: SiteAction | "show"; blocks?: string[]; issue?: string | null; comment?: string;
  /** With a retake of the whole site: how far it reaches (lib/review-rules.ts, RETAKE_REACH). */
  explore?: RetakeReach;
  /** With a retake: start it now (the default) or leave it in Retakes to start (migration 0047). */
  retake?: "now" | "later" };
export type SiteDecision =
  | { decision: SiteVerdict | SiteAction | "dismiss" | "needs_person"; issue?: string | null; note?: string; blocks?: string[]; explore?: RetakeReach; retake?: "now" | "later" }
  | { decision: "detail"; issue?: string | null; comment?: string }
  | { decision: "undo"; to: "open" | "rejected" };

export const siteReviewApi = {
  create: (body: NewSiteReview) => call<SiteReviewOutcome>("/api/reviews/sites", { method: "POST", body: JSON.stringify(body) }),
  decide: (id: string, body: SiteDecision) => call<SiteReviewOutcome>(`/api/reviews/sites/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  /** A site's state, or with `page` (its URL) that of one page of it. */
  ofSite: (host: string, page?: string) => call<SiteState>(`/api/reviews/sites?host=${encodeURIComponent(host)}${page ? `&page=${encodeURIComponent(page)}` : ""}`),
  /** The site's blocks that can show on the wall, for choosing which to hide. */
  blocksOf: (host: string) => call<{ blocks: SiteBlock[] }>(`/api/reviews/sites?host=${encodeURIComponent(host)}&blocks=1`).then((r) => r.blocks),
  mine: () => call<{ items: SiteReviewRecord[]; total: number }>("/api/reviews/sites?mine=1&limit=50"),
  queue: (params: URLSearchParams, signal?: AbortSignal) => call<{ items: SiteQueueItem[]; total: number }>(`/api/reviews/sites/queue?${params}`, { signal }),
  counts: () => call<{ counts: SiteQueueCounts }>("/api/reviews/sites/queue?counts=1").then((r) => r.counts),
};

// The blocks with a review waiting, for the marker on the wall: asked once per page load, by staff
// only, and kept in step with what this browser does.
let flagged: Promise<void> | null = null;
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();
// The same for sites, by host: the one request answers both.
let siteSnapshot: ReadonlySet<string> = new Set();
/** Whether the flags have been read: until then a press cannot know a block is already flagged (the server does: it answers with the flag that waits). */
let flagsKnown = false;

export function loadFlagged(): void {
  if (flagged) return;
  flagged = reviewApi.flagged().then(
    (r) => {
      // What this browser flagged while the answer was on its way stays flagged.
      snapshot = new Set([...r.ids, ...snapshot]);
      siteSnapshot = new Set([...(r.sites ?? []), ...siteSnapshot]);
      flagsKnown = true;
      listeners.forEach((l) => l());
    },
    () => {},
  );
}
export const flagsLoaded = () => flagsKnown;
export function setSiteFlagged(host: string, on: boolean): void {
  if (siteSnapshot.has(host) === on) return;
  const next = new Set(siteSnapshot);
  if (on) next.add(host); else next.delete(host);
  siteSnapshot = next;
  listeners.forEach((l) => l());
}
export const flaggedSitesSnapshot = () => siteSnapshot;
export function setFlagged(blockId: string, on: boolean): void {
  if (snapshot.has(blockId) === on) return;
  const next = new Set(snapshot);
  if (on) next.add(blockId); else next.delete(blockId);
  snapshot = next;
  listeners.forEach((l) => l());
}
export const subscribeFlagged = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const flaggedSnapshot = () => snapshot;

// Types a reviewer set (or the flag panel read) in this browser. The wall's blocks were fetched
// before the correction and the API answers from a cache for ten minutes after it (server/
// response-cache.ts), so without this the block would keep its old name, and go back to it on a
// reload. Kept for half an hour, across tabs and reloads: by then every answer has the new type.
const TYPES_KEY = "blimp:block-types";
const TYPES_KEEP_MS = 30 * 60_000;
const types = new Map<string, { type: string; at: number }>();
const typeListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  try {
    const saved = JSON.parse(window.localStorage.getItem(TYPES_KEY) ?? "{}") as Record<string, { type: string; at: number }>;
    for (const [id, entry] of Object.entries(saved)) {
      if (typeof entry?.type === "string" && Date.now() - entry.at < TYPES_KEEP_MS) types.set(id, entry);
    }
  } catch {
    // No storage, or not ours: start empty.
  }
}

/** Record a block's type as the server has it now: after a correction, its undo, or a read of the block. */
export function setKnownType(blockId: string, type: string): void {
  if (types.get(blockId)?.type === type) return;
  types.set(blockId, { type, at: Date.now() });
  try {
    window.localStorage.setItem(TYPES_KEY, JSON.stringify(Object.fromEntries([...types].filter(([, e]) => Date.now() - e.at < TYPES_KEEP_MS))));
  } catch {
    // Storage is full or off: the correction still shows until the page is left.
  }
  typeListeners.forEach((l) => l());
}
const subscribeTypes = (listener: () => void) => { typeListeners.add(listener); return () => { typeListeners.delete(listener); }; };

/** The type to name a block by: what this browser saw set in the last half hour, else the block's own (typeOf). */
export function useBlockType(block: Pick<Block, "id" | "typeHint" | "blockType">): string {
  // One block's entry is the snapshot, so a correction redraws that block's labels and no other card.
  const known = useSyncExternalStore(subscribeTypes, () => types.get(block.id)?.type, () => undefined);
  return known ?? typeOf(block);
}
