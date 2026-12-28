import { anyBlockJoins, blockColumns, toBlock, UUID } from "@/server/blocks";
import { database, pgArray } from "@/server/db";
import { rebuildDesignSoon } from "@/server/design-rebuild";
import { approveCapture, carriedLine, settleRetakes } from "@/server/recapture";
import { OVERDUE_DAYS, openRetake, ReviewError, type Reviewer } from "@/server/reviews";
import { shotOf, shotsOf, type StoredViewport } from "@/server/sites";
import { contentChanged } from "@/server/content-version";
import { failedRetakes } from "@/server/retake-jobs";
import { NAMED, rowName } from "@/server/page-named";
import { isIssue, takedownChecks, type CaptureKey, type ReviewCheck } from "@/lib/review-rules";
import { widthMissing } from "@/lib/capture-failure";
import { BULK_PAGES } from "@/lib/incoming";
import { versionShot } from "@/lib/ab-tests";
import type {
  BulkOutcome, CaptureStatus, IncomingAbPicture, IncomingCut, IncomingDetail, IncomingFinding, IncomingOutcome, IncomingPage, IncomingPile, IncomingRun, IncomingStore, IncomingSummary, IncomingView,
} from "@/lib/incoming";

// Incoming approval (block-review brief section 8, migration 0026). The importer writes every new
// capture as 'pending'; nothing of it is shown until a staff member approves it here. The routes
// under /api/reviews/incoming call these after the staff check (server/staff.ts).
//
// The unit is the capture: one page of one harvest, with all its blocks. A page goes live whole or
// not at all. Nothing here removes a block from its page, and nothing is deleted: a rejected capture
// keeps its rows and is simply never shown.
//
// What "live" means is not decided here: the database keeps pages.live_capture_id (the newest
// approved capture of each page), and a status only ever changes through set_capture_status().

type Sql = ReturnType<typeof database>;
type Person = Extract<Reviewer, { kind: "person" }>;

/** A flag nobody has decided waits on one of the capture's blocks (the capture rules', or a person's). Over alias `c`. */
const FOUND = (sql: Sql) => sql`EXISTS (SELECT 1 FROM blocks fb JOIN block_reviews fr ON fr.block_id=fb.id
  WHERE fb.capture_id=c.id AND fr.status='open' AND fr.action<>'retake')`;
/** An AI review was not sure of one of its blocks: a middle score, or passed to a person. */
const UNSURE = (sql: Sql) => sql`EXISTS (SELECT 1 FROM blocks ub JOIN block_reviews ur ON ur.block_id=ub.id
  WHERE ub.capture_id=c.id AND ur.reviewer_kind='agent' AND ur.action<>'retake' AND (ur.status='needs_person' OR (ur.score=3 AND ur.status<>'rejected')))`;
/** A capture with no blocks at all is a failed one, whatever else was found. */
const EMPTY = (sql: Sql) => sql`NOT EXISTS (SELECT 1 FROM blocks eb WHERE eb.capture_id=c.id)`;
const PILE = (sql: Sql) => sql`CASE WHEN ${FOUND(sql)} OR ${EMPTY(sql)} THEN 'problems' WHEN ${UNSURE(sql)} THEN 'unsure' ELSE 'clean' END`;
/**
 * The capture is the crawler's answer to a retake of its page that nobody has judged yet: the importer closed the
 * retake when this capture came in, and settleRetakes (server/recapture.ts) has not given it an outcome. These come
 * first in Incoming, so a retake's result is looked at while it is fresh. Over aliases `c`, `p` and `s`.
 */
const RETAKEN = (sql: Sql) => sql`EXISTS (SELECT 1 FROM block_reviews rr WHERE rr.action='retake' AND rr.status='applied' AND rr.resolved_by='import'
  AND rr.capture_key->>'host'=s.host AND rr.capture_key->>'url'=p.url AND rr.created_at < c.captured_at AND rr.outcome IS NULL AND rr.answer_capture_id IS NULL)`;

