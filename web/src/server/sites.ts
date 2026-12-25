import type { Store } from "@/contracts/store";
import type { SiteProfile } from "@/contracts/api";
import { database, limited, pgArray } from "@/server/db";
import { NAMED, rowName } from "@/server/page-named";
import { versioned } from "@/lib/image-version";
import { flowOrder, type FlowOrder } from "@/lib/flows";
import { publicTier } from "@/lib/design-rating";
import { brandName } from "@/lib/brand";
import { WATCH_SOURCE } from "@/lib/watch";

type Sql = ReturnType<typeof database>;

/** Where Blimp knows a store from, as the site may say it: not that Watch brought it in. */
export const sourcesOf = (r: Record<string, unknown>) => (r.sources as string[]).filter((s) => s !== WATCH_SOURCE);

/** A `sites` row as the Store the contract describes. `n` is the row's place in its list. */
export function toStore(r: Record<string, unknown>, n = 1): Store {
  return {
    n, host: r.host as string, brand: brandName((r.brand as string | null) ?? (r.host as string), r.title as string | null), title: r.title as string | null,
    platform: r.platform as string | null, builder: r.builder as string | null, theme: r.theme_name as string | null,
    themeVersion: r.theme_version as string | null, currency: r.currency as string | null, country: r.country as string | null,
    industry: r.industry as string, industryScore: r.industry_score as number, apps: r.apps as string[],
    collections: null, rank: r.rank as number | null, mentions: r.mentions as number, sources: sourcesOf(r),
    validatedAt: (r.validated_at as Date | null)?.toISOString?.() ?? null,
    ...(publicTier(r.design_tier as number | null) ? { designTier: publicTier(r.design_tier as number | null)! } : {}),
  };
}

/**
 * The order the design rating puts stores in (migration 0028, lib/design-rating.ts tierOrder): 4, 3,
 * not rated yet, 2, 1. Over a `sites` row under `alias`. Sort by it, then by what the list sorted by before.
 */
export const TIER_ORDER = (sql: Sql, alias = "sites") =>
  sql`(CASE ${sql(alias)}.design_tier WHEN 4 THEN 1 WHEN 3 THEN 2 WHEN 2 THEN 4 WHEN 1 THEN 5 ELSE 3 END)`;

/**
 * A full-page shot as the site can load it: the thumbnail the image pipeline
 * uploaded (600px wide, the top of the page), which is what the previews show
 * (object-cover, from the top). The viewport's `file` is a path on the capture
 * machine ("desktop.jpg") and the full image may be split into slices, so
 * neither is usable here. Null without an upload: the preview stacks the blocks.
 */
export const shotOf = (viewport: { image?: { thumbnail?: string | null } | null } | null | undefined, captureId?: string) =>
  versioned(viewport?.image?.thumbnail, captureId) ?? null;

/**
 * A store users may see, over a `sites` row under `alias`: one with a page that is live, or one never
 * captured at all (the ranked list holds stores the crawler has not reached, shown with no pages as
 * before). What it leaves out is a store whose every capture still waits in /review/incoming, or
 * was rejected or taken down (migration 0026): a new store is not announced by an empty card before
 * anyone approved a page of it, and a store taken off the site is off its lists too. It also leaves out a store
 * never captured that is only there because Watch checks it (WATCH_SOURCE): to list it would tell that someone asked
 * for it. Watch itself may still check it (watch_allowed(), migration 0064).
 */
export const STORE_SHOWN = (sql: Sql, alias = "sites") => sql`(EXISTS (SELECT 1 FROM pages vp WHERE vp.site_id=${sql(alias)}.id AND vp.live_capture_id IS NOT NULL)
  OR (NOT ${WATCH_SOURCE}=ANY(${sql(alias)}.sources) AND NOT EXISTS (SELECT 1 FROM pages vp JOIN captures vc ON vc.page_id=vp.id WHERE vp.site_id=${sql(alias)}.id)))`;

/** A capture's viewport as the importer stores it, once the image pipeline has run (viewportWithImage in platform/src/import.ts). */
export type StoredViewport = {
  image?: { src?: string | null; width?: number; height?: number; thumbnail?: string | null; slices?: { index: number; src: string; width: number; height: number }[] | null } | null;
} | null;

