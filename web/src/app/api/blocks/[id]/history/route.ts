import type { BlockHistory } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { anyBlockJoins, blockColumns, blockJoins, replacementFor, toBlock, UUID } from "@/server/blocks";
import { shotsOf, type StoredViewport } from "@/server/sites";
import { staffFor } from "@/server/staff";
import { userForRequest } from "@/server/accounts";
import { accessOf, can, planRequired } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ViewportShot = ({ file?: string; width?: number; fullHeight?: number } & NonNullable<StoredViewport>) | null;

/**
 * Fallback for a capture the image pipeline left no full-page files on: the screenshot sits next to
 * the capture's blocks/ folder under the same key layout (see platform/src/import.ts), so derive it
 * from any block key. Most captures have their files listed (shotsOf): a tall page is stored in
 * slices (desktop_s000.webp, …) and never as one desktop.webp, so this guess would point at nothing.
 */
function fullPageSrc(blockKey: string | null, shot: ViewportShot) {
  if (!blockKey || !shot?.file || !shot.width || !shot.fullHeight) return null;
  const match = blockKey.match(/^(.*)\/blocks\/[^/]+$/);
  if (!match) return null;
  // In image pixels, as shotsOf gives them: screenshots are taken at two per CSS pixel.
  return { src: `${match[1]}/${shot.file.replace(/\.(jpe?g)$/i, ".webp")}`, w: shot.width * 2, h: shot.fullHeight * 2 };
}

/**
 * GET /api/blocks/[id]/history · BlockHistory, newest capture first: every approved capture of the block's page,
 * under its address or another one of the same page (pages.match_key, migration 0045). One waiting or rejected is not
 * history a user sees.
 *
 * A newer approval replaces a capture everywhere (migration 0045): for users, a replaced capture keeps its date and
 * what changed, and is `withheld`, with no picture of it or of its page. Old screenshots can show what a capture made
 * since no longer does (shoppers' names before the blur). Staff see every capture as it was, as Incoming compares them.
 * An id of a replaced block reads the history of the block now in its place.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = accessOf(await userForRequest(request));
    if (!can(access, "history")) return planRequired(access, "The time machine");
    const { id } = await params;
    if (!UUID.test(id)) return Response.json({ error: "Block not found", code: "NOT_FOUND" }, { status: 404 });
    const sql = database();
    const staff = Boolean(await staffFor(request));
    const originOf = (blockId: string, any = false) => sql`SELECT b.id, b.viewport, b.type_hint, b.block_index, b.top, c.page_id, p.site_id, p.match_key, p.url, p.type, p.title, s.host
      FROM ${any ? anyBlockJoins(sql) : blockJoins(sql)} WHERE b.id=${blockId}`;
    let [origin] = await originOf(id, staff);
    if (!origin) {
      const now = await replacementFor(id);
      if (now === "gone") return Response.json({ error: "This block was replaced by a newer capture of its page, which has no such section", code: "GONE" }, { status: 410 });
      if (now) [origin] = await originOf(now.id);
    }
    if (!origin) return Response.json({ error: "Block not found", code: "NOT_FOUND" }, { status: 404 });

    // The page under all its addresses; the live capture is the one users may see pictured.
    const group = sql`SELECT g.id FROM pages g WHERE g.site_id=${origin.site_id} AND g.match_key=${origin.match_key}`;
    const [captures, matches, diffs, moving] = await Promise.all([
      sql`SELECT c.id, c.captured_at, c.desktop, c.mobile, EXISTS (SELECT 1 FROM pages g WHERE g.live_capture_id=c.id) AS live,
          (SELECT image_key FROM blocks WHERE capture_id=c.id AND viewport=${origin.viewport} AND image_key IS NOT NULL ORDER BY block_index LIMIT 1) AS any_key
        FROM captures c WHERE c.page_id IN (${group}) AND c.review_status='approved' ORDER BY c.captured_at DESC`,
      // One block per capture: same type first, then the nearest index, then the nearest position.
      sql`SELECT DISTINCT ON (b.capture_id) b.capture_id, ${blockColumns(sql)} FROM ${anyBlockJoins(sql)}
        WHERE c.page_id IN (${group}) AND c.review_status='approved' AND b.viewport=${origin.viewport}
        ORDER BY b.capture_id, (b.type_hint <> ${origin.type_hint}), abs(b.block_index - ${origin.block_index}), abs(b.top - ${origin.top})`,
      // The newest diff into each capture: a recapture is compared with what was live when it came in.
      sql`SELECT DISTINCT ON (to_capture_id) to_capture_id, added_block_count, removed_block_count, changed_block_count FROM capture_diffs
        WHERE page_id IN (${group}) ORDER BY to_capture_id, created_at DESC`,
      // Every block of each capture that moves (a hero video, a carousel, an FAQ opened), with where it starts on the
      // page: the full-page view plays them over the screenshot, as the page viewer does.
      sql`SELECT b.capture_id, b.top, ${blockColumns(sql)} FROM ${anyBlockJoins(sql)}
        WHERE c.page_id IN (${group}) AND c.review_status='approved' AND b.viewport=${origin.viewport} AND b.clip IS NOT NULL
        ORDER BY b.capture_id, b.block_index`,
    ]);
    const byCapture = new Map(matches.map((m) => [m.capture_id as string, m]));
    const diffBy = new Map(diffs.map((d) => [d.to_capture_id as string, d]));
    const clipsBy = new Map<string, (ReturnType<typeof toBlock> & { top: number })[]>();
    for (const r of moving) {
      const b = toBlock(r);
      if (!b.clip || typeof r.top !== "number") continue;
      const list = clipsBy.get(r.capture_id as string) ?? [];
      list.push({ ...b, top: r.top });
      clipsBy.set(r.capture_id as string, list);
    }

    const body: BlockHistory = {
      blockId: origin.id as string,
      page: { host: origin.host, url: origin.url, type: origin.type, title: origin.title },
      captures: captures.map((c) => {
        const m = byCapture.get(c.id), d = diffBy.get(c.id);
        // Only a block of the same type counts as "the same block" in another capture.
        const block = m && m.type_hint === origin.type_hint ? toBlock(m) : null;
        const diff = d ? { added: d.added_block_count, removed: d.removed_block_count, changed: d.changed_block_count } : null;
        // A capture a newer approval replaced: its date and what changed, no picture (staff see it all).
        if (!staff && c.live !== true) return { capturedAt: (c.captured_at as Date).toISOString(), fullPage: null, block: null, diff, withheld: true as const };
        const shot = (origin.viewport === "mobile" ? c.mobile : c.desktop) as ViewportShot;
        const parts = shotsOf(shot, c.id as string);
        return {
          capturedAt: (c.captured_at as Date).toISOString(),
          fullPage: parts?.[0] ?? fullPageSrc(c.any_key, shot),
          ...(parts && parts.length > 1 ? { fullPageParts: parts } : {}),
          ...(clipsBy.has(c.id as string) ? { clips: clipsBy.get(c.id as string) } : {}),
          block,
          diff,
        };
      }),
    };
    return Response.json(body);
  } catch (error) { return apiError(error); }
}
