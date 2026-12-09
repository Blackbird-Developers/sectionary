import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { currentUser } from "@/server/auth";
import { StaffAccounts } from "@/components/staff-accounts";

export const metadata: Metadata = { title: "Accounts · Review", robots: { index: false } };
export const dynamic = "force-dynamic";

/** /review/accounts · staff only. Requests by email to see or delete an account (migration 40). */
export default async function StaffAccountsPage() {
  const user = await currentUser();
  if (!user?.isStaff) notFound();
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 py-2 sm:py-6">
      <Link href="/review" className="inline-flex items-center gap-1 self-start rounded text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft aria-hidden className="size-3.5" /> Review
      </Link>
      <div>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Accounts</h1>
        <p className="mt-1 text-[14px] text-muted-foreground text-pretty">
          For someone who writes in to see or delete their data. Check the request came from the account&apos;s own address first.
          People can also delete their account themselves on the account page.
        </p>
      </div>
      <StaffAccounts />
    </div>
  );
}
