import type postgres from "postgres";
import { LIVE as LIVE_CAPTURE, UUID } from "@/server/blocks";
import { database, limited, pgArray } from "@/server/db";
import { latestPages, toStore } from "@/server/sites";
import { NAMED, rowName } from "@/server/page-named";
import { contentChanged } from "@/server/content-version";
import { failedRetakes, retryFailed } from "@/server/retake-jobs";
import { ReviewError, type Reviewer } from "@/server/reviews";
import { afterAction, afterUndo, afterVerdict, dayOn } from "@/server/review-day-store";
import {
  cleanSiteReview, EXPLORE_WORDS, hiddenReason, isRetakeExplore, isSiteAction, isSiteIssue, isSiteVerdict, joinExplore, SITE_PICK, siteIssueLabel, siteVerdictLabel, WHOLE_SITE,
  type CaptureKey, type RetakeExplore, type ReviewStatus, type SiteAction, type SiteReviewRecord, type SiteVerdict,
} from "@/lib/review-rules";
import type { SiteBlock, SiteQueueItem, SiteQueueSource, SiteReviewOutcome, SiteState } from "@/lib/reviews";

// Reviews of whole sites (migration 0025). Staff flag a store from the Sites page or its profile,
// and say whether it is of value or what is wrong with it. The routes under /api/reviews/sites call
// these after the staff check (server/staff.ts); the lists and the rules are in lib/review-rules.ts.
//
// A verdict is a record. Two actions do something, and both are written as block reviews, so the
// rest of the app (the Hidden pile, bringing a block back, the crawler's retakes) sees them:
//   hide     takes every block of the site off the wall, as one block_reviews row with scope
//            'site'. The site keeps its page under Sites and its blocks stay on their pages.
//            Given a list of blocks, it hides only those: a block review each, as if each had
//            been hidden on its own, and the site itself is not "hidden".
//   retake   asks for every page of the site to be captured again, a page retake each. Or, with `explore`
//            (RETAKE_REACH), for pages it does not have yet: one retake of its home page that the crawler
//            follows to more shop pages, landing pages or both (exploreSite).
// Both are undone exactly; nothing is deleted.
//
// A review may be about one page of the site (site_reviews.page_url), flagged from that page's own
// view. Its hide takes that page's blocks and its retake asks for that page alone. It carries no
// verdict, and the piles that go by a site's verdict do not count it.

type Sql = ReturnType<typeof database>;
type Tx = postgres.TransactionSql;
type Site = { id: string; host: string };
/** A jsonb parameter (see server/reviews.ts). */
const json = (value: unknown) => database().json(value as never);

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const idOf = (by: Reviewer) => (by.kind === "person" ? by.id : null);
const words = (value: unknown, max = 2000) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) || null : null);

export function toSiteReview(r: Record<string, unknown>): SiteReviewRecord {
  return {
    id: r.id as string, host: r.host as string, pageUrl: (r.page_url as string | null) ?? null,
    reviewer: { kind: r.reviewer_kind as "person" | "agent", label: r.reviewer_label as string },
    verdict: isSiteVerdict(r.verdict) ? r.verdict : null, action: isSiteAction(r.action) ? r.action : null,
    issue: (r.issue as string | null) ?? null, comment: (r.comment as string | null) ?? null,
    status: r.status as ReviewStatus, resolvedBy: (r.resolved_by as string | null) ?? null, resolvedAt: iso(r.resolved_at),
    resolutionNote: (r.resolution_note as string | null) ?? null, createdAt: iso(r.created_at)!,
  };
}

const WAITING = (sql: Sql) => sql`r.status IN ('open', 'needs_person')`;
/** What a verdict writes as its note when the reviewer adds none. */
const said = (verdict: SiteVerdict) => `Judged: ${siteVerdictLabel(verdict).toLowerCase()}.`;

/** The site-wide hides in force for a host: block reviews, the one place a hide is recorded. `h.` is block_reviews. */
const SITE_HIDE = (sql: Sql, host: postgres.Fragment | string) => sql`h.scope='site' AND h.action='hide' AND h.status='applied' AND h.capture_key->>'host'=${host}`;
/** The page retakes a site retake asked for that the crawler has not answered. `k.` is block_reviews. */
const SITE_RETAKE = (sql: Sql, host: postgres.Fragment | string) => sql`k.action='retake' AND k.status='open' AND k.issue=${WHOLE_SITE} AND k.capture_key->>'host'=${host}`;

/** Why, in the words the block reviews keep: the site's issue and the reviewer's comment. */
const reasonOf = (issue: string | null, comment: string | null) => [issue && siteIssueLabel(issue), comment].filter(Boolean).join(": ") || null;

/** How many blocks one site review may pick to hide. */
const MAX_PICKED = 500;
/** The blocks a hide names, checked: ids only, no more than MAX_PICKED. Null when it names none (the whole site). */
function pickedBlocks(value: unknown): string[] | null {
  if (value == null || (Array.isArray(value) && value.length === 0)) return null;
  if (!Array.isArray(value) || value.length > MAX_PICKED || value.some((id) => typeof id !== "string" || !UUID.test(id))) {
    throw new ReviewError(`blocks must be a list of up to ${MAX_PICKED} block ids.`, 400, "BAD_REQUEST");
  }
  return [...new Set(value as string[])];
}

/**
 * Take the site's blocks off the wall: every one that is on it, as one site-wide hide, or only the
 * ones in `only`, each as a hide of its own. Ids in `only` that are not this site's, or are already
 * hidden, are left alone.
 */
