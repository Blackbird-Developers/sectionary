import { apiError } from "@/server/db";
import { designErrorResponse } from "@/server/design-store";
import { reviewErrorResponse } from "@/server/reviews";
import { createSiteReview, listSiteReviews, siteBlockList, siteState } from "@/server/site-reviews";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/reviews/sites · staff only (404 for everyone else).
 *   ?host=<host>  that site: flagged or not, its verdict in force, and its reviews, newest first
 *   ?host=<host>&page=<url>  the same for one page of it: the reviews about that page
 *   ?host=<host>&blocks=1  `{ blocks }`: its blocks that can show on the wall, for choosing which to hide
 *   ?mine=1       the signed-in reviewer's own site reviews
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    const q = new URL(request.url).searchParams;
    const host = q.get("host");
    if (host && q.get("blocks")) {
      const blocks = await siteBlockList(host);
      return blocks ? Response.json({ blocks }, { headers: NO_STORE }) : Response.json({ error: "Site not found", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }
    if (host) {
      const state = await siteState(host, q.get("page"));
      return state ? Response.json(state, { headers: NO_STORE }) : Response.json({ error: "Site not found", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
    }
    return Response.json(await listSiteReviews({ reviewerId: staff.id, limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined }), { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/reviews/sites · staff only. `{ host, page?, verdict?: "valuable" | "problem" | "not-valuable", action?, blocks?, issue?, comment? }`.
 * `page` (a page's URL) makes it about that one page of the site: a flag, a hide of that page's
 * blocks or a retake of that page; no verdict.
 * Without a verdict or an action it is a flag, waiting in the queue (and answers with the flag
 * already waiting when there is one). A verdict is the judgement, and only a record. `action`:
 * "hide" takes the site's blocks off the wall (all of them, or only the ids in `blocks`), "retake"
 * sends every page to the crawler, "show" brings a hidden site back. Either closes the waiting flag.
 * `explore` with "retake" (not with `page`): "more" | "landing" | "whole" retakes the home page and has the crawler
 * capture the shop pages, landing pages or both that it links to and the site does not have yet; "pages" (or none)
 * is the ordinary retake of every page it has.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const outcome = await createSiteReview({ kind: "person", id: staff.id, label: staff.email }, body && typeof body === "object" ? body : {});
    return Response.json(outcome, { status: 201, headers: NO_STORE });
  } catch (error) { return reviewErrorResponse(error) ?? designErrorResponse(error) ?? apiError(error); }
}
