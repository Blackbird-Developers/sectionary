import { apiError } from "@/server/db";
import { flaggedBlockIds } from "@/server/reviews";
import { flaggedSiteHosts } from "@/server/site-reviews";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reviews/flags · staff only. `{ ids, sites }`: the blocks, and the sites (by host), with a review waiting, for the markers on the wall and the Sites page. */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const [ids, sites] = await Promise.all([flaggedBlockIds(), flaggedSiteHosts()]);
    return Response.json({ ids, sites }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
