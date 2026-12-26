import { apiError, database } from "@/server/db";
import { isId, watchMissing, watchUser } from "@/server/watch";
import { openShot, shotFor, shotsDir } from "@/server/watch-shots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ profileId: string; checkId: string }> };

/**
 * GET /api/watch/[profileId]/shots/[checkId] · the picture of the page one weekly check saw (WatchShot.url), a JPEG.
 * Only for an account that watches the store, and only for a check a person approved. Everything else is the same 404:
 * a store the account does not watch, a check waiting for review, one with no picture, a store taken down.
 */
export async function GET(request: Request, { params }: Context) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const { profileId, checkId } = await params;
    const dir = shotsDir();
    if (!dir || !isId(profileId) || !isId(checkId)) return watchMissing();
    const key = await shotFor(database(), user.id, profileId, checkId);
    const file = key ? await openShot(dir, key) : null;
    if (!file) return watchMissing();
    return new Response(file.body, {
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(file.size),
        // As every Watch answer: never kept by a browser or a CDN, so a store taken down stops showing at once.
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      },
    });
  } catch (error) { return apiError(error); }
}
