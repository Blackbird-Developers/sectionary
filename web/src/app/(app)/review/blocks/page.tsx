import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { BlockQueue } from "@/components/review-queue";

export const metadata: Metadata = { title: "Fix blocks · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/blocks · staff only. Fix blocks, a tab of Sites (lib/review-steps.ts): live blocks someone flagged on the wall,
 * that a capture rule suspects, or that an AI review was unsure of; and the wall to browse, and what is hidden.
 */
export default async function FixBlocksPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="sites" step="blocks">
      <BlockQueue screen="fix" />
    </ReviewFrame>
  );
}
