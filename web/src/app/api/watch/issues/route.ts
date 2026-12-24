import type { WatchIssues } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { watchJson, watchUser } from "@/server/watch";
import { listIssues } from "@/server/watch-issues";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/watch/issues · WatchIssues: the account's weekly issues, the newest first. */
export async function GET(request: Request) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const body: WatchIssues = { items: await listIssues(database(), user.id) };
    return watchJson(body);
  } catch (error) { return apiError(error); }
}
