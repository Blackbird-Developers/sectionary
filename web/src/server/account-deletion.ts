import { createHash, createHmac } from "node:crypto";
import type { SessionUser } from "@/server/accounts";
import { authDatabase as database } from "@/server/db";
import { emailConfigured, maskEmail, sendEmail } from "@/server/email";
import { accountDeletedEmail } from "@/lib/account-emails";
import { CONTACT_EMAIL } from "@/lib/site";

// Deleting an account (migration 40, docs/ACCOUNT-DELETION.md). The work is the database's delete_user(), in one
// transaction. This file computes the fingerprints the deletion log keeps instead of the address and the Paddle
// customer, and says when a delete has to wait (a live paid plan). The account page and the staff page call it.
//
// A fingerprint is an HMAC keyed from AUTH_ENCRYPTION_KEY (its own key: a hash of a label and that text, as
// unsubscribe.ts does), so the log cannot be turned back into addresses by hashing a list of them. A new
// AUTH_ENCRYPTION_KEY makes older rows unmatchable: "was this address deleted?" then answers no, and a late Paddle
// notice for an older deletion keeps its body.

const PURPOSE = "blimp/account-deletion/v1";

function key(): Buffer | null {
  const raw = process.env.AUTH_ENCRYPTION_KEY?.trim();
  return raw ? createHash("sha256").update(`${PURPOSE}\n${raw}`).digest() : null;
}

/** Deletes can be logged: AUTH_ENCRYPTION_KEY is set. Nothing is deleted without it. */
export const deletionConfigured = () => key() !== null;

/** The fingerprint of an address or a Paddle customer id, or null without AUTH_ENCRYPTION_KEY. Addresses compare in lower case. */
export function fingerprint(value: string): string | null {
  const k = key();
  return k ? createHmac("sha256", k).update(value.trim().toLowerCase()).digest("base64url") : null;
}

/**
 * A paid plan that will bill again: the same rule as delete_user(). The person cancels in Paddle first (the account
 * page links there), so refunds and the end date stay Paddle's. A cancellation already booked does not count.
 */
export const liveSubscription = (user: Pick<SessionUser, "paddleSubscriptionId" | "planStatus" | "cancelAt">) =>
  Boolean(user.paddleSubscriptionId) && ["active", "trialing", "past_due"].includes(user.planStatus ?? "") && !user.cancelAt;

export type DeleteOutcome = "deleted" | "not_found" | "live_subscription";
export type DeletedBy = { kind: "self" } | { kind: "staff"; staffId: string };

export class DeletionError extends Error {}

/**
 * Deletes the account and everything it holds (migration 40 lists what). Sessions go with it; the caller clears
 * the cookie. The address and Paddle customer are read here, locked, in the same transaction as the delete, so the
 * log's fingerprints are of the row deleted, not of an older copy the caller holds.
 */
export async function deleteAccount(user: Pick<SessionUser, "id">, by: DeletedBy): Promise<DeleteOutcome> {
  if (!deletionConfigured()) throw new DeletionError("Deleting accounts is not switched on for this deployment (AUTH_ENCRYPTION_KEY).");
  return database().begin(async (tx) => {
    const [row] = await tx`SELECT email, paddle_customer_id FROM users WHERE id = ${user.id} FOR UPDATE`;
    if (!row) return "not_found" as const;
    const emailPrint = fingerprint((row.email as string | null) ?? "");
    const customer = row.paddle_customer_id as string | null;
    const [done] = await tx`SELECT delete_user(${user.id}, ${by.kind}, ${by.kind === "staff" ? by.staffId : null}, ${emailPrint},
      ${customer ? fingerprint(customer) : null}) AS outcome`;
    return done.outcome as DeleteOutcome;
  }) as Promise<DeleteOutcome>;
}

/** One account's data (user_data(), migration 40, and watch_data(), migration 60): the staff export and the preview before a delete. Null when there is no such account. */
export async function userData(userId: string): Promise<Record<string, unknown> | null> {
  const [row] = await database()`SELECT user_data(${userId}) || watch_data(${userId}) AS data`;
  return (row?.data as Record<string, unknown> | null) ?? null;
}

/** The account with this address, for the staff page. */
export async function userIdByEmail(email: string): Promise<string | null> {
  const [row] = await database()`SELECT id FROM users WHERE lower(email) = ${email.trim().toLowerCase()}`;
  return (row?.id as string | undefined) ?? null;
}

/** When an account with this address was deleted, newest first (empty when never, or before the key changed). */
export async function deletionsOf(email: string): Promise<{ at: string; by: "self" | "staff" }[]> {
  const print = fingerprint(email);
  if (!print) return [];
  const rows = await database()`SELECT deleted_at, by_kind FROM account_deletions WHERE email_fingerprint = ${print} ORDER BY deleted_at DESC`;
  return rows.map((r) => ({ at: new Date(r.deleted_at as string).toISOString(), by: r.by_kind as "self" | "staff" }));
}

/** How many of each thing an export holds: the preview before a delete. */
export function dataSummary(data: Record<string, unknown>): { label: string; count: number }[] {
  const n = (k: string) => (Array.isArray(data[k]) ? (data[k] as unknown[]).length : 0);
  const items = Array.isArray(data.boards) ? (data.boards as { items?: unknown[] }[]).reduce((sum, b) => sum + (b.items?.length ?? 0), 0) : 0;
  return [
    { label: "Boards", count: n("boards") },
    { label: "Items on those boards", count: items },
    { label: "Items added to other people's boards (stay, unnamed)", count: n("items_on_other_boards") },
    { label: "Stores followed", count: n("store_follows") },
    { label: "Stores watched, now or before", count: n("watched_stores") },
    { label: "Weekly Watch issues", count: n("watch_issues") },
    { label: "Stores asked for in Watch", count: n("watch_requests") },
    { label: "API keys", count: n("api_keys") },
    { label: "Sessions", count: n("sessions") },
    { label: "Blocks opened (by day)", count: n("opened_blocks") },
    { label: "Removal requests (stay, unnamed)", count: n("takedown_requests") },
    { label: "Billing notices (stay, without their content)", count: n("billing_events") },
    { label: "Waitlist entry", count: data.waitlist ? 1 : 0 },
  ];
}

/**
 * The email after a delete ("Your Blimp account is deleted"), when the app sends its own email (email.ts). Never
 * fails the delete: the account is already gone, so a refused send is logged (address masked) and dropped.
 */
export async function tellDeleted(email: string, by: DeletedBy["kind"]): Promise<void> {
  if (!emailConfigured() || !email) return;
  try {
    await sendEmail({ to: email, ...accountDeletedEmail(by, CONTACT_EMAIL) });
  } catch (error) {
    console.error("[account deletion] the email after the delete failed", maskEmail(email), error instanceof Error ? error.message : error);
  }
}
