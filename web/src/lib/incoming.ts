import type { ReviewCheck } from "@/lib/review-rules";
import type { Block } from "@/contracts/block";
import type { NameSource, PageName } from "@/lib/page-names";

// Incoming approval (block-review brief section 8, migration 0026): what /review/incoming shows and
// asks. A capture is one page of one harvest; it waits here until a staff member approves it, and
// until then no user sees it. The server side is server/incoming.ts.

export type CaptureStatus = "pending" | "approved" | "rejected" | "retake";
/**
 * Where a waiting capture is sorted before a person looks:
 *   problems  something was found on it: a flag from the capture rules or a person waits on one of
 *             its blocks, or it has no blocks at all
 *   unsure    an AI review was not sure of one of its blocks
 *   clean     neither
 */
export type IncomingPile = "problems" | "unsure" | "clean";
export const INCOMING_PILES: readonly IncomingPile[] = ["problems", "unsure", "clean"];

export type IncomingFinding = { reviewId: string | null; blockId: string | null; issue: string | null; comment: string | null; by: string; unsure: boolean };
/** A capture as a card: its page, where it came from, what was found, and what users see of that page now. */
export type IncomingPage = {
  /** The capture's id. */
  id: string;
  host: string; url: string; type: string; title: string | null;
  /** What the page is when its type does not say (lib/page-names.ts), and whose word that is; null when nobody knows. */
  name: PageName | null; nameSource: NameSource | null;
  capturedAt: string; importedAt: string; run: string | null;
  status: CaptureStatus; pile: IncomingPile; findings: IncomingFinding[];
  /** The crawler's answer to a retake of the page that nobody has judged yet (waiting pages only). */
  retaken: boolean;
  blocks: number; desktop: string | null; mobile: string | null;
  /** It is the capture users see of its page (approved, and the newest approved one). */
  isLive: boolean;
  /** What users see of the page now, when it is another capture; null for a page not shown yet. */
  live: { id: string; capturedAt: string; blocks: number; desktop: string | null; mobile: string | null } | null;
  /** What changed against the live capture, as the importer counted it (capture_diffs). */
  diff: { added: number; removed: number; changed: number } | null;
  reviewedBy: string | null; reviewedAt: string | null; reviewNote: string | null;
};
export type IncomingStore = { host: string; brand: string; /** No page of the store is shown yet. */ newStore: boolean; pages: IncomingPage[] };
export type IncomingRun = { run: string; pages: number; stores: number; problems: number; unsure: number; clean: number;
  /** Its pages that are back from a retake nobody has judged yet, whatever their pile. */
  retaken: number; since: string; overdue: number };
export type IncomingSummary = {
  waiting: number; problems: number; unsure: number; clean: number;
  /** Waiting pages that are the crawler's answer to a retake nobody has judged yet: shown first. */
  retaken: number;
  /** When the capture that has waited longest was imported, and how many have waited over `overdueDays`. */
  oldest: string | null; overdue: number; overdueDays: number;
  runs: IncomingRun[];
  /** Stores whose design profile and benchmarks have not caught up with an approval yet. The app rebuilds them a couple of minutes after the last approval. */
  designBehind: number;
};

/** One block of a capture as a cut over the full-page screenshot: where it starts and how tall it is, in the page's CSS pixels. */
export type IncomingCut = {
  id: string; index: number; top: number; height: number; type: string; hidden: boolean; issue: string | null; flagged: boolean;
  /** The block as the app shows it (picture, thumbnail, clip), for comparing it with the live capture's block by block. */
  block?: Block & { thumb?: string; slices?: { src: string; w: number; h: number }[] };
};
export type IncomingView = {
  shots: { src: string; w: number; h: number }[] | null; fullHeight: number | null; cuts: IncomingCut[];
  /** Why nothing was captured at this width, in words (lib/capture-failure.ts widthMissing): null when it was, or the crawler did not say. */
  missing?: string | null;
};
/**
 * A picture the crawler made of one version of an A/B test in this capture (the view ab_version_shots_shown), of one
 * of its blocks. Read for a waiting capture too, so the pictures can be checked before the page is approved.
 */
