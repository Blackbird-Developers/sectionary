import { apiError } from "@/server/db";
import { abReviewCounts, abReviewList, againAbAnswer, answerAbTest, startLaterAbAnswers, undoAbAnswer } from "@/server/ab-review";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";
import { AbReviewError } from "@/lib/ab-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

const reviewError = (error: unknown) =>
  error instanceof AbReviewError ? Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE }) : apiError(error);

/**
 * GET /api/reviews/ab · staff only (404 for everyone else, signed out or an API key). Every live test, store by store,
 * with its answer: `{ stores, counts }`. `?counts=1` answers `{ counts }` only, for the Review home's tile.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    if (new URL(request.url).searchParams.get("counts")) return Response.json({ counts: await abReviewCounts() }, { headers: NO_STORE });
    return Response.json(await abReviewList(), { headers: NO_STORE });
  } catch (error) { return reviewError(error); }
}

/**
 * POST /api/reviews/ab · staff only. One of:
 *   `{ action: "answer", testId, verdict: "can" | "cannot" | "later", reason?, pageUrl?, note? }`  answer for a live test:
 *       "can" needs the page to picture (pageUrl) and may say where on it (note), name the part clicked on Blimp's
 *       picture of that page (`part`, lib/ab-review.ts AbPart) and bring pictures (`pictures`: ids from
 *       POST /api/reviews/ab/pictures), and says when to picture it (`when`: "now" starts the crawler in AWS,
 *       "later", as when left out, waits for Start all or 02:00 UTC); "cannot" needs a reason (no-change,
 *       cart-or-checkout, login, other)
 *   `{ action: "again", id, when: "now" | "later" }`  picture a "Can picture" answer again: `{ answer }`, or 409 when
 *       it is no longer its live test's newest answer
 *   `{ action: "start-later" }`  Start all: every answer left for later is queued now, `{ started }`
 *   `{ action: "undo", id }`  take back one of your own answers: `{ answer }` is the test's answer after it
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const input: Record<string, unknown> = body && typeof body === "object" ? body : {};
    const by = { id: staff.id, label: staff.email };
    switch (input.action) {
      case "answer": return Response.json(await answerAbTest(by, input), { status: 201, headers: NO_STORE });
      case "undo": return Response.json(await undoAbAnswer(by, input.id), { headers: NO_STORE });
      case "again": return Response.json(await againAbAnswer(by, { id: input.id, when: input.when }), { headers: NO_STORE });
      case "start-later": return Response.json(await startLaterAbAnswers(), { headers: NO_STORE });
      default: return Response.json({ error: "action must be answer, undo, again or start-later", code: "BAD_REQUEST" }, { status: 400, headers: NO_STORE });
    }
  } catch (error) { return reviewError(error); }
}
