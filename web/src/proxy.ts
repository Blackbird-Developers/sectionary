import { NextResponse, type NextRequest } from "next/server";
import { ORIGIN_HEADER } from "@/server/origin-lock";
import { SESSION_COOKIE, turnedAway } from "@/server/proxy-rules";

/**
 * Runs before every request: turns away requests that did not come through CloudFront
 * (server/origin-lock.ts), and signed-out visitors to a staff page (server/proxy-rules.ts).
 *
 * No `config.matcher` here: the origin lock must see every path, and a matcher would narrow it too.
 */
export function proxy(request: NextRequest) {
  const answer = turnedAway({
    pathname: request.nextUrl.pathname,
    origin: request.headers.get(ORIGIN_HEADER),
    hasSession: request.cookies.has(SESSION_COOKIE),
  });
  if (answer === "forbidden") {
    return new NextResponse("Forbidden", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
  }
  if (answer === "not-found") {
    // A path no page answers: Next.js's own not-found page, with a 404. Never cached: CloudFront's
    // cache key leaves cookies out, so a cached 404 would be served to staff too.
    return NextResponse.rewrite(new URL("/_staff-only", request.url), { status: 404, headers: { "cache-control": "private, no-store" } });
  }
  return NextResponse.next();
}
