"use client";

// How stores test, drawn small (A/B test tracking brief, "Work out what happened"): how one store tests, above its
// tests on the store page's tab (StoreSummary), and what the library's stores test most, on the "A/B tests" page
// (TestedMost). Bars in one hue, the app's own (--primary), with their numbers printed or in the chart's text: the
// tooltips add to them, never stand in for them.

import { useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { AbPageKind, AbTestKind, LibraryTests, SiteTestsSummary } from "@/contracts/api";
import { day } from "@/components/block-tests";
import { ENDED_LISTED_DAYS, KIND_WORD, PAGE_KIND_LABEL } from "@/lib/ab-tests";
import { labelFor } from "@/lib/blocks";
import { cn } from "@/lib/utils";

/** "1 test", "3 tests". */
const tests = (n: number) => `${n.toLocaleString("en-US")} test${n === 1 ? "" : "s"}`;
/** "2026-Q4" as people write it: "Q4 2026". */
const quarterName = (quarter: string) => quarter.split("-").reverse().join(" ");
/** The library's block chart lists this many types; the Block filter has them all. */
const MOST_BLOCKS = 6;

/**
 * How the store tests (the brief's "testing intensity per store"), above its tests on the tab: how many we have seen
 * and since when, how long one typically runs and what the store kept once they ended; then how many went live each
 * quarter, what they change and where they run. The breakdowns wait for a second test: with one, its own entry below
 * already says it all. `count` is how many tests the tab lists, which the summary is worked out from.
 */
export function StoreSummary({ summary, count }: { summary: SiteTestsSummary; count: number }) {
  const { ended } = summary;
  const unclear = ended.count - ended.shipped - ended.kept;
  const after = [ended.kept ? `${ended.kept} kept the original` : "", unclear ? `${unclear} unclear` : ""].filter(Boolean).join(", ");
  return (
    <section aria-labelledby="store-testing" className="flex flex-col gap-4 rounded-xl border bg-card p-3 sm:p-4">
      <h3 id="store-testing" className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        How it tests
      </h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Stat label="Tests seen" value={count.toLocaleString("en-US")} detail={`Since ${day(summary.since)}`} />
        <Stat
          label="Typical length"
          value={ended.medianDays === null ? "–" : `${ended.medianDays} day${ended.medianDays === 1 ? "" : "s"}`}
          detail={ended.count === 0 ? "None has ended yet" : ended.count === 1 ? "Its one ended test" : `Median of ${ended.count} ended tests`}
        />
        {/* Only once our captures say what a test left: "0 of 1, 1 unclear" says nothing. */}
        {ended.shipped + ended.kept > 0 && (
          <Stat label="Shipped a version" value={`${ended.shipped} of ${ended.count}`} detail={after || "As our first capture after each showed"} />
        )}
      </dl>
      {count > 1 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-x-6 gap-y-5">
          {summary.quarters.length > 1 && <Quarters quarters={summary.quarters} />}
          <Bars
            title="What they change"
            items={summary.kinds.map((f) => ({ key: f.value, label: KIND_WORD[f.value as AbTestKind] ?? f.value, count: f.count }))}
            of={count}
          />
          <Bars
            title="Where they run"
            note="A test can run on several kinds of page"
            items={summary.pages.map((f) => ({ key: f.value, label: PAGE_KIND_LABEL[f.value as AbPageKind] ?? f.value, count: f.count }))}
            of={count}
          />
        </div>
      )}
    </section>
  );
}

/**
 * What the library's stores test most (the brief's "across the library"): the kinds of page their tests run on and the
 * blocks they change, each counted as the page's filters count it (with the other filters as they are). A bar sets
 * its filter, and picked again takes it off; the link opens the wall on the blocks themselves (`wall`).
 */
