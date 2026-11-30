import { apiError } from "@/server/db";
import { flaggedBlockIds } from "@/server/reviews";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reviews/flags · staff only. `{ ids }`: the blocks with a review waiting, for the marker on the wall. */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    return Response.json({ ids: await flaggedBlockIds() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
