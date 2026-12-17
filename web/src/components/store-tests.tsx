"use client";

// The store page's "A/B tests" tab (A/B test tracking brief, AB-06 and AB-10): how the store tests, then every
// test of the store that may be shown, on a line through time, live ones first. Each says what it changes, on which pages,
// for whom and for how long, shows its versions side by side as Blimp pictured them (src/ab-versions.ts),
// and opens the block it changes. From GET /api/sites/[host]/tests, where the display rules are applied;
// drawn with the block panel's pieces (components/block-tests.tsx).

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { AbTestBlock, AbTestStore, SiteTests, SiteTestShown } from "@/contracts/api";
import { LiveDot, TestFacts, TestOutcome, TestStatus, TestVersions, TestsNote, day } from "@/components/block-tests";
import { StoreIcon } from "@/components/store-icon";
import { StoreSummary } from "@/components/test-stats";
import { ProOnly } from "@/components/view-limit";
import { useAccess } from "@/lib/account";
import { PAGE_TYPE_LABEL } from "@/lib/blocks";
import { API_MODE } from "@/lib/data-source";
import { industryLabel } from "@/lib/stores";
import { cn } from "@/lib/utils";

/**
 * The store's tests, and whether they are still on their way. `tests` is null once answered when there is
 * nothing to show: in sample mode, for whoever may not open blocks (the server answers them 401 or 402), or
 * when the request fails. The page then reads as it always did.
 */
export function useSiteTests(host: string): { tests: SiteTests | null; loading: boolean } {
  const opens = useAccess().can("open");
  const [answer, setAnswer] = useState<{ host: string; tests: SiteTests | null } | null>(null);
  useEffect(() => {
    if (!API_MODE) return;
    let alive = true;
    fetch(`/api/sites/${encodeURIComponent(host)}/tests`)
      .then((r) => (r.ok ? (r.json() as Promise<SiteTests>) : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(
        (tests) => alive && setAnswer({ host, tests }),
        () => alive && setAnswer({ host, tests: null }),
      );
    return () => {
      alive = false;
    };
  }, [host]);
  if (!API_MODE || !opens) return { tests: null, loading: false };
  return answer?.host === host ? { tests: answer.tests, loading: false } : { tests: null, loading: true };
}

/**
 * The tab: how the store tests (components/test-stats.tsx), then the live tests, then the ended ones, newest
 * first. A live test shows its versions; an ended one shows them when asked, unless nothing is live, when the
 * newest does. `opening` is the block on its way to the block viewer.
 */
export function StoreTests({ tests, opening, onOpenBlock }: { tests: SiteTests; opening: string | null; onOpenBlock: (block: AbTestBlock) => void }) {
  const access = useAccess();
  const pathname = usePathname();
  // Left out by the server for a plan without them; the plan as this browser has it agrees (and the dev plan switch shows it).
  if (!tests.tests || !access.can("ab-tests")) {
    const now = tests.live === 1 ? "This store is running an A/B test right now. " : tests.live > 1 ? `This store is running ${tests.live} A/B tests right now. ` : "";
    return (
      <div className="rounded-lg border bg-card">
        <ProOnly title="A/B tests come with Pro" signedIn={access.signedIn} next={`${pathname}?tab=tests`}>
          {now}
          See every test it has run: what each one changes, every version side by side, who sees it and for how long. Included in Pro and in the 7-day trial.
        </ProOnly>
      </div>
    );
  }
  const live = tests.tests.filter((t) => t.status === "live");
  const ended = tests.tests.filter((t) => t.status !== "live");
  const line = { opening, onOpenBlock };
  return (
    <div className="flex flex-col gap-6">
      {tests.summary && <StoreSummary summary={tests.summary} count={tests.count} />}
      {live.length > 0 && <Line title="Live now" tests={live} opened={() => true} {...line} />}
      {ended.length > 0 && <Line title="Ended" tests={ended} opened={(i) => live.length === 0 && i === 0} {...line} />}
      <TestsNote />
    </div>
  );
}

/** The tab's shape while the tests are on their way. */
export function StoreTestsSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading A/B tests">
      <div className="shimmer mb-3 h-40 rounded-xl bg-muted" />
      <div className="shimmer h-3 w-20 rounded bg-muted" />
      <div className="shimmer h-64 rounded-xl bg-muted" />
      <div className="shimmer h-28 rounded-xl bg-muted" />
    </div>
  );
}

