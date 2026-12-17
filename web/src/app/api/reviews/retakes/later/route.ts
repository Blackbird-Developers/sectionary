import { apiError, database } from "@/server/db";
import { laterRetakes, startLater } from "@/server/retake-jobs";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/reviews/retakes/later · staff only. Retakes to start (migration 0047): the page retakes a reviewer left for
 * later, oldest first, `{ retakes }`. They start with Start all (POST here) or by themselves at 02:00 UTC
 * (platform/src/retake-dispatch.ts).
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    return Response.json({ retakes: await laterRetakes(database()) }, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/** POST /api/reviews/retakes/later · staff only. Start all: every retake left for later is queued now, `{ started }`. */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    return Response.json({ started: await startLater(database()) }, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}