const iso = (v: unknown) => (v ? new Date(v as string | Date).toISOString() : null);
const day = (v: unknown) => (iso(v) ?? "").slice(0, 10);
const text = (v: unknown, max = 2000) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** How much waits, how old it is, run by run: asked after every decision. */
export async function incomingSummary(): Promise<IncomingSummary> {
  const sql = database();
  const [rows, [{ behind }]] = await Promise.all([
    sql`WITH w AS (
        SELECT c.created_at, coalesce(c.import_run, '') AS run, p.site_id, ${PILE(sql)} AS pile, ${RETAKEN(sql)} AS retaken
        FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE c.review_status='pending')
      SELECT run, count(*)::int AS pages, count(DISTINCT site_id)::int AS stores,
        count(*) FILTER (WHERE pile='problems')::int AS problems, count(*) FILTER (WHERE pile='unsure')::int AS unsure, count(*) FILTER (WHERE pile='clean')::int AS clean,
        count(*) FILTER (WHERE retaken)::int AS retaken,
        min(created_at) AS since, count(*) FILTER (WHERE created_at < now() - make_interval(days => ${OVERDUE_DAYS}))::int AS overdue
      FROM w GROUP BY run ORDER BY min(created_at)`,
    // Stores whose design profile and benchmarks have not caught up with an approval yet (design_stale, migration 0027).
    sql`SELECT count(*)::int AS behind FROM design_stale`,
  ]);
  // They rebuild by themselves after an approval; a server restarted since then picks the list up again here.
  if (behind > 0) rebuildDesignSoon();
  const runs: IncomingRun[] = rows.map((r) => ({ run: r.run as string, pages: r.pages, stores: r.stores, problems: r.problems, unsure: r.unsure, clean: r.clean, retaken: r.retaken, since: iso(r.since)!, overdue: r.overdue }));
  const sum = (key: "pages" | "problems" | "unsure" | "clean" | "retaken" | "overdue") => runs.reduce((n, r) => n + r[key], 0);
  return { waiting: sum("pages"), problems: sum("problems"), unsure: sum("unsure"), clean: sum("clean"), retaken: sum("retaken"), oldest: runs[0]?.since ?? null, overdue: sum("overdue"),
    overdueDays: OVERDUE_DAYS, runs, designBehind: behind as number };
}

/** The captures as cards, in the order asked for. */
async function pagesOf(sql: Sql, ids: string[]): Promise<IncomingPage[]> {
  if (!ids.length) return [];
  const [rows, found, diffs] = await Promise.all([
    sql`SELECT c.id, c.captured_at, c.created_at, c.import_run, c.review_status, c.reviewed_by, c.reviewed_at, c.review_note, c.desktop, c.mobile,
        p.url, coalesce(c.incoming->'page'->>'type', p.type) AS type, coalesce(c.incoming->'page'->>'title', p.title) AS title, s.host, ${NAMED(sql)} AS named,
        (SELECT count(*)::int FROM blocks b WHERE b.capture_id=c.id) AS blocks, ${PILE(sql)} AS pile, p.live_capture_id=c.id AS is_live,
        c.review_status='pending' AND ${RETAKEN(sql)} AS retaken,
        l.id AS live_id, l.captured_at AS live_at, l.desktop AS live_desktop, l.mobile AS live_mobile,
        (SELECT count(*)::int FROM blocks b WHERE b.capture_id=l.id) AS live_blocks
      FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
      -- What users see of the page now: its live capture, or that of the same page under another address (migration 0045), which approving this one replaces too.
      LEFT JOIN LATERAL (SELECT o.live_capture_id FROM pages o WHERE o.site_id=p.site_id AND o.match_key=p.match_key AND o.live_capture_id IS NOT NULL
        ORDER BY (o.id=p.id) DESC LIMIT 1) g ON true
      LEFT JOIN captures l ON l.id=g.live_capture_id AND l.id<>c.id
      WHERE c.id=ANY(${pgArray(ids)}::uuid[])`,
    sql`SELECT b.capture_id, r.id, r.block_id, r.issue, r.comment, r.reviewer_label, r.status FROM block_reviews r JOIN blocks b ON b.id=r.block_id
      WHERE b.capture_id=ANY(${pgArray(ids)}::uuid[]) AND r.action<>'retake'
        AND (r.status IN ('open', 'needs_person') OR (r.reviewer_kind='agent' AND r.score=3 AND r.status<>'rejected'))
      ORDER BY b.viewport, b.block_index, r.created_at LIMIT 2000`,
    sql`SELECT DISTINCT ON (to_capture_id) to_capture_id, from_capture_id, added_block_count, removed_block_count, changed_block_count
      FROM capture_diffs WHERE to_capture_id=ANY(${pgArray(ids)}::uuid[]) ORDER BY to_capture_id, created_at DESC`,
  ]);
  const findings = new Map<string, IncomingFinding[]>();
  for (const f of found) {
    const list = findings.get(f.capture_id as string) ?? [];
    list.push({ reviewId: f.id as string, blockId: (f.block_id as string | null) ?? null, issue: (f.issue as string | null) ?? null, comment: (f.comment as string | null) ?? null,
      by: f.reviewer_label as string, unsure: f.status !== "open" });
    findings.set(f.capture_id as string, list);
  }
  const diffBy = new Map(diffs.map((d) => [d.to_capture_id as string, d]));
  const byId = new Map(rows.map((r) => {
    const d = diffBy.get(r.id as string);
    const own = findings.get(r.id as string) ?? [];
    const named = rowName({ url: r.url, type: r.type, title: r.title, named: r.named });
    const page: IncomingPage = {
      id: r.id as string, host: r.host as string, url: r.url as string, type: r.type as string, name: named?.name ?? null, nameSource: named?.source ?? null, title: (r.title as string | null) ?? null,
      capturedAt: iso(r.captured_at)!, importedAt: iso(r.created_at)!, run: (r.import_run as string | null) ?? null,
      status: r.review_status as CaptureStatus, pile: r.pile as IncomingPile, retaken: r.retaken === true,
      findings: r.blocks === 0 ? [{ reviewId: null, blockId: null, issue: "blank", comment: "No blocks were captured on this page.", by: "incoming check", unsure: false }, ...own] : own,
      blocks: r.blocks as number, desktop: shotOf(r.desktop as StoredViewport, r.id as string), mobile: shotOf(r.mobile as StoredViewport, r.id as string), isLive: r.is_live === true,
      live: r.live_id ? { id: r.live_id as string, capturedAt: iso(r.live_at)!, blocks: r.live_blocks as number, desktop: shotOf(r.live_desktop as StoredViewport, r.live_id as string), mobile: shotOf(r.live_mobile as StoredViewport, r.live_id as string) } : null,
      // Counted against the capture that was live at import: only said while that one still is.
      diff: d && r.live_id && d.from_capture_id === r.live_id ? { added: d.added_block_count as number, removed: d.removed_block_count as number, changed: d.changed_block_count as number } : null,
      reviewedBy: (r.reviewed_by as string | null) ?? null, reviewedAt: iso(r.reviewed_at), reviewNote: (r.review_note as string | null) ?? null,
    };
    return [page.id, page] as const;
  }));
  return ids.map((id) => byId.get(id)).filter((p): p is IncomingPage => Boolean(p));
}

