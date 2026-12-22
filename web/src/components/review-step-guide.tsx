"use client";

import type { ReactNode } from "react";
import { Check, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The review panels (a block, a site, a design rating) as a guide read from top to bottom: numbered
 * steps, each saying whether it is still needed, optional, done or not needed for what was chosen,
 * and a Submit at the end that stays grey until every step that is needed is done. Staff found it
 * hard to tell what had to be filled in before a review could go: this says it on every step.
 */

/**
 * - `needed`: must be done before Submit, and is not yet.
 * - `optional`: can be left.
 * - `done`: answered.
 * - `skipped`: not needed for what was chosen; its body is not shown.
 * - `waiting`: an earlier step comes first; its body is not shown.
 */
export type StepState = "needed" | "optional" | "done" | "skipped" | "waiting";

export type GuideStep = {
  key: string;
  title: string;
  state: StepState;
  /** A line under the title: what the step asks for, or why it is not needed. */
  hint?: ReactNode;
  body?: ReactNode;
};

const BADGE: Record<StepState, { text: string; className: string }> = {
  needed: { text: "Required", className: "bg-primary/12 text-primary" },
  optional: { text: "Optional", className: "bg-muted text-muted-foreground" },
  done: { text: "Done", className: "bg-primary text-primary-foreground" },
  skipped: { text: "Not needed", className: "bg-muted text-muted-foreground" },
  waiting: { text: "Waiting", className: "bg-muted text-muted-foreground" },
};

export function StepGuide({ steps, label }: { steps: GuideStep[]; label: string }) {
  return (
    <ol aria-label={label} className="flex flex-col">
      {steps.map((s, i) => {
        const quiet = s.state === "skipped" || s.state === "waiting";
        return (
          <li key={s.key} className="relative flex gap-3 pb-5 last:pb-0">
            {/* The rail that joins one step to the next. */}
            {i < steps.length - 1 && <span className="absolute top-7 bottom-1 left-[11px] w-px bg-border" aria-hidden />}
            <span
              className={cn(
                "relative grid size-6 shrink-0 place-items-center rounded-full text-[11px] font-semibold tabular-nums",
                s.state === "done" ? "bg-primary text-primary-foreground" : s.state === "needed" ? "border-2 border-primary bg-card text-primary" : "border bg-card text-muted-foreground",
              )}
              aria-hidden
            >
              {s.state === "done" ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <div className={cn("flex min-w-0 flex-1 flex-col gap-2", quiet && "opacity-60")}>
              <div className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[13px] font-semibold">
                  <span className="sr-only">Step {i + 1}: </span>
                  {s.title}
                </span>
                <span className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold tracking-wide uppercase", BADGE[s.state].className)}>{BADGE[s.state].text}</span>
              </div>
              {s.hint && <p className="-mt-1 text-[12px] text-pretty text-muted-foreground">{s.hint}</p>}
              {!quiet && s.body}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The last step, pinned under the panel: grey until every needed step is done, and saying which one is
 * still missing. `missing` is null when it can go.
 */
export function SubmitStep({ step, label, missing, busy, onSubmit, enter = true, compact = false }: {
  step: number; label: string; missing: string | null; busy: boolean; onSubmit: () => void;
  /** Leave out the numbered heading: for a narrow panel where the pinned part must stay short. */
  compact?: boolean;
  /** Whether Enter submits where this is drawn (the review queues): the ready line says so. */
  enter?: boolean;
}) {
  const ready = missing === null;
  return (
    <div className="flex flex-col gap-1.5">
      {!compact && (
        <span className="flex items-center gap-2 text-[12px] font-semibold">
          <span className={cn("grid size-5 place-items-center rounded-full text-[10px] tabular-nums", ready ? "bg-primary text-primary-foreground" : "border text-muted-foreground")} aria-hidden>
            {step}
          </span>
          Submit your review
        </span>
      )}
      <Button size="lg" className="w-full" disabled={!ready || busy} onClick={onSubmit}>
        <Send /> {busy ? "Submitting…" : label}
      </Button>
      <p role="status" className={cn("text-[12px] text-pretty", ready ? "text-muted-foreground" : "font-medium text-foreground")}>
        {ready ? (enter ? "Ready to submit. Enter submits too." : "Ready to submit.") : `To submit: ${missing}`}
      </p>
    </div>
  );
}

/** A choice in a step: a card with a title and a line on what it does. */
export function ChoiceCard({ on, onClick, icon, title, about, kbd, disabled, note }: { on: boolean; onClick: () => void; icon?: ReactNode; title: string; about: string; kbd?: string; disabled?: boolean; /** A fact the choice is judged by, shown on the card (the type a block has now). */ note?: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        on ? "border-primary bg-primary/8 ring-1 ring-primary" : "bg-background hover:bg-muted",
      )}
    >
      {icon && <span className={cn("mt-0.5 shrink-0 [&_svg]:size-4", on ? "text-primary" : "text-muted-foreground")}>{icon}</span>}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center justify-between gap-2 text-[12px] font-semibold">
          {title}
          {kbd && <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none font-normal", on ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>{kbd}</kbd>}
        </span>
        <span className="text-[11px] leading-snug text-pretty text-muted-foreground">{about}</span>
        {note && <span className="mt-1 inline-flex max-w-full items-center gap-1 self-start rounded-md border bg-muted/60 px-1.5 py-0.5 text-[11px] leading-snug">{note}</span>}
      </span>
    </button>
  );
}
