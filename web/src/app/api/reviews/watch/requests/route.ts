import { apiError, database } from "@/server/db";
import { notStaff } from "@/server/staff";
import { requestsSwitch } from "@/server/watch";
import { queueJson, watchReviewer } from "@/server/watch-queue";
import { requestQueue } from "@/server/watch-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reviews/watch/requests · staff only. WatchRequestQueue: the stores that were asked for, one row a storefront. */
export async function GET(request: Request) {
  try {
    if (!requestsSwitch()) return notStaff();
    const staff = await watchReviewer(request);
    return staff instanceof Response ? staff : queueJson(await requestQueue(database()));
  } catch (error) { return apiError(error); }
}
