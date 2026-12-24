import { apiError, database } from "@/server/db";
import { notStaff } from "@/server/staff";
import { isId, requestsSwitch } from "@/server/watch";
import { queueJson, watchReviewer } from "@/server/watch-queue";
import { declineCandidate, requestQueue, retryCandidate } from "@/server/watch-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * POST /api/reviews/watch/requests/[id] · staff only. WatchRequestDecision: the final decline of a storefront, with the
 * reason written for the customer, or the reopening of a declined one. Answers WatchRequestQueue.
 */
export async function POST(request: Request, { params }: Context) {
  try {
    if (!requestsSwitch()) return notStaff();
    const staff = await watchReviewer(request);
    if (staff instanceof Response) return staff;
    const { id } = await params;
    if (!isId(id)) return notStaff();
    const body = ((await request.json().catch(() => null)) ?? {}) as { decline?: unknown; retry?: unknown; customerReason?: unknown; note?: unknown };
    const sql = database();
    if (body.retry === true) {
      const said = await retryCandidate(sql, id, staff.id);
      if (said === "not-declined") return queueJson({ error: "Only a declined store can be reopened", code: "CONFLICT" }, 409);
      return said === "waiting" ? queueJson(await requestQueue(sql)) : notStaff();
    }
    if (body.decline !== true) return queueJson({ error: "Send decline or retry", code: "BAD_REQUEST" }, 400);
    const said = await declineCandidate(sql, id, staff.id, typeof body.customerReason === "string" ? body.customerReason : "", typeof body.note === "string" ? body.note : null);
    if (said === "no-reason") return queueJson({ error: "Write the reason for the customer, in 3 to 500 characters", code: "BAD_REQUEST" }, 400);
    if (said === "published") return queueJson({ error: "This store can already be watched. Pause it instead.", code: "CONFLICT" }, 409);
    return said === "declined" ? queueJson(await requestQueue(sql)) : notStaff();
  } catch (error) { return apiError(error); }
}
