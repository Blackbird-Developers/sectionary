"use client";

import { BlimpLoader } from "@/components/blimp-loader";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Award, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { StoreIcon } from "@/components/store-icon";
import { Stack } from "@/components/site-profile";
import { SiteFlagControl, SiteFlagMarker } from "@/components/site-flag";
import { ViewportSwitch } from "@/components/viewport-switch";
import { cn } from "@/lib/utils";
import { loadSitesDirectory } from "@/lib/load-blocks";
import { type SiteCard } from "@/lib/site-profile";
import { industryLabel, knownIndustry, knownPlatform, platformLabel } from "@/lib/stores";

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

/** Labels the Platform filter used to put in the address: /sites?platform=Custom (Next.js) is a link people may have kept. */
const PLATFORM_WAS: Record<string, string> = {
  "Custom (Next.js)": "Custom Built",
  "Custom (Nuxt)": "Custom Built",
  // Unlabelled until 22 Dec 2026, so the raw value was what the filter wrote.
  "salesforce-commerce-cloud": "Salesforce Commerce Cloud",
};

/** The screen a phone's cover is shown in. */
const PHONE_RATIO = 19 / 9;

/**
 * The Sites directory (SEC-19): one bar of controls, then a grid of stores, each one its home page with its name
 * beneath. The bar is Blimp's own (Art, 22 Dec 2026: the big directory of links above the grid read as Mobbin's):
 * which screen to look at (web or mobile), what to narrow by, and the order. No search box of its own: the header's
 * search is the one search (Art, 22 Dec 2026); a link with `?q=` still narrows the list. Every control lives in the
 * URL, so any view is a link.
 */
