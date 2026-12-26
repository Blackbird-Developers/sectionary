import { apiError, database } from "@/server/db";
import { notStaff } from "@/server/staff";
import { isId } from "@/server/watch";
import { watchReviewer } from "@/server/watch-queue";
import { openShot, shotForReview, shotsDir } from "@/server/watch-shots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ checkId: string }> };

/**
 * GET /api/reviews/watch/[checkId]/shot · staff only, and a 404 until WATCH_REVIEW is on. The picture of the page a
 * weekly check saw, a JPEG, while that check waits for review or a check that waits is compared with it. Everything
 * else is the same 404: no such check, one already decided, one with no picture, a store taken down.
 */
export async function GET(request: Request, { params }: Context) {
  try {
    const staff = await watchReviewer(request);
    if (staff instanceof Response) return staff;
    const { checkId } = await params;
    const dir = shotsDir();
    if (!dir || !isId(checkId)) return notStaff();
    const key = await shotForReview(database(), checkId);
    const file = key ? await openShot(dir, key) : null;
    if (!file) return notStaff();
    return new Response(file.body, {
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(file.size),
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      },
    });
  } catch (error) { return apiError(error); }
}
