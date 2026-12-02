import { apiError } from "@/server/db";
import { decideCapture, incomingDetail } from "@/server/incoming";
import { reviewErrorResponse } from "@/server/reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/incoming/[id] · staff only. One capture in full: the page's screenshot at both
 * widths with its block cuts, the findings on it, and beside it what users see of the page now.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const detail = await incomingDetail((await params).id);
    if (!detail) return notStaff();
    return Response.json(detail, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}

/**
 * PATCH /api/reviews/incoming/[id] · staff only. A decision on a capture:
 * `{ decision: "approve", note? }`, `{ decision: "reject" | "retake", note, confirm? }` (a reason is
 * required; `confirm` names the checks the reviewer overrides when the capture is the one users
 * see), or `{ decision: "reopen" }` to put a rejected or retaken one back in the pile.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const outcome = await decideCapture({ kind: "person", id: staff.id, label: staff.email }, (await params).id, body && typeof body === "object" ? body : {});
    return Response.json(outcome, { headers: { "cache-control": "no-store" } });
  } catch (error) { return reviewErrorResponse(error) ?? apiError(error); }
}