export type IncomingQuery = { status?: CaptureStatus; run?: string; pile?: IncomingPile; host?: string; limit?: number; offset?: number;
  /** Only the pages back from a retake nobody has judged yet, whatever their pile (waiting pages only). */
  back?: boolean };

/**
 * Captures grouped by store, a page of stores at a time: the waiting ones (the default), or what was
 * decided in the last fortnight under another status, newest decision first, so a mistake is found
 * and taken back. `run` keeps one harvest run, `pile` one of the three piles, `host` one store, `back` the pages
 * back from a retake. Waiting pages back from a retake come first.
 * `total` counts stores, `pages` the captures behind them.
 */
export async function incomingList(q: IncomingQuery): Promise<{ items: IncomingStore[]; total: number; pages: number }> {
  const sql = database();
  const status = q.status ?? "pending";
  const host = q.host?.trim().toLowerCase() || null;
  const light = await sql`SELECT c.id, s.host, ${PILE(sql)} AS pile, ${status === "pending" ? sql`${RETAKEN(sql)}` : sql`false`} AS retaken
    FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
    WHERE c.review_status=${status}
      ${status === "pending" ? sql`` : sql`AND c.reviewed_by IS DISTINCT FROM 'migration 26' AND c.reviewed_at > now() - interval '14 days'`}
      ${q.run != null ? sql`AND coalesce(c.import_run, '')=${q.run}` : sql``} ${host ? sql`AND s.host=${host}` : sql``}
    ORDER BY ${status === "pending" ? sql`s.host` : sql`c.reviewed_at DESC`}, array_position(ARRAY['home', 'collection', 'product', 'cart']::text[], p.type) NULLS LAST, p.url
    LIMIT 20000`;
  const piled = q.back ? light.filter((r) => r.retaken === true) : q.pile ? light.filter((r) => r.pile === q.pile) : light;
  // Pages back from a retake first, and the stores they belong to: the rest keeps the order asked for.
  const kept = [...piled.filter((r) => r.retaken === true), ...piled.filter((r) => r.retaken !== true)];
  const hosts: string[] = [];
  const idsOf = new Map<string, string[]>();
  for (const r of kept) {
    const h = r.host as string;
    if (!idsOf.has(h)) { idsOf.set(h, []); hosts.push(h); }
    idsOf.get(h)!.push(r.id as string);
  }
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 12), 1), 50), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const shown = hosts.slice(offset, offset + limit);
  if (!shown.length) return { items: [], total: hosts.length, pages: kept.length };
  const [pages, stores] = await Promise.all([
    pagesOf(sql, shown.flatMap((h) => idsOf.get(h)!)),
    sql`SELECT s.host, s.brand, NOT EXISTS (SELECT 1 FROM pages o WHERE o.site_id=s.id AND o.live_capture_id IS NOT NULL) AS new_store
      FROM sites s WHERE s.host=ANY(${pgArray(shown)}::text[])`,
  ]);
  const storeOf = new Map(stores.map((s) => [s.host as string, s]));
  return {
    items: shown.map((h) => ({ host: h, brand: (storeOf.get(h)?.brand as string | null) ?? h, newStore: storeOf.get(h)?.new_store === true, pages: pages.filter((p) => p.host === h) })),
    total: hosts.length, pages: kept.length,
  };
}

