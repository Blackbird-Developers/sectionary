import { apiError } from "@/server/db";
import { setFollowEmail } from "@/server/follows";
import { checkUnsubscribe } from "@/server/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const page = (request: Request, extra = "") => {
  const url = new URL(request.url);
  const to = new URL("/emails/unsubscribe", url);
  for (const k of ["u", "t"]) if (url.searchParams.get(k)) to.searchParams.set(k, url.searchParams.get(k)!);
  return `${to.pathname}${to.search}${extra && (to.search ? "&" : "?") + extra}`;
};

/** GET: a mail client that opens the List-Unsubscribe address goes to the page, whose button does it. Nothing changes here. */
export async function GET(request: Request) {
  return new Response(null, { status: 303, headers: { location: page(request), "cache-control": "no-store" } });
}

/**
 * POST /api/emails/unsubscribe?u=<user id>&t=<token> · turns off the email about followed stores (server/unsubscribe.ts).
 * The List-Unsubscribe-Post one-click (body `List-Unsubscribe=One-Click`, RFC 8058) gets 200; the page's own button
 * (`from=page`) goes back to the page, which says it is done. No sign-in: the token is the proof.
 */
export async function POST(request: Request) {
  try {
    const url = new URL(request.url);
    const form = await request.formData().catch(() => null);
    const fromPage = form?.get("from") === "page";
    const userId = url.searchParams.get("u");
    if (!checkUnsubscribe(userId, url.searchParams.get("t"))) {
      if (fromPage) return new Response(null, { status: 303, headers: { location: page(request) } });
      return Response.json({ error: "This unsubscribe link doesn't work", code: "BAD_LINK" }, { status: 400 });
    }
    await setFollowEmail(userId, "off");
    if (fromPage) return new Response(null, { status: 303, headers: { location: page(request, "done=1"), "cache-control": "no-store" } });
    return new Response("Unsubscribed", { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  } catch (error) {
    return apiError(error);
  }
}
