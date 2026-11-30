import { apiError } from "@/server/db";
import { decideReview, reviewErrorResponse } from "@/server/reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/reviews/[id] · staff only. A decision on a waiting review:
 * `{ decision: "hide" | "keep" | "retake" | "retag" | "needs_person", issue?, note?, scope?, confirm?, type?, tags? }`,
 * or `{ decision: "undo", to: "open" | "rejected" }` to take back the last one.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const outcome = await decideReview({ kind: "person", id: staff.id, label: staff.email }, (await params).id, body && typeof body === "object" ? body : {});
    return Response.json(outcome, { headers: { "cache-control": "no-store" } });
  } catch (error) { return reviewErrorResponse(error) ?? apiError(error); }
}