/** What a takedown of this capture would warn about (lib/review-rules.ts): only the live capture of a page takes anything down. */
async function takedownOf(sql: Sql, c: { id: string; page_id: string; site_id: string; host: string; type: string; live_capture_id: string | null }): Promise<ReviewCheck[]> {
  if (c.live_capture_id !== c.id) return [];
  // An older approved capture of the page, under this address or another one of the same page (pages.match_key, migration 0045), shows again.
  const [f] = await sql`SELECT
    EXISTS (SELECT 1 FROM pages me JOIN pages g ON g.site_id=me.site_id AND g.match_key=me.match_key JOIN captures o ON o.page_id=g.id
      WHERE me.id=${c.page_id} AND o.id<>${c.id} AND o.review_status='approved') AS fallback,
    EXISTS (SELECT 1 FROM pages o WHERE o.site_id=${c.site_id} AND o.id<>${c.page_id} AND o.live_capture_id IS NOT NULL) AS other_pages`;
  return takedownChecks({ host: c.host, pageType: c.type, live: true, fallback: f.fallback === true, otherPages: f.other_pages === true });
}

/** One capture in full: the page's screenshot at both widths with the block cuts over it, and beside it what users see of the page now. */
export async function incomingDetail(id: string): Promise<IncomingDetail | null> {
  if (!UUID.test(id)) return null;
  const sql = database();
  const [page] = await pagesOf(sql, [id]);
  if (!page) return null;
  const ids = [id, ...(page.live ? [page.live.id] : [])];
  const [captures, cuts, [site], shots] = await Promise.all([
    sql`SELECT c.id, c.desktop, c.mobile, c.page_id, p.site_id, p.type, p.live_capture_id, s.host FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
      WHERE c.id=ANY(${pgArray(ids)}::uuid[])`,
    // Each cut with its block as the app shows it (picture, thumbnail, clip), for the block by block compare.
    sql`SELECT ${blockColumns(sql)}, b.capture_id, b.block_index, b.top, b.height AS cut_height, coalesce(b.block_type, b.type_hint) AS type, b.wall_hidden,
        (SELECT r.issue FROM block_reviews r WHERE r.block_id=b.id AND r.status IN ('open', 'needs_person') AND r.action<>'retake' ORDER BY r.created_at LIMIT 1) AS issue,
        EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=b.id AND r.status IN ('open', 'needs_person') AND r.action<>'retake') AS flagged
      FROM ${anyBlockJoins(sql)} WHERE b.capture_id=ANY(${pgArray(ids)}::uuid[]) ORDER BY b.viewport, b.block_index`,
    sql`SELECT s.brand, NOT EXISTS (SELECT 1 FROM pages o WHERE o.site_id=s.id AND o.live_capture_id IS NOT NULL) AS new_store FROM sites s WHERE s.host=${page.host}`,
    // The crawler's pictures of A/B test versions made in this capture: the view does not ask for an approved capture.
    sql`SELECT x.block_id, b.block_index, b.viewport, x.test_id, x.variation_id, x.captured, x.image_key, x.thumbnail_key, x.image_width, x.image_height, t.variations
      FROM ab_version_shots_shown x JOIN blocks b ON b.id=x.block_id JOIN ab_tests_shown t ON t.id=x.test_id
      WHERE b.capture_id=${id} ORDER BY b.viewport, x.test_id, b.block_index`,
  ]);
  const abPictures: IncomingAbPicture[] = shots.flatMap((r) => {
    const shot = versionShot(r);
    if (!shot?.viewport) return [];
    const named = (Array.isArray(r.variations) ? r.variations : []).find((v: unknown) => typeof v === "object" && v !== null && (v as { id?: unknown }).id === shot.variationId) as { name?: unknown; control?: unknown } | undefined;
    return [{
      testId: shot.testId, variationId: shot.variationId, version: typeof named?.name === "string" ? named.name : "", control: named?.control === true, captured: shot.captured,
      viewport: shot.viewport, blockId: shot.blockId, blockIndex: shot.blockIndex, src: shot.src, thumb: shot.thumb, w: shot.width, h: shot.height,
    }];
  });
  const view = (captureId: string, viewport: "desktop" | "mobile"): IncomingView => {
    const c = captures.find((x) => x.id === captureId);
    const stored = (c?.[viewport] ?? null) as (StoredViewport & { fullHeight?: number; error?: string }) | null;
    const own: IncomingCut[] = cuts.filter((b) => b.capture_id === captureId && b.viewport === viewport).map((b) => ({
      id: b.id as string, index: b.block_index as number, top: b.top as number, height: b.cut_height as number, type: b.type as string,
      hidden: b.wall_hidden === true, issue: (b.issue as string | null) ?? null, flagged: b.flagged === true, block: toBlock(b),
    }));
    const cut = own.reduce((max, b) => Math.max(max, b.top + b.height), 0);
    const full = Number(stored?.fullHeight);
    const fullHeight = Math.max(Number.isFinite(full) ? full : 0, cut) || null;
    // A width the crawler could not capture keeps its error (src/capture-page.ts): the panel says why it is empty.
    return { shots: shotsOf(stored, captureId), fullHeight, cuts: own, missing: fullHeight ? null : widthMissing(viewport, typeof stored?.error === "string" ? stored.error : null) };
  };
  const mine = captures.find((x) => x.id === id)!;
  return {
    page, brand: (site?.brand as string | null) ?? page.host, newStore: site?.new_store === true,
    desktop: view(id, "desktop"), mobile: view(id, "mobile"), abPictures,
    liveViews: page.live ? { desktop: view(page.live.id, "desktop"), mobile: view(page.live.id, "mobile") } : null,
    takedown: await takedownOf(sql, { id, page_id: mine.page_id as string, site_id: mine.site_id as string, host: mine.host as string, type: mine.type as string, live_capture_id: (mine.live_capture_id as string | null) ?? null }),
  };
}

