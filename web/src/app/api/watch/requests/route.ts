import type { WatchRequestSave } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { watchBad, watchJson, watchMissing, watchRequestsOn, watchUser } from "@/server/watch";
import { storefrontOf } from "@/server/watch-admit";
import { requestOf, saveRequest, WATCH_REQUEST_MARKET } from "@/server/watch-requests";
import { DEFAULT_GOAL, isWatchGoal, WATCH_UNAVAILABLE } from "@/lib/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_AN_ADDRESS = "Type a store's address, such as store.com";

/** GET /api/watch/requests?store=<address> · WatchRequest: how the signed-in account's request for the store stands. */
export async function GET(request: Request) {
  try {
    if (!watchRequestsOn()) return watchMissing();
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const read = storefrontOf({ store: new URL(request.url).searchParams.get("store") ?? "" }, WATCH_REQUEST_MARKET);
    return "why" in read ? watchBad(NOT_AN_ADDRESS) : watchJson(await requestOf(database(), user.id, read.storefront));
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/watch/requests · WatchRequestSave: asks for a store Watch does not check yet. Answers WatchRequest. The
 * address is read as text and nothing is visited. Sent again, it finds the open request and adds nothing. A store
 * that may not be asked for is a 409 WATCH_UNAVAILABLE, with nothing saved.
 */
export async function POST(request: Request) {
  try {
    if (!watchRequestsOn()) return watchMissing();
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const body = ((await request.json().catch(() => null)) ?? {}) as Partial<WatchRequestSave>;
    if (typeof body.store !== "string") return watchBad(NOT_AN_ADDRESS);
    const goal = body.goal ?? DEFAULT_GOAL;
    if (!isWatchGoal(goal)) return watchBad("That goal is not one Watch has");
    const saved = await saveRequest(database(), user.id, body.store, goal);
    if (saved.outcome === "invalid") return watchBad(NOT_AN_ADDRESS);
    if (saved.outcome === "no-account") return watchMissing();
    if (saved.outcome === "too-many") return watchJson({ error: "You have as many open requests as an account can have. Ask again once one is decided.", code: "WATCH_REQUESTS_FULL" }, 409);
    // Blocked, or removed by an admin, perhaps since the page looked the store up: nothing was saved, and no reason is given.
    if (saved.outcome === "unavailable") return watchJson({ error: WATCH_UNAVAILABLE, code: "WATCH_UNAVAILABLE" }, 409);
    return watchJson(await requestOf(database(), user.id, saved.storefront!));
  } catch (error) { return apiError(error); }
}
