import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { database } from "@/server/db";
import { dayOn, seesReport } from "@/server/review-day-store";
import { ReviewFrame } from "@/components/review-frame";
import { DesignRateQueue } from "@/components/design-rate-queue";

export const metadata: Metadata = { title: "Rate design · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/design · staff only. How good each store's design is, from 1 Weak to 4 Exceptional. */
export default async function DesignReviewPage({ searchParams }: { searchParams: Promise<{ task?: string; host?: string; source?: string }> }) {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  // From My day: one store of one pile, open, with its timer.
  const q = await searchParams;
  const source = (["rate", "second", "settle"] as const).find((s) => s === q.source) ?? ("rate" as const);
  const task = dayOn() && q.task && q.host ? { id: q.task, host: q.host, source } : undefined;
  return (
    <ReviewFrame area="design">
      <DesignRateQueue key={task?.id} task={task} report={await seesReport(database(), user.id)} />
    </ReviewFrame>
  );
}
