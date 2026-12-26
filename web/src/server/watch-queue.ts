// What staff see of Competitor Watch: the checks that wait for a person, with both pages as they were read and pictured, and the
// changes already approved. Nothing here says who watches a store, or how many.
import type { WatchReviewItem, WatchReviewQueue, WatchSeen } from "@/contracts/api";
import type { SessionUser } from "@/server/accounts";
import { database } from "@/server/db";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";
import { findingOf } from "@/server/watch-issues";
import { readLibrary, reviewsOf, topicNow } from "@/server/watch-recommend";
import { WatchReviewError } from "@/server/watch-review";
import { reviewShots } from "@/server/watch-shots";
import { problemNote } from "@/lib/watch";
import { WATCH_QUESTIONS } from "@/lib/watch-questions";

/** Whether staff can review weekly checks. Apart from WATCH_UI, so checks can be reviewed before customers see any of it. */
export const watchReviewOn = () => process.env.WATCH_REVIEW === "on" && Boolean(process.env.DATABASE_URL);

/** The staff member behind a request, or the 404 to give instead: for anyone else, while the review is off, and for a change sent by another site's page. */
export async function watchReviewer(request: Request): Promise<SessionUser | Response> {
  if (!watchReviewOn() || (request.method !== "GET" && fromAnotherSite(request))) return notStaff();
  return (await staffFor(request)) ?? notStaff();
}

export const queueJson = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });

/** Takes a decision and answers the queue as it then is; one that cannot be taken says why. */
export async function decided(run: () => Promise<void>): Promise<Response> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof WatchReviewError)) throw error;
    return queueJson({ error: error.message, code: error.conflict ? "CONFLICT" : "BAD_REQUEST" }, error.conflict ? 409 : 400);
  }
  return queueJson(await reviewQueue());
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const sections = (observation: unknown) => (observation as { sections?: WatchSeen[] } | null)?.sections ?? [];

/** The oldest week first, and the newest fifty approved changes. A store taken off Blimp is left out. */
export async function reviewQueue(): Promise<WatchReviewQueue> {
  const sql = database();
  const checks = await sql`SELECT c.id, c.week::text AS week, c.outcome, c.problem, c.observed_at, c.observation, b.observed_at AS previous_at, b.observation AS previous,
      s.host, s.brand, p.page_url, p.market, p.viewport,
      EXISTS (SELECT 1 FROM watch_checks e WHERE e.profile_id = c.profile_id AND e.state = 'in-review' AND e.week < c.week) AS behind
    FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id LEFT JOIN watch_checks b ON b.id = c.previous_id
    WHERE c.state = 'in-review' AND watch_allowed(s.id) ORDER BY c.week, s.host, c.id LIMIT 100`;
  const drafts = checks.length
    ? await sql`SELECT id, check_id, kind, before_text, after_text, fact, interpretation FROM watch_findings
        WHERE state = 'draft' AND check_id IN ${sql(checks.map((c) => c.id as string))}
        ORDER BY array_position(ARRAY['headline', 'offer', 'button', 'section-changed', 'section-added', 'section-removed'], kind), created_at, id`
    : [];
  const approved = await sql`SELECT f.id, f.kind, f.before_text, f.after_text, f.fact, f.interpretation, f.corrected_at, p.page_url, s.host, s.brand,
      c.observed_at AS after_at, b.observed_at AS before_at
    FROM watch_findings f JOIN watch_checks c ON c.id = f.check_id JOIN watch_profiles p ON p.id = c.profile_id JOIN sites s ON s.id = p.site_id
    LEFT JOIN watch_checks b ON b.id = c.previous_id
    WHERE f.state = 'approved' AND c.state = 'approved' AND watch_allowed(s.id) ORDER BY c.week DESC, s.host, f.created_at, f.id LIMIT 50`;
  const reviews = await reviewsOf(sql, approved.map((f) => f.id as string));
  const shots = await reviewShots(sql, checks.map((c) => c.id as string));
  const brandOf = (r: Record<string, unknown>) => (r.brand as string | null)?.trim() || String(r.host);
  return {
    waiting: checks.map((c): WatchReviewItem => ({
      id: c.id as string, host: String(c.host), brand: brandOf(c), week: c.week as string,
      view: { url: c.page_url as string, market: c.market as string, viewport: c.viewport as "desktop" | "mobile" },
      outcome: c.outcome as WatchReviewItem["outcome"], problem: c.outcome === "not-comparable" ? problemNote(c.problem as string | null) : null,
      seenAt: iso(c.observed_at)!, previousAt: iso(c.previous_at), before: sections(c.previous), after: sections(c.observation), behind: Boolean(c.behind),
      shot: shots.get(c.id as string)?.shot ?? null, beforeShot: shots.get(c.id as string)?.beforeShot ?? null,
      findings: drafts.filter((f) => f.check_id === c.id).map((f) => ({
        id: f.id as string, kind: f.kind as WatchReviewItem["findings"][number]["kind"], before: f.before_text as string | null, after: f.after_text as string | null,
        fact: f.fact as string, interpretation: f.interpretation as string | null,
        beforeBox: shots.get(c.id as string)?.boxes.get(f.id as string)?.beforeBox ?? null, afterBox: shots.get(c.id as string)?.boxes.get(f.id as string)?.afterBox ?? null,
      })),
    })),
    approved: approved.map((f) => ({ ...findingOf(f), host: String(f.host), brand: brandOf(f), topic: topicNow(reviews.get(f.id as string)) })),
    ...((await readLibrary(process.env, sql)) && { questions: WATCH_QUESTIONS }),
  };
}
