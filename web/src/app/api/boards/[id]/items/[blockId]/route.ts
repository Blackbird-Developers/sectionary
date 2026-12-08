import { apiError } from "@/server/db";
import { actorFrom, boardErrorResponse, crossSiteWrite, removeItem, setItemNote } from "@/server/boards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; blockId: string }> };

/** PATCH { note } sets the note shown under the item on the shared board. `blockId` is the item key: a block id, or a site host (migration 16). */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const refused = crossSiteWrite(request);
    if (refused) return refused;
    const { id, blockId } = await params;
    const body = (await request.json().catch(() => ({}))) as { note?: unknown };
    return Response.json(await setItemNote(id, await actorFrom(request), blockId, body.note));
  } catch (error) { return boardErrorResponse(error) ?? apiError(error); }
}

export async function DELETE(request: Request, { params }: Ctx) {
  try {
    const refused = crossSiteWrite(request);
    if (refused) return refused;
    const { id, blockId } = await params;
    return Response.json(await removeItem(id, await actorFrom(request), blockId));
  } catch (error) { return boardErrorResponse(error) ?? apiError(error); }
}
