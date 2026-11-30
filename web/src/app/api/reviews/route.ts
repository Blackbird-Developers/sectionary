import { apiError } from "@/server/db";
import { blockHidden, createReview, listReviews, reviewErrorResponse } from "@/server/reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/reviews · staff only (404 for everyone else).
 *   ?block=<id>   that block's reviews, newest first, and whether it is hidden now
 *   ?mine=1       the signed-in reviewer's own, with what was done about each
 *   ?status=      open | applied | rejected | needs_person
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    const q = new URL(request.url).searchParams;
    const block = q.get("block") ?? undefined;
    const list = await listReviews({
      blockId: block, reviewerId: q.get("mine") ? staff.id : undefined, status: q.get("status") ?? undefined,
      limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined,
    });
    if (!block) return Response.json(list, { headers: NO_STORE });
    const state = await blockHidden(block);
    if (!state) return Response.json({ error: "Block not found", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    return Response.json({ ...state, ...list }, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/reviews · staff only. `{ blockId, action: "hide" | "keep" | "retake", issue, comment?,
 * scope?: "section", apply?: false, confirm?: string[] }`.
 *
 * A hide is done at once unless `apply` is false (then it is a flag for someone to decide); a keep
 * brings a hidden block back; a retake waits for the crawler. 409 CONFIRM_REQUIRED carries the
 * checks to confirm: send their codes back in `confirm`.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const outcome = await createReview({ kind: "person", id: staff.id, label: staff.email }, body && typeof body === "object" ? body : {});
    return Response.json(outcome, { status: 201, headers: NO_STORE });
  } catch (error) { return reviewErrorResponse(error) ?? apiError(error); }
}
