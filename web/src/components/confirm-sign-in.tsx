"use client";

import { useActionState } from "react";
import { useFinishSignIn } from "@/lib/finish-sign-in";
import Link from "next/link";
import { confirmSignIn, type LinkState } from "@/app/(app)/account/actions";
import { Button } from "@/components/ui/button";

const idle: LinkState = { status: "idle" };

/** One button between the email link and the session; see confirmSignIn for why. */
export function ConfirmSignIn({ tokenHash, type }: { tokenHash: string; type: string }) {
  const [state, confirm, submitting] = useActionState(confirmSignIn, idle);
  const pending = useFinishSignIn(state) || submitting;

  // This browser asked for no sign-in email (another device, or a link someone else sent): say so and wait for a second press.
  if (state.status === "confirm") {
    return (
      <form action={confirm} className="flex flex-col gap-3">
        <input type="hidden" name="token_hash" value={tokenHash} />
        <input type="hidden" name="type" value={type} />
        <input type="hidden" name="confirmed" value="1" />
        <p className="text-[14px] text-foreground">This device did not ask for a sign-in link.</p>
        <p className="text-[13px] text-muted-foreground">
          Only continue if you asked for this link yourself, from your own email. A link someone else sent you would sign you in to their account.
        </p>
        <Button type="submit" size="lg" disabled={pending} className="h-11 text-[14px] font-semibold">
          {pending ? "Signing in…" : "I asked for it, continue"}
        </Button>
        <Link href="/" className="text-center text-[13px] text-link underline-offset-4 hover:underline">
          I didn&apos;t ask for this
        </Link>
      </form>
    );
  }

  return (
    <form action={confirm} className="flex flex-col gap-3">
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <p className="text-[14px] text-muted-foreground">Tap the button to finish signing in on this device.</p>
      <Button type="submit" size="lg" disabled={pending} className="h-11 text-[14px] font-semibold">
        {pending ? "Signing in…" : "Continue"}
      </Button>
      {state.status === "error" && (
        <p aria-live="polite" className="text-[13px] text-destructive">
          {state.message}{" "}
          <Link href="/account" className="text-link underline-offset-4 hover:underline">Send a new link</Link>
        </p>
      )}
    </form>
  );
}
