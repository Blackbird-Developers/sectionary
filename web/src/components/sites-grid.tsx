"use client";

import { BlimpLoader } from "@/components/blimp-loader";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Award, Search, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { StoreIcon } from "@/components/store-icon";
import { Stack } from "@/components/site-profile";
import { SiteFlagControl, SiteFlagMarker } from "@/components/site-flag";
import { cn } from "@/lib/utils";
import { loadSitesDirectory } from "@/lib/load-blocks";
import { type SiteCard } from "@/lib/site-profile";
import { labelFor } from "@/lib/blocks";
import { industryLabel, platformLabel } from "@/lib/stores";

type Sort = "design" | "captured" | "traffic" | "az";

/**
 * "Best design" is the server's own order (migration 0028, /api/sites): the team's tier first, stores
 * not rated yet between Strong and Standard, then traffic. A card only knows a tier when it is praise
 * (3 or 4), so the order is read from `store.n`, never worked out here.
 */
const SORTS: { key: Sort; label: string }[] = [
  { key: "design", label: "Best design" },
  { key: "captured", label: "Most captured" },
  { key: "traffic", label: "Top traffic" },
  { key: "az", label: "A–Z" },
];

/** The design filter: the team's praise only, never the lower tiers. */
const RATED = [
  { value: "strong", label: "Staff rated: strong and above" },
  { value: "exceptional", label: "Staff rated: exceptional" },
] as const;

/** Cards rendered per step; more join as the end of the grid scrolls into view. */
const STEP = 48;

/** The cover frame: a desktop screen and a bit, like a browser window. */
const COVER_RATIO = 10 / 16;

/**
 * The Sites directory (SEC-19), laid out the way Mobbin lays out sites: a
 * directory of links up top, sort tabs, then a grid of big visual cards, each
 * one a store's home page with its name beneath. Every control lives in the
 * URL, so any view is a link.
 */
