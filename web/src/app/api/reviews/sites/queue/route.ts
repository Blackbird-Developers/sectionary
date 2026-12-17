import { apiError, forRequest } from "@/server/db";
import { SITE_QUEUE_SOURCES, siteReviewCounts, siteReviewQueue } from "@/server/site-reviews";
import { notStaff, staffFor } from "@/server/staff";
import type { SiteQueueSource } from "@/lib/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/sites/queue · staff only. Sites to review one at a time, each with its pages:
 * `{ items, total }`. `?source=open | problem | not-valuable | valuable | unreviewed`, the filter
 * `host`, `limit` (10) and `offset`. `?counts=1` answers `{ counts }`: how many sites each pile holds.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const q = new URL(request.url).searchParams;
    if (q.get("counts")) return Response.json({ counts: await siteReviewCounts() }, { headers: { "cache-control": "no-store" } });
    const source = (SITE_QUEUE_SOURCES as readonly string[]).includes(q.get("source") ?? "") ? (q.get("source") as SiteQueueSource) : "open";
    // Its reads stop when the reviewer moves on before they finish (db.ts forRequest).
    const body = await forRequest(request, () => siteReviewQueue({ source, host: q.get("host")?.trim().slice(0, 200) || undefined, limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined }));
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
