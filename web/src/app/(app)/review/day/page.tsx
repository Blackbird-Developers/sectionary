import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { currentUser } from "@/server/auth";
import { database } from "@/server/db";
import { dayOn, personOf } from "@/server/review-day-store";
import { MyDayScreen } from "@/components/review-day";

export const metadata: Metadata = { title: "My day · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/day · staff on the review team only, and only while REVIEW_DAY is on. What this person reviews today. */
export default async function ReviewDayPage() {
  if (!dayOn()) notFound();
  const user = await currentUser();
  if (!user?.isStaff || !(await personOf(database(), user.id))) notFound();
  return <MyDayScreen />;
}
