import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/server/auth";
import { database } from "@/server/db";
import { dayOn, personOf } from "@/server/review-day-store";
import { ReviewHome } from "@/components/review-home";
import { oldTabHref } from "@/lib/review-steps";

export const metadata: Metadata = { title: "Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review · staff only (users.is_staff, migration 22). Anyone else, signed in or out, gets the
 * not-found page; the data behind it (/api/reviews) checks again on its own and answers 404.
 * Pick what to review (lib/review-steps.ts): Blocks, Sites, Rate design or My reviews.
 * The old tabs (/review?tab=sites, ?tab=design, ?tab=mine: the flag on a site's page, the MCP
 * review tools, bookmarks) go to where each lives now.
 */
export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const { tab } = await searchParams;
  const moved = oldTabHref(tab);
  if (moved) redirect(moved);
  return <ReviewHome day={dayOn() && (await personOf(database(), user.id)) !== null} />;
}
