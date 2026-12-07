import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { IncomingQueue } from "@/components/incoming-queue";
import { ReviewFrame } from "@/components/review-frame";

export const metadata: Metadata = { title: "Incoming · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/incoming · staff only (users.is_staff). Step 1 of Blocks (lib/review-steps.ts): where every capture the harvester brings in waits
 * until it is approved (migration 0026): no user sees a new page, or a recapture of a live one,
 * before that. Anyone else, signed in or out, gets the not-found page; the data behind it
 * (/api/reviews/incoming) checks again on its own and answers 404.
 */
export default async function IncomingPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="blocks" step="incoming">
      <IncomingQueue />
    </ReviewFrame>
  );
}
