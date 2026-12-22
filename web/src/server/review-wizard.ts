// The guided review a store opens in from My day (lib/review-wizard.ts): what there is to walk through, and how far this
// person has got. It only reads. Every decision goes through the reviews' own routes (server/reviews.ts for a block,
// server/site-reviews.ts for a page's retake and the store's verdict), and the verdict is still what finishes the task.

import { LIVE, UUID } from "@/server/blocks";
import { database } from "@/server/db";
import { latestPages } from "@/server/sites";
import { walkOrder, type WizardBlock, type WizardPlan } from "@/lib/review-wizard";
import type { DayTaskStatus } from "@/lib/review-day";

/** More blocks than this on one store are left out, as in the list a store's blocks are chosen from (siteBlockList). */
const MAX_BLOCKS = 1000;

/**
 * One of this person's own tasks to judge a store, as its guided review walks it: the store's pages at the captures users
 * see, and under each its blocks that can show on the wall. A block this person has reviewed since the task was given is
 * `done`, and stays in the walk when that review took it off the wall, so the count does not shrink under them.
 * Null: no such task of theirs.
 */
export async function wizardPlan(me: string, taskId: string): Promise<WizardPlan | null> {
  if (!UUID.test(taskId)) return null;
  const sql = database();
  const [t] = await sql`SELECT t.id, t.status, t.site_id, t.created_at, s.host, coalesce(s.brand, s.host) AS brand
    FROM review_tasks t JOIN sites s ON s.id=t.site_id WHERE t.id=${taskId} AND t.user_id=${me} AND t.kind='site' AND t.status<>'replaced'`;
  if (!t) return null;
  // Theirs: a review they made that still stands, or someone else's flag that they decided.
  const mine = sql`EXISTS (SELECT 1 FROM block_reviews r WHERE (r.block_id=b.id OR b.id=ANY(r.applied_blocks)) AND (
      (r.reviewer_id=${me} AND r.status<>'rejected' AND r.created_at>=${t.created_at})
      OR (r.reviewer_id IS DISTINCT FROM ${me} AND r.resolved_by_id=${me} AND r.status IN ('applied', 'rejected') AND r.resolved_at>=${t.created_at})))`;
  const [pages, blocks, waiting] = [
    (await latestPages(sql, [t.site_id as string])).get(t.site_id as string) ?? [],
    await sql`SELECT * FROM (SELECT b.id, b.viewport, coalesce(b.block_type, b.type_hint) AS type, p.url, b.block_index, b.wall_hidden, ${mine} AS done
        FROM pages p JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id WHERE p.site_id=${t.site_id} AND ${LIVE(sql)}) x
      WHERE NOT x.wall_hidden OR x.done ORDER BY x.url, (x.viewport='desktop') DESC, x.block_index LIMIT ${MAX_BLOCKS}`,
    // The same rule a page's retake is refused by (retakeSite): one asked for a single block of the page does not count.
    await sql`SELECT DISTINCT r.capture_key->>'url' AS url FROM block_reviews r
      WHERE r.action='retake' AND r.status IN ('open', 'needs_person') AND r.about<>'block' AND r.capture_key->>'host'=${t.host as string}`,
  ];
  const asked = new Set(waiting.map((w) => w.url as string));
  return {
    task: { id: t.id as string, status: t.status as DayTaskStatus },
    host: t.host as string,
    brand: t.brand as string,
    pages: walkOrder(pages).map((p) => ({
      url: p.url, type: p.type, ...(p.name && { name: p.name }), title: p.title, desktop: p.desktop, mobile: p.mobile, retake: asked.has(p.url),
      blocks: blocks.filter((b) => b.url === p.url).map((b): WizardBlock => ({ id: b.id as string, viewport: b.viewport === "mobile" ? "mobile" : "desktop", type: b.type as string, done: b.done as boolean })),
    })),
  };
}