async function hideSite(sql: Sql, tx: Tx, site: Site, by: Reviewer, issue: string | null, comment: string | null, only: string[] | null, page: string | null): Promise<{ made: string[]; note: string }> {
  const targets = await tx`SELECT b.id, b.viewport, b.block_index, b.top, b.height, coalesce(b.block_type, b.type_hint) AS type, p.url
    FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
    WHERE p.site_id=${site.id} AND ${LIVE_CAPTURE(sql)} AND NOT b.wall_hidden ${only ? sql`AND b.id=ANY(${pgArray(only)}::uuid[])` : sql``} ${page ? sql`AND p.url=${page}` : sql``}
    ORDER BY p.url, b.viewport, b.block_index`;
  if (!targets.length) {
    throw new ReviewError(only ? "None of the chosen blocks are on the wall: there is nothing to hide." : page ? "None of this page's blocks are on the wall: there is nothing to hide." : "None of its blocks are on the wall: there is nothing to hide.", 409, "NOTHING_TO_HIDE");
  }
  const why = reasonOf(issue, comment);
  // Some of the site (blocks chosen, or one page of it): a hide of its own for each block, and the site is not "hidden".
  if (only || page) {
    await tx`UPDATE blocks SET wall_hidden=true, wall_hidden_reason=${hiddenReason(SITE_PICK, why)}, wall_hidden_at=now(), updated_at=now()
      WHERE id=ANY(${pgArray(targets.map((t) => t.id as string))}::uuid[]) AND NOT wall_hidden`;
    const made: string[] = [];
    for (const t of targets) {
      const key: CaptureKey = { host: site.host, url: t.url, viewport: t.viewport, index: t.block_index, top: t.top, height: t.height, type: t.type };
      const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment,
          status, resolved_by, resolved_by_id, resolved_at, resolution_note, applied_blocks)
        VALUES (${t.id}, ${json(key)}, 'block', ${only ? "block" : "page"}, ${by.kind}, ${idOf(by)}, ${by.label}, 'hide', ${SITE_PICK}, ${why},
          'applied', ${by.label}, ${idOf(by)}, now(), ${only ? "Hidden from the wall, chosen in a review of its site." : "Hidden from the wall with its page, in a review of that page."}, ${pgArray([t.id as string])}::uuid[]) RETURNING id`;
      made.push(row.id as string);
    }
    const many = `block${made.length === 1 ? "" : "s"}`;
    return { made, note: only ? `Hid ${made.length} chosen ${many} of ${site.host} from the wall.` : `Hid the ${made.length} ${many} of the page ${pathOf(page!)} from the wall.` };
  }
  const hidden = await tx`UPDATE blocks SET wall_hidden=true, wall_hidden_reason=${hiddenReason(WHOLE_SITE, why)}, wall_hidden_at=now(), updated_at=now()
    WHERE id=ANY(${pgArray(targets.map((t) => t.id as string))}::uuid[]) AND NOT wall_hidden RETURNING id`;
  const ids = hidden.map((r) => r.id as string);
  const first = targets[0];
  const key: CaptureKey = { host: site.host, url: first.url, viewport: first.viewport, index: first.block_index, top: first.top, height: first.height, type: first.type };
  const note = `Hid all ${ids.length} block${ids.length === 1 ? "" : "s"} of ${site.host} from the wall.`;
  const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment,
      status, resolved_by, resolved_by_id, resolved_at, resolution_note, applied_blocks)
    VALUES (${first.id}, ${json(key)}, 'site', 'site', ${by.kind}, ${idOf(by)}, ${by.label}, 'hide', ${WHOLE_SITE}, ${why},
      'applied', ${by.label}, ${idOf(by)}, now(), ${note}, ${pgArray(ids)}::uuid[]) RETURNING id`;
  return { made: [row.id as string], note };
}

/** Bring back what these site-wide hides took off the wall, and close them. Returns how many blocks came back. */
async function unhide(tx: Tx, hideIds: string[], by: Reviewer, said: string): Promise<number> {
  if (!hideIds.length) return 0;
  const hides = await tx`SELECT id, applied_blocks FROM block_reviews WHERE id=ANY(${pgArray(hideIds)}::uuid[]) AND action='hide' AND status='applied' FOR UPDATE`;
  const blocks = [...new Set(hides.flatMap((h) => (h.applied_blocks as string[] | null) ?? []))];
  const back = blocks.length
    ? await tx`UPDATE blocks SET wall_hidden=false, wall_hidden_reason=NULL, wall_hidden_at=NULL, updated_at=now() WHERE id=ANY(${pgArray(blocks)}::uuid[]) AND wall_hidden RETURNING id`
    : [];
  if (hides.length) {
    await tx`UPDATE block_reviews SET status='rejected', resolved_by=${by.label}, resolved_by_id=${idOf(by)}, resolved_at=now(),
        resolution_note=concat_ws(' ', resolution_note, ${said}::text), updated_at=now() WHERE id=ANY(${pgArray(hides.map((h) => h.id as string))}::uuid[])`;
  }
  return back.length;
}

/**
 * Ask for pages the site does not have yet (lib/review-rules.ts, RETAKE_REACH): one retake of its home page, which
 * carries what to look for (capture_key.explore). The crawler captures the home page again, follows its links and
 * captures the new pages beside it (src/crawl.ts, explorePages). A home page already waiting for a retake takes the
 * ask on instead; that retake is not this review's, so Undo leaves it waiting.
 */
async function exploreSite(sql: Sql, tx: Tx, site: Site, by: Reviewer, explore: RetakeExplore, issue: string | null, comment: string | null, homePage: string | null = null, later = false): Promise<{ made: string[]; note: string }> {
  const [home] = await tx`SELECT p.url, f.id, f.viewport, f.block_index, f.top, f.height, f.type
    FROM pages p LEFT JOIN LATERAL (
      SELECT b.id, b.viewport, b.block_index, b.top, b.height, coalesce(b.block_type, b.type_hint) AS type
      FROM blocks b JOIN captures c ON c.id=b.capture_id WHERE c.page_id=p.id AND ${LIVE_CAPTURE(sql)}
      ORDER BY (b.viewport='desktop') DESC, b.block_index LIMIT 1) f ON true
    WHERE p.site_id=${site.id} AND p.type='home' ${homePage ? sql`AND p.url=${homePage}` : sql``} ORDER BY (p.live_capture_id IS NOT NULL) DESC, length(p.url), p.url LIMIT 1`;
  const url = (home?.url as string | undefined) ?? `https://${site.host}/`;
  const what = EXPLORE_WORDS[explore];
  const [waiting] = await tx`SELECT id, status, capture_key FROM block_reviews
    WHERE action='retake' AND status IN ('open', 'needs_person') AND capture_key->>'host'=${site.host} AND capture_key->>'url'=${url}
    ORDER BY created_at LIMIT 1 FOR UPDATE`;
  if (waiting?.status === "needs_person") throw new ReviewError("Its home page waits for a person in Retakes: deal with that first, then look for more pages.", 409, "ALREADY_WAITING");
  if (waiting) {
    const before = (waiting.capture_key as { explore?: unknown } | null)?.explore;
    const joined = joinExplore(isRetakeExplore(before) ? before : null, explore);
    await tx`UPDATE block_reviews SET capture_key = capture_key || ${json({ explore: joined })}, updated_at=now() WHERE id=${waiting.id}`;
    const retried = !later && (await retryFailed(tx, site.host, url, idOf(by))) > 0;
    return { made: [], note: retried ? `The last retake of its home page failed: the crawler tries it again now, and looks for ${EXPLORE_WORDS[joined]} from it.`
      : `Its home page was already waiting for a retake: the crawler now also looks for ${EXPLORE_WORDS[joined]} from it.` };
  }
  const why = reasonOf(issue, comment);
  const key: CaptureKey & { explore: RetakeExplore } = {
    host: site.host, url, viewport: home?.viewport ?? "desktop", index: home?.block_index ?? 0, top: home?.top ?? 0, height: home?.height ?? 0, type: home?.type ?? "page", explore,
  };
  const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment, status, retake_later)
    VALUES (${home?.id ?? null}, ${json(key)}, 'page', 'site', ${by.kind}, ${idOf(by)}, ${by.label}, 'retake', ${WHOLE_SITE},
      ${`Retake of the home page to find ${what}${why ? `: ${why}` : "."}`}, 'open', ${later}) RETURNING id`;
  return { made: [row.id as string], note: `Asked the crawler to find ${what} of ${site.host} from its home page.${later ? LATER_NOTE : ""}` };
}

/** Said of a retake left for later (migration 0047): it waits in Retakes to start. */
const LATER_NOTE = " It waits in Retakes to start, for Start all or 02:00 UTC.";

/**
 * Ask for every page of the site to be captured again: a page retake each, except where one already waits. One asked
 * for a single block of the page does not count: the page's own ask is kept beside it (migration 0050), and the
 * crawler still captures the page once (one job per page, migration 0035).
 */
async function retakeSite(sql: Sql, tx: Tx, site: Site, by: Reviewer, issue: string | null, comment: string | null, page: string | null, explore: RetakeExplore | null = null, later = false): Promise<{ made: string[]; note: string }> {
  // A flag about the home page may look for more pages too: that is where the crawler starts from (homeOnly).
  if (explore) return exploreSite(sql, tx, site, by, explore, issue, comment, page, later);
  // Each page with the block that opens it (the first on the desktop capture), so the retake shows in the Retakes pile like any other.
  const pages = await tx`SELECT p.url, f.id, f.viewport, f.block_index, f.top, f.height, f.type
    FROM pages p LEFT JOIN LATERAL (
      SELECT b.id, b.viewport, b.block_index, b.top, b.height, coalesce(b.block_type, b.type_hint) AS type
      FROM blocks b JOIN captures c ON c.id=b.capture_id WHERE c.page_id=p.id AND ${LIVE_CAPTURE(sql)}
      ORDER BY (b.viewport='desktop') DESC, b.block_index LIMIT 1) f ON true
    WHERE p.site_id=${site.id} ${page ? sql`AND p.url=${page}` : sql``}
      AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.action='retake' AND r.status IN ('open', 'needs_person') AND r.about <> 'block' AND r.capture_key->>'host'=${site.host} AND r.capture_key->>'url'=p.url)
    ORDER BY p.url`;
  // A page whose last retake failed still has it open: asked again, the crawler takes that one again.
  const retried = later ? 0 : await retryFailed(tx, site.host, page ?? undefined, idOf(by));
  const again = retried ? (page ? "The last retake of this page failed: the crawler tries it again now." : `The crawler also tries again ${retried} page${retried === 1 ? "" : "s"} whose last retake failed.`) : "";
  if (!pages.length && retried) return { made: [], note: again };
  if (!pages.length) throw new ReviewError(page ? "This page is already waiting for a retake." : "Every page of it is already waiting for a retake.", 409, "ALREADY_WAITING");
  const why = reasonOf(issue, comment);
  const made: string[] = [];
  for (const p of pages) {
    const key: CaptureKey = { host: site.host, url: p.url, viewport: p.viewport ?? "desktop", index: p.block_index ?? 0, top: p.top ?? 0, height: p.height ?? 0, type: p.type ?? "page" };
    const [row] = await tx`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_id, reviewer_label, action, issue, comment, status, retake_later)
      VALUES (${p.id ?? null}, ${json(key)}, 'page', ${page ? "page" : "site"}, ${by.kind}, ${idOf(by)}, ${by.label}, 'retake', ${page ? SITE_PICK : WHOLE_SITE},
        ${page ? (why ? `Retake asked in a review of this page: ${why}` : "Retake asked in a review of this page.") : why ? `Retake of the whole site: ${why}` : "Retake of the whole site."}, 'open', ${later}) RETURNING id`;
    made.push(row.id as string);
  }
  const asked = page ? `Asked for a retake of the full page ${pathOf(page)}.` : `Asked for a retake of ${made.length} page${made.length === 1 ? "" : "s"} of ${site.host}.`;
  return { made, note: later ? `${asked}${LATER_NOTE}` : [asked, again].filter(Boolean).join(" ") };
}

/** Take back what a site review did: bring its hide back, or withdraw the retakes it asked for that still wait. */
async function undoMade(tx: Tx, row: Record<string, unknown>, by: Reviewer): Promise<boolean> {
  const made = (row.made_reviews as string[] | null) ?? [];
  if (!made.length) return false;
  if (row.action === "hide") return (await unhide(tx, made, by, `Undone by ${by.label}.`)) > 0;
  await tx`UPDATE block_reviews SET status='rejected', resolution_note='Withdrawn with the site retake that asked for it.', updated_at=now()
    WHERE id=ANY(${pgArray(made)}::uuid[]) AND action='retake' AND status IN ('open', 'needs_person')`;
  return false;
}

const hiddenNow = async (sql: Sql, tx: Tx, host: string) => (await tx`SELECT 1 FROM block_reviews h WHERE ${SITE_HIDE(sql, host)} LIMIT 1`).length > 0;

/** A page's address without its host, as people read it. */
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, "") || "/";

const hostOf = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").slice(0, 255) : "");

/**
 * A new review of a site. With no verdict and no action it is a flag, waiting in the queue; pressed
 * again for a site that already has one waiting, it answers with that flag and writes nothing. With
 * a verdict it is the judgement itself; with `action` it does something: "hide" takes the site off
 * the wall, "retake" sends its pages to the crawler, "show" brings a hidden site back. A verdict or
 * an action lands on the site's waiting flag when there is one, so a site is never both dealt with
 * and still waiting.
 */
export async function createSiteReview(by: Reviewer, input: Record<string, unknown>): Promise<SiteReviewOutcome> {
  const host = hostOf(input.host);
  const clean = cleanSiteReview(input);
  if ("error" in clean) throw new ReviewError(clean.error, 400, "BAD_REQUEST");
  const action = input.action;
  if (action != null && action !== "" && action !== "show" && !isSiteAction(action)) throw new ReviewError("action must be hide, retake or show", 400, "BAD_REQUEST");
  if (action && clean.verdict) throw new ReviewError("Give a verdict or take an action, one at a time.", 400, "BAD_REQUEST");
  const explore = exploreOf(input.explore, action);
  const sql = database();
  let wall = false;
  const outcome = await sql.begin(async (tx): Promise<SiteReviewOutcome> => {
    const [site] = host ? await tx`SELECT id, host FROM sites WHERE host=${host} LIMIT 1` : [];
    if (!site) throw new ReviewError("Site not found", 404, "NOT_FOUND");
    const found: Site = { id: site.id as string, host: site.host as string };
    // About one page of the site, when `page` names one of its pages.
    const asked = typeof input.page === "string" ? input.page.trim().slice(0, 2000) : "";
    const page = asked ? (((await tx`SELECT url FROM pages WHERE site_id=${found.id} AND url=${asked} LIMIT 1`)[0]?.url as string | undefined) ?? null) : null;
    if (asked && !page) throw new ReviewError("Page not found", 404, "NOT_FOUND");
    if (page && (clean.verdict || action === "show")) throw new ReviewError("A page is flagged, hidden or sent for a retake. A verdict is about the whole site.", 400, "BAD_REQUEST");
    if (page && explore) await homeOnly(tx, found.id, page);
    const [waiting] = await tx`SELECT r.* FROM site_reviews r WHERE r.site_id=${found.id} AND r.page_url IS NOT DISTINCT FROM ${page} AND ${WAITING(sql)} ORDER BY r.created_at LIMIT 1 FOR UPDATE`;

    if (action === "show") {
      const hides = await tx`SELECT h.id FROM block_reviews h WHERE ${SITE_HIDE(sql, found.host)}`;
      if (!hides.length) throw new ReviewError("This site is not hidden from the wall.", 409, "NOT_HIDDEN");
      const said = `Brought back by ${by.label}.`;
      wall = (await unhide(tx, hides.map((h) => h.id as string), by, said)) > 0;
      // Only the reviews that hid the whole site: one that hid a few chosen blocks stands, and so do those blocks.
      const closed = await tx`UPDATE site_reviews SET status='rejected', resolution_note=concat_ws(' ', resolution_note, ${said}::text), updated_at=now()
        WHERE site_id=${found.id} AND action='hide' AND status='applied' AND made_reviews && ${pgArray(hides.map((h) => h.id as string))}::uuid[] RETURNING *`;
      // The review that hid it, now closed; a site hidden before these rows existed has none, and gets one saying it was brought back.
      const row = closed[0] ?? (await tx`INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_id, reviewer_label, status, resolved_by, resolved_by_id, resolved_at, resolution_note)
        VALUES (${found.id}, ${found.host}, ${by.kind}, ${idOf(by)}, ${by.label}, 'rejected', ${by.label}, ${idOf(by)}, now(), ${said}) RETURNING *`)[0];
      return { review: toSiteReview(row), flagged: Boolean(waiting), hidden: false };
    }

    if (!clean.verdict && !isSiteAction(action)) {
      if (waiting && !clean.issue && !clean.comment) return { review: toSiteReview(waiting), flagged: true, hidden: await hiddenNow(sql, tx, found.host) };
      const [row] = await tx`INSERT INTO site_reviews (site_id, host, page_url, reviewer_kind, reviewer_id, reviewer_label, issue, comment, status)
        VALUES (${found.id}, ${found.host}, ${page}, ${by.kind}, ${idOf(by)}, ${by.label}, ${clean.issue}, ${clean.comment}, 'open') RETURNING *`;
      return { review: toSiteReview(row), flagged: true, hidden: await hiddenNow(sql, tx, found.host) };
    }

    const issue = clean.issue ?? ((waiting?.issue as string | null | undefined) ?? null);
    const comment = clean.comment ?? ((waiting?.comment as string | null | undefined) ?? null);
    const did = isSiteAction(action) ? await act(sql, tx, found, by, action, issue, comment, pickedBlocks(input.blocks), page, explore, input.retake === "later") : null;
    wall = action === "hide";
    const note = did?.note ?? (waiting ? (clean.comment ?? said(clean.verdict!)) : said(clean.verdict!));
    const [row] = waiting
      ? await tx`UPDATE site_reviews SET verdict=${clean.verdict}, action=${did ? (action as string) : null}, made_reviews=${pgArray(did?.made ?? [])}::uuid[], issue=${issue}, status='applied',
            resolved_by=${by.label}, resolved_by_id=${idOf(by)}, resolved_at=now(), resolution_note=${note}, updated_at=now()
          WHERE id=${waiting.id} RETURNING *`
      : await tx`INSERT INTO site_reviews (site_id, host, page_url, reviewer_kind, reviewer_id, reviewer_label, verdict, action, made_reviews, issue, comment, status, resolved_by, resolved_by_id, resolved_at, resolution_note)
          VALUES (${found.id}, ${found.host}, ${page}, ${by.kind}, ${idOf(by)}, ${by.label}, ${clean.verdict}, ${did ? (action as string) : null}, ${pgArray(did?.made ?? [])}::uuid[], ${clean.issue}, ${clean.comment},
            'applied', ${by.label}, ${idOf(by)}, now(), ${note}) RETURNING *`;
    if (dayOn() && by.kind === "person" && !page) await (clean.verdict ? afterVerdict : afterAction)(tx, by.id, found.id, row.id as string);
    return { review: toSiteReview(row), flagged: false, hidden: await hiddenNow(sql, tx, found.host) };
  });
  if (wall) contentChanged(sql);
  return outcome;
}

const act = (sql: Sql, tx: Tx, site: Site, by: Reviewer, action: SiteAction, issue: string | null, comment: string | null, only: string[] | null, page: string | null, explore: RetakeExplore | null = null, later = false) =>
  action === "hide" ? hideSite(sql, tx, site, by, issue, comment, only, page) : retakeSite(sql, tx, site, by, issue, comment, page, explore, later);

/** How far a retake reaches (RETAKE_REACH): null for the pages the site has, else what to look for. Only with a retake. */
/** Looking for more pages starts from the home page: of one page's reviews, only the home page's may ask for it. */
async function homeOnly(tx: Tx, siteId: string, page: string): Promise<void> {
  const [home] = await tx`SELECT 1 FROM pages WHERE site_id=${siteId} AND url=${page} AND type='home' LIMIT 1`;
  if (!home) throw new ReviewError("Looking for more pages starts from the home page: review the whole site or its home page.", 400, "BAD_REQUEST");
}

function exploreOf(value: unknown, action: unknown): RetakeExplore | null {
  if (value == null || value === "" || value === "pages") return null;
  if (!isRetakeExplore(value)) throw new ReviewError("explore must be pages, more, landing or whole", 400, "BAD_REQUEST");
  if (action !== "retake") throw new ReviewError("Looking for more pages goes with a retake.", 400, "BAD_REQUEST");
  return value;
}

/**
 * A decision on a site review that is waiting: a verdict ("valuable", "problem", "not-valuable"),
 * an action ("hide" from the wall, "retake" every page), "dismiss" (the flag was not needed),
 * "needs_person", or "detail" (say what is wrong and leave it waiting). Also "undo" for the
 * reviewer's last action: `to` says whether the review was waiting before it ("open") or was made
 * by that action ("rejected"); a hide is brought back and the retakes it asked for are withdrawn.
 */
export async function decideSiteReview(by: Reviewer, id: string, input: Record<string, unknown>): Promise<SiteReviewOutcome> {
  if (!UUID.test(id)) throw new ReviewError("Review not found", 404, "NOT_FOUND");
  const decision = input.decision;
  const note = words(input.note);
  if (by.kind === "agent" && (decision === "undo" || decision === "hide")) throw new ReviewError("An agent cannot hide a site or undo a review. A person does that in the review queue.", 403, "AGENT_NOT_ALLOWED");
  const sql = database();
  let wall = false;
  const outcome = await sql.begin(async (tx): Promise<SiteReviewOutcome> => {
    const [row] = await tx`SELECT * FROM site_reviews WHERE id=${id} FOR UPDATE`;
    if (!row) throw new ReviewError("Review not found", 404, "NOT_FOUND");
    const host = row.host as string;
    // Whether the same thing (the site, or this page of it) still has a review waiting.
    const flaggedNow = async () => (await tx`SELECT 1 FROM site_reviews r WHERE r.site_id=${row.site_id} AND r.page_url IS NOT DISTINCT FROM ${(row.page_url as string | null) ?? null} AND ${WAITING(sql)} LIMIT 1`).length > 0;
    const answer = async (review: SiteReviewRecord): Promise<SiteReviewOutcome> => ({ review, flagged: await flaggedNow(), hidden: await hiddenNow(sql, tx, host) });
    const close = async (status: ReviewStatus, text: string | null, more: postgres.Fragment = sql``) => {
      const open = status === "open";
      const [next] = await tx`UPDATE site_reviews SET status=${status}, resolved_by=${open ? null : by.label}, resolved_by_id=${open ? null : idOf(by)},
          resolved_at=${open ? null : sql`now()`}, resolution_note=${text}, updated_at=now() ${more} WHERE id=${id} RETURNING *`;
      return toSiteReview(next);
    };

    if (decision === "undo") {
      const to: ReviewStatus = input.to === "open" ? "open" : "rejected";
      if (row.status === "applied") wall = await undoMade(tx, row, by);
      const undone = await close(to, to === "open" ? null : `Undone by ${by.label}.`, to === "open" ? sql`, verdict=NULL, action=NULL, made_reviews='{}'` : sql``);
      if (dayOn() && row.status === "applied" && (row.verdict || (isSiteAction(row.action) && !row.page_url)) && row.site_id && by.kind === "person") await afterUndo(tx, by.id, row.site_id as string, id);
      return answer(undone);
    }
    if (row.status !== "open" && row.status !== "needs_person") throw new ReviewError("This review has already been decided.", 409, "ALREADY_DECIDED");
    if (input.issue != null && input.issue !== "" && !isSiteIssue(input.issue)) throw new ReviewError("Unknown issue.", 400, "BAD_REQUEST");
    const issue = isSiteIssue(input.issue) ? input.issue : ((row.issue as string | null) ?? null);

    if (decision === "detail") {
      const comment = words(input.comment) ?? ((row.comment as string | null) ?? null);
      if (issue === "other" && !comment) throw new ReviewError('"Other" needs a comment saying what is wrong.', 400, "BAD_REQUEST");
      const [next] = await tx`UPDATE site_reviews SET issue=${issue}, comment=${comment}, updated_at=now() WHERE id=${id} RETURNING *`;
      return answer(toSiteReview(next));
    }
    if (issue === "other" && !note && !row.comment && decision !== "dismiss" && decision !== "needs_person") throw new ReviewError('"Other" needs a comment saying what is wrong.', 400, "BAD_REQUEST");
    if (isSiteVerdict(decision)) {
      if (row.page_url) throw new ReviewError("This flag is about one page: hide its blocks, ask for a retake, or dismiss it. A verdict is about the whole site.", 400, "BAD_REQUEST");
      if (decision === "problem" && !issue) throw new ReviewError("Say what the problem is: pick an issue.", 400, "BAD_REQUEST");
      const judged = await close("applied", note ?? said(decision), sql`, verdict=${decision}, issue=${issue}`);
      if (dayOn() && row.site_id && by.kind === "person") await afterVerdict(tx, by.id, row.site_id as string, id);
      return answer(judged);
    }
    if (isSiteAction(decision)) {
      if (!row.site_id) throw new ReviewError("This site is no longer in the library.", 409, "SITE_GONE");
      const explore = exploreOf(input.explore, decision);
      if (explore && row.page_url) await homeOnly(tx, row.site_id as string, row.page_url as string);
      const did = await act(sql, tx, { id: row.site_id as string, host }, by, decision, issue, note ?? ((row.comment as string | null) ?? null), pickedBlocks(input.blocks), (row.page_url as string | null) ?? null, explore, input.retake === "later");
      wall = decision === "hide";
      const acted = await close("applied", note ? `${did.note} ${note}` : did.note, sql`, action=${decision}, made_reviews=${pgArray(did.made)}::uuid[], issue=${issue}`);
      if (dayOn() && by.kind === "person" && !row.page_url) await afterAction(tx, by.id, row.site_id as string, id);
      return answer(acted);
    }
    if (decision === "dismiss") return answer(await close("rejected", note ?? "Flag dismissed."));
    if (decision === "needs_person") {
      if (!note) throw new ReviewError("Say why a person needs to look.", 400, "BAD_REQUEST");
      return answer(await close("needs_person", note));
    }
    throw new ReviewError("decision must be valuable, problem, not-valuable, hide, retake, dismiss, needs_person, detail or undo", 400, "BAD_REQUEST");
  });
  if (wall) contentChanged(sql);
  return outcome;
}

/**
 * A site as the flag popup needs it: flagged or not, its verdict in force, and its reviews, newest
 * first. With `page`, the same for that one page of it: only the reviews about that page, and
 * whether that page waits for a retake. Null when there is no such site.
 */
export async function siteState(value: string, page?: string | null): Promise<SiteState | null> {
  const host = hostOf(value);
  if (!host) return null;
  const sql = database();
  const [site] = await sql`SELECT id, host FROM sites WHERE host=${host} LIMIT 1`;
  if (!site) return null;
  const about = page?.trim() || null;
  const [rows, [stand], failed] = await Promise.all([
    sql`SELECT * FROM site_reviews WHERE site_id=${site.id} AND page_url IS NOT DISTINCT FROM ${about} ORDER BY created_at DESC LIMIT 12`,
    about
      ? sql`SELECT 0 AS hidden, (SELECT count(*)::int FROM block_reviews k WHERE k.action='retake' AND k.status IN ('open', 'needs_person') AND k.capture_key->>'host'=${site.host as string} AND k.capture_key->>'url'=${about}) AS retakes`
      : sql`SELECT (SELECT count(DISTINCT x)::int FROM block_reviews h CROSS JOIN LATERAL unnest(h.applied_blocks) x WHERE ${SITE_HIDE(sql, site.host as string)}) AS hidden,
          (SELECT count(DISTINCT k.capture_key->>'url')::int FROM block_reviews k WHERE ${SITE_RETAKE(sql, site.host as string)}) AS retakes`,
    failedRetakes(sql, site.host as string, about ?? undefined),
  ]);
  const items = rows.map(toSiteReview);
  return {
    host: site.host as string,
    hiddenBlocks: stand.hidden as number,
    retakes: stand.retakes as number,
    failed: failed.length,
    flagged: items.some((r) => r.status === "open" || r.status === "needs_person"),
    verdict: [...items].filter((r) => r.status === "applied" && r.verdict).sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""))[0] ?? null,
    items,
  };
}

/**
 * The site's blocks that can show on the wall (its live captures, not hidden), page by page, for
 * choosing which to hide. Read by site, page and capture, never a pass over blocks. Null when there
 * is no such site.
 */
export async function siteBlockList(value: string): Promise<SiteBlock[] | null> {
  const host = hostOf(value);
  if (!host) return null;
  const sql = database();
  const [site] = await sql`SELECT id FROM sites WHERE host=${host} LIMIT 1`;
  if (!site) return null;
  const rows = await sql`SELECT b.id, b.viewport, b.width, b.height, b.background, b.thumbnail_key, b.image_key, coalesce(b.block_type, b.type_hint) AS type, p.url, p.type AS page_type, p.title, ${NAMED(sql)} AS named
    FROM pages p JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id
    WHERE p.site_id=${site.id} AND ${LIVE_CAPTURE(sql)} AND NOT b.wall_hidden
    ORDER BY p.type, p.url, b.viewport, b.block_index LIMIT 1000`;
  return rows.map((r) => {
    const named = rowName({ url: r.url, type: r.page_type, title: r.title, named: r.named });
    return {
      id: r.id as string, type: r.type as string, viewport: r.viewport as string, pageUrl: r.url as string, pageType: r.page_type as string, ...(named && { pageName: named.name }),
      thumb: (r.thumbnail_key as string | null) ?? null, src: (r.image_key as string | null) ?? null, w: r.width as number, h: r.height as number, bg: r.background as string,
    };
  });
}

/** The sites with a review waiting, for the marker staff see on the Sites page. */
export async function flaggedSiteHosts(): Promise<string[]> {
  const sql = database();
  const rows = await sql`SELECT DISTINCT r.host FROM site_reviews r WHERE ${WAITING(sql)} LIMIT 5000`;
  return rows.map((r) => r.host as string);
}

/** One reviewer's site reviews ("My reviews"), newest first. */
export async function listSiteReviews(q: { reviewerId: string; limit?: number; offset?: number }): Promise<{ items: SiteReviewRecord[]; total: number }> {
  const sql = database();
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const rows = await sql`SELECT r.*, count(*) OVER()::int AS total FROM site_reviews r WHERE r.reviewer_id=${q.reviewerId} ORDER BY r.created_at DESC, r.id LIMIT ${limit} OFFSET ${offset}`;
  return { total: (rows[0]?.total as number | undefined) ?? 0, items: rows.map(toSiteReview) };
}

export const SITE_QUEUE_SOURCES: readonly SiteQueueSource[] = ["open", "unreviewed", "hidden", "retakes", "problem", "not-valuable", "valuable"];

/** Each site's verdict in force: its latest review that gave one. */
const LATEST = (sql: Sql) => sql`(SELECT DISTINCT ON (r.site_id) r.id, r.site_id, r.verdict, r.resolved_at FROM site_reviews r
  WHERE r.status='applied' AND r.verdict IS NOT NULL AND r.site_id IS NOT NULL AND r.page_url IS NULL ORDER BY r.site_id, r.resolved_at DESC NULLS LAST, r.created_at DESC) v`;
/** A site with a page users see (an approved capture) that nobody has reviewed: no verdict in force and no flag waiting. */
const UNREVIEWED = (sql: Sql) => sql`EXISTS (SELECT 1 FROM pages p WHERE p.site_id=s.id AND p.live_capture_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM site_reviews r WHERE r.site_id=s.id AND r.page_url IS NULL AND r.status<>'rejected')`;

/** How many sites each pile holds. */
export async function siteReviewCounts(): Promise<Record<SiteQueueSource, number>> {
  const sql = database();
  const [c] = await sql`SELECT
    (SELECT count(*)::int FROM site_reviews r WHERE r.site_id IS NOT NULL AND ${WAITING(sql)}) AS open,
    (SELECT count(*)::int FROM ${LATEST(sql)} WHERE v.verdict='problem') AS problem,
    (SELECT count(*)::int FROM ${LATEST(sql)} WHERE v.verdict='not-valuable') AS poor,
    (SELECT count(*)::int FROM ${LATEST(sql)} WHERE v.verdict='valuable') AS valuable,
    (SELECT count(*)::int FROM sites s WHERE ${UNREVIEWED(sql)}) AS unreviewed,
    (SELECT count(DISTINCT h.capture_key->>'host')::int FROM block_reviews h WHERE h.scope='site' AND h.action='hide' AND h.status='applied') AS hidden,
    (SELECT count(DISTINCT k.capture_key->>'host')::int FROM block_reviews k WHERE k.action='retake' AND k.status='open' AND k.issue=${WHOLE_SITE}) AS retakes`;
  return { open: c.open, problem: c.problem, "not-valuable": c.poor, valuable: c.valuable, unreviewed: c.unreviewed, hidden: c.hidden, retakes: c.retakes };
}

/**
 * The site review queue: sites to look at one at a time, each with its pages, how its blocks stand
 * and its earlier reviews.
 *   open          flagged, waiting for a verdict
 *   problem       judged to have a problem (the latest verdict of each site)
 *   not-valuable  judged not of value
 *   valuable      judged of value
 *   unreviewed    captured sites with no review at all, best ranked first
 *   hidden        sites hidden from the wall, where one is brought back
 *   retakes       sites whose pages wait for the crawler after a site retake
 */
export async function siteReviewQueue(q: { source: SiteQueueSource; host?: string; limit?: number; offset?: number }): Promise<{ items: SiteQueueItem[]; total: number }> {
  const sql = database();
  const host = hostOf(q.host ?? "") || null;
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 10), 1), 30), offset = Math.max(Math.trunc(q.offset ?? 0), 0);
  const pile = q.source === "open"
    ? { from: sql`FROM site_reviews r WHERE r.site_id IS NOT NULL AND ${WAITING(sql)} AND ${host ? sql`r.host=${host}` : sql`true`}`, pick: sql`r.site_id, r.id AS review_id`, order: sql`r.created_at, r.id` }
    : q.source === "unreviewed"
      ? { from: sql`FROM sites s WHERE ${UNREVIEWED(sql)} AND ${host ? sql`s.host=${host}` : sql`true`}`, pick: sql`s.id AS site_id, NULL::uuid AS review_id`, order: sql`s.rank NULLS LAST, s.host` }
    : q.source === "hidden" || q.source === "retakes"
      ? { from: sql`FROM sites s WHERE EXISTS (SELECT 1 FROM block_reviews ${q.source === "hidden" ? sql`h WHERE ${SITE_HIDE(sql, sql`s.host`)}` : sql`k WHERE ${SITE_RETAKE(sql, sql`s.host`)}`})
            AND ${host ? sql`s.host=${host}` : sql`true`}`, pick: sql`s.id AS site_id, NULL::uuid AS review_id`, order: sql`s.host` }
      : { from: sql`FROM ${LATEST(sql)} JOIN sites s ON s.id=v.site_id WHERE v.verdict=${q.source} AND ${host ? sql`s.host=${host}` : sql`true`}`,
          pick: sql`v.site_id, NULL::uuid AS review_id`, order: sql`v.resolved_at DESC NULLS LAST, v.id` };
  const [picked, [{ total }]] = await Promise.all([
    limited(sql`SELECT ${pile.pick} ${pile.from} ORDER BY ${pile.order} LIMIT ${limit} OFFSET ${offset}`),
    limited(sql`SELECT count(*)::int AS total ${pile.from}`),
  ]);
  const ids = [...new Set(picked.map((r) => r.site_id as string))];
  if (!ids.length) return { items: [], total: total as number };

  const sites = await sql`SELECT * FROM sites WHERE id=ANY(${pgArray(ids)}::uuid[])`;
  const hosts = sites.map((s) => s.host as string);
  // What block reviews already say about the store is read by host from the reviews' own index, never from blocks.
  const [pages, history, onWall, flaggedBlocks, hiddenBlocks, siteHidden, siteRetakes] = await Promise.all([
    latestPages(sql, ids),
    sql`SELECT * FROM site_reviews WHERE site_id=ANY(${pgArray(ids)}::uuid[]) ORDER BY created_at DESC LIMIT 300`,
    sql`SELECT w.host, count(*)::int AS n FROM wall_shown w WHERE w.host=ANY(${pgArray(hosts)}::text[]) GROUP BY w.host`,
    sql`SELECT r.capture_key->>'host' AS host, count(*)::int AS n FROM block_reviews r
      WHERE r.capture_key->>'host'=ANY(${pgArray(hosts)}::text[]) AND r.status IN ('open', 'needs_person') AND r.action<>'retake' GROUP BY 1`,
    sql`SELECT r.capture_key->>'host' AS host, count(DISTINCT x)::int AS n FROM block_reviews r CROSS JOIN LATERAL unnest(r.applied_blocks) x
      WHERE r.capture_key->>'host'=ANY(${pgArray(hosts)}::text[]) AND r.action='hide' AND r.status='applied' GROUP BY 1`,
    sql`SELECT h.capture_key->>'host' AS host, count(*)::int AS n FROM block_reviews h
      WHERE h.capture_key->>'host'=ANY(${pgArray(hosts)}::text[]) AND h.scope='site' AND h.action='hide' AND h.status='applied' GROUP BY 1`,
    // Pages, not asks: one page can wait for a block of it and for itself (migration 0050), and is captured once.
    sql`SELECT k.capture_key->>'host' AS host, count(DISTINCT k.capture_key->>'url')::int AS n FROM block_reviews k
      WHERE k.capture_key->>'host'=ANY(${pgArray(hosts)}::text[]) AND k.action='retake' AND k.status IN ('open', 'needs_person') GROUP BY 1`,
  ]);
  const countFor = (rows: readonly Record<string, unknown>[], host: unknown) => (rows.find((r) => r.host === host)?.n as number | undefined) ?? 0;
  const byId = new Map(sites.map((s) => [s.id as string, s]));
  const seen = new Set<string>();
  const items: SiteQueueItem[] = [];
  for (const k of picked) {
    const s = byId.get(k.site_id as string);
    const key = `${k.site_id}:${k.review_id ?? ""}`;
    if (!s || seen.has(key)) continue;
    seen.add(key);
    const reviews = history.filter((h) => h.site_id === s.id).slice(0, 8).map(toSiteReview);
    const sitePages = pages.get(s.id as string) ?? [];
    items.push({
      store: toStore(s), pages: sitePages, reviewId: (k.review_id as string | null) ?? null, reviews,
      verdict: reviews.filter((r) => r.status === "applied" && r.verdict && !r.pageUrl).sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""))[0]?.verdict ?? null,
      blocks: {
        captured: sitePages.reduce((n, p) => n + p.blocks, 0),
        onWall: countFor(onWall, s.host),
        hidden: countFor(hiddenBlocks, s.host),
        flagged: countFor(flaggedBlocks, s.host),
      },
      hidden: countFor(siteHidden, s.host) > 0,
      retakes: countFor(siteRetakes, s.host),
    });
  }
  return { items, total: total as number };
}
