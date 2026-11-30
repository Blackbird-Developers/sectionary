import { userForRequest, type SessionUser } from "@/server/accounts";

// Staff (users.is_staff, migration 22): who may review blocks. Every review route asks here, on the
// server; hiding a button is never the check.

/** The signed-in staff member behind a request, or null for everyone else (signed out included). */
export async function staffFor(request: Request): Promise<SessionUser | null> {
  if (!process.env.DATABASE_URL) return null;
  const user = await userForRequest(request);
  return user?.isStaff ? user : null;
}

/**
 * What a review route answers anyone who is not staff: the same 404 as a path that does not exist,
 * so the routes do not say they are there.
 */
export const notStaff = () => Response.json({ error: "Not found", code: "NOT_FOUND" }, { status: 404, headers: { "cache-control": "no-store" } });

/**
 * A write sent by another site's page. The session cookie is SameSite=Lax, which already keeps it
 * off cross-site POSTs; this is the second lock, from the header browsers set themselves. A request
 * without the header (a script, a test) is judged by its cookie alone.
 */
export function fromAnotherSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site != null && site !== "same-origin" && site !== "none";
}
