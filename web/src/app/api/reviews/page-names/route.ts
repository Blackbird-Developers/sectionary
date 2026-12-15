import { apiError } from "@/server/db";
import { setPageName } from "@/server/page-names";
import { reviewErrorResponse } from "@/server/reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/reviews/page-names · staff only. `{ host, url, name }`: what that page is called from now on
 * (a name of lib/page-names.ts PAGE_NAMES), on this capture and every later one; `name: null` gives it back
 * to Blimp. Answers `{ host, url, name, source, live }`: the name it has now and whose it is.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const named = await setPageName({ kind: "person", id: staff.id, label: staff.email }, body && typeof body === "object" ? body : {});
    return Response.json(named, { headers: { "cache-control": "no-store" } });
  } catch (error) { return reviewErrorResponse(error) ?? apiError(error); }
}
