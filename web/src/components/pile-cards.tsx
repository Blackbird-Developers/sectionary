"use client";

import { cn } from "@/lib/utils";

/**
 * A screen's piles as cards, in two groups: "To do" (what waits for a decision) and "Browse" (the big lists worked
 * through when there is time). Each card says what is in the pile in a few words, and how many. They look like the
 * step cards on the Blocks screens (components/review-frame.tsx), so a pile reads as part of the same process.
 */
export type Pile<K extends string> = { key: K; label: string; sub: string };

export function PileCards<K extends string>({
  todo,
  browse = [],
  value,
  counts,
  onPick,
  label = "Piles",
}: {
  todo: readonly Pile<K>[];
  browse?: readonly Pile<K>[];
  /** The pile shown; null when none is (a report, say). */
  value: K | null;
  counts: Partial<Record<K, number>> | null;
  onPick: (key: K) => void;
  label?: string;
}) {
  const group = (title: string, piles: readonly Pile<K>[]) =>
    piles.length > 0 && (
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{title}</p>
        <div className="flex flex-wrap gap-2">
          {piles.map((p) => (
            <PileCard key={p.key} pile={p} count={counts?.[p.key]} on={value === p.key} onPick={() => onPick(p.key)} />
          ))}
        </div>
      </div>
    );
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-start gap-x-6 gap-y-3">
      {group("To do", todo)}
      {group("Browse", browse)}
    </div>
  );
}

function PileCard<K extends string>({ pile, count, on, onPick }: { pile: Pile<K>; count: number | undefined; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cn(
        "flex w-[168px] flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary bg-primary/8" : "bg-card hover:border-foreground/25",
      )}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="truncate text-[13px] font-semibold">{pile.label}</span>
        <span className="font-heading text-[18px] leading-tight font-extrabold tabular-nums tracking-[-0.02em]">
          {count === undefined ? <span className="text-muted-foreground">·</span> : count.toLocaleString("en-GB")}
        </span>
      </span>
      <span className="text-[12px] leading-snug text-pretty text-muted-foreground">{pile.sub}</span>
    </button>
  );
}
