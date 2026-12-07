import type { FollowEmail, Follows } from "@/contracts/api";
import { apiError } from "@/server/db";
import { userForRequest } from "@/server/accounts";
import { listFollows, setFollowEmail } from "@/server/follows";
import { fromAnotherSite } from "@/server/staff";
import { FOLLOW_EMAILS } from "@/lib/follows";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const signIn = () => Response.json({ error: "Sign in to follow stores", code: "SIGN_IN_REQUIRED" }, { status: 401 });

/** GET /api/follows · Follows: the stores the signed-in account follows, and what it gets by email about them. */
export async function GET(request: Request) {
  try {
    const user = await userForRequest(request);
    if (!user) return signIn();
    const body: Follows = await listFollows(user.id);
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return apiError(error); }
}

/** PATCH /api/follows · `{ email: "weekly" | "daily" | "off" }`: what the account gets by email about the stores it follows. */
export async function PATCH(request: Request) {
  try {
    const user = await userForRequest(request);
    if (!user || fromAnotherSite(request)) return signIn();
    const body = (await request.json().catch(() => ({}))) as { email?: unknown };
    if (!FOLLOW_EMAILS.includes(body.email as FollowEmail)) {
      return Response.json({ error: `email is one of ${FOLLOW_EMAILS.join(", ")}`, code: "BAD_REQUEST" }, { status: 400 });
    }
    const email = await setFollowEmail(user.id, body.email as FollowEmail);
    return Response.json({ email }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return apiError(error); }
}
