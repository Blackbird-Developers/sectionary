import { apiError } from "@/server/db";
import { designErrorResponse } from "@/server/design-store";
import { reviewErrorResponse } from "@/server/reviews";
import { decideSiteReview } from "@/server/site-reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/reviews/sites/[id] · staff only. A decision on a waiting site review:
 * `{ decision: "valuable" | "problem" | "not-valuable" | "hide" | "retake" | "dismiss" | "needs_person" | "detail", issue?, note?, comment?, blocks? }`
 * (`blocks`, with "hide": only those blocks of the site, not all of them; `explore`, with "retake": as in POST /api/reviews/sites),
 * or `{ decision: "undo", to: "open" | "rejected" }` to take back the last one.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const outcome = await decideSiteReview({ kind: "person", id: staff.id, label: staff.email }, (await params).id, body && typeof body === "object" ? body : {});
    return Response.json(outcome, { headers: { "cache-control": "no-store" } });
  } catch (error) { return reviewErrorResponse(error) ?? designErrorResponse(error) ?? apiError(error); }
}
