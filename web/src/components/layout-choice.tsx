"use client";

import { cn } from "@/lib/utils";
import { LAYOUT_KEYS, LAYOUTS, layoutLabel } from "@/lib/layouts";

/**
 * Pick a block's layout (migration 0059, lib/layouts.ts): how it is arranged, whatever its type says it is for.
 * One at most; pressing the picked one again clears it. Shown under the type a reviewer has just picked.
 */
export default function LayoutChoice({ value, onChange, disabled }: { value: string | null; onChange: (layout: string | null) => void; disabled?: boolean }) {
  return (
    <fieldset className="flex flex-col gap-1.5 text-[12px]" disabled={disabled}>
      <legend className="mb-1.5">
        <span className="font-medium">Layout</span> <span className="text-muted-foreground">how it is arranged, whatever it is for. Optional.</span>
      </legend>
      <div className="flex flex-wrap gap-1">
        {LAYOUT_KEYS.map((key) => {
          const on = value === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              title={LAYOUTS[key]}
              onClick={() => onChange(on ? null : key)}
              className={cn(
                "h-6 rounded-full border px-2 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-9",
                on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
              )}
            >
              {layoutLabel(key)}
            </button>
          );
        })}
      </div>
      <p className="text-muted-foreground">{value && value in LAYOUTS ? `${layoutLabel(value)}: ${LAYOUTS[value as keyof typeof LAYOUTS]}.` : "None picked."}</p>
    </fieldset>
  );
}
