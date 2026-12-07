import type { BlockTests } from "@/contracts/api";
import { apiError } from "@/server/db";
import { findBlockTests } from "@/server/ab-tests";
import { userForRequest } from "@/server/accounts";
import { accessOf, can, planRequired } from "@/server/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/blocks/[id]/tests · BlockTests: the A/B tests of the block's store
 * that may be shown (the display rules, applied by the view ab_tests_shown),
 * seen from the block. For whoever may open blocks: the badge for all of them,
 * the tests themselves for plans with "ab-tests". A block of a capture still
 * waiting for approval answers for staff alone. Never kept by a shared cache:
 * the answer depends on the plan.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await userForRequest(request);
    const access = accessOf(user);
    if (!can(access, "open")) return planRequired(access, "A/B tests");
    const { id } = await params;
    const found = (await findBlockTests(id)) ?? (user?.isStaff ? await findBlockTests(id, { any: true }) : null);
    if (!found) return Response.json({ error: "Block not found", code: "NOT_FOUND" }, { status: 404 });
    const body: BlockTests = { blockId: id, badge: found.badge, count: found.count, tests: can(access, "ab-tests") ? found.tests : null };
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return apiError(error); }
}
