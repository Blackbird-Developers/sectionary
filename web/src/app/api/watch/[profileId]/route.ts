import type { WatchChange } from "@/contracts/api";
import { apiError } from "@/server/db";
import { isId, listWatched, setWatch, stopWatch, watchBad, watchJson, watchMissing, watchUser } from "@/server/watch";
import { DEFAULT_GOAL, isWatchGoal } from "@/lib/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ profileId: string }> };

/** PUT /api/watch/[profileId] · WatchChange: watch the store, in place of another when `replace` names it. Answers WatchList. */
export async function PUT(request: Request, { params }: Context) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const { profileId } = await params;
    if (!isId(profileId)) return watchMissing();
    const body = ((await request.json().catch(() => null)) ?? {}) as WatchChange;
    const goal = body.goal ?? DEFAULT_GOAL;
    if (!isWatchGoal(goal)) return watchBad("That goal is not one Watch has");
    if (body.replace !== undefined && !isId(body.replace)) return watchBad("replace is the profileId of a store you watch");
    const outcome = await setWatch(user, profileId, goal, body.replace ?? null);
    if (outcome === "full") return watchJson({ error: "Every place is taken. Stop watching a store, or swap one.", code: "WATCH_FULL" }, 409);
    if (outcome === "not-watched") return watchBad("You don't watch the store to replace");
    if (outcome !== "watching") return watchMissing();
    return watchJson(await listWatched(user));
  } catch (error) { return apiError(error); }
}

/** DELETE /api/watch/[profileId] · stop watching it. The stores the account follows stay as they are. Answers WatchList. */
export async function DELETE(request: Request, { params }: Context) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const { profileId } = await params;
    if (!isId(profileId) || !(await stopWatch(user.id, profileId))) return watchMissing();
    return watchJson(await listWatched(user));
  } catch (error) { return apiError(error); }
}
