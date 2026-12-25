import { cache } from "react";
import type { Metadata } from "next";
import { currentUser } from "@/server/auth";
import { watchAccess } from "@/server/watch";
import { watchReviewOn } from "@/server/watch-queue";
/** The account and its Watch access, asked once per request for the page and its title. */
export const watchVisitor = cache(async () => { const user = await currentUser(); return { user, access: await watchAccess(user) }; });
/** The page's own title, or nothing (the app's default title) for someone who may not know Watch exists. */
export async function watchTitle(title: string): Promise<Metadata> {
  const { access } = await watchVisitor();
  return access === "off" || access === "not-invited" ? {} : { title, robots: { index: false } };
}
/** Whether this request may see Watch's staff pages: the review switch is on and the account is staff. Asked once, like watchVisitor. */
export const watchReviewer = cache(async () => watchReviewOn() && (await currentUser())?.isStaff === true);
/** A staff page's own title, or nothing for everyone else. */
export async function watchReviewTitle(title: string): Promise<Metadata> {
  return (await watchReviewer()) ? { title, robots: { index: false } } : {};
}
