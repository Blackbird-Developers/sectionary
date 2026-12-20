import { apiError, database } from "@/server/db";
import { alikeOf } from "@/server/reviews";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/alike?block=<id> · staff only. `{ type, blocks }`: the blocks of that block's page that can be kept
 * with it in one go (lib/review-alike.ts). Send their ids back as `alike` on the Keep (POST /api/reviews).
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    const group = await alikeOf(database(), staff.id, new URL(request.url).searchParams.get("block") ?? "");
    return Response.json(group, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
