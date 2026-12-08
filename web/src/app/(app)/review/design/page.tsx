import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { DesignRateQueue } from "@/components/design-rate-queue";

export const metadata: Metadata = { title: "Rate design · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/design · staff only. How good each store's design is, from 1 Weak to 4 Exceptional. */
export default async function DesignReviewPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="design">
      <DesignRateQueue />
    </ReviewFrame>
  );
}
