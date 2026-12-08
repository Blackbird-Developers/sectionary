"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BAR_FILTERS, FILTERS, countSelected, filterLocked, optionsOf, type FilterKey, type Selected } from "@/lib/filters";
import { useAccess } from "@/lib/account";
import { ProOnly } from "@/components/view-limit";

type Facets = Record<string, { value: string; count: number }[]>;

/*
 * Two layouts, one DOM order, so Tab walks the same path on both.
 * Phones: the chips on one line that scrolls sideways (ten chips at 44px would
 * otherwise wrap into four rows and push the wall off the first screen), then
 * search and the count beneath. From sm, both wrappers dissolve (`contents`)
 * and everything wraps in a single row as before.
 */
const ROW = "flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-1.5";
// The vertical padding keeps focus rings inside the scroller, which clips.
const CHIPS =
  "-mx-3 -my-1 flex gap-1.5 overflow-x-auto px-3 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:contents";
const TOOLS = "flex items-center gap-1.5 sm:contents";
const SEARCH =
  "h-7 min-w-0 flex-1 basis-40 rounded-lg border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/30 sm:max-w-56 touch:h-11";

/**
 * Multi-select filters for the wall (SEC-16).
 *
 * A row of chips with one panel beneath, rather than a popover per chip: at
 * 375px a panel anchored to a chip has nowhere to go, and this way the open
 * list always gets the full width. One panel is open at a time. The panel
 * floats over the wall rather than pushing it down, so opening a filter
 * never moves the blocks.
 *
 * Every count comes from the facets, which are computed ignoring their own
 * dimension, so ticking one platform still shows what the others would add.
 */
