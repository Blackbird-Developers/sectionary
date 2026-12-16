import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { authDatabase as database } from "@/server/db";
import { sendEmail } from "@/server/email";
import { deleteCodeEmail } from "@/lib/account-emails";
import { CONTACT_EMAIL } from "@/lib/site";

// The six-digit code that confirms deleting an account (migration 42), made and checked here and sent in our own
// email (email.ts), not Supabase's sign-in email. Only a keyed hash is stored: HMAC from AUTH_ENCRYPTION_KEY (its
// own key, as unsubscribe.ts does), over the user id and the code, so a copy of the table is no use without the
// key. One live code per account; it lasts CODE_MINUTES, works once, and MAX_TRIES wrong codes end it.

export const CODE_MINUTES = 15;
export const MAX_TRIES = 5;
const PURPOSE = "blimp/delete-code/v1";

export class DeleteCodeError extends Error {}

function key(): Buffer {
  const raw = process.env.AUTH_ENCRYPTION_KEY?.trim();
  if (!raw) throw new DeleteCodeError("Deleting accounts is not switched on for this deployment (AUTH_ENCRYPTION_KEY).");
  return createHash("sha256").update(`${PURPOSE}\n${raw}`).digest();
}

const hashCode = (userId: string, code: string) => createHmac("sha256", key()).update(`${userId.toLowerCase()}:${code}`).digest();

/** A new code for the account, replacing any older one, emailed to `email`. */
export async function sendDeleteCode(userId: string, email: string): Promise<void> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await database()`INSERT INTO account_delete_codes (user_id, code_hash, expires_at)
    VALUES (${userId}, ${hashCode(userId, code).toString("base64url")}, now() + make_interval(mins => ${CODE_MINUTES}))
    ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, created_at = now()`;
  await sendEmail({ to: email, ...deleteCodeEmail(code, CODE_MINUTES, CONTACT_EMAIL) });
}

type Verdict = "ok" | "none" | "expired" | "wrong" | "locked";

/**
 * Checks the code and uses it up; throws DeleteCodeError with what to tell the person when it is not right.
 * A wrong code counts as a try, the last allowed one ends the code; the right one is gone once checked.
 */
export async function checkDeleteCode(userId: string, input: string): Promise<void> {
  const code = input.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) throw new DeleteCodeError("Enter the code from the email: six digits.");
  const given = hashCode(userId, code);
  // The verdict comes out of the transaction rather than an error thrown inside it, so a wrong try is kept.
  const verdict = (await database().begin(async (tx) => {
    const [row] = await tx`SELECT code_hash, expires_at <= now() AS expired, attempts FROM account_delete_codes WHERE user_id = ${userId} FOR UPDATE`;
    if (!row) return "none";
    if (row.expired) {
      await tx`DELETE FROM account_delete_codes WHERE user_id = ${userId}`;
      return "expired";
    }
    const stored = Buffer.from(row.code_hash as string, "base64url");
    if (stored.length === given.length && timingSafeEqual(stored, given)) {
      await tx`DELETE FROM account_delete_codes WHERE user_id = ${userId}`;
      return "ok";
    }
    if (Number(row.attempts) + 1 >= MAX_TRIES) {
      await tx`DELETE FROM account_delete_codes WHERE user_id = ${userId}`;
      return "locked";
    }
    await tx`UPDATE account_delete_codes SET attempts = attempts + 1 WHERE user_id = ${userId}`;
    return "wrong";
  })) as Verdict;
  if (verdict === "ok") return;
  throw new DeleteCodeError({
    none: "There's no code waiting for this account. Ask for a new one.",
    expired: "That code has expired. Ask for a new one.",
    locked: "Too many wrong codes. Ask for a new one.",
    wrong: "That code didn't match. Check the newest email from Blimp.",
  }[verdict]);
}
