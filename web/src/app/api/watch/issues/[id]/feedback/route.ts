import type { WatchFeedback } from "@/contracts/api";
import { apiError, database } from "@/server/db";
import { isId, watchBad, watchJson, watchMissing, watchUser } from "@/server/watch";
import { answerFinding } from "@/server/watch-issues";
import { isWatchAnswer } from "@/lib/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/watch/issues/[id]/feedback · WatchFeedback: what the account says about a finding. Private to it. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await watchUser(request);
    if (user instanceof Response) return user;
    const { id } = await params;
    const body = ((await request.json().catch(() => null)) ?? {}) as Partial<WatchFeedback>;
    if (!isId(body.findingId) || (body.answer !== null && !isWatchAnswer(body.answer))) return watchBad("Send a findingId and one of the answers");
    if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 1000)) return watchBad("A note is at most 1,000 characters");
    const answers = isId(id) ? await answerFinding(database(), user.id, id, body.findingId, body.answer, body.note?.trim() || null) : null;
    return answers ? watchJson({ answers }) : watchMissing();
  } catch (error) { return apiError(error); }
}
