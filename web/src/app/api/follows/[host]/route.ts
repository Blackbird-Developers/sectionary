import type { FollowState } from "@/contracts/api";
import { apiError } from "@/server/db";
import { userForRequest } from "@/server/accounts";
import { FollowError, setFollow } from "@/server/follows";
import { fromAnotherSite } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PUT follows the store, DELETE stops; both answer FollowState. Signed-in accounts on any plan. */
async function change(request: Request, params: Promise<{ host: string }>, on: boolean) {
  try {
    const user = await userForRequest(request);
    if (!user || fromAnotherSite(request)) return Response.json({ error: "Sign in to follow stores", code: "SIGN_IN_REQUIRED" }, { status: 401 });
    const { host } = await params;
    const state: FollowState | null = await setFollow(user.id, decodeURIComponent(host), on);
    if (!state) return Response.json({ error: "Site not found", code: "NOT_FOUND" }, { status: 404 });
    return Response.json(state, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof FollowError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    return apiError(error);
  }
}

/** PUT /api/follows/[host] · follow the store. */
export async function PUT(request: Request, { params }: { params: Promise<{ host: string }> }) {
  return change(request, params, true);
}

/** DELETE /api/follows/[host] · stop following it. */
export async function DELETE(request: Request, { params }: { params: Promise<{ host: string }> }) {
  return change(request, params, false);
}
