import type { LibraryTests } from "@/contracts/api";
import { apiError, forRequest } from "@/server/db";
import { findLibraryTests } from "@/server/ab-tests";
import { userForRequest } from "@/server/accounts";
import { accessOf, can, planRequired } from "@/server/plans";
import { libraryQuery } from "@/lib/ab-tests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/tests · LibraryTests: the library's A/B tests that may be shown (the display rules, applied by the
 * view ab_tests_shown), for the "A/B tests" page. `status` live (the default) or ended, the filters `industry`,
 * `platform`, `page`, `block` and `type`, and `offset`, a page of 24 at a time. For whoever may open blocks: the numbers and the
 * filters for all of them, the tests themselves for plans with "ab-tests". Never kept by a shared cache: the
 * answer depends on the plan.
 */
export async function GET(request: Request) {
  try {
    const access = accessOf(await userForRequest(request));
    if (!can(access, "open")) return planRequired(access, "A/B tests");
    const withTests = can(access, "ab-tests");
    // Its reads stop when the browser leaves before they finish (db.ts forRequest).
    const found = await forRequest(request, () => findLibraryTests(libraryQuery(new URL(request.url).searchParams), { withTests }));
    const body: LibraryTests = { ...found, tests: withTests ? found.tests : null };
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return apiError(error); }
}
