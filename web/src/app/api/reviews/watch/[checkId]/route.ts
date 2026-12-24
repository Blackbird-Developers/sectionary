import type { WatchCheckDecision, WatchFindingDecision, WatchTopic } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { notStaff } from "@/server/staff";
import { isId } from "@/server/watch";
import { decided, queueJson, watchReviewer } from "@/server/watch-queue";
import { decideCheck } from "@/server/watch-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (v: unknown): v is string => typeof v === "string" && v.length <= 2000;
const noTopicOr = (t: unknown) => t == null || (text((t as WatchTopic).question) && text((t as WatchTopic).connection));
const isDecision = (f: unknown): f is WatchFindingDecision => {
  const d = (f ?? {}) as Partial<WatchFindingDecision>;
  return isId(d.id) && ["approve", "correct", "dismiss"].includes(d.decision as string) && text(d.reason)
    && (d.fact === undefined || text(d.fact)) && (d.interpretation == null || text(d.interpretation)) && noTopicOr(d.topic);
};

/** POST /api/reviews/watch/[checkId] · staff only. WatchCheckDecision: approves or rejects a weekly check, for everyone who watches the store. */
export async function POST(request: Request, { params }: { params: Promise<{ checkId: string }> }) {
  try {
    const staff = await watchReviewer(request);
    if (staff instanceof Response) return staff;
    const { checkId } = await params;
    if (!isId(checkId)) return notStaff();
    const body = ((await request.json().catch(() => null)) ?? {}) as Partial<WatchCheckDecision>;
    const findings = body.findings ?? [];
    if (typeof body.approve !== "boolean" || !text(body.reason) || !Array.isArray(findings) || findings.length > 200 || !findings.every(isDecision)) {
      return queueJson({ error: "Send approve, a reason, and a decision on each change", code: "BAD_REQUEST" }, 400);
    }
    const decision = { approve: body.approve, reason: body.reason, findings };
    return await decided(() => decideCheck(database(), checkId, staff.id, decision));
  } catch (error) { return apiError(error); }
}