export function SitesGrid() {
  const [cards, setCards] = useState<SiteCard[] | null>(null);
  const [blockTypes, setBlockTypes] = useState<{ value: string; count: number }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const industry = params.get("industry") ?? "";
  const platform = params.get("platform") ?? "";
  const country = params.get("country") ?? "";
  const q = params.get("q") ?? "";
  const sort = (SORTS.find((s) => s.key === params.get("sort"))?.key ?? "design") as Sort;
  // The team's rating, praise only: "strong" is Strong and Exceptional, "exceptional" only the latter.
  const rated = RATED.find((r) => r.value === params.get("rated"))?.value ?? "";
  const [filtersOpen, setFiltersOpen] = useState(Boolean(country || rated || q));

  useEffect(() => {
    let alive = true;
    loadSitesDirectory().then(
      (directory) => {
        if (!alive) return;
        setCards(directory.cards);
        setBlockTypes(directory.blockTypes);
      },
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, []);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const all = useMemo(() => cards ?? [], [cards]);

  // Industry only counts for listed stores: a captured-only store's "other" is
  // a placeholder, not a classification.
  const industries = useMemo(() => facet(all, (c) => (c.listed ? c.store.industry : null)), [all]);
  // By label: "squarespace" and "squarespace-commerce" both read Squarespace,
  // and two identical entries in the directory would look like a bug.
  const platforms = useMemo(() => facet(all, (c) => (c.store.platform ? platformLabel(c.store.platform) : null)), [all]);
  const countries = useMemo(() => facet(all, (c) => c.store.country), [all]);

  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const list = all.filter(
      (c) =>
        (!industry || (c.listed && c.store.industry === industry)) &&
        (!platform || (c.store.platform !== null && platformLabel(c.store.platform) === platform)) &&
        (!country || c.store.country === country) &&
        (!rated || (c.store.designTier ?? 0) >= (rated === "exceptional" ? 4 : 3)) &&
        (!needle ||
          c.store.brand.toLowerCase().includes(needle) ||
          c.store.host.includes(needle) ||
          (c.store.theme ?? "").toLowerCase().includes(needle) ||
          c.store.apps.some((a) => a.toLowerCase().includes(needle))),
    );
    const rank = (c: SiteCard) => c.store.rank ?? Number.POSITIVE_INFINITY;
    return list.sort((a, b) => {
      if (sort === "az") return a.store.brand.localeCompare(b.store.brand);
      if (sort === "traffic") return rank(a) - rank(b) || a.store.brand.localeCompare(b.store.brand);
      if (sort === "design") return a.store.n - b.store.n || a.store.brand.localeCompare(b.store.brand);
      return b.blockCount - a.blockCount || rank(a) - rank(b) || a.store.brand.localeCompare(b.store.brand);
    });
  }, [all, industry, platform, country, rated, needle, sort]);
  const anyRated = useMemo(() => all.some((c) => c.store.designTier), [all]);

  // Grow the grid as its end comes into view. Reset when the list changes.
  const listKey = `${industry}|${platform}|${country}|${rated}|${needle}|${sort}`;
  const [limit, setLimit] = useState({ key: listKey, n: STEP });
  const n = limit.key === listKey ? limit.n : STEP;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setLimit({ key: listKey, n: n + STEP });
      },
      { rootMargin: "1200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [listKey, n, shown.length]);

  const active = Boolean(industry || platform || country || rated || q);

  return (
    <div className="flex flex-col gap-6">
      <Directory
        groups={[
          { title: "Industries", options: industries.map((o) => ({ ...o, label: industryLabel(o.value) })), key: "industry", selected: industry },
          { title: "Platforms", options: platforms.slice(0, 10).map((o) => ({ ...o, label: o.value })), key: "platform", selected: platform },
        ]}
        blocks={blockTypes.slice(0, 10)}
        ready={Boolean(cards)}
        onPick={(key, value, selected) => set(key, value === selected ? "" : value)}
      />

      <div className="sticky top-12 z-10 -mx-3 flex flex-col gap-2 border-b bg-background/95 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-4 sm:px-4">
        <div className="flex items-center gap-4">
          <nav aria-label="Sort" className="flex gap-4">
            {SORTS.map((s) => (
              <button
                key={s.key}
                type="button"
                aria-pressed={sort === s.key}
                onClick={() => set("sort", s.key === "design" ? "" : s.key)}
                className={cn(
                  "-mb-px shrink-0 border-b-2 py-3 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset touch:min-h-11 touch:min-w-11",
                  sort === s.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {s.label}
              </button>
            ))}
          </nav>
          <span className="ml-auto hidden font-mono text-[11px] text-muted-foreground tabular-nums sm:inline" aria-live="polite">
            {cards ? `${shown.length.toLocaleString("en-US")} of ${all.length.toLocaleString("en-US")}` : "loading…"}
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((v) => !v)}
            className={cn("ml-auto shrink-0 sm:ml-0", filtersOpen && "text-foreground")}
          >
            <SlidersHorizontal />
            Filter
          </Button>
        </div>
        {(filtersOpen || active) && (
          <div className="flex flex-wrap items-center gap-2 pb-3">
            <label className="relative flex min-w-0 flex-1 basis-56 items-center sm:max-w-80">
              <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
              <input
                type="search"
                placeholder="Brand, domain, theme or app…"
                aria-label="Search stores"
                defaultValue={q}
                onChange={(e) => set("q", e.target.value)}
                className="h-8 w-full rounded-lg border bg-background pr-2.5 pl-8 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/30 touch:h-11"
              />
            </label>
            <Select
              label="Country"
              value={country}
              onChange={(v) => set("country", v)}
              active={Boolean(country)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All countries" }, ...countries.map((c) => ({ value: c.value, label: c.value, count: c.count }))]}
            />
            {(anyRated || rated) && (
              <Select
                label="Design"
                value={rated}
                onChange={(v) => set("rated", v)}
                active={Boolean(rated)}
                triggerClassName="h-8 text-[13px]"
                options={[{ value: "", label: "Any design" }, ...RATED]}
              />
            )}
            {(anyRated || rated) && (
              <Link href="/design-ratings" className="text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                How we rate design
              </Link>
            )}
            {[
              industry && { key: "industry", label: industryLabel(industry) },
              platform && { key: "platform", label: platform },
            ]
              .filter((c): c is { key: string; label: string } => Boolean(c))
              .map((chip) => (
                <Button key={chip.key} variant="outline" size="sm" active onClick={() => set(chip.key, "")} aria-label={`Remove ${chip.label}`}>
                  {chip.label}
                  <X className="size-3" />
                </Button>
              ))}
            {active && (
              <Button variant="ghost" size="sm" onClick={() => router.replace(pathname, { scroll: false })}>
                Clear all
              </Button>
            )}
          </div>
        )}
      </div>

      {error ? (
        <Empty>The store list could not be loaded ({error}).</Empty>
      ) : !cards ? (
        <GridSkeleton />
      ) : shown.length === 0 ? (
        <Empty>
          <p className="text-foreground">No store matches.</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => router.replace(pathname, { scroll: false })}>
            Clear all
          </Button>
        </Empty>
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {shown.slice(0, n).map((card) => (
              <li key={card.store.host}>
                <SiteCardView card={card} />
              </li>
            ))}
          </ul>
          {n < shown.length && <div ref={sentinel} aria-hidden className="h-px" />}
        </>
      )}
    </div>
  );
}

/** How many cards carry each value, commonest first. */
function facet(cards: SiteCard[], pick: (c: SiteCard) => string | null) {
  const m = new Map<string, number>();
  for (const c of cards) {
    const v = pick(c);
    if (v) m.set(v, (m.get(v) ?? 0) + 1);
  }
  return [...m].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
}

type Group = { title: string; key: string; selected: string; options: { value: string; label: string; count: number }[] };

/**
 * Mobbin's directory, in Sectionary terms: what a store is (industry), what it
 * runs on (platform), and what has been cut from it (blocks, which go to the
 * wall). Big type on wide screens; a row of chips per group on phones.
 */
function Directory({
  groups,
  blocks,
  ready,
  onPick,
}: {
  groups: Group[];
  blocks: { value: string; count: number }[];
  ready: boolean;
  onPick: (key: string, value: string, selected: string) => void;
}) {
  const link =
    "group inline-flex items-baseline gap-1.5 whitespace-nowrap rounded-md outline-none transition-colors duration-150 focus-visible:text-link focus-visible:ring-2 focus-visible:ring-ring touch:min-h-11 touch:items-center " +
    // Phones: chips. From md: big directory type.
    "max-md:rounded-full max-md:border max-md:px-3 max-md:text-[13px] " +
    "md:font-heading md:text-[18px] md:leading-[1.35] md:font-semibold md:tracking-[-0.01em]";
  const count = "font-mono text-[11px] font-normal tabular-nums text-muted-foreground max-md:hidden";

  return (
    <div className="flex flex-col gap-5 md:flex-row md:flex-wrap md:gap-x-14 md:gap-y-6" aria-busy={!ready}>
      {groups.map((group) => (
        <section key={group.title} className="min-w-0">
          <h2 className="mb-2 text-[12px] text-muted-foreground">{group.title}</h2>
          <ul className="-m-1 flex gap-2 overflow-x-auto p-1 [scrollbar-width:none] md:m-0 md:grid md:grid-flow-col md:grid-rows-5 md:gap-x-10 md:gap-y-0 md:overflow-visible md:p-0">
            {group.options.map((o) => {
              const on = group.selected === o.value;
              return (
                <li key={o.value} className="shrink-0">
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => onPick(group.key, o.value, group.selected)}
                    className={cn(link, on ? "text-link max-md:border-primary" : "text-foreground hover:text-link")}
                  >
                    {o.label}
                    <span className={count}>{o.count.toLocaleString("en-US")}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {blocks.length > 0 && (
        <section className="min-w-0">
          <h2 className="mb-2 text-[12px] text-muted-foreground">Blocks</h2>
          <ul className="-m-1 flex gap-2 overflow-x-auto p-1 [scrollbar-width:none] md:m-0 md:grid md:grid-flow-col md:grid-rows-5 md:gap-x-10 md:gap-y-0 md:overflow-visible md:p-0">
            {blocks.map((b) => (
              <li key={b.value} className="shrink-0">
                <Link href={`/?block=${encodeURIComponent(b.value)}`} className={cn(link, "text-foreground hover:text-link")}>
                  {labelFor(b.value)}
                  <span className={count}>{b.count.toLocaleString("en-US")}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** One store: its home page in a big rounded tile, its name beneath. */
function SiteCardView({ card }: { card: SiteCard }) {
  const { store, cover } = card;
  const facts = [platformLabel(store.platform), card.listed ? industryLabel(store.industry) : null].filter(Boolean).join(" · ");
  const status = cover ? `${card.blockCount.toLocaleString("en-US")} blocks` : "Not captured yet";
  // Named by its own text, no aria-label, so what a screen reader says and what
  // a voice-control user reads off the card are the same words. The status is
  // drawn over the cover but read last: "My ZOO Box, Shopify, 84 blocks".
  return (
    // The flag sits beside the link, not in it: a button inside a link is not one a keyboard or a screen reader can use.
    <div className="group/site relative">
    {/* Staff only: at rest, a marker when the site has a review waiting; on hover or focus, the flag itself. */}
    <SiteFlagMarker host={store.host} className="absolute top-3 right-3 z-20 transition-opacity duration-150 group-focus-within/site:opacity-0 group-hover/site:opacity-0" />
    <SiteFlagControl
      host={store.host}
      brand={store.brand}
      variant="card"
      className="absolute top-2.5 right-2.5 z-20 opacity-0 group-focus-within/site:opacity-100 group-hover/site:opacity-100 focus-visible:opacity-100"
    />
    <Link
      href={`/sites/${encodeURIComponent(store.host)}`}
      className="group block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="relative overflow-hidden rounded-2xl border bg-card p-[8%] transition-colors duration-150 group-hover:border-primary/60">
        {cover ? (
          <>
            <span aria-hidden className="absolute top-3 left-3 z-10 rounded-full bg-background/80 px-2 py-0.5 font-mono text-[10px] font-medium text-foreground tabular-nums backdrop-blur">
              {status}
            </span>
            <div
              className="relative overflow-hidden rounded-md shadow-[0_8px_30px_-8px_rgb(0_0_0/0.5)] transition-transform duration-300 ease-out group-hover:-translate-y-0.5"
              style={{ aspectRatio: `1 / ${COVER_RATIO}` }}
            >
              <Stack src={cover.shots?.desktop ?? null} blocks={cover.desktop} ratio={COVER_RATIO} />
            </div>
            {(cover.mobile.length > 0 || cover.shots?.mobile) && (
              <div
                className="absolute right-[5%] bottom-[6%] w-[17%] overflow-hidden rounded-md border-2 border-card shadow-[0_8px_24px_-6px_rgb(0_0_0/0.6)]"
                style={{ aspectRatio: "9 / 19" }}
              >
                <Stack src={cover.shots?.mobile ?? null} blocks={cover.mobile} ratio={19 / 9} />
              </div>
            )}
          </>
        ) : (
          // Nothing captured: the store's mark, quietly, in the same frame.
          <div className="flex flex-col items-center justify-center gap-2" style={{ aspectRatio: `1 / ${COVER_RATIO}` }}>
            <StoreIcon host={store.host} brand={store.brand} size={48} className="rounded-xl" />
            <span aria-hidden className="text-[11px] text-muted-foreground">
              {status}
            </span>
          </div>
        )}
      </div>
      <div className="mt-3 flex items-center gap-3 px-0.5">
        <StoreIcon host={store.host} brand={store.brand} size={36} className="rounded-[10px]" />
        <div className="min-w-0">
          <p className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[14px] font-semibold group-hover:text-link">{store.brand}</span>
            {store.designTier === 4 && <ExceptionalMark />}
          </p>
          <p className="truncate text-[12px] text-muted-foreground">
            {facts || store.host}
            <span className="sr-only">, {status}</span>
          </p>
        </div>
      </div>
    </Link>
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-2xl border border-dashed p-8 text-center text-muted-foreground">{children}</div>;
}

/** The directory and grid with nothing in them, so nothing jumps when data arrives. */
export function SitesGridSkeleton() {
  return (
    <div className="relative flex flex-col gap-6" aria-busy="true" aria-label="Loading stores">
      <BlimpLoader overlay label="Loading sites…" />
      <div className="hidden gap-14 md:flex">
        {[3, 2, 2].map((cols, g) => (
          <div key={g} className="flex flex-col gap-2">
            <div className="shimmer h-3 w-16 rounded bg-muted" />
            <div className="flex gap-10">
              {Array.from({ length: cols }, (_, c) => (
                <div key={c} className="flex flex-col gap-2.5 py-1">
                  {Array.from({ length: 5 }, (_, r) => (
                    <div key={r} className="shimmer h-4 w-28 rounded bg-muted" />
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="h-11 border-b" />
      <GridSkeleton />
    </div>
  );
}

function GridSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i}>
          <div className="shimmer rounded-2xl bg-muted" style={{ aspectRatio: `1 / ${COVER_RATIO * 1.2}` }} />
          <div className="mt-3 flex items-center gap-3">
            <div className="shimmer size-9 rounded-[10px] bg-muted" />
            <div className="flex flex-col gap-1.5">
              <div className="shimmer h-3 w-28 rounded bg-muted" />
              <div className="shimmer h-3 w-40 rounded bg-muted" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * The public mark for the team's top tier (design quality ranking brief, section 6): praise only, so
 * it is the one tier anyone sees named. What it means, and that it is not for sale, is at /design-ratings.
 */
export function ExceptionalMark({ className }: { className?: string }) {
  return (
    <span
      title="Rated exceptional by Blimp's team"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary",
        className,
      )}
    >
      <Award aria-hidden className="size-3" />
      Exceptional
    </span>
  );
}
