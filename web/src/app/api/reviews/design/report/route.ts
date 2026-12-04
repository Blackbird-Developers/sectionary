import { apiError } from "@/server/db";
import { designReport } from "@/server/design-ratings";
import { notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/reviews/design/report · staff only. The calibration report: how often two raters agree,
 * the spread across tiers and industries, and saves and opens per block shown by tier.
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    return Response.json(await designReport(), { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
