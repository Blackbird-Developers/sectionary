import { apiError, database } from "@/server/db";
import { dayOn, personOf } from "@/server/review-day-store";
import { wizardPlan } from "@/server/review-wizard";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/day/wizard?task=<id> · the review team only, while My day is on, and only for one's own task to judge a
 * store (404 for anything else). The store as its guided review walks it: its pages, the blocks under each, which of them
 * this person has reviewed, and which pages already wait for a retake (lib/review-wizard.ts). It reads; it changes nothing.
 */
export async function GET(request: Request) {
  try {
    const staff = dayOn() ? await staffFor(request) : null;
    if (!staff || !(await personOf(database(), staff.id))) return notStaff();
    const plan = await wizardPlan(staff.id, new URL(request.url).searchParams.get("task") ?? "");
    return plan ? Response.json(plan, { headers: { "cache-control": "no-store" } }) : notStaff();
  } catch (error) { return apiError(error); }
}