const said = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" ");

/**
 * A decision on a capture:
 *   approve  it may be shown; the newest approved capture of its page is what users see
 *   reject   never shown (a reason is required)
 *   retake   never shown, and its page goes on the crawler's list with the reason (npm run retakes)
 *   reopen   a rejected capture, or one sent for a retake, goes back in the pile
 *
 * Rejecting or retaking the capture users see takes the page down. With an older approved capture
 * that one shows again; without one the checks in lib/review-rules.ts (takedownChecks) apply, and
 * the ones that need it throw CONFIRM_REQUIRED until `confirm` names them. What was warned and
 * overridden is written on the capture with who decided and why.
 */
export async function decideCapture(by: Person, id: string, input: Record<string, unknown>): Promise<IncomingOutcome> {
  if (!UUID.test(id)) throw new ReviewError("No such capture.", 404, "NOT_FOUND");
  const decision = input.decision;
  if (decision !== "approve" && decision !== "reject" && decision !== "retake" && decision !== "reopen") throw new ReviewError("Unknown decision.", 400, "BAD_REQUEST");
  const note = text(input.note) || null;
  const confirmed = Array.isArray(input.confirm) ? input.confirm.filter((c): c is string => typeof c === "string") : [];
  const sql = database();
  // Whether users see something else now: a capture made live, or the live one taken down.
  let shown = false;
  const out = await sql.begin(async (tx): Promise<IncomingOutcome> => {
    const [first] = await tx`SELECT page_id FROM captures WHERE id=${id}`;
    if (!first) throw new ReviewError("No such capture.", 404, "NOT_FOUND");
    // One decision at a time per page (approveCapture takes the same lock; it is held to the end of this transaction).
    await tx`SELECT pg_advisory_xact_lock(hashtext(${first.page_id as string}::text))`;
    // And per store: a decision here can move other pages of it (the same page under other addresses, migration 0045; older
    // pages of the same type, migration 0046). approveCapture takes the same lock.
    await tx`SELECT pg_advisory_xact_lock(hashtext('store ' || p.site_id::text)) FROM pages p WHERE p.id=${first.page_id as string}`;
    const [c] = await tx`SELECT c.id, c.page_id, c.review_status, c.review_note, c.captured_at, p.live_capture_id, p.url, p.site_id,
        coalesce(c.incoming->'page'->>'type', p.type) AS type, s.host
      FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE c.id=${id}`;
    const was = c.review_status as CaptureStatus;
    const isLive = c.live_capture_id === c.id;

    if (decision === "approve") {
      if (was === "approved") return { id, status: was, was, live: isLive, note: "It was already approved.", checks: [] };
      const done = (await approveCapture(tx, id, { label: by.label, id: by.id }, note))!;
      shown = done.live;
      const carried = carriedLine(done.carried);
      return { id, status: "approved", was, live: done.live, checks: [], note: said([
        done.live ? "Approved: this is what users see of the page now." : "Approved. A newer approved capture of this page is the one users see.",
        done.replaced && (done.replacedUrl ? `It replaces the capture that was shown under ${done.replacedUrl}, which is not shown any more.` : "It replaces the capture that was shown."),
        // A newer crawl's page replaces the store's older pages of its type (migration 0046).
        done.retired.length > 0 && `The store's older ${c.type as string} page${done.retired.length === 1 ? "" : "s"} from an earlier crawl ${done.retired.length === 1 ? "is" : "are"} not shown any more: ${done.retired.join(", ")}.`,
        carried && `${carried[0].toUpperCase()}${carried.slice(1)}.`,
        done.boards > 0 && `${done.boards} board item${done.boards === 1 ? "" : "s"} saved on the replaced blocks now hold${done.boards === 1 ? "s" : ""} the blocks in their place.`,
        // A retake that worked teaches its store (migration 0030, recapture.ts keepRecipe).
        done.learned && "Its retake worked, so the store keeps that retake's recipe for its pages of this type (npm run recipes).",
      ]) };
    }

    if (decision === "reopen") {
      if (was !== "rejected" && was !== "retake") throw new ReviewError("Only a rejected capture, or one sent for a retake, can be put back.", 400, "BAD_REQUEST");
      await tx`SELECT set_capture_status(${id}::uuid, 'pending', ${by.label}::text, ${by.id}::uuid, NULL)`;
      // The retakes it answered are undecided again (migration 0029).
      await settleRetakes(tx, id, "reopened");
      // The retake this capture's decision opened, if the crawler has not answered it.
      const closed = was === "retake" ? (await tx`UPDATE block_reviews SET status='rejected', resolved_by=${by.label}, resolved_by_id=${by.id}, resolved_at=now(),
          resolution_note='Withdrawn: the capture was put back in Incoming.', updated_at=now()
        WHERE action='retake' AND status IN ('open', 'needs_person') AND capture_key->>'host'=${c.host as string} AND capture_key->>'url'=${c.url as string} AND comment IS NOT DISTINCT FROM ${(c.review_note as string | null) ?? null}`).count : 0;
      return { id, status: "pending", was, live: false, checks: [], note: said(["Back in Incoming, waiting for a decision.", closed > 0 && "Its page retake was withdrawn."]) };
    }

    // reject, retake
    if (!note) throw new ReviewError(decision === "retake" ? "Say what the crawler should do differently: a retake needs a reason." : "Say why: a rejection needs a reason.", 400, "BAD_REQUEST");
    if (was === decision || (decision === "reject" && was === "rejected")) return { id, status: was, was, live: false, note: "Nothing changed: it was already decided that way.", checks: [] };
    const checks = await takedownOf(tx as unknown as Sql, { id, page_id: c.page_id as string, site_id: c.site_id as string, host: c.host as string, type: c.type as string, live_capture_id: (c.live_capture_id as string | null) ?? null });
    const unconfirmed = checks.filter((k) => k.confirm && !confirmed.includes(k.code));
    if (unconfirmed.length) throw new ReviewError(unconfirmed.map((k) => k.message).join(" "), 409, "CONFIRM_REQUIRED", checks);
    const recorded = checks.map((k) => (k.confirm ? { ...k, overridden: true } : k));
    const status: CaptureStatus = decision === "retake" ? "retake" : "rejected";
    // The store's other pages not shown now: taking down a newer crawl's page brings back its older pages of that type (migration 0046).
    const hiddenBefore = isLive ? await tx`SELECT p.id, p.url FROM pages p JOIN pages me ON me.id=${c.page_id as string}
        WHERE p.site_id=me.site_id AND p.match_key<>me.match_key AND p.live_capture_id IS NULL` : [];
    await tx`SELECT set_capture_status(${id}::uuid, ${status}::text, ${by.label}::text, ${by.id}::uuid, ${note}::text, ${JSON.stringify(recorded)}::text::jsonb)`;
    shown = isLive;
    // A page retake this capture answered did not fix the page (migration 0029): the learner reads why.
    await settleRetakes(tx, id, decision === "retake" ? "retaken" : "rejected", note);
    // Who the retake waits for: the crawler, or a person when this page's retakes did not fix it before (migration 0030).
    let retake: "crawler" | "person" | "later" | null = null;
    let retried = false;
    if (decision === "retake") {
      retried = input.retake !== "later" && (await failedRetakes(tx, c.host as string, c.url as string)).length > 0;
      // The page goes on the crawler's list with the reviewer's words, as a page retake like any other (the Retakes pile, npm run retakes).
      const [b] = await tx`SELECT id, viewport, block_index, top, height, coalesce(block_type, type_hint) AS type FROM blocks
        WHERE capture_id=${id} ORDER BY (viewport='desktop') DESC, block_index LIMIT 1`;
      const key: CaptureKey = b
        ? { host: c.host as string, url: c.url as string, viewport: b.viewport as string, index: b.block_index as number, top: b.top as number, height: b.height as number, type: b.type as string }
        : { host: c.host as string, url: c.url as string, viewport: "desktop", index: 0, top: 0, height: 0, type: "page" };
      const opened = await openRetake(tx, by, { about: "page", said: true, blockId: (b?.id as string | undefined) ?? null, key, issue: isIssue(input.issue) ? input.issue : null, comment: note, parentId: null, later: input.retake === "later" });
      retake = opened ? (opened.status === "needs_person" ? "person" : opened.later ? "later" : "crawler") : null;
    }
    // What shows now: an older capture of the page, under this address or another one of the same page (migration 0045).
    const [back] = await tx`SELECT l.captured_at, g.url FROM pages me JOIN pages g ON g.site_id=me.site_id AND g.match_key=me.match_key
      JOIN captures l ON l.id=g.live_capture_id WHERE me.id=${c.page_id as string} LIMIT 1`;
    const restored = hiddenBefore.length
      ? (await tx`SELECT url FROM pages WHERE id = ANY(${hiddenBefore.map((r) => r.id as string)}::uuid[]) AND live_capture_id IS NOT NULL ORDER BY url`).map((r) => r.url as string)
      : [];
    return { id, status, was, live: false, checks: recorded, note: said([
      decision === "retake"
        ? retake === "crawler" ? "The full page was sent for a retake: it is on the crawler's list with your note."
          : retake === "later" ? "The full page was left for a retake: it waits in Retakes on Review (Start all, or 02:00 UTC), with your note."
          : retake === "person" ? "The full page was sent for a retake. Its earlier retakes did not fix it, so this one waits for a person in the review queue (Retakes waiting) before the crawler tries again."
          : retried ? "The full page already had a retake, which failed: your note was added to it and the crawler tries again now."
          : "The full page was already waiting for a retake: your note was added to it."
        : "Rejected.",
      !isLive ? "Nothing changed for users." : back ? `Taken down: the page shows its capture of ${day(back.captured_at)} again${back.url !== c.url ? ` (under ${back.url as string})` : ""}.` : "Taken down: the page is not shown until a new capture is approved.",
      restored.length > 0 && `The store's older ${c.type as string} page${restored.length === 1 ? "" : "s"} from an earlier crawl ${restored.length === 1 ? "is" : "are"} shown again: ${restored.join(", ")}.`,
    ]) };
  });
  // What users see changed: every server drops its cached lists, and the wall's set is rebuilt now (server/content-version.ts).
  if (shown) contentChanged(sql);
  // And it listed the store for its design profile and the benchmarks: rebuilt a little after the last approval (design-rebuild.ts).
  rebuildDesignSoon();
  return out;
}

