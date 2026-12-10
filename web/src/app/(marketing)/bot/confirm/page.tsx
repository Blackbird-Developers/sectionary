import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { confirmRemovalRequest } from "../actions";

export const metadata: Metadata = { title: "Confirm your removal request", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const H1 = "font-heading text-[22px] font-extrabold tracking-[-0.03em]";
const TEXT = "text-[14px] text-muted-foreground text-pretty";
const LINK = "self-start rounded-sm text-[14px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";

/**
 * Where "Confirm the request" in the reply to a removal request lands (docs/STORE-REMOVAL.md). Opening it changes
 * nothing, so a mail scanner that follows the link can't confirm for anyone; the button does, with a plain form POST
 * (no script, no sign-in), and the page then says what happened.
 */
export default async function ConfirmRemovalPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { s, t, done } = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-12 sm:py-20">
      {done === "verified" ? (
        <>
          <h1 className={H1}>Thanks, that&apos;s all we need</h1>
          <p className={TEXT}>
            Your address is at the store&apos;s own domain, so the request is confirmed. The store stays hidden from Blimp, and within 48
            hours we delete everything we hold about it. We&apos;ll write when it&apos;s done.
          </p>
        </>
      ) : done === "confirmed" ? (
        <>
          <h1 className={H1}>Thanks, your address is confirmed</h1>
          <p className={TEXT}>
            The store stays hidden from Blimp. To show us it&apos;s yours, add the line from our email to its robots.txt, or reply from an
            address at the store&apos;s own domain. We&apos;ll write when it&apos;s done.
          </p>
        </>
      ) : done === "invalid" || !one(s) || !one(t) ? (
        <>
          <h1 className={H1}>This link doesn&apos;t work</h1>
          <p className={TEXT}>It may have been cut short when it was copied. Open it again from the email, or send the request again.</p>
          <Link href="/bot#removal" className={LINK}>Go to the removal form</Link>
        </>
      ) : (
        <>
          <h1 className={H1}>Confirm your removal request?</h1>
          <p className={TEXT}>This tells us the request came from you. If you didn&apos;t ask for it, close this page and nothing changes.</p>
          <form action={confirmRemovalRequest}>
            <input type="hidden" name="s" value={one(s)} />
            <input type="hidden" name="t" value={one(t)} />
            <Button type="submit">Confirm the request</Button>
          </form>
        </>
      )}
    </div>
  );
}
