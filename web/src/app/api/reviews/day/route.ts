import { apiError, database } from "@/server/db";
import { designErrorResponse } from "@/server/design-store";
import { actOn, dayHistory, dayOn, myDay, personOf, teamDay } from "@/server/review-day-store";
import { fromAnotherSite, notStaff, staffFor } from "@/server/staff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** The staff member behind a request, when they are on the review team and My day is on. */
async function memberFor(request: Request) {
  if (!dayOn()) return null;
  const staff = await staffFor(request);
  const person = staff && (await personOf(database(), staff.id));
  return person ? { id: staff.id, seesTeam: person.seesTeam } : null;
}

/**
 * GET /api/reviews/day · the review team only. This person's day; `?team=1` everyone's, for those who may see it (404 for the rest);
 * `?history=1` the days before today, one's own or, for those who may see the team's day, everyone's.
 */
export async function GET(request: Request) {
  try {
    const me = await memberFor(request);
    if (!me) return notStaff();
    if (new URL(request.url).searchParams.get("team")) return me.seesTeam ? Response.json(await teamDay(database()), { headers: NO_STORE }) : notStaff();
    if (new URL(request.url).searchParams.get("history")) return Response.json(await dayHistory(database(), me.id, me.seesTeam), { headers: NO_STORE });
    return Response.json(await myDay(database(), me.id, me.seesTeam), { headers: NO_STORE });
  } catch (error) { return apiError(error); }
}

/** POST /api/reviews/day · `{ id, action: "start" | "beat" | "pause" | "block", note? }` on one's own task. Finishing one is not here: the verdict or the rating does it. */
export async function POST(request: Request) {
  try {
    const me = await memberFor(request);
    if (!me || fromAnotherSite(request)) return notStaff();
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const sql = database();
    await sql.begin((tx) => actOn(tx, me.id, String(body?.id ?? ""), body?.action, body?.note));
    return Response.json(await myDay(sql, me.id, me.seesTeam), { headers: NO_STORE });
  } catch (error) { return designErrorResponse(error) ?? apiError(error); }
}
