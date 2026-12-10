import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { AbReviewBoard } from "@/components/ab-review-board";
import { abReviewList } from "@/server/ab-review";

export const metadata: Metadata = { title: "A/B tests · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/ab · staff only. Every live A/B test of our stores, store by store: what it changes in short, a link to
 * see each version, and whether it can be pictured and where (lib/ab-review.ts, migration 0043).
 */
export default async function AbReviewPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  const list = await abReviewList().catch((error: unknown) => {
    console.error(error);
    return null;
  });
  return (
    <ReviewFrame area="ab">
      {list ? (
        <AbReviewBoard initial={list} />
      ) : (
        <p className="rounded-xl border bg-card px-4 py-6 text-[14px] text-muted-foreground">The A/B tests could not be loaded. Try again in a moment.</p>
      )}
    </ReviewFrame>
  );
}
