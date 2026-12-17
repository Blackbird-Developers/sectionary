import type { Metadata } from "next";
import Link from "next/link";
import { checkUnsubscribe } from "@/server/unsubscribe";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Email about followed stores", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Where "Stop these emails" in the email about followed stores lands (server/unsubscribe.ts). Opening it changes
 * nothing, so a mail scanner that follows the link can't turn the email off; the button does, with a plain form POST
 * (no script, no sign-in), and the page then says so. Follows stay either way.
 */
export default async function UnsubscribePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { u, t, done } = await searchParams;
  const valid = checkUnsubscribe(u, t);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-12 sm:py-20">
      {!valid ? (
        <>
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">This link doesn&apos;t work</h1>
          <p className="text-[14px] text-muted-foreground text-pretty">
            It may have been cut short when it was copied. Log in and choose what you get by email on your account page.
          </p>
          <Link href="/account?tab=emails" className="self-start rounded-sm text-[14px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            Go to your account
          </Link>
        </>
      ) : done === "1" ? (
        <>
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Done: no more of these emails</h1>
          <p className="text-[14px] text-muted-foreground text-pretty">
            You still follow your stores, and what their A/B tests do still shows on the A/B tests page, under Following. You can turn the email back on
            from there or from your account page.
          </p>
          <Link href="/tests?view=following" className="self-start rounded-sm text-[14px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            See the stores you follow
          </Link>
        </>
      ) : (
        <>
          <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Stop the email about the stores you follow?</h1>
          <p className="text-[14px] text-muted-foreground text-pretty">
            You&apos;ll still follow them, and their A/B tests still show on the A/B tests page, under Following. Sign-in codes keep coming.
          </p>
          <form method="post" action={`/api/emails/unsubscribe?u=${encodeURIComponent(u)}&t=${encodeURIComponent(String(t))}`}>
            <input type="hidden" name="from" value="page" />
            <Button type="submit">Stop these emails</Button>
          </form>
        </>
      )}
    </div>
  );
}
