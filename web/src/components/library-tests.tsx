"use client";

// The library's "A/B tests" page (A/B test tracking brief, AB-14): the tests of every store in the library,
// live now or ended lately, filtered by the store's industry and platform, the kind of page, the block the test
// changes and the test's type, under what the stores test most (components/test-stats.tsx). Each test is
// drawn as on the store page's tab (components/store-tests.tsx), headed by its store, with its versions side
// by side as Blimp pictured them. From GET /api/tests, where the display rules are applied; the filters are
// kept in the address, so a filtered list can be shared. The Following tab (?view=following) is the account's own:
// the stores it follows and what their tests did lately (components/following-tests.tsx).

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FlaskConical } from "lucide-react";
import type { AbPageKind, AbTestBlock, AbTestShown, LibraryTests, LibraryTestShown } from "@/contracts/api";
import { TestsNote } from "@/components/block-tests";
import { FollowingTests } from "@/components/following-tests";
import { TestEntry } from "@/components/store-tests";
import { TestedMost } from "@/components/test-stats";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ProOnly } from "@/components/view-limit";
import { ENDED_LISTED_DAYS, PAGE_KIND_LABEL } from "@/lib/ab-tests";
import { useAccess } from "@/lib/account";
import { labelFor } from "@/lib/blocks";
import { API_MODE } from "@/lib/data-source";
import { useUnreadAlerts } from "@/lib/follows-client";
import { markReturn } from "@/lib/return-to";
import { industryLabel, platformChoice, platformLabel } from "@/lib/stores";
import { cn } from "@/lib/utils";

const TYPE_LABEL: Record<AbTestShown["type"], string> = { content: "Content", redirect: "Redirect", theme: "Theme" };
/** The address's filters, in the order the query keeps them. */
const KEYS = ["status", "industry", "platform", "page", "block", "type"] as const;
/** The filters Clear all takes off: all but the tab's. */
const FILTERS = ["industry", "platform", "page", "block", "type"] as const satisfies readonly (typeof KEYS)[number][];
const TABS = [
  { key: "live", label: "Live now" },
  { key: "ended", label: "Ended lately" },
  { key: "following", label: "Following" },
] as const;

type Answer = {
  /** The filters it answers. */
  key: string;
  /** The HTTP status: 401 signed out, 0 when the request failed. */
  status: number;
  data: LibraryTests | null;
  tests: LibraryTestShown[];
  next: number | null;
};

const ask = (query: string, offset = 0, signal?: AbortSignal) =>
  fetch(`/api/tests?${query}${offset ? `${query ? "&" : ""}offset=${offset}` : ""}`, { signal }).then(
    async (r) => ({ status: r.status, data: r.ok ? ((await r.json()) as LibraryTests) : null }),
    () => ({ status: 0, data: null }),
  );

