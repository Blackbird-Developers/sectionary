"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { clientIp, hit, limitKey, RateLimitError } from "@/server/rate-limit";
import { confirmRemoval, submitRemoval } from "@/server/removal-requests";
import { siteOrigin } from "@/server/site-url";
import { isEmail, MAX_OTHER_DOMAINS, parseOtherDomains, storeHost, type RemovalScope } from "@/lib/removal";

export type RemovalFields = { store: string; email: string; others: string; reason: string; scope: RemovalScope };
export type RemovalState =
  | { status: "idle" }
  | { status: "sent"; email: string; scope: RemovalScope; rows: { host: string; line: string }[] }
  | { status: "error"; message: string; fields: RemovalFields };

/**
 * The removal form on /bot (docs/STORE-REMOVAL.md, RM-02). Same honeypot and per-visitor limit as the waitlist.
 * A request of scope 'store' hides the store at once (migration 0043); the reply asks the requester to confirm.
 */
export async function requestRemoval(_prev: RemovalState, form: FormData): Promise<RemovalState> {
  const fields: RemovalFields = {
    store: String(form.get("store") ?? "").trim().slice(0, 300),
    email: String(form.get("email") ?? "").trim().slice(0, 300),
    others: String(form.get("others") ?? "").slice(0, 2000),
    reason: String(form.get("reason") ?? "").trim().slice(0, 2000),
    scope: form.get("scope") === "ab" ? "ab" : "store",
  };
  const error = (message: string): RemovalState => ({ status: "error", message, fields });

  // Honeypot: a field people never see. Bots fill it; pretend it worked.
  if (form.get("company")) return { status: "sent", email: fields.email, scope: fields.scope, rows: [] };

  const host = storeHost(fields.store);
  if (!fields.store) return error("Enter your store's address.");
  if (!host) return error("That doesn't look like a store's address. Enter it like yourstore.com.");
  if (!fields.email) return error("Enter your email address, so we can tell you when it's done.");
  if (!isEmail(fields.email)) return error("That doesn't look like an email address. Check for a typo.");
  const others = parseOtherDomains(fields.others, host);
  if (others.bad.length) return error(`These don't look like store addresses: ${others.bad.slice(0, 3).join(", ")}.`);
  if (others.hosts.length > MAX_OTHER_DOMAINS) return error(`At most ${MAX_OTHER_DOMAINS} other domains in one request. Send the rest in another.`);

  const h = await headers();
  // Five requests an hour per visitor and three a day per store: enough for anyone asking in earnest, and a script
  // can't hide the library with it.
  try {
    await hit([
      { key: limitKey("removal-ip", clientIp(h)), max: 5, windowSeconds: 3600 },
      { key: limitKey("removal-host", host), max: 3, windowSeconds: 86_400 },
    ]);
  } catch (e) {
    if (e instanceof RateLimitError) return error("Too many requests from here. Try again in an hour, or write to us.");
    throw e;
  }

  if (!process.env.DATABASE_URL && process.env.NODE_ENV === "development") {
    console.info(`[removal] would record a request for ${host} (${fields.scope}); DATABASE_URL is not set`);
    return { status: "sent", email: fields.email, scope: fields.scope, rows: [{ host, line: "# blimp-removal: example" }] };
  }

  try {
    const proto = h.get("x-forwarded-proto") ?? "https";
    const { rows } = await submitRemoval({ email: fields.email, host, others: others.hosts, reason: fields.reason, scope: fields.scope },
      siteOrigin(`${proto}://${h.get("host") ?? "localhost:3000"}`));
    return { status: "sent", email: fields.email, scope: fields.scope, rows };
  } catch (e) {
    console.error("[removal]", e);
    return error("We couldn't save that just now. Try again in a minute, or write to us.");
  }
}

/** The button on /bot/confirm, from the link in the reply. Lands back on the page, which says what happened. */
export async function confirmRemovalRequest(form: FormData): Promise<void> {
  const s = String(form.get("s") ?? ""), t = String(form.get("t") ?? "");
  const outcome = await confirmRemoval(s, t);
  if (outcome.status === "invalid") redirect("/bot/confirm?done=invalid");
  redirect(`/bot/confirm?done=${outcome.verified.length === outcome.hosts.length ? "verified" : "confirmed"}`);
}
