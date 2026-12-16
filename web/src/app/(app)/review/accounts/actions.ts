"use server";

import { currentUser } from "@/server/auth";
import { dataSummary, deleteAccount, DeletionError, deletionsOf, liveSubscription, tellDeleted, userData, userIdByEmail } from "@/server/account-deletion";
import { userById } from "@/server/accounts";

// Staff: requests to see or delete an account that come by email (DEL-06, DEL-07). Every action asks for staff on
// the server; the page being staff-only is not the check. Addresses travel in POST bodies, never in a URL, so
// they stay out of access logs.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type LookupState =
  | { status: "idle" }
  | { status: "found"; email: string; userId: string; summary: { label: string; count: number }[]; paidPlan: boolean; staff: boolean }
  | { status: "none"; email: string; deletions: { at: string; by: "self" | "staff" }[] }
  | { status: "deleted"; email: string }
  | { status: "error"; message: string; email?: string };

async function staffOnly() {
  const user = await currentUser();
  if (!user?.isStaff) throw new Error("Not found");
  return user;
}

const fail = (error: unknown, email?: string): LookupState => {
  if (error instanceof DeletionError) return { status: "error", message: error.message, email };
  console.error("[staff accounts]", error);
  return { status: "error", message: "Something went wrong on our side. Try again in a minute.", email };
};

/** Find the account with this address: what it holds, or when an account with it was deleted. */
export async function lookupAccount(_prev: LookupState, form: FormData): Promise<LookupState> {
  await staffOnly();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) return { status: "error", message: "That doesn't look like an email address.", email };
  try {
    const id = await userIdByEmail(email);
    if (!id) return { status: "none", email, deletions: await deletionsOf(email) };
    const [data, user] = await Promise.all([userData(id), userById(id)]);
    if (!data || !user) return { status: "none", email, deletions: await deletionsOf(email) };
    return { status: "found", email, userId: id, summary: dataSummary(data), paidPlan: liveSubscription(user), staff: user.isStaff };
  } catch (error) {
    return fail(error, email);
  }
}

/** Everything held about one account, as JSON, for a request to see it. */
export async function exportAccount(userId: string): Promise<{ ok: true; json: string } | { ok: false; message: string }> {
  await staffOnly();
  try {
    const data = await userData(userId);
    if (!data) return { ok: false, message: "That account is gone." };
    return { ok: true, json: JSON.stringify({ exported_at: new Date().toISOString(), ...data }, null, 2) };
  } catch (error) {
    console.error("[staff accounts] export", error);
    return { ok: false, message: "The export failed. Try again in a minute." };
  }
}

/** Delete the account, for a request by email. The address typed again must match: the confirm step. */
export async function deleteByStaff(_prev: LookupState, form: FormData): Promise<LookupState> {
  const staff = await staffOnly();
  const userId = String(form.get("user_id") ?? "");
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const typed = String(form.get("confirm") ?? "").trim().toLowerCase();
  if (typed !== email) return { status: "error", message: "Type the address exactly to confirm.", email };
  if (userId === staff.id) return { status: "error", message: "Delete your own account from your account page.", email };
  try {
    const user = await userById(userId);
    if (!user || user.email.toLowerCase() !== email) return { status: "error", message: "That account has changed. Look it up again.", email };
    const outcome = await deleteAccount(user, { kind: "staff", staffId: staff.id });
    if (outcome === "live_subscription") return { status: "error", message: "This account's plan is still running. It has to be cancelled in Paddle first.", email };
    await tellDeleted(user.email, "staff");
    return { status: "deleted", email };
  } catch (error) {
    return fail(error, email);
  }
}
