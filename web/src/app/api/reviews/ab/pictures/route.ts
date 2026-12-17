import { apiError } from "@/server/db";
import { keepAbPicture } from "@/server/ab-review";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";
import { AB_PICTURE_LIMITS, AbReviewError } from "@/lib/ab-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * POST /api/reviews/ab/pictures · staff only (404 for everyone else). A form with `testId`, `versionId` and `file`: a
 * reviewer's picture of one version of a live test, PNG, JPEG or WebP, at most 5 MB, as its bytes say, whatever the
 * browser claims. Answers `{ picture: { id, versionId, url } }`, 201; the answer then names it in `pictures`.
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    // Refused before reading the body when it says it is too big; a form adds a little around the file.
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > AB_PICTURE_LIMITS.bytes + 64 * 1024) return Response.json({ error: "A picture may be at most 5 MB.", code: "TOO_LARGE" }, { status: 413, headers: NO_STORE });
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!form || !(file instanceof Blob)) return Response.json({ error: "Send the picture as file, in a form.", code: "BAD_REQUEST" }, { status: 400, headers: NO_STORE });
    if (file.size > AB_PICTURE_LIMITS.bytes) return Response.json({ error: "A picture may be at most 5 MB.", code: "TOO_LARGE" }, { status: 413, headers: NO_STORE });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const out = await keepAbPicture({ id: staff.id, label: staff.email }, { testId: form.get("testId"), versionId: form.get("versionId"), bytes });
    return Response.json(out, { status: 201, headers: NO_STORE });
  } catch (error) {
    if (error instanceof AbReviewError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: NO_STORE });
    return apiError(error);
  }
}
