import { useSyncExternalStore } from "react";
import type { Block } from "@/contracts/block";
import { typeOf } from "@/lib/blocks";
import type { ReviewCheck, ReviewRecord } from "@/lib/review-rules";

// Block reviews in the browser (staff only): the shapes /api/reviews answers with, and the calls.
// Every route answers 404 to anyone who is not staff (server/staff.ts).

/** What a create or a decision did. `hidden` is the block's state on the wall afterwards. */
export type ReviewOutcome = { review: ReviewRecord; retake: ReviewRecord | null; hidden: boolean; changed: boolean };

export type Shot = { thumb: string | null; src: string; w: number; h: number; bg: string };
export type ReviewListItem = { review: ReviewRecord; shot: Shot | null; hidden: boolean };

export type QueueSource = "open" | "retakes" | "hidden" | "unreviewed" | "ai-unsure";
/** The block next to the reviewed one on its page. */
export type Neighbour = { id: string; thumb: string | null; src: string; w: number; h: number; bg: string; type: string };
export type QueueItem = {
  block: Block & { top: number; thumb?: string; slices?: { src: string; w: number; h: number }[] };
  /** Its section type: the tagger's block_type, or the capture's type hint. */
  type: string;
  /** The tagger's or a reviewer's type alone (null while untagged), its style tags, and whose they are. */
  blockType: string | null;
  tags: string[];
  tagSource: "ai" | "manual";
  hidden: boolean;
  hiddenReason: string | null;
  capturedAt: string | null;
  /** The waiting review this item is in the queue for; null when the block itself is (hidden, unreviewed). */
  reviewId: string | null;
  /** Every review of the block, newest first. */
  reviews: ReviewRecord[];
  /** Where it sits on its page (1-based) and what is cut above and below it. */
  page: { at: number; of: number; above: Neighbour | null; below: Neighbour | null };
};
export type QueueResponse = { items: QueueItem[]; total: number };
export type QueueCounts = Record<QueueSource, number>;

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
  type?: string; tags?: string[];
};
export type Decision =
  | { decision: "hide" | "keep" | "retake" | "retag" | "needs_person"; issue?: string | null; note?: string; scope?: "block" | "section"; confirm?: string[]; type?: string; tags?: string[] }
  | { decision: "undo"; to: "open" | "rejected" };
/** A block as the flag panel shows it. */
export type BlockState = { hidden: boolean; reason: string | null; type: string; blockType: string | null; tags: string[]; tagSource: "ai" | "manual"; items: ReviewListItem[] };

export const reviewApi = {
  create: (body: NewReview) => call<ReviewOutcome>("/api/reviews", { method: "POST", body: JSON.stringify(body) }),
  decide: (id: string, body: Decision) => call<ReviewOutcome>(`/api/reviews/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  /** One block: whether it is hidden now, and its reviews, newest first. */
  ofBlock: (blockId: string) => call<BlockState>(`/api/reviews?block=${encodeURIComponent(blockId)}`),
  mine: (offset = 0) => call<{ items: ReviewListItem[]; total: number }>(`/api/reviews?mine=1&limit=50&offset=${offset}`),
  queue: (params: URLSearchParams) => call<QueueResponse>(`/api/reviews/queue?${params}`),
  /** How many blocks each pile holds: its own request, so the pills and the blocks never wait for each other. */
  counts: () => call<{ counts: QueueCounts }>("/api/reviews/queue?counts=1").then((r) => r.counts),
  flagged: () => call<{ ids: string[] }>("/api/reviews/flags"),
};

// The blocks with a review waiting, for the marker on the wall: asked once per page load, by staff
// only, and kept in step with what this browser does.
let flagged: Promise<Set<string>> | null = null;
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

export function loadFlagged(): void {
  if (flagged) return;
  flagged = reviewApi.flagged().then((r) => new Set(r.ids), () => new Set<string>());
  void flagged.then((ids) => { snapshot = ids; listeners.forEach((l) => l()); });
}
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
