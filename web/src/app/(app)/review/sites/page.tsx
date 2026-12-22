import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { dayOn } from "@/server/review-day-store";
import { ReviewFrame } from "@/components/review-frame";
import { SiteQueue } from "@/components/site-review-queue";
import { ReviewWizard } from "@/components/review-wizard";

export const metadata: Metadata = { title: "Sites · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/sites · staff only. Whole stores, one at a time: is a store worth having, and was it captured right. */
export default async function SitesReviewPage({ searchParams }: { searchParams: Promise<{ task?: string; host?: string; source?: string }> }) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  // From My day: that one store as a guided walk, page by page and block by block, with its timer started (components/review-wizard.tsx).
  const q = await searchParams;
  if (dayOn() && q.task && q.host) return <ReviewWizard key={q.task} taskId={q.task} />;
  return (
    <ReviewFrame area="sites">
      <SiteQueue />
    </ReviewFrame>
  );
}
