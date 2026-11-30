import { apiError } from "@/server/db";
import { QUEUE_SOURCES, reviewQueue } from "@/server/reviews";
import { notStaff, staffFor } from "@/server/staff";
import type { QueueSource } from "@/lib/reviews";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/queue · staff only. Blocks to review one at a time, with their page context.
 * `?source=open | retakes | hidden | unreviewed | ai-unsure`, and the filters `host`, `page`
 * (page type), `block` (section type), `issue`, `vp`; `limit` (20) and `offset`.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    const q = new URL(request.url).searchParams;
    const source = (QUEUE_SOURCES as readonly string[]).includes(q.get("source") ?? "") ? (q.get("source") as QueueSource) : "open";
    const text = (key: string) => q.get(key)?.trim().slice(0, 200) || undefined;
    const body = await reviewQueue({ source, host: text("host"), page: text("page"), block: text("block"), issue: text("issue"), vp: text("vp"),
      limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined });
    return Response.json(body, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
