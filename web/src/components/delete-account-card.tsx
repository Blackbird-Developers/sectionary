"use client";

import Link from "next/link";
import { useActionState, useId, useState, useTransition } from "react";
import { deleteAccountAction, requestDeleteCode, type DeleteState } from "@/app/(app)/account/actions";
import { Button } from "@/components/ui/button";
import { field } from "@/components/sign-in-form";
import { cn } from "@/lib/utils";

const idle: DeleteState = { status: "idle" };
const danger = "bg-destructive text-white hover:bg-destructive/85";

type Props = {
  email: string;
  /** Two-step sign-in is on: the authenticator code is asked too. */
  twoStep: boolean;
  /** A paid plan that will bill again: cancel it first (server/account-deletion.ts liveSubscription). */
  paidPlan: boolean;
};

/** "Delete my account" on the account page: what goes, a code by email (and the authenticator code), then the delete. */
export function DeleteAccountCard({ email, twoStep, paidPlan }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Delete account" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <p className="font-heading text-[15px] font-semibold">Delete account</p>
      <p className="text-[13px] text-muted-foreground text-pretty">
        Deletes your account and everything in it: your boards and Saved, the stores you follow, your API keys, the blocks you&apos;ve
        opened, and every sign-in. Items you added to someone else&apos;s board stay on it, without your name. This can&apos;t be undone.
      </p>
      {paidPlan ? (
        <p className="text-[13px] text-muted-foreground">Your plan is still running. Cancel it under{" "}
          <Link href="/account?tab=plan" className="font-medium text-link underline-offset-4 hover:underline">Plan &amp; billing</Link> first, then come back here.
        </p>
      ) : open ? (
        <Steps email={email} twoStep={twoStep} onCancel={() => setOpen(false)} />
      ) : (
        <Button variant="outline" className="self-start" onClick={() => setOpen(true)}>Delete my account…</Button>
      )}
    </section>
  );
}

function Steps({ email, twoStep, onCancel }: { email: string; twoStep: boolean; onCancel: () => void }) {
  const [sent, send, sending] = useActionState(requestDeleteCode, idle);
  const [result, setResult] = useState<DeleteState>(idle);
  const [removing, startRemoving] = useTransition();
  const id = useId();
  // The home page loads in full straight from here, as Log out does in account-menu.tsx, so the header and everything
  // else forget the deleted account. Not from an effect on the result: the action signs out, Next.js then re-renders
  // /account as the sign-in form in the same response, and this card is gone before an effect could run (9 Dec 2026).
  const remove = (form: FormData) =>
    startRemoving(async () => {
      const outcome = await deleteAccountAction(idle, form);
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a soft navigation would keep the deleted account in memory
      if (outcome.status === "deleted") window.location.assign("/blocks?account=deleted");
      setResult(outcome);
    });
  if (result.status === "deleted") return <p role="status" className="text-[13px] text-muted-foreground">Your account is deleted. Taking you to the home page…</p>;
  // Back to the first step when the code step says to start again (a plan that is live after all).
  const codeStep = sent.status === "sent" && !(result.status === "error" && result.step === "start");
  const startError = sent.status === "error" ? sent.message : result.status === "error" && result.step === "start" ? result.message : null;
  const codeError = result.status === "error" && result.step === "code" ? result.message : null;

  if (!codeStep) {
    return (
      <form action={send} className="flex flex-col gap-2">
        <p className="text-[13px] text-muted-foreground">
          To make sure it&apos;s you, we&apos;ll email a code to <span className="text-foreground">{email}</span>.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={sending}>{sending ? "Sending…" : "Email me a code"}</Button>
          <Button variant="ghost" onClick={onCancel}>Keep my account</Button>
        </div>
        <p aria-live="polite" className={cn("text-[13px] text-destructive", !startError && "sr-only")}>{startError}</p>
      </form>
    );
  }

  return (
    <form action={remove} className="flex flex-col gap-3" noValidate>
      <p className="text-[13px] text-muted-foreground">
        We&apos;ve emailed a code to <span className="text-foreground">{email}</span>. Type it here to delete the account.
      </p>
      <label className="flex flex-col gap-1 text-[13px]">
        <span>Code from the email</span>
        <input
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={10}
          placeholder="123456"
          aria-invalid={codeError ? true : undefined}
          aria-describedby={codeError ? `${id}-error` : undefined}
          className={cn(field, "font-mono tracking-[0.2em]")}
        />
      </label>
      {twoStep && (
        <label className="flex flex-col gap-1 text-[13px]">
          <span>Code from your authenticator app, or a recovery code</span>
          <input name="two_step_code" autoComplete="off" maxLength={20} placeholder="123456" className={cn(field, "font-mono tracking-[0.2em]")} />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={removing} className={danger}>{removing ? "Deleting…" : "Delete my account for good"}</Button>
        <Button variant="ghost" onClick={onCancel}>Keep my account</Button>
      </div>
      <p id={`${id}-error`} aria-live="polite" className={cn("text-[13px] text-destructive", !codeError && "sr-only")}>{codeError}</p>
    </form>
  );
}
