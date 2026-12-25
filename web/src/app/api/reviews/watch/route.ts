import { apiError } from "@/server/db";
import { queueJson, reviewQueue, watchReviewer } from "@/server/watch-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reviews/watch · staff only. WatchReviewQueue. */
export async function GET(request: Request) {
  try {
    const staff = await watchReviewer(request);
    return staff instanceof Response ? staff : queueJson(await reviewQueue());
  } catch (error) { return apiError(error); }
}
