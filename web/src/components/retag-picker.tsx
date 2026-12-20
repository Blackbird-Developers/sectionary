"use client";

import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { labelFor } from "@/lib/blocks";
import { CurrentType, type TypeNow } from "@/components/current-type";
import { ECOMMERCE_BLOCK_TYPES, GLOBAL_BLOCK_TYPES, STYLE_TAGS } from "@/server/mcp/taxonomy";

/** Every block type the tagger may give, with the one line that says what it means: the closed list a correction picks from. */
const TYPES: { key: string; label: string; meaning: string; group: string }[] = [
  ...Object.entries(GLOBAL_BLOCK_TYPES).map(([key, meaning]) => ({ key, label: labelFor(key), meaning, group: "Any site" })),
  ...Object.entries(ECOMMERCE_BLOCK_TYPES).map(([key, meaning]) => ({ key, label: labelFor(key), meaning, group: "Shop" })),
];

/**
 * Correct a block's type by hand (staff only; loaded when the reviewer asks for it). Type to
 * narrow the list, arrows to move, Enter to set the highlighted type, Escape to leave. The style
 * tags are sent only when one was changed, so a correction of the type alone keeps the block's tags.
 *
 * What is set here is locked: neither tagger writes the block's type or tags again (migration 0023).
 */
export default function RetagPicker({
  now,
  suggested = null,
  tags,
  busy,
  onPick,
  onSuggest,
  onCancel,
}: {
  /** The block's type now: said above the search box and marked in the list, so the reviewer sees what they change from. */
  now: TypeNow;
  /** A type someone suggested for it (the flag that waits): the list opens on it. */
  suggested?: string | null;
  tags: string[];
  busy: boolean;
  onPick: (type: string, tags: string[] | undefined) => void;
  /** Leave the type as it is and put the correction in the queue for someone to decide. */
  onSuggest?: (type: string, tags: string[] | undefined) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const current = now.blockType;
  const [at, setAt] = useState(() => Math.max(TYPES.findIndex((t) => t.key === (suggested ?? current)), 0));
  const [style, setStyle] = useState<string[]>(tags);
  const list = useRef<HTMLUListElement>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? TYPES.filter((t) => t.key.includes(q.replace(/\s+/g, "-")) || t.label.toLowerCase().includes(q) || t.meaning.toLowerCase().includes(q)) : TYPES;
  }, [query]);
  const index = Math.min(at, Math.max(shown.length - 1, 0));
  const chosen = shown[index] as (typeof TYPES)[number] | undefined;
  const changedTags = style.length !== tags.length || style.some((t) => !tags.includes(t)) ? style : undefined;

  const move = (to: number) => {
    const next = Math.min(Math.max(to, 0), shown.length - 1);
    setAt(next);
    list.current?.children[next]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="flex flex-col gap-2">
      <CurrentType now={now} className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px]" />
      <input
        autoFocus
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          const enter = e.key === "Enter" && chosen && !busy;
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Escape" && !enter) return;
          e.preventDefault();
          // Escape leaves the picker, not the block view or the panel around it.
          e.stopPropagation();
          if (e.key === "ArrowDown") move(index + 1);
          else if (e.key === "ArrowUp") move(index - 1);
          else if (e.key === "Escape") onCancel();
          else if (chosen) onPick(chosen.key, changedTags);
        }}
        placeholder="Search block types…"
        aria-label="Block type"
        role="combobox"
        aria-expanded
        aria-controls="retag-types"
        aria-activedescendant={chosen ? `retag-${chosen.key}` : undefined}
        className="h-8 w-full rounded-lg border bg-background px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
      />
      <ul ref={list} id="retag-types" role="listbox" aria-label="Block types" className="max-h-52 overflow-auto rounded-lg border [scrollbar-width:thin]">
        {shown.length === 0 && <li className="px-2.5 py-2 text-[12px] text-muted-foreground">No block type matches.</li>}
        {shown.map((t, n) => (
          <li
            key={t.key}
            id={`retag-${t.key}`}
            role="option"
            aria-selected={n === index}
            title={t.meaning}
            onPointerMove={() => n !== index && setAt(n)}
            onClick={() => !busy && onPick(t.key, changedTags)}
            className={cn("flex cursor-pointer items-baseline gap-2 px-2.5 py-1.5 text-[12px]", n === index && "bg-primary text-primary-foreground")}
          >
            <span className="shrink-0 font-medium">{t.label}</span>
            {t.key === current && <span className={cn("shrink-0 rounded-full border px-1.5 text-[11px] font-medium", n === index ? "border-primary-foreground/50" : "text-muted-foreground")}>current</span>}
            {t.key === suggested && t.key !== current && <span className={cn("shrink-0 rounded-full border px-1.5 text-[11px] font-medium", n === index ? "border-primary-foreground/50" : "text-muted-foreground")}>suggested</span>}
            <span className={cn("min-w-0 flex-1 truncate", n === index ? "text-primary-foreground/80" : "text-muted-foreground")}>{t.meaning}</span>
          </li>
        ))}
      </ul>
      <details className="text-[12px]">
        <summary className="cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          Style tags{style.length ? `: ${style.join(", ")}` : " (none)"}
        </summary>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {STYLE_TAGS.map((tag) => {
            const on = style.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={on}
                onClick={() => setStyle(on ? style.filter((s) => s !== tag) : [...style, tag])}
                className={cn(
                  "h-6 rounded-full border px-2 text-[11px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-9",
                  on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                )}
              >
                {tag}
              </button>
            );
          })}
        </div>
      </details>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" disabled={busy || !chosen} onClick={() => chosen && onPick(chosen.key, changedTags)}>
          {chosen && chosen.key === current ? `Keep type: ${chosen.label}` : `Set type${chosen ? `: ${chosen.label}` : ""}`}
        </Button>
        {onSuggest && (
          <Button size="sm" variant="outline" disabled={busy || !chosen} onClick={() => chosen && onSuggest(chosen.key, changedTags)} title="Leave the type as it is and put this in the queue for someone to decide">
            Suggest only
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
