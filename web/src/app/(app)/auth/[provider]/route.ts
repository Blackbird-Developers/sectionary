import { NextResponse, type NextRequest } from "next/server";
import { rememberNext, safeNext, startedOnThisSite } from "@/server/auth";
import { configuredOrigin } from "@/server/site-url";
import { enabledProvider } from "@/lib/sign-in";
import { googleAuthorizeUrl, googleSignInConfigured } from "@/server/google-sign-in";

// "Continue with Google" / "Continue with GitHub" (/auth/google, /auth/github):
// off to Supabase, which sends the person to the provider and back to
// /auth/callback#access_token=..., the same landing as Supabase's default email
// link (components/callback-sign-in.tsx). From there it is the usual sign-in:
// Supabase says whose token it is, we start our own session.
//
// Each needs its provider turned on in Supabase (docs/AUTH-AND-BILLING.md);
// until then NEXT_PUBLIC_AUTH_GOOGLE / NEXT_PUBLIC_AUTH_GITHUB stays unset, no
// button links here, and the route sends the person to /account instead.
// The static pages beside this one (callback, confirm, two-step) win over it.

export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const provider = enabledProvider((await params).provider);
  const supabase = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const origin = configuredOrigin() ?? request.nextUrl.origin;
  if (!provider || !supabase) return NextResponse.redirect(new URL("/account", origin));

  const next = safeNext(request.nextUrl.searchParams.get("next"), "/");
  // Google straight from our own address when its client is set on the server,
  // so Google's screen names getblimp.ai, not the Supabase project
  // (server/google-sign-in.ts). Back at /auth/google/callback, whose state
  // cookie is the proof this browser started it, so no provider cookie here:
  // it would only let a token pasted into /auth/callback skip "Continue as …?".
  if (provider === "google" && googleSignInConfigured()) {
    await rememberNext(next, false);
    return NextResponse.redirect(await googleAuthorizeUrl(origin));
  }
  // Through Supabase, back at /auth/callback#access_token=...: that page can
  // sign in without asking only if the press came from our own page.
  await rememberNext(next, startedOnThisSite(request.headers));
  const authorize = new URL(`${supabase}/auth/v1/authorize`);
  authorize.searchParams.set("provider", provider);
  authorize.searchParams.set("redirect_to", `${origin}/auth/callback`);
  return NextResponse.redirect(authorize);
}
