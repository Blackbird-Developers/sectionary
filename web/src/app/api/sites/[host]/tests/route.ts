import type { SiteTests } from "@/contracts/api";
import { apiError } from "@/server/db";
import { findSiteTests } from "@/server/ab-tests";
import { userForRequest } from "@/server/accounts";
import { accessOf, can, planRequired } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/sites/[host]/tests · SiteTests: every A/B test of the store that may be shown (the display rules,
 * applied by the view ab_tests_shown), live and ended, for the store page's "A/B tests" tab. For whoever may
 * open blocks: how many there are for all of them, the tests themselves and how the store tests (`summary`)
 * for plans with "ab-tests". Never kept by a shared cache: the answer depends on the plan.
 */
export async function GET(request: Request, { params }: { params: Promise<{ host: string }> }) {
  try {
    const access = accessOf(await userForRequest(request));
    if (!can(access, "open")) return planRequired(access, "A/B tests");
    const { host } = await params;
    const found = await findSiteTests(host);
    if (!found) return Response.json({ error: "Site not found", code: "NOT_FOUND" }, { status: 404 });
    const withTests = can(access, "ab-tests");
    const body: SiteTests = { host: found.host, count: found.count, live: found.live, tests: withTests ? found.tests : null, summary: withTests ? found.summary : null };
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return apiError(error); }
}
