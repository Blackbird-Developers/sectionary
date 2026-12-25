import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requestsSwitch } from "@/server/watch";
import { watchReviewer, watchReviewTitle } from "@/server/watch-page";
import { reviewQueue } from "@/server/watch-queue";
import { WatchReview } from "@/components/watch-review";

export const generateMetadata = () => watchReviewTitle("Weekly checks · Review");
export const dynamic = "force-dynamic";

/** /review/watch · staff only, and a 404 until WATCH_REVIEW is on. Competitor Watch's checks that wait for a person (migration 61). */
export default async function WatchReviewPage() {
  if (!(await watchReviewer())) notFound();
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 py-2">
      <Link href="/review" className="inline-flex items-center gap-1 self-start rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft aria-hidden className="size-3.5" /> Review
      </Link>
      <div>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Weekly checks</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-pretty text-muted-foreground">
          One decision here reaches everyone who watches the store. Nothing is shown to them before you approve it.
        </p>
        {requestsSwitch() && (
          <Link href="/review/watch/requests" className="mt-2 inline-block text-[13px] font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">Stores customers asked for</Link>
        )}
      </div>
      <WatchReview first={await reviewQueue()} />
    </div>
  );
}
