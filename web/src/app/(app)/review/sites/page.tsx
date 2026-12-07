import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { SiteQueue } from "@/components/site-review-queue";

export const metadata: Metadata = { title: "Sites · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/sites · staff only. Whole stores, one at a time: is a store worth having, and was it captured right. */
export default async function SitesReviewPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="sites">
      <SiteQueue />
    </ReviewFrame>
  );
}
