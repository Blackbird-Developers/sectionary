"use client";

import type { ReactNode } from "react";
import { RETAKE_REACH, type RetakeReach } from "@/lib/review-rules";
import { cn } from "@/lib/utils";

/** The retake button's words for each reach (lib/review-rules.ts, RETAKE_REACH). */
export const RETAKE_BUTTON: Record<RetakeReach, string> = { pages: "Retake site", more: "Find more pages", landing: "Find landing pages", whole: "Capture whole site" };

/** The next reach, for a key that cycles them (E in the Sites review). */
export const nextReach = (r: RetakeReach): RetakeReach => RETAKE_REACH[(RETAKE_REACH.findIndex((x) => x.key === r) + 1) % RETAKE_REACH.length].key;

/**
 * How far a retake of a whole site reaches: the pages it has, or new ones from its home page's links. A site that
 * came through with only a page or two needs new pages, not the same ones again. In the Sites review panel and in
 * a site's own Review this site dialog; never for one page.
 */
export function RetakeReachPills({ value, onChange, disabled, hint, className }: {
  value: RetakeReach;
  onChange: (reach: RetakeReach) => void;
  disabled?: boolean;
  /** Beside the label: a key that cycles them, say. */
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label="What a retake of the site captures" className={cn("flex flex-col gap-1.5", className)}>
      <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Retake captures {hint}</span>
      <div className="flex flex-wrap gap-1">
        {RETAKE_REACH.map((r) => (
          <button
            key={r.key}
            type="button"
            role="radio"
            aria-checked={value === r.key}
            title={r.hint}
            disabled={disabled}
            onClick={() => onChange(r.key)}
            className={cn(
              "h-7 rounded-full border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 touch:h-9",
              value === r.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
            )}
          >
            {r.label}
          </button>
        ))}
      </div>
    </div>
  );
}
