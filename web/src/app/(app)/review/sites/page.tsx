import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { dayOn } from "@/server/review-day-store";
import { ReviewFrame } from "@/components/review-frame";
import { SiteQueue } from "@/components/site-review-queue";

export const metadata: Metadata = { title: "Sites · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/sites · staff only. Whole stores, one at a time: is a store worth having, and was it captured right. */
export default async function SitesReviewPage({ searchParams }: { searchParams: Promise<{ task?: string; host?: string; source?: string }> }) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  // From My day: one store of one pile, open, with its timer.
  const q = await searchParams;
  const task = dayOn() && q.task && q.host ? { id: q.task, host: q.host, source: "unreviewed" as const } : undefined;
  return (
    <ReviewFrame area="sites">
      <SiteQueue key={task?.id} task={task} />
    </ReviewFrame>
  );
}