export function LibraryTestsView() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const access = useAccess();
  const query = new URLSearchParams(KEYS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : []))).toString();
  const status = params.get("status") === "ended" ? "ended" : "live";
  const following = params.get("view") === "following";
  const tab = following ? "following" : status;
  const unread = useUnreadAlerts();
  const industry = params.get("industry") ?? "", platform = params.get("platform") ?? "", page = params.get("page") ?? "";
  const block = params.get("block") ?? "", type = params.get("type") ?? "";
  const filtered = Boolean(industry || platform || page || block || type);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [more, setMore] = useState(false);

  // The library's list; not asked for on the Following tab, and kept from before it when coming back.
  useEffect(() => {
    if (!API_MODE || following) return;
    let alive = true;
    // Leaving drops the request too, so the server stops its reads instead of finishing them for nobody.
    const leave = new AbortController();
    ask(query, 0, leave.signal).then(({ status: code, data }) => alive && setAnswer({ key: query, status: code, data, tests: data?.tests ?? [], next: data?.next ?? null }));
    return () => {
      alive = false;
      leave.abort();
    };
  }, [query, following]);

  // Back to the top when the filters change, as on the wall (components/wall.tsx): glided, and from far down the
  // list most of the way skipped first.
  const scrolledFor = useRef(query);
  useEffect(() => {
    if (scrolledFor.current === query) return;
    scrolledFor.current = query;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return window.scrollTo({ top: 0 });
    if (window.scrollY > window.innerHeight * 2) window.scrollTo({ top: window.innerHeight });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [query]);

  const show = (key: (typeof TABS)[number]["key"]) => {
    const next = new URLSearchParams(params.toString());
    if (key === "following") next.set("view", "following");
    else {
      next.delete("view");
      if (key === "ended") next.set("status", "ended");
      else next.delete("status");
    }
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const set = (key: (typeof KEYS)[number], value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const clear = () => {
    const next = new URLSearchParams(params.toString());
    for (const k of FILTERS) next.delete(k);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const showMore = () => {
    if (!answer || answer.next === null || more) return;
    const at = answer;
    setMore(true);
    ask(query, at.next!).then(({ data }) => {
      setMore(false);
      if (data) setAnswer((a) => (a?.key === at.key ? { ...a, tests: [...a.tests, ...(data.tests ?? [])], next: data.next } : a));
    });
  };
  // On the wall, closing the block comes back here.
  const openBlock = (block: AbTestBlock) => {
    markReturn(block.blockId);
    router.push(`/blocks?open=${encodeURIComponent(block.blockId)}`);
  };

  const header = (
    <header className="flex flex-col gap-1">
      <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em]">A/B tests</h1>
      <p className="max-w-2xl text-[13px] text-muted-foreground text-pretty">
        What the library&apos;s stores are testing, read from their testing tools once a day: what each test changes, where, for whom and for how long, with every version side by side.
      </p>
    </header>
  );

  if (!API_MODE) {
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Empty>No A/B tests are recorded in the sample.</Empty>
      </div>
    );
  }
  const data = answer?.data ?? null;
  // Signed out, or a plan without A/B tests (the server leaves them out; the plan as this browser has it agrees).
  const locked = answer?.status === 401 || Boolean(data && (!data.tests || !access.can("ab-tests")));
  const facets = data?.facets ?? { industry: [], platform: [], page: [], block: [], type: [] };
  const loading = !answer || answer.key !== query;
  // Nothing recorded at all; with a filter, nothing that matches it, which Clear all undoes.
  const nothing = !filtered && data !== null && data.totals.live + data.totals.ended === 0;

  return (
    <div className="flex flex-col gap-5">
      {header}

      <div className="sticky top-12 z-10 -mx-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background/95 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-4 sm:px-4">
        <nav aria-label="Which tests" className="-my-2 flex gap-4 self-stretch">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={tab === t.key}
              onClick={() => show(t.key)}
              className={cn(
                "-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 py-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11",
                tab === t.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
              {/* The library's numbers (a locked list's only when no filter narrows them); new alerts on Following. */}
              {t.key !== "following"
                ? data && (!locked || !filtered) && <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{data.totals[t.key]}</span>
                : unread > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-semibold text-primary-foreground tabular-nums">
                      {unread > 99 ? "99+" : unread}
                      <span className="sr-only"> new</span>
                    </span>
                  )}
            </button>
          ))}
        </nav>
        {!following && !locked && !nothing && (
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <Select
              label="Industry"
              value={industry}
              onChange={(v) => set("industry", v)}
              active={Boolean(industry)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All industries" }, ...facets.industry.map((f) => ({ value: f.value, label: industryLabel(f.value), count: f.count }))]}
            />
            <Select
              label="Platform"
              value={platform}
              onChange={(v) => set("platform", v)}
              active={Boolean(platform)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All platforms" }, ...facets.platform.map((f) => ({ value: f.value, label: platformChoice(f.value), count: f.count }))]}
            />
            <Select
              label="Page"
              value={page}
              onChange={(v) => set("page", v)}
              active={Boolean(page)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All pages" }, ...facets.page.map((f) => ({ value: f.value, label: PAGE_KIND_LABEL[f.value as AbPageKind] ?? f.value, count: f.count }))]}
            />
            <Select
              label="Block"
              value={block}
              onChange={(v) => set("block", v)}
              active={Boolean(block)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All blocks" }, ...facets.block.map((f) => ({ value: f.value, label: labelFor(f.value), count: f.count }))]}
            />
            <Select
              label="Type"
              value={type}
              onChange={(v) => set("type", v)}
              active={Boolean(type)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All types" }, ...facets.type.map((f) => ({ value: f.value, label: TYPE_LABEL[f.value as AbTestShown["type"]] ?? f.value, count: f.count }))]}
            />
            {filtered && (
              <Button variant="ghost" size="sm" onClick={clear}>
                Clear all
              </Button>
            )}
          </div>
        )}
      </div>

      {following ? (
        <FollowingTests onOpenBlock={openBlock} />
      ) : locked ? (
        <div className="max-w-2xl rounded-lg border bg-card">
          <ProOnly title="A/B tests come with Pro" signedIn={access.signedIn} next={query ? `${pathname}?${query}` : pathname}>
            {lockedPitch(filtered ? 0 : (data?.totals.live ?? 0))}
            See what each one tests, every version side by side, who sees it and for how long. Included in Pro and in the 7-day trial.
          </ProOnly>
        </div>
      ) : !answer ? (
        <LibraryTestsList />
      ) : answer.status !== 200 || !data ? (
        <Empty>The tests could not be loaded{answer.status ? ` (HTTP ${answer.status})` : ""}.</Empty>
      ) : nothing ? (
        <Empty>
          <FlaskConical aria-hidden className="mx-auto mb-2 size-5" />
          <p className="text-foreground">No A/B tests recorded yet.</p>
          <p className="mt-1 text-[12px]">We read each store&apos;s testing tool once a day; a test shows up here once a pass finds it.</p>
        </Empty>
      ) : (
        <section aria-label={status === "live" ? "Live tests" : "Ended tests"} aria-busy={loading} className={cn("flex flex-col gap-4 transition-opacity duration-150", loading && "opacity-60")}>
          {(facets.page.length > 0 || facets.block.length > 0) && (
            <TestedMost status={status} facets={facets} page={page} block={block} narrowed={filtered} wall={wallFor(status, industry, platform, block)} onPick={set} />
          )}
          <p className="text-[12px] text-muted-foreground" aria-live="polite">
            {data.count === 0
              ? `No ${status === "live" ? "live" : "ended"} test matches these filters.`
              : `${data.count.toLocaleString("en-US")} ${status === "live" ? "live" : "ended"} test${data.count === 1 ? "" : "s"}${status === "live" ? ", the newest first" : ` in the last ${ENDED_LISTED_DAYS} days, the latest first`}`}
          </p>
          {data.count === 0 ? (
            <Empty>
              <Button variant="outline" size="sm" onClick={clear}>
                Clear all
              </Button>
            </Empty>
          ) : (
            <ul className="flex flex-col gap-4">
              {answer.tests.map((t) => (
                <li key={t.id} className="flex">
                  <TestEntry test={t} store={t.store} open={t.status === "live"} opening={false} onOpenBlock={openBlock} />
                </li>
              ))}
            </ul>
          )}
          {answer.next !== null && (
            <Button variant="outline" size="sm" className="self-center" onClick={showMore} disabled={more} aria-busy={more}>
              {more ? "Loading…" : `Show more (${(data.count - answer.tests.length).toLocaleString("en-US")} left)`}
            </Button>
          )}
          <TestsNote />
        </section>
      )}
    </div>
  );
}

/**
 * The wall on the blocks the tab's tests change (its A/B test filter: lib/filters.ts), with the filters the wall
 * shares with this page: the store's industry and platform, and the block's type.
 */
function wallFor(status: "live" | "ended", industry: string, platform: string, block: string): string {
  const wall = new URLSearchParams({ ab: status });
  if (industry) wall.set("industry", industry);
  if (platform) wall.set("platform", platform);
  if (block) wall.set("block", block);
  return `/blocks?${wall}`;
}

/** The library's live tests in a sentence, ahead of the pitch: the number is the library's only when no filter narrows it. */
const lockedPitch = (live: number) =>
  live === 1 ? "One store in the library is running an A/B test right now. " : live > 1 ? `Stores in the library are running ${live} A/B tests right now. ` : "";

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">{children}</div>;
}

/** The list's shape while it loads. */
function LibraryTestsList() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading A/B tests">
      <div className="shimmer h-3 w-40 rounded bg-muted" />
      <div className="shimmer h-72 rounded-xl bg-muted" />
      <div className="shimmer h-72 rounded-xl bg-muted" />
    </div>
  );
}

/** The page's shape before it reads its address. */
export function LibraryTestsSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="shimmer h-6 w-32 rounded bg-muted" />
        <div className="shimmer h-3 w-96 max-w-full rounded bg-muted" />
      </div>
      <LibraryTestsList />
    </div>
  );
}
