// The "Stop these emails" link in the email about followed stores (lib/follow-email.ts), and the List-Unsubscribe
// header's one-click POST (RFC 8058): /emails/unsubscribe?u=<user id>&t=<token> shows a button, and
// POST /api/emails/unsubscribe with the same query turns the email off. The token is an HMAC of the user id, keyed
// from AUTH_ENCRYPTION_KEY (as two-step sign-in's is, but its own key: a hash of a label and that text), so only
// this server makes one that works and no sign-in is needed to use it. It never runs out; a new AUTH_ENCRYPTION_KEY
// ends every link sent before it (the page then says to change it on the account page). No database here, so
// node --test loads it (src/server/follow-email.test.ts); the route turns the email off (server/follows.ts).

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const PURPOSE = "blimp/follow-email/unsubscribe/v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key(): Buffer | null {
  const raw = process.env.AUTH_ENCRYPTION_KEY?.trim();
  return raw ? createHash("sha256").update(`${PURPOSE}\n${raw}`).digest() : null;
}

/** Links can be signed: AUTH_ENCRYPTION_KEY is set. No email about followed stores goes out without it. */
export const unsubscribeConfigured = () => key() !== null;

const sign = (k: Buffer, userId: string) => createHmac("sha256", k).update(userId.toLowerCase()).digest("base64url");

/** The token for the user's link. Throws without AUTH_ENCRYPTION_KEY. */
export function unsubscribeToken(userId: string): string {
  const k = key();
  if (!k) throw new Error("AUTH_ENCRYPTION_KEY is not set, so unsubscribe links can't be signed.");
  return sign(k, userId);
}

/** Whether `token` is the user's: the link is one this server made. */
export function checkUnsubscribe(userId: unknown, token: unknown): userId is string {
  const k = key();
  if (!k || typeof userId !== "string" || typeof token !== "string" || !UUID.test(userId)) return false;
  const want = Buffer.from(sign(k, userId));
  const got = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The page the email's link opens (a button there turns the email off; opening it alone does nothing). */
export const unsubscribePage = (origin: string, userId: string) => `${origin}/emails/unsubscribe?u=${encodeURIComponent(userId)}&t=${unsubscribeToken(userId)}`;

/** The List-Unsubscribe address: one POST to it turns the email off (RFC 8058). */
export const unsubscribeEndpoint = (origin: string, userId: string) =>
  `${origin}/api/emails/unsubscribe?u=${encodeURIComponent(userId)}&t=${unsubscribeToken(userId)}`;
