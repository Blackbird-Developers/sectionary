import type { WatchFindingChange } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { notStaff } from "@/server/staff";
import { isId } from "@/server/watch";
import { decided, queueJson, watchReviewer } from "@/server/watch-queue";
import { amendFinding } from "@/server/watch-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const text = (v: unknown): v is string => typeof v === "string" && v.length <= 2000;

/** POST /api/reviews/watch/findings/[id] · staff only. WatchFindingChange: corrects an approved change or withdraws it, in every issue that has it. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const staff = await watchReviewer(request);
    if (staff instanceof Response) return staff;
    const { id } = await params;
    if (!isId(id)) return notStaff();
    const b = ((await request.json().catch(() => null)) ?? {}) as Partial<WatchFindingChange>;
    const { reason, fact, interpretation, topic, withdraw } = b;
    if (!text(reason) || (fact !== undefined && !text(fact)) || (interpretation != null && !text(interpretation)) || (topic != null && !(text(topic.question) && text(topic.connection))) || (withdraw !== undefined && typeof withdraw !== "boolean")) {
      return queueJson({ error: "Send a reason, and the corrected words or withdraw", code: "BAD_REQUEST" }, 400);
    }
    return await decided(() => amendFinding(database(), id, staff.id, { withdraw, fact, interpretation, topic, reason }));
  } catch (error) { return apiError(error); }
}
