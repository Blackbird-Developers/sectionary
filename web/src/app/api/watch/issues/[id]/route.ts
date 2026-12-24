import { apiError, database } from "@/server/db";
import { isId, watchJson, watchMissing, watchUser } from "@/server/watch";
import { readIssue } from "@/server/watch-issues";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/watch/issues/[id] · WatchIssue. 404 for another account's, as for one that does not exist. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const { id } = await params;
    const issue = isId(id) ? await readIssue(database(), user.id, id) : null;
    return issue ? watchJson(issue) : watchMissing();
  } catch (error) { return apiError(error); }
}