/** A run of tests on the rail: a dot for each (pulsing while live), joined by a line. */
function Line({ title, tests, opened, opening, onOpenBlock }: { title: string; tests: SiteTestShown[]; opened: (i: number) => boolean; opening: string | null; onOpenBlock: (block: AbTestBlock) => void }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5">
      <h3 className="flex items-baseline gap-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        {title}
        <span className="font-mono tabular-nums">{tests.length}</span>
      </h3>
      <ol className="flex flex-col">
        {tests.map((t, i) => (
          <li key={t.id} className="relative flex gap-3 pb-4 last:pb-0">
            {/* The dot sits level with the test's first line; the line runs on to the next dot. */}
            <span aria-hidden className="relative flex w-3 shrink-0 justify-center">
              <span className="mt-5 inline-flex self-start sm:mt-6">{t.status === "live" ? <LiveDot /> : <span className="size-2 rounded-full bg-muted-foreground/50" />}</span>
              {i < tests.length - 1 && <span className="absolute top-8 -bottom-8 w-px bg-border sm:top-9 sm:-bottom-9" />}
            </span>
            <TestEntry test={t} open={opened(i)} opening={opening === t.block?.blockId} onOpenBlock={onOpenBlock} />
          </li>
        ))}
      </ol>
    </section>
  );
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** When it ran: since when for a live test, from and to for an ended one ("12–30 Sep 2026"). */
function ranFor(test: SiteTestShown): string {
  if (test.status === "live") return `Since ${day(test.firstLiveAt)}`;
  const [from, to] = [new Date(test.firstLiveAt), new Date(test.lastSeenAt)].sort((a, b) => a.getTime() - b.getTime());
  return dateFormat.formatRange(from, to);
}

/** Where the test's block is: "the home page", or "a page" for a page with no kind of its own. */
function pageOf(block: AbTestBlock): string {
  const label = PAGE_TYPE_LABEL[block.pageType];
  return label && block.pageType !== "page" && block.pageType !== "other" ? `the ${label.toLowerCase()} page` : "a page";
}

/** The store a test belongs to, on the library's page and in alerts: to every test it has run, on its page. */
export function StoreLine({ store }: { store: AbTestStore }) {
  const named = store.brand !== store.host;
  return (
    <Link
      href={`/sites/${encodeURIComponent(store.host)}?tab=tests`}
      title={`Every test ${store.brand} has run`}
      className="group/store -mx-1 flex min-w-0 items-center gap-2 self-start rounded-md px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11"
    >
      <StoreIcon host={store.host} brand={store.brand} size={24} className="shrink-0 rounded-md" />
      <span className="truncate text-[13px] font-semibold underline-offset-4 group-hover/store:underline">{store.brand}</span>
      {named && <span className="hidden truncate font-mono text-[11px] text-muted-foreground sm:inline">{store.host}</span>}
      {store.industry && <span className="shrink-0 text-[12px] text-muted-foreground">· {industryLabel(store.industry)}</span>}
    </Link>
  );
}

/**
 * One test: its status, dates and tool, our name for it, where it runs and for whom, what the store kept once it
 * ended, its versions side by side (`open` shows them at first), and the block it changes. On the library's page,
 * `store` heads it.
 */
export function TestEntry({ test, open, opening, onOpenBlock, store }: { test: SiteTestShown; open: boolean; opening: boolean; onOpenBlock: (block: AbTestBlock) => void; store?: AbTestStore }) {
  const versions = test.variations.length;
  const block = test.block;
  return (
    <article aria-labelledby={`ab-test-${test.id}`} className="flex min-w-0 flex-1 flex-col gap-3 rounded-xl border bg-card p-3 sm:p-4">
      {store && <StoreLine store={store} />}
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <TestStatus test={test} />
          <span className="text-[12px] text-muted-foreground tabular-nums">{ranFor(test)}</span>
          <span className="ml-auto truncate text-[12px] text-muted-foreground">{test.tool}</span>
        </div>
        <h4 id={`ab-test-${test.id}`} className="font-heading text-[16px] font-semibold leading-snug text-balance">
          {test.title}
        </h4>
        <TestFacts test={test} dates={false} row />
      </div>
      {/* Its block has a button of its own below; another block that shows what the store kept gets one here. */}
      <TestOutcome test={test} onOpen={test.outcome && test.outcome.block.blockId !== block?.blockId ? onOpenBlock : undefined} />
      <details open={open} className="group/versions">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-[12px] font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11 [&::-webkit-details-marker]:hidden">
          <span className="group-open/versions:hidden">{versions > 1 ? `Show the ${versions} versions` : "Show the version"}</span>
          <span className="hidden group-open/versions:inline">{versions > 1 ? "Hide the versions" : "Hide the version"}</span>
          <ChevronDown aria-hidden className="size-3.5 transition-transform duration-150 group-open/versions:rotate-180 motion-reduce:transition-none" />
        </summary>
        <div className="mt-2.5">
          <TestVersions test={test} side />
        </div>
      </details>
      {block && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => onOpenBlock(block)}
            disabled={opening}
            aria-busy={opening}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-[13px] font-medium transition-[background-color,opacity] duration-150 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring dark:border-input dark:bg-input/30 dark:hover:bg-input/50 touch:h-11 touch:px-3.5",
              opening && "cursor-wait opacity-70",
            )}
          >
            Open the block <ArrowRight aria-hidden className="size-3.5" />
          </button>
          <span className="text-[12px] text-muted-foreground">
            On {pageOf(block)} · {block.viewport === "desktop" ? "Web" : "Mobile"} · captured {day(block.capturedAt)}
          </span>
        </div>
      )}
    </article>
  );
}
