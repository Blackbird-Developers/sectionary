// What a store's week came to, as a label with its own icon and colour (Competitor Watch). Each state reads differently
// without colour too: the icon and the words carry it. Shared by the weekly issue, a store's history and the samples.

import { ArrowLeftRight, CalendarX, Check, CircleHelp, Clock, EyeOff, Flag, Hourglass, Milestone, Pause, TriangleAlert, type LucideIcon } from "lucide-react";
import type { WatchState } from "@/contracts/api";
import { cn } from "@/lib/utils";

export const WATCH_LABEL: Record<WatchState, string> = {
  changed: "Changed", unsure: "Can't compare", baseline: "First check", pending: "In review", waiting: "Not checked yet",
  missed: "Check missed", paused: "Paused", quiet: "No change", unavailable: "Not available",
};

/** A can't-compare week a person approved as the new starting point (lib/watch-history.ts): its own label and icon. */
export const RESTART_LABEL = "New starting point";
const RESTART = { icon: Milestone, tone: "border-primary/60 text-primary bg-primary/5" };
/** A week no check was run in at all (a gap, lib/watch-history.ts): the weekly checks were off. Never a check that did not work. */
export const NOT_RUN_LABEL = "No check run";
const NOT_RUN = { icon: CalendarX, tone: "border-muted-foreground/40 text-muted-foreground" };
/** The words for a week, a new starting point and a week no check was run in included. */
export const weekLabel = (state: WatchState, restart = false, gap = false) =>
  (restart ? RESTART_LABEL : gap && state === "missed" ? NOT_RUN_LABEL : WATCH_LABEL[state]);

const LOOK: Record<WatchState, { icon: LucideIcon; tone: string }> = {
  changed: { icon: ArrowLeftRight, tone: "bg-primary text-primary-foreground border-transparent" },
  baseline: { icon: Flag, tone: "border-primary/60 text-primary bg-primary/5" },
  quiet: { icon: Check, tone: "bg-muted text-muted-foreground border-transparent" },
  pending: { icon: Hourglass, tone: "bg-amber-400/20 text-amber-900 border-amber-500/40 dark:text-amber-200" },
  waiting: { icon: Clock, tone: "border-dashed border-muted-foreground/50 text-muted-foreground" },
  missed: { icon: TriangleAlert, tone: "bg-destructive/10 text-destructive border-destructive/40" },
  unsure: { icon: CircleHelp, tone: "bg-violet-500/15 text-violet-900 border-violet-500/40 dark:text-violet-200" },
  paused: { icon: Pause, tone: "border-muted-foreground/40 text-muted-foreground" },
  unavailable: { icon: EyeOff, tone: "border-muted-foreground/40 text-muted-foreground line-through" },
};

const lookOf = (state: WatchState, restart: boolean, gap: boolean) => (restart ? RESTART : gap && state === "missed" ? NOT_RUN : LOOK[state]);

export function WatchStateBadge({ state, restart = false, gap = false, className }: { state: WatchState; restart?: boolean; gap?: boolean; className?: string }) {
  const { icon: Icon, tone } = lookOf(state, restart, gap);
  return (
    <span className={cn("inline-flex w-fit items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap", tone, className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      {weekLabel(state, restart, gap)}
    </span>
  );
}

/** The state's icon alone, in its colours: a dot on the history strip. The words go beside it or in its label. */
export function WatchStateDot({ state, restart = false, gap = false, className }: { state: WatchState; restart?: boolean; gap?: boolean; className?: string }) {
  const { icon: Icon, tone } = lookOf(state, restart, gap);
  return (
    <span aria-hidden className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-full border", tone, className)}>
      <Icon className="size-3.5" />
    </span>
  );
}
