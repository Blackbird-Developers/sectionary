import { apiError } from "@/server/db";
import { abPicture } from "@/server/ab-review";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/ab/pictures/<id> · staff only (404 for everyone else). A reviewer's picture, from the private
 * bucket. Kept a day by the browser that asked, never by a shared cache: only staff may see it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const picture = await abPicture((await params).id);
    if (!picture) return Response.json({ error: "No such picture.", code: "NOT_FOUND" }, { status: 404, headers: { "cache-control": "no-store" } });
    return new Response(picture.body, { headers: { "content-type": picture.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
  } catch (error) { return apiError(error); }
}
