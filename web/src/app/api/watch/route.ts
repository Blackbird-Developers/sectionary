import { apiError } from "@/server/db";
import { listWatched, watchJson, watchUser } from "@/server/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/watch · WatchList: the stores the signed-in account watches, and how many its plan allows. */
export async function GET(request: Request) {
  try {
    const user = await watchUser(request);
    return user instanceof Response ? user : watchJson(await listWatched(user));
  } catch (error) { return apiError(error); }
}