export function SitesGrid() {
  const [cards, setCards] = useState<SiteCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const industry = params.get("industry") ?? "";
  // The platform is filtered by its label, so a link made before a label changed still has to find its stores.
  const platform = PLATFORM_WAS[params.get("platform") ?? ""] ?? params.get("platform") ?? "";
  const country = params.get("country") ?? "";
  const q = params.get("q") ?? "";
  const sort = (SORTS.find((s) => s.key === params.get("sort"))?.key ?? "design") as Sort;
  // The team's rating, praise only: "strong" is Strong and Exceptional, "exceptional" only the latter.
  const rated = RATED.find((r) => r.value === params.get("rated"))?.value ?? "";
  // The screen the covers show. Web unless asked for: it is what most captures have.
  const viewport = params.get("vp") === "mobile" ? "mobile" : "desktop";

  useEffect(() => {
    let alive = true;
    loadSitesDirectory().then(
      (directory) => {
        if (!alive) return;
        setCards(directory.cards);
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
      <div className="sticky top-12 z-10 -mx-3 border-b bg-background/95 py-2.5 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:-mx-4 sm:px-4">
          {/* Phones: one row that scrolls sideways, so the bar that stays on screen is one control tall (wrapped, it was
              three rows and 179px of a 375px phone: Leke's review of PR 218). The lists are portalled (ui/select.tsx),
              so the scrolling row does not clip them. From sm the row wraps as before. */}
          <div className="flex items-center gap-2 overflow-x-auto px-3 [scrollbar-width:none] max-sm:[&>*]:shrink-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
            <ViewportSwitch value={viewport} onChange={(v) => set("vp", v === "desktop" ? "" : v)} size="sm" />
            <span aria-hidden className="mx-1 hidden h-5 w-px bg-border sm:block" />
            {industries.length > 1 && (
              <Select
                label="Industry"
                value={industry}
                onChange={(v) => set("industry", v)}
                active={Boolean(industry)}
                triggerClassName="h-8 text-[13px]"
                options={[{ value: "", label: "All industries" }, ...industries.map((o) => ({ value: o.value, label: industryLabel(o.value), count: o.count }))]}
              />
            )}
            <Select
              label="Platform"
              value={platform}
              onChange={(v) => set("platform", v)}
              active={Boolean(platform)}
              triggerClassName="h-8 text-[13px]"
              options={[{ value: "", label: "All platforms" }, ...platforms.map((o) => ({ value: o.value, label: o.value, count: o.count }))]}
            />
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
            {/* A search that came with the link: the bar has no box of its own, so the words are shown where they can be taken off. */}
            {q && (
              <Button variant="outline" size="sm" active onClick={() => set("q", "")} aria-label={`Remove the search for ${q}`}>
                <span className="max-w-40 truncate">“{q}”</span>
                <X className="size-3" />
              </Button>
            )}
            {active && (
              <Button variant="ghost" size="sm" onClick={() => router.replace(viewport === "mobile" ? `${pathname}?vp=mobile` : pathname, { scroll: false })}>
                <X className="size-3" />
                Clear
              </Button>
            )}
            <div className="flex items-center gap-3 sm:ml-auto">
              {(anyRated || rated) && (
                <Link href="/design-ratings" className="hidden text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline lg:inline">
                  How we rate design
                </Link>
              )}
              <span className="hidden font-mono text-[11px] text-muted-foreground tabular-nums sm:inline" aria-live="polite">
                {cards ? `${shown.length.toLocaleString("en-US")} of ${all.length.toLocaleString("en-US")}` : "loading…"}
              </span>
              <Select
                label="Sort"
                value={sort}
                onChange={(v) => set("sort", v === "design" ? "" : v)}
                triggerClassName="h-8 text-[13px]"
                options={SORTS.map((o) => ({ value: o.key, label: o.label }))}
              />
            </div>
          </div>
      </div>

      {error ? (
        <Empty>The store list could not be loaded ({error}).</Empty>
      ) : !cards ? (
        <GridSkeleton viewport={viewport} />
      ) : shown.length === 0 ? (
        <Empty>
          <p className="text-foreground">No store matches.</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => router.replace(viewport === "mobile" ? `${pathname}?vp=mobile` : pathname, { scroll: false })}>
            Clear all
          </Button>
        </Empty>
      ) : (
        <>
          <ul className={cn("grid gap-x-5 gap-y-7", viewport === "mobile" ? PHONE_GRID : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4")}>
            {shown.slice(0, n).map((card) => (
              <li key={card.store.host}>
                <SiteCardView card={card} viewport={viewport} />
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

/** Phones stand narrower than screens, so more of them fit a row. */
const PHONE_GRID = "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6";

/** One store: its home page in a big rounded tile, on the screen asked for, its name beneath. */
function SiteCardView({ card, viewport }: { card: SiteCard; viewport: "desktop" | "mobile" }) {
  const { store, cover } = card;
  const phone = viewport === "mobile";
  // A store captured on the web only has no phone cover: said, in the phone's frame, not shown as its web page.
  const has = cover && (phone ? cover.mobile.length > 0 || Boolean(cover.shots?.mobile) : true);
  // Platform, then industry, and only what is known: "Other" beside a platform said nothing (Art, 22 Dec 2026).
  const facts = [knownPlatform(store.platform) ? platformLabel(store.platform) : null, card.listed && knownIndustry(store.industry) ? industryLabel(store.industry) : null]
    .filter(Boolean)
    .join(" · ");
  const status = !cover ? "Not captured yet" : has ? `${card.blockCount.toLocaleString("en-US")} blocks` : "No mobile capture yet";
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
        {cover && has ? (
          <>
            <span aria-hidden className="absolute top-3 left-3 z-10 rounded-full bg-background/80 px-2 py-0.5 font-mono text-[10px] font-medium text-foreground tabular-nums backdrop-blur">
              {status}
            </span>
            <div
              className={cn(
                "relative overflow-hidden shadow-[0_8px_30px_-8px_rgb(0_0_0/0.5)] transition-transform duration-300 ease-out group-hover:-translate-y-0.5",
                phone ? "mx-auto w-[78%] rounded-xl" : "rounded-md",
              )}
              style={{ aspectRatio: phone ? `1 / ${PHONE_RATIO}` : `1 / ${COVER_RATIO}` }}
            >
              {phone ? (
                <Stack src={cover.shots?.mobile ?? null} blocks={cover.mobile} ratio={PHONE_RATIO} />
              ) : (
                <Stack src={cover.shots?.desktop ?? null} blocks={cover.desktop} ratio={COVER_RATIO} />
              )}
            </div>
          </>
        ) : (
          // Nothing captured: the store's mark, quietly, in the same frame.
          <div className={cn("flex flex-col items-center justify-center gap-2 text-center", phone && "mx-auto w-[78%]")} style={{ aspectRatio: phone ? `1 / ${PHONE_RATIO}` : `1 / ${COVER_RATIO}` }}>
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
      <div className="h-[53px] border-b" />
      <GridSkeleton viewport="desktop" />
    </div>
  );
}

function GridSkeleton({ viewport }: { viewport: "desktop" | "mobile" }) {
  const phone = viewport === "mobile";
  return (
    <div className={cn("grid gap-x-5 gap-y-7", phone ? PHONE_GRID : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4")} aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i}>
          <div className="shimmer rounded-2xl bg-muted" style={{ aspectRatio: `1 / ${phone ? PHONE_RATIO * 0.9 : COVER_RATIO * 1.2}` }} />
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