/**
 * The files of a viewport's full-page screenshot, top to bottom, with their
 * pixel sizes: one WebP, or its slices when the page is taller than WebP
 * allows. Null when the pipeline has not uploaded one.
 */
export function shotsOf(viewport: StoredViewport, captureId?: string): { src: string; w: number; h: number }[] | null {
  const image = viewport?.image;
  if (!image) return null;
  // Marked with the capture, as block images are (versioned in server/blocks.ts): an older capture's
  // full page may live at the same address, still cached in the browser.
  const slices = (image.slices ?? []).filter((s) => s?.src && s.width > 0 && s.height > 0);
  if (slices.length > 0) return [...slices].sort((a, b) => a.index - b.index).map((s) => ({ src: versioned(s.src, captureId), w: s.width, h: s.height }));
  return image.src && image.width && image.height ? [{ src: versioned(image.src, captureId), w: image.width, h: image.height }] : null;
}

declare global {
  // On globalThis: one order for every copy of this module Next.js loads.
  var sectionaryFlowOrder: { at: number; order: Promise<FlowOrder> } | undefined;
}

/** How long one order serves every page of the Flows index: a visitor scrolling down reads pages cut from the same list. */
const FLOW_ORDER_MS = 5 * 60_000;

/**
 * Every captured store in Flows order, with the index's counts (lib/flows.ts).
 * One query over every page's live capture (its newest approved one), far lighter than the pages
 * themselves: it reads which page types have a shot to show (shotOf, above)
 * and nothing else. A store with no approved capture has no flow and is left out.
 */
export function siteFlowOrder(sql: Sql): Promise<FlowOrder> {
  const kept = globalThis.sectionaryFlowOrder;
  if (kept && Date.now() - kept.at < FLOW_ORDER_MS) return kept.order;
  const order = (async () => {
    const rows = await sql`SELECT s.id, s.host, s.brand, s.rank, s.design_tier, string_agg(DISTINCT p.type, ',') FILTER (WHERE c.shown) AS shown
      FROM sites s JOIN pages p ON p.site_id=s.id
      JOIN LATERAL (SELECT coalesce(NULLIF(desktop->'image'->>'thumbnail',''), NULLIF(mobile->'image'->>'thumbnail','')) IS NOT NULL AS shown
        FROM captures WHERE id=p.live_capture_id) c ON true
      GROUP BY s.id`;
    return flowOrder(rows.map((r) => ({
      id: r.id as string, host: r.host as string, brand: (r.brand as string | null) ?? (r.host as string), rank: r.rank as number | null,
      tier: (r.design_tier as number | null) ?? null,
      shown: ((r.shown as string | null) ?? "").split(",").filter(Boolean),
    })));
  })();
  globalThis.sectionaryFlowOrder = { at: Date.now(), order };
  // A failed query is not kept: the next request asks again.
  order.catch(() => {
    if (globalThis.sectionaryFlowOrder?.order === order) globalThis.sectionaryFlowOrder = undefined;
  });
  return order;
}

/** Every page of these sites at its live capture (the newest approved one), with full-page shots and block counts, keyed by site id. A page with nothing approved is left out. */
export async function latestPages(sql: Sql, siteIds: string[]): Promise<Map<string, SiteProfile["pages"]>> {
  const rows = siteIds.length
    ? await limited(sql`SELECT p.site_id,p.url,p.type,p.title,${NAMED(sql)} AS named,c.id AS capture_id,c.captured_at,c.desktop,c.mobile,
        (SELECT count(*)::int FROM blocks b WHERE b.capture_id=c.id) AS blocks
        FROM pages p JOIN captures c ON c.id=p.live_capture_id
        WHERE p.site_id=ANY(${pgArray(siteIds)}::uuid[]) ORDER BY p.type,p.url`)
    : [];
  const bySite = new Map<string, SiteProfile["pages"]>();
  for (const p of rows) {
    const list = bySite.get(p.site_id) ?? [];
    const named = rowName({ url: p.url, type: p.type, title: p.title, named: p.named });
    list.push({ url: p.url, type: p.type, ...(named && { name: named.name }), title: p.title, capturedAt: p.captured_at.toISOString(),
      desktop: shotOf(p.desktop, p.capture_id), mobile: shotOf(p.mobile, p.capture_id), blocks: p.blocks });
    bySite.set(p.site_id, list);
  }
  return bySite;
}
