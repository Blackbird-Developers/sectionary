import { apiError, database } from "@/server/db";
import { requestRetake, retakeStatus } from "@/server/retake-jobs";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/reviews/retakes · staff only. Instant retakes (migration 0035): the page retakes on their way and those
 * that ended in the last 20 minutes, each with its step, estimate and new capture, and how long one took lately:
 * `{ jobs, typicalSeconds, now }`. The review queue asks every few seconds while one is on its way
 * (components/retake-watcher.tsx). Nothing here starts anything: the dispatcher in AWS does, as soon as a job is
 * queued (platform/src/retake-dispatch.ts).
 */
export async function GET(request: Request) {
  try {
    if (!(await staffFor(request))) return notStaff();
    return Response.json(await retakeStatus(database()), { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/reviews/retakes `{ host, url }` · staff only. Try again: queues a job for a page whose retake is still
 * open, one whose capture failed, say. `{ id }`, or 409 when no retake waits for the page any more.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = (await request.json().catch(() => ({}))) as { host?: unknown; url?: unknown };
    const host = typeof body.host === "string" ? body.host.trim().slice(0, 300) : "";
    const url = typeof body.url === "string" ? body.url.trim().slice(0, 2000) : "";
    if (!host || !/^https?:\/\//.test(url)) return Response.json({ error: "Say which page: host and url.", code: "BAD_REQUEST" }, { status: 400, headers: NO_STORE });
    const id = await requestRetake(database(), host, url, staff.id);
    if (!id) return Response.json({ error: "No retake waits for this page any more.", code: "CONFLICT" }, { status: 409, headers: NO_STORE });
    return Response.json({ id }, { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}
