import type { Metadata } from "next";
import { cookies } from "next/headers";
import { PENDING_COOKIE } from "@/server/auth";
import { pendingSignIn } from "@/server/two-step";
import { TwoStepSignIn } from "@/components/two-step-sign-in";

export const metadata: Metadata = { title: "Sign in", robots: { index: false } };
export const dynamic = "force-dynamic";

/**
 * The second step for accounts with two-step on: after the email link, the
 * authenticator code. TwoStepSignIn is rendered in every case, in the same
 * place, and decides itself whether the sign-in has timed out: a right code
 * clears the pending cookie and Next.js redraws this page, which then finds
 * no pending sign-in. Swapping the form out at that moment stopped it taking
 * the person on, so they read "timed out" while already signed in.
 */
export default async function TwoStepPage() {
  const pending = await pendingSignIn((await cookies()).get(PENDING_COOKIE)?.value);
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 py-6 sm:py-12">
      <TwoStepSignIn pending={pending ? { email: pending.email } : null} />
    </div>
  );
}
