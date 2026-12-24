import { apiError } from "@/server/db";
import { coverageOf, typedHost, watchBad, watchJson, watchUser } from "@/server/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/watch/coverage?store=<address> · WatchCoverage: whether the store can be watched. */
export async function GET(request: Request) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const host = typedHost(new URL(request.url).searchParams.get("store") ?? "");
    return host ? watchJson(await coverageOf(host)) : watchBad("Type a store's address, such as store.com");
  } catch (error) { return apiError(error); }
}
