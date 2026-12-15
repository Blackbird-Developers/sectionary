import { apiError } from "@/server/db";
import { approvePages, incomingList, incomingSummary, undoApprovals } from "@/server/incoming";
import { reviewErrorResponse } from "@/server/reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";
import { INCOMING_PILES, type CaptureStatus, type IncomingPile } from "@/lib/incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES: readonly CaptureStatus[] = ["pending", "approved", "rejected", "retake"];

/**
 * GET /api/reviews/incoming · staff only. The captures waiting for approval (migration 0026),
 * grouped by store, a page of stores at a time: `{ items, total, pages }`. Filters: `run` (a
 * harvest run's label), `pile` (problems | unsure | clean), `back=1` (only pages back from a retake), `host`; `status` (rejected | retake |
 * approved) lists what was decided in the last fortnight instead; `limit` (12 stores) and `offset`.
 * `?summary=1` answers how much waits and how old it is, run by run.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const q = new URL(request.url).searchParams;
    const headers = { "cache-control": "no-store" };
    if (q.get("summary")) return Response.json(await incomingSummary(), { headers });
    const status = (STATUSES as readonly string[]).includes(q.get("status") ?? "") ? (q.get("status") as CaptureStatus) : "pending";
    const pile = (INCOMING_PILES as readonly string[]).includes(q.get("pile") ?? "") ? (q.get("pile") as IncomingPile) : undefined;
    const body = await incomingList({ status, pile, back: q.get("back") === "1", run: q.has("run") ? q.get("run")!.slice(0, 200) : undefined, host: q.get("host")?.trim().slice(0, 200) || undefined,
      limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined });
    return Response.json(body, { headers });
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/reviews/incoming · staff only. What the approve window sends, at most 40 captures at a time:
 * `{ decision: "approve-pages", ids }` approves those waiting pages, each checked again (one with a finding, or
 * decided meanwhile, is never approved this way); `{ decision: "undo-approve", ids }` takes the caller's own
 * approvals of the last hour back to Incoming. Answers `{ done, live, retired, skipped: [{ id, why }] }`.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const headers = { "cache-control": "no-store" };
    const body = await request.json().catch(() => ({}));
    const decide = body?.decision === "approve-pages" ? approvePages : body?.decision === "undo-approve" ? undoApprovals : null;
    if (!decide) return Response.json({ error: "Unknown decision.", code: "BAD_REQUEST" }, { status: 400, headers });
    return Response.json(await decide({ kind: "person", id: staff.id, label: staff.email }, body), { headers });
  } catch (error) { return reviewErrorResponse(error) ?? apiError(error); }
}
