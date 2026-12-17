import { cookies, headers } from "next/headers";
import { createSession, endAllSessions, endSession, endSessionsExcept, listSessions, lookupSession, SESSION_COOKIE, SESSION_DAYS, upsertUser, userById, type SessionUser } from "@/server/accounts";
import { PENDING_MINUTES } from "@/server/accounts";
import type { VerifiedUser } from "@/server/supabase-auth";
import { finishSignIn } from "@/server/two-step";

// The Next.js side of accounts: the session cookie. Lax so the click from the
// email arrives signed in on the next request; httpOnly so page scripts never
// see it; Secure in production only, because Safari will not store a Secure
// cookie on http://localhost or a phone opening the dev server by IP.

const secure = () => process.env.NODE_ENV === "production";

/**
 * Deletes a cookie set on path "/". A bare cookies().delete(name) sends no
 * Path, so the browser uses the request's folder (e.g. /auth on
 * /auth/two-step) and the "/" cookie survives. Clear on the path it was set on.
 */
async function clearCookie(name: string) {
  (await cookies()).set(name, "", { httpOnly: true, secure: secure(), sameSite: "lax", path: "/", expires: new Date(0), maxAge: 0 });
}

/** The half-signed-in cookie between the email link and the authenticator code. */
export const PENDING_COOKIE = "sx_two_step";

export async function currentUser(): Promise<SessionUser | null> {
  if (!process.env.DATABASE_URL) return null;
  return (await lookupSession((await cookies()).get(SESSION_COOKIE)?.value))?.user ?? null;
}

async function setSessionCookie(userId: string) {
  const { token, expires } = await createSession(userId, (await headers()).get("user-agent"));
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, secure: secure(), sameSite: "lax", path: "/", expires, maxAge: SESSION_DAYS * 86_400 });
  await clearCookie(PENDING_COOKIE);
}

/**
 * After Supabase verified the address: the users row, then either a session
 * and its cookie, or, with two-step on, a ten-minute pending session that only
 * /auth/two-step can finish. Says which, so the caller knows where to go.
 */
export async function startSession(verified: VerifiedUser, next: string): Promise<{ user: SessionUser; twoStep: boolean }> {
  const user = await upsertUser(verified.id, verified.email, verified);
  const jar = await cookies();
  if (user.twoStepSince) {
    // A new sign-in replaces whatever this browser had: no old full session alongside the pending one.
    await endSession(jar.get(SESSION_COOKIE)?.value);
    await clearCookie(SESSION_COOKIE);
    const { token, expires } = await createSession(user.id, (await headers()).get("user-agent"), { next });
    jar.set(PENDING_COOKIE, token, { httpOnly: true, secure: secure(), sameSite: "lax", path: "/", expires, maxAge: PENDING_MINUTES * 60 });
    return { user, twoStep: true };
  }
  await setSessionCookie(user.id);
  return { user, twoStep: false };
}

/** The authenticator (or recovery) code for a pending sign-in. Returns where to go next; throws TwoStepCodeError. */
export async function finishTwoStep(code: string): Promise<string> {
  const jar = await cookies();
  const token = jar.get(PENDING_COOKIE)?.value ?? "";
  try {
    const { userId, next } = await finishSignIn(token, code);
    if (!(await userById(userId))) throw new Error("user vanished");
    await setSessionCookie(userId);
    return next;
  } catch (error) {
    // A locked or timed-out pending sign-in is gone; so is its cookie.
    if ((error as { code?: string }).code === "LOCKED" || (error as { code?: string }).code === "EXPIRED") await clearCookie(PENDING_COOKIE);
    throw error;
  }
}

export async function signOut() {
  const jar = await cookies();
  await endSession(jar.get(SESSION_COOKIE)?.value);
  await clearCookie(SESSION_COOKIE);
  await clearCookie(PENDING_COOKIE);
}

/** Every device but this one, which stays signed in. */
export async function endOtherSessions(userId: string) {
  await endSessionsExcept(userId, (await cookies()).get(SESSION_COOKIE)?.value);
}

