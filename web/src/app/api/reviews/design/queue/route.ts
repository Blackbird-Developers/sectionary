import { apiError } from "@/server/db";
import { DESIGN_QUEUE_SOURCES, designQueue, designQueueCounts } from "@/server/design-ratings";
import { notStaff, staffFor } from "@/server/staff";
import type { DesignQueueSource } from "@/lib/design-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/design/queue · staff only. Stores to rate one at a time: `{ items, total }`.
 * `?source=rate | second | settle | check | suggested | rated`, the filter `host`, `limit` (10) and
 * `offset`. `?counts=1` answers `{ counts }`: how many stores each pile holds for this reviewer.
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    const q = new URL(request.url).searchParams;
    if (q.get("counts")) return Response.json({ counts: await designQueueCounts(staff.id) }, { headers: { "cache-control": "no-store" } });
    const source = (DESIGN_QUEUE_SOURCES as readonly string[]).includes(q.get("source") ?? "") ? (q.get("source") as DesignQueueSource) : "rate";
    const body = await designQueue({ source, me: staff.id, host: q.get("host")?.trim().slice(0, 200) || undefined, limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined });
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
