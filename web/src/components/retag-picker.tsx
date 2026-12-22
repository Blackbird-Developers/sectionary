"use client";

import { Fragment, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { labelFor, TYPE_ALSO_CALLED } from "@/lib/blocks";
import { CurrentType, type TypeNow } from "@/components/current-type";
import { LAYOUT_LIKE_TYPES, layoutLabel } from "@/lib/layouts";
import { MAX_ALSO_TYPES } from "@/lib/review-rules";
import { groupTypes } from "@/lib/type-groups";
import { ECOMMERCE_BLOCK_TYPES, GLOBAL_BLOCK_TYPES, STYLE_TAGS } from "@/server/mcp/taxonomy";

/** Every block type the tagger may give, with the one line that says what it means: the closed list a correction picks from. */
const MEANINGS: Record<string, string> = { ...GLOBAL_BLOCK_TYPES, ...ECOMMERCE_BLOCK_TYPES };
type TypeRow = { key: string; label: string; meaning: string; group: string };
const LAYOUT_GROUP = "Layouts, not types";
/**
 * The list as the picker draws it: grouped by where on a store a block lives (lib/type-groups.ts), the group of the
 * block's own kind of page first. Beside a layout step, the types that name an arrangement, not a purpose
 * (lib/layouts.ts), leave their groups for one at the end and say so.
 */
function typeRows(pageType: string | undefined, withLayout: boolean): TypeRow[] {
  const isLayout = (key: string) => withLayout && key in LAYOUT_LIKE_TYPES;
  const rows = groupTypes(Object.keys(MEANINGS), pageType).flatMap((g) =>
    g.keys.filter((key) => !isLayout(key)).map((key) => ({ key, label: labelFor(key), meaning: MEANINGS[key], group: g.here ? `${g.name} (this block's page)` : g.name })),
  );
  const layouts = Object.keys(MEANINGS).filter(isLayout).map((key) => ({ key, label: labelFor(key), meaning: `a layout, not a type: better to pick what the block is for, then set the layout to "${layoutLabel(LAYOUT_LIKE_TYPES[key])}"`, group: LAYOUT_GROUP }));
  return [...rows, ...layouts];
}

/**
 * Correct a block's type by hand (staff only; loaded when the reviewer asks for it). Type to
 * narrow the list (grouped by where a block lives, the block's own kind of page first), arrows to move, Enter to set the highlighted type, Escape to leave. The style
 * tags are sent only when one was changed, so a correction of the type alone keeps the block's tags.
 *
 * A block that is two things at once gets "also" types (migration 0058): press "+ Also" on up to two
 * more types (or Shift+Enter), then pick the main one. They are offered only when `also` is given, and
 * sent only when changed.
 *
 * What is set here is locked: neither tagger writes the block's type or tags again (migration 0023).
 *
 * With `layout` given (BLOCK_LAYOUT is on, migration 0059) the types that are really layouts go last and say so.
 * The layout itself is picked after the type (components/layout-choice.tsx); this only hands on a first guess.
 */
export default function RetagPicker({
  now,
  suggested = null,
  pageType,
  tags,
  layout,
  also,
  busy,
  onPick,
  onSuggest,
  onCancel,
}: {
  /** The block's type now: said above the search box and marked in the list, so the reviewer sees what they change from. */
  now: TypeNow;
  /** A type someone suggested for it (the flag that waits): the list opens on it. */
  suggested?: string | null;
  /** The kind of page the block is on (pages.type): the types of that kind of page are listed first. */
  pageType?: string;
  tags: string[];
  /** The block's layout now (null: none yet). Left out: the layout step is off, and the picker is as it was. */
  layout?: string | null;
  /** The other kinds of section the block is now. Absent: also types are off, and the picker offers none. */
  also?: string[];
  busy: boolean;
  /** `layout` is given only as a first guess: the layout the block's old type stood for, when the block has none. `also` is set only when the reviewer changed the also types (or the new main type was one of them). */
  onPick: (type: string, tags: string[] | undefined, layout: string | null | undefined, also: string[] | undefined) => void;
  /** Leave the type as it is and put the correction in the queue for someone to decide. */
  onSuggest?: (type: string, tags: string[] | undefined, layout: string | null | undefined, also: string[] | undefined) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const current = now.blockType;
  const withLayout = layout !== undefined;
  const TYPES = useMemo(() => typeRows(pageType, withLayout), [pageType, withLayout]);
  const [at, setAt] = useState(() => Math.max(TYPES.findIndex((t) => t.key === (suggested ?? current)), 0));
  const [style, setStyle] = useState<string[]>(tags);
  // A block whose type is really a layout and that has no layout yet: that layout is the first guess, so moving it to a real type keeps what the old type said.
  const changedLayout = withLayout && layout === null && current && current in LAYOUT_LIKE_TYPES ? LAYOUT_LIKE_TYPES[current] : undefined;
  const [more, setMore] = useState<string[]>(also ?? []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? TYPES.filter((t) => t.key.includes(q.replace(/\s+/g, "-")) || t.label.toLowerCase().includes(q) || t.meaning.toLowerCase().includes(q) || (TYPE_ALSO_CALLED[t.key]?.some((w) => w.includes(q)) ?? false)) : TYPES;
  }, [query, TYPES]);
  const index = Math.min(at, Math.max(shown.length - 1, 0));
  const chosen = shown[index] as TypeRow | undefined;
  const changedTags = style.length !== tags.length || style.some((t) => !tags.includes(t)) ? style : undefined;
  /** The also types to send with this main type: never the main type itself, and nothing when they are as they were. */
  const alsoWith = (type: string) => {
    if (!also) return undefined;
    const next = more.filter((t) => t !== type);
    return next.length !== also.length || next.some((t, i) => t !== also[i]) ? next : undefined;
  };
  const full = more.length >= MAX_ALSO_TYPES;
  const toggleAlso = (type: string) => setMore((m) => (m.includes(type) ? m.filter((t) => t !== type) : m.length >= MAX_ALSO_TYPES ? m : [...m, type]));

  const move = (to: number) => {
    const next = Math.min(Math.max(to, 0), shown.length - 1);
    setAt(next);
    // By id: the list also holds the group headings.
    if (shown[next]) document.getElementById(`retag-${shown[next].key}`)?.scrollIntoView({ block: "nearest" });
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
          else if (chosen && also && e.shiftKey) toggleAlso(chosen.key);
          else if (chosen) onPick(chosen.key, changedTags, changedLayout, alsoWith(chosen.key));
        }}
        placeholder="Search block types…"
        aria-label="Block type"
        role="combobox"
        aria-expanded
        aria-controls="retag-types"
        aria-activedescendant={chosen ? `retag-${chosen.key}` : undefined}
        className="h-8 w-full rounded-lg border bg-background px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
      />
      <ul id="retag-types" role="listbox" aria-label="Block types" className="max-h-64 overflow-auto rounded-lg border [scrollbar-width:thin]">
        {shown.length === 0 && <li className="px-2.5 py-2 text-[12px] text-muted-foreground">No block type matches.</li>}
        {shown.map((t, n) => (
          <Fragment key={t.key}>
          {t.group !== shown[n - 1]?.group && (
            <li role="presentation" className="sticky top-0 z-10 border-b bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {t.group}
            </li>
          )}
          <li
            id={`retag-${t.key}`}
            role="option"
            aria-selected={n === index}
            title={t.meaning}
            onPointerMove={() => n !== index && setAt(n)}
            onClick={() => !busy && onPick(t.key, changedTags, changedLayout, alsoWith(t.key))}
            className={cn("flex scroll-mt-7 cursor-pointer items-baseline gap-2 px-2.5 py-1.5 text-[12px]", n === index && "bg-primary text-primary-foreground")}
          >
            <span className="shrink-0 font-medium">{t.label}</span>
            {withLayout && t.key in LAYOUT_LIKE_TYPES && <span className={cn("shrink-0 rounded-full border px-1.5 text-[10px] font-medium", n === index ? "border-primary-foreground/50" : "text-muted-foreground")}>layout</span>}
            {t.key === current && <span className={cn("shrink-0 rounded-full border px-1.5 text-[11px] font-medium", n === index ? "border-primary-foreground/50" : "text-muted-foreground")}>current</span>}
            {t.key === suggested && t.key !== current && <span className={cn("shrink-0 rounded-full border px-1.5 text-[11px] font-medium", n === index ? "border-primary-foreground/50" : "text-muted-foreground")}>suggested</span>}
            <span className={cn("min-w-0 flex-1 truncate", n === index ? "text-primary-foreground/80" : "text-muted-foreground")}>{t.meaning}</span>
            {also && (more.includes(t.key) || !full) && (
              <button
                type="button"
                aria-pressed={more.includes(t.key)}
                title={more.includes(t.key) ? `No longer also ${t.label}` : `The block is also ${t.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleAlso(t.key);
                }}
                className={cn(
                  "shrink-0 self-center rounded-full border px-1.5 text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  more.includes(t.key) ? "border-transparent bg-foreground text-background" : n === index ? "border-primary-foreground/50 hover:bg-primary-foreground/15" : "bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {more.includes(t.key) ? "Also ✓" : "+ Also"}
              </button>
            )}
          </li>
          </Fragment>
        ))}
      </ul>
      {also && (
        <div className="flex flex-wrap items-center gap-1 text-[12px]" aria-live="polite">
          <span className="text-muted-foreground">Also{more.length ? ":" : `: none. Press “+ Also” on up to ${MAX_ALSO_TYPES} more types if it is two things at once.`}</span>
          {more.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => toggleAlso(key)}
              title="Remove"
              aria-label={`Remove ${TYPES.find((t) => t.key === key)?.label ?? key}`}
              className="h-6 rounded-full border bg-background px-2 text-[11px] font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:h-9"
            >
              {TYPES.find((t) => t.key === key)?.label ?? key} ×
            </button>
          ))}
          {full && <span className="text-muted-foreground">({MAX_ALSO_TYPES} at most)</span>}
        </div>
      )}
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
        <Button size="sm" disabled={busy || !chosen} onClick={() => chosen && onPick(chosen.key, changedTags, changedLayout, alsoWith(chosen.key))}>
          {chosen && chosen.key === current ? `Keep type: ${chosen.label}` : `Set type${chosen ? `: ${chosen.label}` : ""}`}
        </Button>
        {onSuggest && (
          <Button size="sm" variant="outline" disabled={busy || !chosen} onClick={() => chosen && onSuggest(chosen.key, changedTags, changedLayout, alsoWith(chosen.key))} title="Leave the type as it is and put this in the queue for someone to decide">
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