/** How long after approving a person can take it back in one press. Later, each page is taken down with its reason (decideCapture). */
const UNDO_HOURS = 1;

/** The captures asked for, oldest first within a page (and its other addresses, pages.match_key), so the newest ends up live having replaced the rest. */
async function chosen(sql: Sql, input: unknown): Promise<string[]> {
  const ids = [...new Set(Array.isArray(input) ? input.filter((id): id is string => typeof id === "string" && UUID.test(id)) : [])];
  if (!ids.length) throw new ReviewError("Say which pages.", 400, "BAD_REQUEST");
  if (ids.length > BULK_PAGES) throw new ReviewError(`At most ${BULK_PAGES} pages at a time.`, 400, "BAD_REQUEST");
  return (await sql`SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
    WHERE c.id=ANY(${pgArray(ids)}::uuid[]) ORDER BY s.host, p.match_key, c.captured_at`).map((r) => r.id as string);
}

/** The locks approveCapture and decideCapture take, page then store, held to the end of the transaction. */
async function lockPage(tx: Sql, id: string): Promise<void> {
  await tx`SELECT pg_advisory_xact_lock(hashtext(c.page_id::text)) FROM captures c WHERE c.id=${id}`;
  await tx`SELECT pg_advisory_xact_lock(hashtext('store ' || p.site_id::text)) FROM captures c JOIN pages p ON p.id=c.page_id WHERE c.id=${id}`;
}

