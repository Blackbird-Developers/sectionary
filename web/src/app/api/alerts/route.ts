import type { Alerts } from "@/contracts/api";
import { apiError } from "@/server/db";
import { userForRequest } from "@/server/accounts";
import { findAlerts, unreadAlerts } from "@/server/follows";
import { accessOf, can } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/alerts · Alerts: the tests of the stores the signed-in account follows that went live or ended in the last
 * 30 days, the latest first, each with its test for a plan with "ab-tests" (else only that it happened, as the block
 * badge says). `?count=1` answers `{ unread }` alone, for the nav's dot.
 */
export async function GET(request: Request) {
  try {
    const user = await userForRequest(request);
    if (!user) return Response.json({ error: "Sign in to see alerts", code: "SIGN_IN_REQUIRED" }, { status: 401 });
    const headers = { "cache-control": "private, no-store" };
    if (new URL(request.url).searchParams.get("count") === "1") return Response.json({ unread: await unreadAlerts(user.id) }, { headers });
    const body: Alerts = await findAlerts(user.id, { withTests: can(accessOf(user), "ab-tests") });
    return Response.json(body, { headers });
  } catch (error) { return apiError(error); }
}
