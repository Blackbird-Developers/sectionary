import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { MyReviews } from "@/components/review-queue";

export const metadata: Metadata = { title: "My reviews · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/mine · staff only. Everything you decided, newest first, and what happened to it. */
export default async function MyReviewsPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="mine">
      <MyReviews />
    </ReviewFrame>
  );
}
