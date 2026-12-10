import { apiError, database, PUBLIC_CACHE } from "@/server/db";
import { blockColumns, blockJoins, LIVE, toBlock } from "@/server/blocks";
import { cachedJson, keyOf } from "@/server/response-cache";
import { shotsOf, type StoredViewport } from "@/server/sites";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/sites/[host]/page?url=<page url> · every block of one page at its
 * live capture (the newest approved one), in page order, per viewport: `{ desktop, mobile }`.
 * The page is found by its address as one page (pages.match_key, migration 0045): an address a
 * newer capture under another one replaced (a locale prefix, a query string) shows that capture.
 *
 * Unlike /api/blocks this keeps the sections a store repeats (the header on
 * every page), and each block carries `top`, how far down the page it starts
 * in CSS pixels. `shots` is the page itself: the full-page screenshot of each
 * viewport at full size (see shotsOf), which is what the site profile's page
 * viewer draws; a click on it opens the block at that height.
 */
export async function GET(request: Request, { params }: { params: Promise<{ host: string }> }) {
  try {
    const { host } = await params;
    const url = new URL(request.url).searchParams.get("url");
    if (!url) return Response.json({ error: "url is required", code: "BAD_REQUEST" }, { status: 400 });
    const sql = database();
    return await cachedJson(keyOf(new URL(request.url)), PUBLIC_CACHE, async () => {
    const rows = await sql`SELECT ${blockColumns(sql)}, b.top FROM ${blockJoins(sql)}
      WHERE s.host=${host.toLowerCase()} AND p.match_key=page_match_key(${url}) AND ${LIVE(sql)}
      ORDER BY b.viewport, b.block_index, b.id`;
    const blocks = rows.map((r) => ({ ...toBlock(r), top: r.top as number }));
    const [capture] = await sql`SELECT c.id, c.desktop, c.mobile FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
      WHERE s.host=${host.toLowerCase()} AND p.match_key=page_match_key(${url}) AND ${LIVE(sql)} LIMIT 1`;
    return { body: {
      desktop: blocks.filter((b) => b.viewport === "desktop"), mobile: blocks.filter((b) => b.viewport === "mobile"),
      shots: { desktop: shotsOf(capture?.desktop as StoredViewport, capture?.id as string), mobile: shotsOf(capture?.mobile as StoredViewport, capture?.id as string) },
    } };
    });
  } catch (error) { return apiError(error); }
}