export function FilterBar({
  facets,
  selected,
  search,
  total,
  ready,
  onToggle,
  onClearAll,
  onSearch,
}: {
  facets: Facets;
  selected: Selected;
  search: string;
  total: number;
  ready: boolean;
  onToggle: (key: FilterKey, value: string) => void;
  onClearAll: () => void;
  onSearch: (value: string) => void;
}) {
  const [open, setOpen] = useState<FilterKey | null>(null);
  const access = useAccess();
  const locked = (key: FilterKey) => filterLocked(key, access);
  const [needle, setNeedle] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<FilterKey, HTMLButtonElement>());

  // Close on Escape or a click outside, the two things people expect.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Back to the chip, or focus falls to the page when the panel unmounts.
      if (root.current?.contains(document.activeElement)) chips.current.get(open)?.focus();
      setOpen(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const spec = FILTERS.find((f) => f.key === open) ?? null;
  const picked = spec ? (selected[spec.key] ?? []) : [];

  const options = useMemo(() => {
    if (!spec) return [];
    const list = optionsOf(spec, facets);
    const rank = spec.order;
    const ordered = rank
      ? [...list].sort((a, b) => rank.indexOf(a.value) - rank.indexOf(b.value))
      : spec.byCount
        ? list
        : [...list].sort((a, b) => spec.format(a.value).localeCompare(spec.format(b.value)));
    const trimmed = needle.trim().toLowerCase();
    if (!trimmed) return ordered;
    return ordered.filter((o) => spec.format(o.value).toLowerCase().includes(trimmed) || o.value.toLowerCase().includes(trimmed));
  }, [spec, facets, needle]);

  // The viewport has its own switch and stays put through "Clear all", so it is not counted here.
  const activeCount = countSelected({ ...selected, vp: undefined }) + (search.trim() ? 1 : 0);

  return (
    <div ref={root} className="relative flex flex-col gap-2">
      <div className={ROW}>
        <div className={CHIPS}>
          {BAR_FILTERS.map((filter) => {
            const chosen = selected[filter.key] ?? [];
            const isOpen = open === filter.key;
            return (
              <Button
                key={filter.key}
                ref={(el) => {
                  if (el) chips.current.set(filter.key, el);
                  else chips.current.delete(filter.key);
                }}
                variant="outline"
                size="sm"
                active={chosen.length > 0}
                aria-expanded={isOpen}
                aria-controls={isOpen ? "filter-panel" : undefined}
                onClick={() => {
                  setNeedle("");
                  setOpen((prev) => (prev === filter.key ? null : filter.key));
                }}
              >
                {locked(filter.key) && <Lock aria-label="Pro" className="size-3 text-muted-foreground" />}
                {filter.label}
                {chosen.length > 0 && (
                  <span className="rounded-full bg-primary-foreground/20 px-1.5 font-mono text-[10px] tabular-nums">{chosen.length}</span>
                )}
                <ChevronDown className={cn("size-3 transition-transform duration-150", isOpen && "rotate-180")} />
              </Button>
            );
          })}
        </div>

        <div className={TOOLS}>
          <input
            type="search"
            value={search}
            placeholder="Search headline or copy…"
            aria-label="Search"
            maxLength={200}
            onChange={(e) => onSearch(e.target.value)}
            className={SEARCH}
          />

          {activeCount > 0 && (
            <Button variant="ghost" size="sm" onClick={onClearAll}>
              <X className="size-3" />
              Clear all
            </Button>
          )}

          {/* Fixed width: "loading…" and "30,000 blocks" are different lengths,
              and without this the count nudges itself sideways on arrival. That
              was the only layout shift left on the wall. */}
          <span
            className="ml-auto min-w-[96px] shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground"
            aria-live="polite"
          >
            {ready ? `${total.toLocaleString("en-US")} blocks` : "loading…"}
          </span>
        </div>
      </div>

      {spec && (
        <div id="filter-panel" role="group" aria-label={spec.label} className="absolute inset-x-0 top-full z-10 mt-2 rounded-lg border bg-popover p-1 text-popover-foreground shadow-[0_12px_32px_-8px_rgb(0_0_0/0.35)]">
          {locked(spec.key) ? (
            spec.key === "ab" ? (
              <ProOnly title="The A/B test filter comes with Pro" signedIn={access.signedIn}>
                Find the blocks stores are testing right now, and those a test has changed. Included in Pro and in the 7-day trial.
              </ProOnly>
            ) : (
              <ProOnly title={`The ${spec.label} filter comes with Pro`} signedIn={access.signedIn}>
                Free filters by Store and Block type. Pro adds every filter: page, viewport, platform, theme, apps, industry, country, video, colour and A/B test.
              </ProOnly>
            )
          ) : (<>
          {spec.searchable && (facets[spec.key] ?? []).length > 8 && (
            <input
              type="search"
              value={needle}
              autoFocus
              placeholder={`Find a ${spec.label.toLowerCase()}…`}
              aria-label={`Find a ${spec.label.toLowerCase()}`}
              onChange={(e) => setNeedle(e.target.value)}
              className="mb-1 h-8 w-full rounded-md border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/30 touch:h-11"
            />
          )}

          <div className="max-h-[50vh] overflow-auto sm:max-h-72">
            {options.length === 0 ? (
              <p className="px-2 py-3 text-center text-[12px] text-muted-foreground">Nothing here matches.</p>
            ) : (
              options.map((option) => {
                const on = picked.includes(option.value);
                const swatch = spec.swatch?.(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => onToggle(spec.key, option.value)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] transition-colors duration-150 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded border transition-colors duration-150",
                        on && "border-primary bg-primary text-primary-foreground",
                      )}
                    >
                      {on && <Check className="size-3" />}
                    </span>
                    {swatch && <span aria-hidden className="size-3 shrink-0 rounded-full border" style={{ background: swatch }} />}
                    <span className="truncate">{spec.format(option.value)}</span>
                    {option.count !== null && (
                      <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {option.count.toLocaleString("en-US")}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
          </>)}
        </div>
      )}
    </div>
  );
}

/**
 * The filter bar before the data arrives (SEC-21).
 *
 * Deliberately the same markup and the same labels as the real bar, not a row
 * of grey pills: identical text means identical widths, which means the chips
 * wrap onto the same number of rows and nothing moves when the real bar
 * replaces this one. That is most of the wall's layout shift budget.
 */
export function FilterBarSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading filters">
      <div className={ROW}>
        <div className={CHIPS}>
          {BAR_FILTERS.map((filter) => (
            <Button key={filter.key} variant="outline" size="sm" disabled className="opacity-50">
              {filter.label}
              <ChevronDown className="size-3" />
            </Button>
          ))}
        </div>
        <div className={TOOLS}>
          <div className={SEARCH} aria-hidden />
          <span className="ml-auto min-w-[96px] shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">loading…</span>
        </div>
      </div>
    </div>
  );
}
