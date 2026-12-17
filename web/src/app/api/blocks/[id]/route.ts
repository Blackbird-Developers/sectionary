import { apiError, PUBLIC_CACHE } from "@/server/db";
import { findBlockDetail, replacementFor } from "@/server/blocks";
import { siteOrigin } from "@/server/site-url";
import { staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/blocks/[id] · one BlockDetail: the Block, so a pasted `?open=<id>`
 * link works without the wall having loaded it, plus its tagger output and
 * measured style and outline (SEC-31 brief section 8). Null where not collected.
 *
 * Only a block of a page's live capture is served (server/blocks.ts blockJoins). An id from a capture
 * a newer approved one replaced (migration 0045) redirects (308) to the block in its place in the live
 * capture, or answers 410 when that capture has no such section: old links, boards and shares open what
 * the page shows now, never the replaced picture.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const url = new URL(request.url);
    const id = (await params).id, origin = siteOrigin(url.origin);
    const block = await findBlockDetail(id, origin);
    if (!block) {
      // A block of a capture that is not live opens for staff alone (they compare captures in /review/incoming), and is never cached.
      const staffCopy = (await staffFor(request)) ? await findBlockDetail(id, origin, { any: true }) : null;
      if (staffCopy) return Response.json(staffCopy, { headers: { "cache-control": "no-store" } });
      const now = await replacementFor(id);
      if (now === "gone") {
        return Response.json({ error: "This block was replaced by a newer capture of its page, which has no such section", code: "GONE" }, { status: 410, headers: PUBLIC_CACHE });
      }
      if (now) return new Response(null, { status: 308, headers: { ...PUBLIC_CACHE, location: `/api/blocks/${now.id}` } });
      return Response.json({ error: "Block not found", code: "NOT_FOUND" }, { status: 404 });
    }
    // One primary-key read, so not worth the memory cache; the header lets a CDN keep it.
    return Response.json(block, { headers: PUBLIC_CACHE });
  } catch (error) { return apiError(error); }
}