/**
 * Approve the pages ticked in the approve window: the "looks clean" pile of a store or a harvest run, after a look at
 * them. Only the ones named, and each is checked again as it is approved: one decided meanwhile, or on which something
 * was found since, is left as it is and said (`skipped`). Nothing else is approved.
 */
export async function approvePages(by: Person, input: Record<string, unknown>): Promise<BulkOutcome> {
  const sql = database();
  const out: BulkOutcome = { done: [], live: 0, retired: 0, skipped: [] };
  for (const id of await chosen(sql, input.ids)) {
    const why = await sql.begin(async (tx): Promise<string | null> => {
      await lockPage(tx as unknown as Sql, id);
      const [c] = await tx`SELECT c.review_status AS status, ${PILE(tx as unknown as Sql)} AS pile FROM captures c WHERE c.id=${id}`;
      if (c.status !== "pending") return c.status === "approved" ? "It was already approved." : "It was decided while you were looking.";
      if (c.pile !== "clean") return "Something was found on it: look at it first.";
      const done = (await approveCapture(tx, id, { label: by.label, id: by.id }, "Approved with other clean pages: nothing was found on it."))!;
      out.done.push(id);
      if (done.live) out.live++;
      out.retired += done.retired.length;
      return null;
    });
    if (why) out.skipped.push({ id, why });
  }
  if (out.live) contentChanged(sql);
  if (out.done.length) rebuildDesignSoon();
  return out;
}