/** The account's signed-in devices, this browser's marked. */
export async function sessionsOf(userId: string) {
  return listSessions(userId, (await cookies()).get(SESSION_COOKIE)?.value);
}

/** Every device, this one included. */
export async function signOutEverywhere(userId: string) {
  await endAllSessions(userId);
  await clearCookie(SESSION_COOKIE);
  await clearCookie(PENDING_COOKIE);
}

import { safeNext } from "@/lib/safe-next";
export { safeNext };

export const NEXT_COOKIE = "sx_next";
export const EMAIL_COOKIE = "sx_signin_email";
/** Set by "Continue with Google/GitHub" on this device, so its trip back to /auth/callback signs in without asking. */
export const PROVIDER_COOKIE = "sx_signin_provider";

/**
 * How long the email's code and link work: Supabase's Email OTP expiry
 * (docs/AUTH-AND-BILLING.md). What rememberSignIn keeps lasts as long.
 */
const SIGN_IN_EMAIL_SECONDS = 1200;

/**
 * Remembered across the trip to the inbox, on this device only, for as long
 * as the email works. The code form also sends `next` itself; this is what
 * the email link, opened in a new tab, comes back to.
 */
export async function rememberSignIn(email: string, next: string) {
  const jar = await cookies();
  const opts = { httpOnly: true, secure: secure(), sameSite: "lax" as const, path: "/", maxAge: SIGN_IN_EMAIL_SECONDS };
  jar.set(EMAIL_COOKIE, email, opts);
  jar.set(NEXT_COOKIE, next, opts);
}

/**
 * Where to go after a sign-in that leaves this site and comes back (Google, GitHub), on this device only (10 minutes).
 * `startedHere` also sets PROVIDER_COOKIE, which lets /auth/callback sign in without asking: only for a press on our
 * own page (startedOnThisSite). Anything else clears it, so another site that opens /auth/github cannot earn it.
 */
export async function rememberNext(next: string, startedHere: boolean) {
  const jar = await cookies();
  const opts = { httpOnly: true, secure: secure(), sameSite: "lax" as const, path: "/", maxAge: 600 };
  jar.set(NEXT_COOKIE, next, opts);
  if (startedHere) jar.set(PROVIDER_COOKIE, "1", opts);
  else await clearCookie(PROVIDER_COOKIE);
}

/**
 * Whether a request is a press on one of our own pages: the browser says Sec-Fetch-Site: same-origin. A visit opened
 * by another site says cross-site; a typed address or bookmark says none, and an old browser sends nothing. Those
 * are not proof this person started the sign-in, so the callback asks "Continue as …?" (a click, not a failure).
 */
export function startedOnThisSite(headers: Headers): boolean {
  return headers.get("sec-fetch-site") === "same-origin";
}

/**
 * Whether this browser started the sign-in that a token at /auth/callback
 * finishes: it asked for an email to this same address (rememberSignIn), or
 * pressed Continue with Google or GitHub (rememberNext). A link someone else
 * made from their own token fails both, so the callback asks before signing in as them.
 */
export async function signInStartedHere(email: string): Promise<boolean> {
  const jar = await cookies();
  const asked = jar.get(EMAIL_COOKIE)?.value?.trim().toLowerCase();
  return jar.get(PROVIDER_COOKIE)?.value === "1" || (!!asked && asked === email.trim().toLowerCase());
}

/**
 * The address this browser asked for a sign-in email with (lower case), or
 * null when it asked for none. /auth/confirm needs it before verifying: its
 * one-time token is used up by verifying, so it cannot verify first and ask after.
 */
export async function emailAskedHere(): Promise<string | null> {
  return (await cookies()).get(EMAIL_COOKIE)?.value?.trim().toLowerCase() || null;
}

/** The path saved by rememberSignIn, cleared once used. */
export async function takeNext(): Promise<string> {
  const jar = await cookies();
  const next = safeNext(jar.get(NEXT_COOKIE)?.value);
  await clearCookie(NEXT_COOKIE);
  await clearCookie(EMAIL_COOKIE);
  await clearCookie(PROVIDER_COOKIE);
  return next;
}
