import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewQueue } from "@/components/review-queue";

export const metadata: Metadata = { title: "Review blocks", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review · staff only (users.is_staff, migration 22). Anyone else, signed in or out, gets the
 * not-found page and none of the queue; the data behind it (/api/reviews) checks again on its own
 * and answers 404.
 */
export default async function ReviewPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return <ReviewQueue />;
}