/**
 * Take back an approval: the pages go back in Incoming, and users see what they saw before (the page's older approved
 * capture, the store's older pages it replaced, or no page). Only this person's own approvals of the last hour.
 * Flags that moved to the new capture's blocks when it was approved stay on them, as after any takedown, so such a page
 * comes back under "Problems found". Nothing that was hidden on the older capture shows again: its blocks stayed hidden.
 */
export async function undoApprovals(by: Person, input: Record<string, unknown>): Promise<BulkOutcome> {
  const sql = database();
  const out: BulkOutcome = { done: [], live: 0, retired: 0, skipped: [] };
  let shown = false;
  // The newest first: the reverse of how they went live.
  for (const id of (await chosen(sql, input.ids)).reverse()) {
    const why = await sql.begin(async (tx): Promise<string | null> => {
      await lockPage(tx as unknown as Sql, id);
      const [c] = await tx`SELECT c.page_id, c.review_status AS status, c.reviewed_by_id AS by_id, c.reviewed_at > now() - make_interval(hours => ${UNDO_HOURS}) AS recent, p.live_capture_id=c.id AS live
        FROM captures c JOIN pages p ON p.id=c.page_id WHERE c.id=${id}`;
      if (c.status !== "approved") return "It is not approved any more.";
      if (c.by_id !== by.id) return "Someone else approved it.";
      if (c.recent !== true) return "It was approved over an hour ago: take it down from the Approved tab.";
      await tx`SELECT set_capture_status(${id}::uuid, 'pending', ${by.label}::text, ${by.id}::uuid, NULL)`;
      // The retakes it answered are undecided again (migration 0029).
      await settleRetakes(tx, id, "reopened");
      // Boards go back to the blocks users see now (migration 0045).
      await tx`SELECT follow_board_items(${c.page_id as string}::uuid)`;
      if (c.live === true) shown = true;
      out.done.push(id);
      return null;
    });
    if (why) out.skipped.push({ id, why });
  }
  if (shown) contentChanged(sql);
  if (out.done.length) rebuildDesignSoon();
  return out;
}
