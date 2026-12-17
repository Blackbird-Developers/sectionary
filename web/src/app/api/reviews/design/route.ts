import { apiError } from "@/server/db";
import { designErrorResponse } from "@/server/design-store";
import { designAnchors, designStateOf, dismissSuggestion, pickBlock, rateSite, setAnchor, undoDesign } from "@/server/design-ratings";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/reviews/design · staff only (404 for everyone else, signed out or an API key).
 *   ?anchors=1     `{ anchors }`: the stores shown in the pile as what each tier looks like
 *   ?host=<host>   that store's design rating as it stands
 */
export async function GET(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff) return notStaff();
    const q = new URL(request.url).searchParams;
    if (q.get("anchors")) return Response.json({ anchors: await designAnchors(staff.id) }, { headers: NO_STORE });
    const state = await designStateOf(q.get("host") ?? "", staff.id);
    return state ? Response.json(state, { headers: NO_STORE }) : Response.json({ error: "Site not found", code: "NOT_FOUND" }, { status: 404, headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/**
 * POST /api/reviews/design · staff only. One of:
 *   `{ action: "rate", host, tier: 1-4, strengths?: string[], weaknesses?: string[], note?, settle? }`  rate a store (the note is optional)
 *   `{ action: "undo", id }`                    take back one of your own ratings or picks
 *   `{ action: "pick", blockId, pick: boolean }` mark a block a staff pick, or take the mark off
 *   `{ action: "anchor", host, anchor: boolean }` show a rated store as an anchor of its tier
 *   `{ action: "dismiss", id }`                 dismiss an agent's suggested tier
 */
export async function POST(request: Request) {
  try {
    const staff = await staffFor(request);
    if (!staff || fromAnotherSite(request)) return notStaff();
    const body = await request.json().catch(() => ({}));
    const input: Record<string, unknown> = body && typeof body === "object" ? body : {};
    const by = { kind: "person" as const, id: staff.id, label: staff.email };
    switch (input.action) {
      case "rate": return Response.json(await rateSite(by, input), { status: 201, headers: NO_STORE });
      case "undo": return Response.json(await undoDesign(by, String(input.id ?? "")), { headers: NO_STORE });
      case "pick": return Response.json(await pickBlock(by, input.blockId, input.pick), { headers: NO_STORE });
      case "anchor": return Response.json({ state: await setAnchor(staff.id, input.host, input.anchor) }, { headers: NO_STORE });
      case "dismiss": await dismissSuggestion(String(input.id ?? "")); return Response.json({ ok: true }, { headers: NO_STORE });
      default: return Response.json({ error: "action must be rate, undo, pick, anchor or dismiss", code: "BAD_REQUEST" }, { status: 400, headers: NO_STORE });
    }
  } catch (error) { return designErrorResponse(error) ?? apiError(error); }
}
