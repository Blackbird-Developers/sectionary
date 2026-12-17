import { apiError } from "@/server/db";
import { actorFrom, addItem, boardErrorResponse, crossSiteWrite } from "@/server/boards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/boards/[id]/items · BoardItemAdd ({ blockId } or { host }) in, the updated Board out. Adding an item twice is a no-op. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const refused = crossSiteWrite(request);
    if (refused) return refused;
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    return Response.json(await addItem(id, await actorFrom(request), body));
  } catch (error) { return boardErrorResponse(error) ?? apiError(error); }
}
