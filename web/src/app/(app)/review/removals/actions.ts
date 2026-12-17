"use server";

import { redirect } from "next/navigation";
import { currentUser } from "@/server/auth";
import { addRequestByHand, blockHost, checkRobots, liftBlock, QueueError, rejectRequest, verifyRequest } from "@/server/removal-queue";
import { RemovalError, removeStore } from "@/server/store-removal";
import { storeHost } from "@/lib/removal";

// Staff decisions on store removal requests (docs/STORE-REMOVAL.md, RM-07). Every action asks for staff on the server;
// the page being staff-only is not the check. Each lands back on the queue with what happened. Addresses travel in
// POST bodies, never in the URL.

async function staffOnly() {
  const user = await currentUser();
  if (!user?.isStaff) throw new Error("Not found");
  return user;
}

const back = (kind: "ok" | "err", message: string): never => redirect(`/review/removals?${kind}=${encodeURIComponent(message.slice(0, 300))}`);
const field = (form: FormData, name: string, max = 2000) => String(form.get(name) ?? "").trim().slice(0, max);
const note = (form: FormData) => field(form, "note") || null;

async function attempt(work: () => Promise<string>): Promise<never> {
  let message: string;
  try {
    message = await work();
  } catch (error) {
    if (error instanceof QueueError || error instanceof RemovalError) back("err", error.message);
    console.error("[removal queue]", error);
    back("err", "Something went wrong on our side. Try again in a minute.");
  }
  return back("ok", message!);
}

export async function addByHand(form: FormData): Promise<void> {
  await staffOnly();
  await attempt(async () => {
    const host = field(form, "host", 300);
    await addRequestByHand({ host, email: field(form, "email", 300), reason: field(form, "reason"), scope: form.get("scope") === "ab" ? "ab" : "store" });
    return `Request for ${storeHost(host) ?? host} added. ${form.get("scope") === "ab" ? "Its A/B tests are left out now." : "The store is hidden now."}`;
  });
}

export async function verify(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => {
    await verifyRequest(field(form, "id", 64), "staff", staff.id, note(form));
    return "Verified. Remove the store when you're ready.";
  });
}

export async function robots(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => {
    const { found, detail } = await checkRobots(field(form, "id", 64), staff.id);
    if (!found) throw new QueueError(detail);
    return `${detail} The request is verified.`;
  });
}

export async function reject(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => {
    await rejectRequest(field(form, "id", 64), staff.id, note(form));
    return "Closed. The store shows again, unless another request or a block by hand still holds it.";
  });
}

export async function remove(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => {
    const host = storeHost(field(form, "host", 300));
    if (!host || storeHost(field(form, "confirm", 300)) !== host) throw new QueueError("Type the store's address exactly to confirm.");
    const r = await removeStore(host, { kind: "staff", userId: staff.id });
    const rows = Object.values(r.rows).reduce((a, b) => a + b, 0);
    return `${host} removed: ${r.objectsDeleted} file(s) and ${rows} row(s) deleted${r.objectsKept ? `, ${r.objectsKept} shared file(s) kept` : ""}; CDN ${r.cdn ?? "not asked"}; ${r.told} requester(s) told.`;
  });
}

export async function block(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => `${await blockHost(field(form, "host", 300), staff.id, note(form))} is blocked and hidden.`);
}

export async function lift(form: FormData): Promise<void> {
  const staff = await staffOnly();
  await attempt(async () => {
    const host = field(form, "host", 300);
    await liftBlock(host, staff.id, note(form));
    return `${host} is no longer blocked by hand.`;
  });
}