export type IncomingAbPicture = {
  testId: string; variationId: string; /** The version's name as the store's testing tool has it. */ version: string; control: boolean;
  /** The version the capture's own screenshots show. */ captured: boolean;
  viewport: "desktop" | "mobile"; blockId: string; blockIndex: number; src: string; thumb: string | null; w: number | null; h: number | null;
};
export type IncomingDetail = {
  page: IncomingPage; brand: string; newStore: boolean;
  desktop: IncomingView; mobile: IncomingView;
  /** The pictures of A/B test versions made in this capture, at both widths; empty when it pictured none. */
  abPictures: IncomingAbPicture[];
  /** The live capture of the same page, for the side by side; null for a new page or when this capture is the live one. */
  liveViews: { desktop: IncomingView; mobile: IncomingView } | null;
  /** What taking this capture down would warn about; empty unless it is the live one with nothing to fall back to. */
  takedown: ReviewCheck[];
};

export type IncomingDecision =
  | { decision: "approve"; note?: string }
  | { decision: "reject" | "retake"; note: string; confirm?: string[]; /** A retake: start it now (the default) or leave it in Retakes to start (migration 0047). */ retake?: "now" | "later" }
  /** Put a rejected capture, or one sent for a retake, back in the pile. */
  | { decision: "reopen" };
export type IncomingOutcome = { id: string; status: CaptureStatus; was: CaptureStatus; live: boolean; note: string; checks: ReviewCheck[] };
/** Pages one request approves or takes back, at most: each is its own transaction, and a request should answer in seconds. The approve window sends more than that in turns. */
export const BULK_PAGES = 40;
/** What a request of the approve window did: the captures approved (or taken back), how many of them users see now, how many older pages of their stores they replaced, and the ones left as they were, with why. */
export type BulkOutcome = { done: string[]; live: number; retired: number; skipped: { id: string; why: string }[] };
/** A page's name after someone set it, or gave it back to Blimp (server/page-names.ts). */
export type NamedPage = { host: string; url: string; name: PageName | null; source: NameSource | null; live: boolean };

/** An error from /api/reviews/incoming, with the checks that need a confirmation when code is CONFIRM_REQUIRED. */
export class IncomingApiError extends Error {
  code: string;
  checks: ReviewCheck[];
  // Fields assigned by hand, not parameter properties: the acceptance script loads this file under Node's type stripping.
  constructor(message: string, code: string, checks: ReviewCheck[] = []) {
    super(message);
    this.code = code;
    this.checks = checks;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...init, headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new IncomingApiError(body.error ?? `The server answered ${res.status}.`, body.code ?? "ERROR", body.checks ?? []);
  return body as T;
}

export const incomingApi = {
  summary: () => call<IncomingSummary>("/api/reviews/incoming?summary=1"),
  list: (params: URLSearchParams) => call<{ items: IncomingStore[]; total: number; pages: number }>(`/api/reviews/incoming?${params}`),
  detail: (id: string) => call<IncomingDetail>(`/api/reviews/incoming/${id}`),
  decide: (id: string, body: IncomingDecision) => call<IncomingOutcome>(`/api/reviews/incoming/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  /** Approve these clean waiting pages, or take such an approval back within the hour. At most BULK_PAGES at a time. */
  approvePages: (ids: string[]) => call<BulkOutcome>("/api/reviews/incoming", { method: "POST", body: JSON.stringify({ decision: "approve-pages", ids }) }),
  undoApprovals: (ids: string[]) => call<BulkOutcome>("/api/reviews/incoming", { method: "POST", body: JSON.stringify({ decision: "undo-approve", ids }) }),
  /** Call a page something else, on every later capture too; null gives it back to Blimp. */
  namePage: (page: { host: string; url: string }, name: PageName | null) => call<NamedPage>("/api/reviews/page-names", { method: "POST", body: JSON.stringify({ host: page.host, url: page.url, name }) }),
};

export const PILE_LABEL: Record<IncomingPile, string> = { problems: "Problems found", unsure: "AI unsure", clean: "Looks clean" };
export const STATUS_WORD: Record<CaptureStatus, string> = { pending: "Waiting", approved: "Approved", rejected: "Rejected", retake: "Sent for a retake" };

export const dateOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const pathOf = (url: string) => { try { const u = new URL(url); return u.pathname + u.search || "/"; } catch { return url; } };
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
/** What a page is against what users see now, in a line. */
export function against(p: IncomingPage): string {
  if (p.isLive) return "Live now";
  if (!p.live) return "New page";
  const d = p.diff;
  return `Replaces the capture of ${dateOf(p.live.capturedAt)}${d ? ` · ${d.added} added, ${d.removed} removed, ${d.changed} changed` : ""}`;
}
