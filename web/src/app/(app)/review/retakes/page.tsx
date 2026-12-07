import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { ReviewFrame } from "@/components/review-frame";
import { RetakesStep } from "@/components/retakes-step";

export const metadata: Metadata = { title: "Retakes · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * /review/retakes · staff only. Step 3 of Blocks (lib/review-steps.ts): every page retake, on its way in AWS or
 * waiting, and the ones whose tries ran out, for a person to decide.
 */
export default async function RetakesPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <ReviewFrame area="blocks" step="retakes">
      <RetakesStep />
    </ReviewFrame>
  );
}
