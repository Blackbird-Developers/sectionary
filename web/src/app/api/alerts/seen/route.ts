import { apiError } from "@/server/db";
import { userForRequest } from "@/server/accounts";
import { markAlertsSeen } from "@/server/follows";
import { fromAnotherSite } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/alerts/seen · the account has looked at its alerts: `{ seenAt }`, now. */
export async function POST(request: Request) {
  try {
    const user = await userForRequest(request);
    if (!user || fromAnotherSite(request)) return Response.json({ error: "Sign in to see alerts", code: "SIGN_IN_REQUIRED" }, { status: 401 });
    return Response.json({ seenAt: await markAlertsSeen(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
