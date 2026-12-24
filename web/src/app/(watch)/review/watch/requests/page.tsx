import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { database } from "@/server/db";
import { requestsSwitch } from "@/server/watch";
import { watchReviewer, watchReviewTitle } from "@/server/watch-page";
import { requestQueue } from "@/server/watch-requests";
import { WatchRequestQueueView } from "@/components/watch-request-queue";

export const generateMetadata = () => watchReviewTitle("Watch requests · Review");
export const dynamic = "force-dynamic";

/**
 * /review/watch/requests · staff only, and a 404 until WATCH_REVIEW and WATCH_REQUESTS are on. The stores customers
 * asked Watch for (BLIMP-79, BLIMP-80): one row a storefront, how many wait and never who, and the final decline.
 */
export default async function WatchRequestsPage() {
  if (!requestsSwitch() || !(await watchReviewer())) notFound();
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 py-2">
      <Link href="/review/watch" className="inline-flex items-center gap-1 self-start rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft aria-hidden className="size-3.5" /> Weekly checks
      </Link>
      <div>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Watch requests</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-pretty text-muted-foreground">
          Stores customers asked us to check. Their first checks come to Weekly checks like any other; two approved, comparable
          checks publish the store by themselves. Customers only ever see that they asked, or your reason if you decline.
        </p>
      </div>
      <WatchRequestQueueView first={await requestQueue(database())} />
    </div>
  );
}