export function TestedMost({
  status,
  facets,
  page,
  block,
  narrowed,
  wall,
  onPick,
}: {
  status: "live" | "ended";
  facets: LibraryTests["facets"];
  page: string;
  block: string;
  /** Whether a filter narrows the tests counted. */
  narrowed: boolean;
  wall: string;
  onPick: (key: "page" | "block", value: string) => void;
}) {
  // The page filter keeps a shopper's order; here the commonest comes first (a stable sort: ties keep that order).
  const pages = facets.page.filter((f) => f.count > 0 || f.value === page).sort((a, b) => b.count - a.count);
  const blocks = facets.block.slice(0, MOST_BLOCKS);
  // The block picked stays in view, however far down the list it is.
  const picked = facets.block.find((f) => f.value === block);
  if (picked && !blocks.includes(picked)) blocks.push(picked);
  return (
    <section aria-labelledby="tested-most" className="flex flex-col gap-3 rounded-xl border bg-card p-3 sm:p-4">
      <div className="flex flex-col gap-0.5">
        <h2 id="tested-most" className="text-[13px] font-semibold">
          Tested most
        </h2>
        <p className="text-[12px] text-muted-foreground text-pretty">
          {status === "live" ? "Live tests" : `Tests that ended in the last ${ENDED_LISTED_DAYS} days`}
          {narrowed ? " that match the filters" : ""}, by the page they run on and the block they change. Pick one to list its tests.
        </p>
      </div>
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <PickBars
          title="By page"
          items={pages.map((f) => ({ key: f.value, label: PAGE_KIND_LABEL[f.value as AbPageKind] ?? f.value, count: f.count }))}
          picked={page}
          onPick={(v) => onPick("page", v)}
          empty="No test matches these filters."
        />
        <PickBars
          title="By block"
          items={blocks.map((f) => ({ key: f.value, label: labelFor(f.value), count: f.count }))}
          picked={block}
          onPick={(v) => onPick("block", v)}
          more={facets.block.length - blocks.length}
          empty="None of these tests changes a block the wall shows: they test whole pages, or blocks we have not captured."
        />
      </div>
      <Link
        href={wall}
        className="inline-flex items-center gap-1 self-start rounded-sm text-[12px] font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
      >
        {status === "live" ? "See the blocks under test on the wall" : "See the blocks these tests changed on the wall"}
        <ArrowRight aria-hidden className="size-3.5" />
      </Link>
    </section>
  );
}

/** One number of the summary: what it is, the number, and what it is out of or since when. */
function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="text-[20px] leading-tight font-semibold">{value}</dd>
      <dd className="text-[11px] text-muted-foreground">{detail}</dd>
    </div>
  );
}

/**
 * Which mark of a chart shows its tooltip: the one under the pointer or, while the chart has the keyboard's focus, the
 * one the arrow keys reached. The chart is one stop for Tab, so its marks do not cost one each.
 */
function useMarks(count: number) {
  const [at, setAt] = useState<number | null>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? (at ?? -1) + 1
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (at ?? count) - 1
      : e.key === "Home" ? 0
      : e.key === "End" ? count - 1
      : null;
    if (to === null) return;
    e.preventDefault();
    setAt(Math.min(count - 1, Math.max(0, to)));
  };
  return {
    at,
    chart: { tabIndex: 0, onKeyDown, onFocus: () => setAt((a) => a ?? 0), onBlur: () => setAt(null), onPointerLeave: () => setAt(null) },
    mark: (i: number) => ({ onPointerEnter: () => setAt(i) }),
  };
}

/** A mark's tooltip, above it: the number first, then what it counts. */
function Tip({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute bottom-full left-0 z-10 mb-1 flex flex-col rounded-md border bg-popover px-2 py-1 whitespace-nowrap text-popover-foreground shadow-md",
        className,
      )}
    >
      <strong className="text-[12px] font-semibold">{value}</strong>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </span>
  );
}

function Caption({ title, note }: { title: string; note?: string }) {
  return (
    <figcaption className="flex flex-col">
      <span className="text-[12px] font-medium">{title}</span>
      {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
    </figcaption>
  );
}

/** The quarter under way, striped in the card's colour over the bar's: the same hue, and plainly not over. */
const UNDER_WAY = { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in oklab, var(--card) 55%, transparent) 3px 6px)" };

/**
 * Tests that went live each quarter, oldest first: columns on a baseline, no axis. The busiest quarter and the one
 * under way carry their numbers; every other number is in the tooltip and in the chart's text.
 */
