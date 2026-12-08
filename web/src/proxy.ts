import { NextResponse, type NextRequest } from "next/server";
import { ORIGIN_HEADER, originAllowed } from "@/server/origin-lock";

/** Runs before every request: turns away requests that did not come through CloudFront (server/origin-lock.ts). */
export function proxy(request: NextRequest) {
  if (!originAllowed(request.nextUrl.pathname, request.headers.get(ORIGIN_HEADER))) {
    return new NextResponse("Forbidden", { status: 403, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
  }
  return NextResponse.next();
}
