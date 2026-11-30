import { apiError } from "@/server/db";
import { QUEUE_SOURCES, reviewCounts, reviewQueue } from "@/server/reviews";
import { notStaff, staffFor } from "@/server/staff";
import type { QueueSource } from "@/lib/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/queue · staff only. Blocks to review one at a time, with their page context:
 * `{ items, total }`. `?source=open | retakes | hidden | unreviewed | ai-unsure`, and the filters
 * `host`, `page` (page type), `block` (section type), `issue`, `vp`, `by` (`agent` or `person`:
 * whose review; `source=hidden&by=agent` is what an AI review hid); `limit` (20) and `offset`.
 *
 * `?counts=1` answers `{ counts }` instead: how many blocks each pile holds. Asked on its own, so
 * the numbers on the pills never wait for a page of blocks, nor the blocks for them.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const q = new URL(request.url).searchParams;
    if (q.get("counts")) return Response.json({ counts: await reviewCounts() }, { headers: { "cache-control": "no-store" } });
    const source = (QUEUE_SOURCES as readonly string[]).includes(q.get("source") ?? "") ? (q.get("source") as QueueSource) : "open";
    const text = (key: string) => q.get(key)?.trim().slice(0, 200) || undefined;
    const body = await reviewQueue({ source, host: text("host"), page: text("page"), block: text("block"), issue: text("issue"), vp: text("vp"), by: text("by"),
      limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined });
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