function Quarters({ quarters }: { quarters: SiteTestsSummary["quarters"] }) {
  const { at, chart, mark } = useMarks(quarters.length);
  const top = Math.max(...quarters.map((q) => q.started));
  const peak = quarters.findIndex((q) => q.started === top);
  const last = quarters.length - 1;
  const name = (i: number) => `${quarterName(quarters[i].quarter)}${i === last ? ", so far" : ""}`;
  const title = "Tests started each quarter";
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <Caption title={title} note="The last one is under way" />
      <div
        role="img"
        aria-label={`${title}: ${quarters.map((q, i) => `${name(i)}, ${q.started}`).join("; ")}.`}
        {...chart}
        className="flex h-24 items-end gap-1 rounded-sm border-b pt-5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {quarters.map((q, i) => (
          <div key={q.quarter} {...mark(i)} className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end">
            {/* Over the top of a full column: the padding above the columns has room for it. */}
            {(i === peak || i === last) && q.started > 0 && <span className="pb-0.5 text-[11px] font-medium tabular-nums">{q.started}</span>}
            <span
              className={cn("w-full max-w-6 shrink-0 rounded-t-[4px] bg-primary transition-opacity duration-150", at !== null && at !== i && "opacity-50")}
              style={{ height: top ? `${(q.started / top) * 100}%` : 0, ...(i === last ? UNDER_WAY : null) }}
            />
            {at === i && <Tip value={tests(q.started)} label={name(i)} className={i === 0 ? undefined : i === last ? "right-0 left-auto" : "left-1/2 -translate-x-1/2"} />}
          </div>
        ))}
      </div>
      <div aria-hidden className="-mt-1 flex gap-1">
        {quarters.map((q, i) => {
          const [year, n] = q.quarter.split("-");
          return (
            <span key={q.quarter} className="flex min-w-0 flex-1 flex-col items-center text-[10px] leading-tight text-muted-foreground">
              <span>{n}</span>
              <span>{i === 0 || n === "Q1" ? year : " "}</span>
            </span>
          );
        })}
      </div>
    </figure>
  );
}

type Item = { key: string; label: string; count: number };

/** A bar and its number at the tip, the longest `top` long. Flat at the start, rounded where the value ends. */
function Bar({ count, top, dim, children }: { count: number; top: number; dim?: boolean; children?: ReactNode }) {
  return (
    <span className="relative flex min-w-0 items-center gap-1.5">
      <span
        className={cn("h-3.5 shrink-0 rounded-r-[4px] bg-primary transition-opacity duration-150", dim && "opacity-50")}
        style={{ width: `calc((100% - 2.5rem) * ${count / Math.max(1, top)})`, minWidth: count ? 2 : 0 }}
      />
      <span className="text-[11px] font-medium tabular-nums">{count.toLocaleString("en-US")}</span>
      {children}
    </span>
  );
}

/** Bars by name, in the order given; `of` is how many tests the tooltips' shares are of. */
function Bars({ title, note, items, of }: { title: string; note?: string; items: Item[]; of: number }) {
  const { at, chart, mark } = useMarks(items.length);
  const top = Math.max(...items.map((i) => i.count));
  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <Caption title={title} note={note} />
      <div
        role="img"
        aria-label={`${title}: ${items.map((i) => `${i.label}, ${tests(i.count)}`).join("; ")}.`}
        {...chart}
        className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ol className="grid grid-cols-[fit-content(8rem)_1fr] gap-x-2 gap-y-0.5">
          {items.map((item, i) => (
            <li key={item.key} {...mark(i)} className="col-span-2 grid grid-cols-subgrid items-center">
              <span className="truncate py-0.5 text-[12px]">{item.label}</span>
              <Bar count={item.count} top={top} dim={at !== null && at !== i}>
                {at === i && <Tip value={`${item.count.toLocaleString("en-US")} of ${tests(of)}`} label={item.label} />}
              </Bar>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

/** Bars that are buttons: each sets a filter of the page (`picked` is the one set), and picked again takes it off. */
function PickBars({ title, items, picked, onPick, more = 0, empty }: { title: string; items: Item[]; picked: string; onPick: (value: string) => void; more?: number; empty: string }) {
  const top = Math.max(0, ...items.map((i) => i.count));
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h3 className="text-[12px] font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="text-[12px] text-muted-foreground text-pretty">{empty}</p>
      ) : (
        <ol aria-label={`Tests ${title.toLowerCase()}`} className="-mx-1.5 grid grid-cols-[fit-content(9rem)_1fr] gap-x-2">
          {items.map((item) => {
            const on = item.key === picked;
            return (
              <li key={item.key} className="col-span-2 grid grid-cols-subgrid">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onPick(on ? "" : item.key)}
                  className={cn(
                    "col-span-2 grid grid-cols-subgrid items-center rounded-md px-1.5 py-1 text-left transition-colors duration-150 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11",
                    on && "bg-muted",
                  )}
                >
                  <span className={cn("truncate text-[12px]", on && "font-semibold")}>{item.label}</span>
                  <Bar count={item.count} top={top}>
                    <span className="sr-only"> {item.count === 1 ? "test" : "tests"}</span>
                  </Bar>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {more > 0 && <p className="text-[11px] text-muted-foreground">And {more.toLocaleString("en-US")} more in the Block filter above.</p>}
    </div>
  );
}
