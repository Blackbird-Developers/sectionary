import { randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { AuthError } from "@/server/supabase-auth";

// "Continue with Google" on our own address. Google's screen names the site it
// sends the person back to; through Supabase that was
// "Sign in to <project>.supabase.co". Here Google sends them back to
// /auth/google/callback on our site, we swap the code for Google's ID token,
// and Supabase signs in with that token (grant_type=id_token), so the account
// is the same Supabase user as before. Used when GOOGLE_CLIENT_ID and
// GOOGLE_CLIENT_SECRET are set on the server (docs/AUTH-AND-BILLING.md);
// without them /auth/google goes through Supabase as before.

const STATE_COOKIE = "sx_google_state";
const STATE_SECONDS = 600;

function config() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const googleSignInConfigured = () => config() !== null;

const callbackUrl = (origin: string) => `${origin}/auth/google/callback`;

/** Google's sign-in page for this browser, with a one-time state kept in a cookie for the trip back. */
export async function googleAuthorizeUrl(origin: string): Promise<URL> {
  const google = config();
  if (!google) throw new AuthError("Google sign-in is not configured.", "NOT_CONFIGURED");
  const state = randomBytes(24).toString("base64url");
  (await cookies()).set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/auth/google",
    maxAge: STATE_SECONDS,
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", google.clientId);
  url.searchParams.set("redirect_uri", callbackUrl(origin));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url;
}

function sameState(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * The trip back: checks the state against this browser's cookie (so a code
 * from someone else's sign-in cannot be planted here), then swaps the code
 * for Google's ID token.
 */
export async function googleIdToken(code: string, state: string, origin: string): Promise<string> {
  const google = config();
  if (!google) throw new AuthError("Google sign-in is not configured.", "NOT_CONFIGURED");
  const jar = await cookies();
  const expected = jar.get(STATE_COOKIE)?.value ?? "";
  jar.set(STATE_COOKIE, "", { path: "/auth/google", maxAge: 0 });
  if (!code || code.length > 2000 || !expected || !sameState(expected, state)) {
    throw new AuthError("That Google sign-in expired or was started in another browser. Try again.", "EXPIRED");
  }
  let res: Response;
  try {
    res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: google.clientId,
        client_secret: google.clientSecret,
        redirect_uri: callbackUrl(origin),
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("[auth] google token", error);
    throw new AuthError("We couldn't reach Google. Try again in a minute.", "UPSTREAM");
  }
  const json = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!res.ok || !json.id_token) {
    console.error("[auth] google token", res.status, json.error ?? "");
    throw new AuthError("Google sign-in failed. Try again.", "UPSTREAM");
  }
  return json.id_token;
}
