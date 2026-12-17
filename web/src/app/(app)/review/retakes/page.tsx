import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { RetakesStep } from "@/components/retakes-step";

export const metadata: Metadata = { title: "Retakes · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/retakes · staff only. The Retakes tile on Review (lib/review-steps.ts): every page retake, left for later, on its way in AWS or
 * waiting, and the ones whose tries ran out, for a person to decide.
 */
export default async function RetakesPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="retakes" step="retakes">
      <RetakesStep />
    </ReviewFrame>
  );
}
