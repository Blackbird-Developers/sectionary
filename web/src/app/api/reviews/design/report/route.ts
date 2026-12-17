import { apiError, database } from "@/server/db";
import { designReport } from "@/server/design-ratings";
import { seesReport } from "@/server/review-day-store";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/design/report · staff only, and with My day on only those who may see the team. The calibration report: how often two raters agree,
 * the spread across tiers and industries, and saves and opens per block shown by tier.
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    if (!(await seesReport(database(), staff.id))) return notStaff();
    return Response.json(await designReport(), { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
