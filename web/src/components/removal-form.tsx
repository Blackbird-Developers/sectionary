"use client";

import { useActionState, useId } from "react";
import { Check } from "lucide-react";
import { requestRemoval, type RemovalState } from "@/app/(marketing)/bot/actions";
import { CopyButton } from "@/components/copy-button";
import { cn } from "@/lib/utils";

const initial: RemovalState = { status: "idle" };

const FIELD =
  "w-full min-w-0 rounded-lg border border-input bg-background px-3.5 text-[15px] outline-none transition-colors duration-150 placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 aria-invalid:border-destructive dark:bg-input/30";
const LABEL = "text-[14px] font-medium";
const HINT = "text-[13px] text-muted-foreground text-pretty";

/**
 * The removal request on /bot (docs/STORE-REMOVAL.md, RM-02). Works without JavaScript (a plain form post to the
 * server action); with it, the result replaces the form in place and is announced to screen readers.
 */
export function RemovalForm({ className }: { className?: string }) {
  const [state, action, pending] = useActionState(requestRemoval, initial);
  const id = useId();

  if (state.status === "sent") {
    return (
      <div role="status" className={cn("flex flex-col gap-3 rounded-xl border bg-card px-4 py-4", className)}>
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3.5" strokeWidth={3} />
          </span>
          <p className="text-[14px] leading-snug text-pretty">
            <span className="font-medium">We have your request.</span>{" "}
            <span className="text-muted-foreground">
              {state.scope === "ab"
                ? "We've stopped recording A/B tests on the store. "
                : "The store is already hidden from Blimp, and our crawler won't visit again. "}
              We&apos;ve written to <span className="text-foreground">{state.email}</span>: follow the link in that email to confirm the
              request is yours.
            </span>
          </p>
        </div>
        {state.rows.length > 0 && (
          <div className="flex flex-col gap-2 border-t pt-3">
            <p className={HINT}>
              If your email address isn&apos;t at the store&apos;s own domain, show us the store is yours by adding this line to its
              robots.txt:
            </p>
            {state.rows.map((r) => (
              <div key={r.host} className="flex flex-col gap-1">
                <span className="font-mono text-[12px] text-muted-foreground">{r.host}/robots.txt</span>
                <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2">
                  <code className="min-w-0 flex-1 font-mono text-[13px] break-all">{r.line}</code>
                  <CopyButton text={r.line} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const error = state.status === "error" ? state.message : null;
  const fields = state.status === "error" ? state.fields : null;
  return (
    <form action={action} noValidate className={cn("flex w-full flex-col gap-4", className)}>
      {/* Honeypot: hidden from people and from assistive tech. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Company
          <input type="text" name="company" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-store`} className={LABEL}>Store address</label>
        <input id={`${id}-store`} name="store" type="text" inputMode="url" autoComplete="url" autoCapitalize="none" spellCheck={false}
          required placeholder="yourstore.com" defaultValue={fields?.store} aria-describedby={error ? `${id}-error` : undefined}
          className={cn(FIELD, "h-11")} />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-email`} className={LABEL}>Your email</label>
        <input id={`${id}-email`} name="email" type="email" inputMode="email" autoComplete="email" required
          placeholder="you@yourstore.com" defaultValue={fields?.email} aria-describedby={`${id}-email-hint`}
          className={cn(FIELD, "h-11")} />
        <p id={`${id}-email-hint`} className={HINT}>An address at the store&apos;s own domain is the quickest way to show it&apos;s yours.</p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className={cn(LABEL, "mb-1.5")}>What should we do?</legend>
        <label className="flex items-start gap-2.5 text-[14px]">
          <input type="radio" name="scope" value="store" defaultChecked={fields?.scope !== "ab"} className="mt-1 accent-primary" />
          <span>Remove the whole store from Blimp and never crawl it again</span>
        </label>
        <label className="flex items-start gap-2.5 text-[14px]">
          <input type="radio" name="scope" value="ab" defaultChecked={fields?.scope === "ab"} className="mt-1 accent-primary" />
          <span>Only stop recording the store&apos;s A/B tests, and delete the records</span>
        </label>
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-others`} className={LABEL}>
          Other domains of the same brand <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea id={`${id}-others`} name="others" rows={2} autoCapitalize="none" spellCheck={false}
          placeholder="yourstore.co.uk, yourstore.de" defaultValue={fields?.others} aria-describedby={`${id}-others-hint`}
          className={cn(FIELD, "py-2.5")} />
        <p id={`${id}-others-hint`} className={HINT}>Regional stores, for example. We treat each one the same way.</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-reason`} className={LABEL}>
          Anything we should know <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <textarea id={`${id}-reason`} name="reason" rows={3} defaultValue={fields?.reason} className={cn(FIELD, "py-2.5")} />
      </div>

      <div className="flex flex-col gap-2">
        <button type="submit" disabled={pending}
          className="inline-flex h-11 items-center justify-center self-start rounded-lg bg-primary px-4 text-[14px] font-semibold text-primary-foreground outline-none transition-[background-color,opacity] duration-150 hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-60">
          {pending ? "Sending…" : "Send the request"}
        </button>
        <p id={`${id}-error`} aria-live="polite" className={cn("text-[13px]", error ? "text-destructive" : "sr-only")}>
          {error}
        </p>
      </div>
    </form>
  );
}
