import { apiError } from "@/server/db";
import { actorFrom, boardErrorResponse, createBoard, crossSiteWrite, listBoards } from "@/server/boards";
import { clientIp, hit, limitKey, type Limit } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/boards · the signed-in account's boards as { items: Board[] }. */
export async function GET(request: Request) {
  try {
    return Response.json({ items: await listBoards(await actorFrom(request)) });
  } catch (error) { return boardErrorResponse(error) ?? apiError(error); }
}

/**
 * New boards: 30 an hour per visitor IP, and 100 a day per account. A shared
 * board is a public page at /b/<slug> anyone can make, so without a limit it
 * is an easy place to post spam.
 */
const createLimits = (request: Request, userId: string | null): Limit[] => [
  { key: limitKey("boards-ip", clientIp(request.headers)), max: 30, windowSeconds: 3600 },
  ...(userId ? [{ key: `boards:u:${userId}`, max: 100, windowSeconds: 86_400 }] : []),
];

/** POST /api/boards · BoardCreate in, BoardCreated out. Signed out, keep the token: it is the only way to edit the board. */
export async function POST(request: Request) {
  try {
    const refused = crossSiteWrite(request);
    if (refused) return refused;
    const body = await request.json().catch(() => ({}));
    const actor = await actorFrom(request);
    await hit(createLimits(request, actor.user?.id ?? null), "You've made a lot of boards. Try again in an hour.");
    return Response.json(await createBoard(actor, body), { status: 201 });
  } catch (error) { return boardErrorResponse(error) ?? apiError(error); }
}
