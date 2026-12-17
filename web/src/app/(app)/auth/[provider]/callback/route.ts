import { NextResponse, type NextRequest } from "next/server";
import { headers } from "next/headers";
import { startSession, takeNext } from "@/server/auth";
import { googleIdToken, googleSignInConfigured } from "@/server/google-sign-in";
import { accessTokenFromGoogle, userFromAccessToken } from "@/server/supabase-auth";
import { clientIp, hit, limitKey } from "@/server/rate-limit";
import { configuredOrigin } from "@/server/site-url";
import { enabledProvider } from "@/lib/sign-in";

// Where Google sends the person back to (/auth/google/callback) when sign-in
// runs on our own address (server/google-sign-in.ts). The state cookie proves
// this browser started it, so there is no "Continue as …?" step: swap the code
// for Google's ID token, let Supabase vouch for it, start our session, go on.
// Any failure lands on /account with a short note and the buttons to try again.

export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const origin = configuredOrigin() ?? request.nextUrl.origin;
  if (enabledProvider((await params).provider) !== "google" || !googleSignInConfigured()) {
    return NextResponse.redirect(new URL("/account", origin));
  }
  const query = request.nextUrl.searchParams;
  // Cancel on Google's screen comes back as ?error=access_denied.
  if (query.get("error")) return NextResponse.redirect(new URL("/account?sign_in=cancelled", origin));

  let next: string;
  try {
    // The same limit as the other sign-in links (account/actions.ts linkLimits).
    await hit([{ key: limitKey("signin-link-ip", clientIp(await headers())), max: 30, windowSeconds: 15 * 60 }]);
    const idToken = await googleIdToken(query.get("code") ?? "", query.get("state") ?? "", origin);
    const verified = await userFromAccessToken(await accessTokenFromGoogle(idToken));
    next = await takeNext();
    if ((await startSession(verified, next)).twoStep) next = "/auth/two-step";
  } catch (error) {
    console.error("[auth] google callback", error instanceof Error ? error.message : error);
    return NextResponse.redirect(new URL("/account?sign_in=failed", origin));
  }
  return NextResponse.redirect(new URL(next, origin));
}
