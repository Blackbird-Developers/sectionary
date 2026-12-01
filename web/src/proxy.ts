import { NextResponse, type NextRequest } from "next/server";

// Runs before the page, only for the paths in `config.matcher`.
//
// /review/lessons is for staff, and its page answers anyone else with "not found". But the (app)
// group has a loading.tsx, so that page starts streaming with a 200 before it can check who is
// asking, and a signed-out visitor got a 200 "not found" (Next.js docs: not-found, "Status codes").
// Here, before anything streams, a request with no session at all gets a real 404. A signed-in
// person who is not staff still reaches the page and its not-found: telling them apart needs the
// database, which a proxy should not wait on.
//
// The answer is never cached: CloudFront's cache key leaves cookies out, so a cached 404 would be
// served to staff too.

/** accounts.ts SESSION_COOKIE, repeated here so the proxy loads nothing of the server's. */
const SESSION_COOKIE = "sx_session";

export function proxy(request: NextRequest) {
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();
  // A path no page answers: Next.js's own not-found page, with a 404.
  const response = NextResponse.rewrite(new URL("/_staff-only", request.url), { status: 404 });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const config = {
  matcher: ["/review/lessons"],
};
