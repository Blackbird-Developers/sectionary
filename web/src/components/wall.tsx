"use client";

import { BlimpLoader } from "@/components/blimp-loader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { BlockCard, BlockCardSkeleton } from "@/components/block-card";
import { BlockViewer } from "@/components/block-viewer";
import { PreviewNotice } from "@/components/view-limit";
import { ViewportSwitch, type ViewportChoice } from "@/components/viewport-switch";
import { FilterDrawer, FilterDrawerSkeleton } from "@/components/filter-drawer";
import { techFromFacets } from "@/lib/tech";
import { wallSource } from "@/lib/load-blocks";
import { API_MODE, assetUrl } from "@/lib/data-source";
import { clearReturn, returnsFor } from "@/lib/return-to";
import { type WallQuery, type WallResponse } from "@/lib/block-source";
import { type DetailIndex } from "@/lib/block-detail";
import { layOut, visible, GAP, DESKTOP_RATIO, MOBILE_RATIO, type Layout } from "@/lib/wall-layout";
import { FILTERS, readSelected, writeSelected, toggleValue, toQuery, countSelected, SEARCH_KEY, type FilterKey } from "@/lib/filters";
import { namedOnly, type Block } from "@/lib/blocks";
import { cn } from "@/lib/utils";
import type { Viewport } from "@/contracts/block";

/** How many blocks a page of the wall asks for. The contract caps it at 200. */
const PAGE_SIZE = 200;

/**
 * The first page when the counts come separately (the API): enough for the
 * first screens, small enough to arrive and parse quickly. Scrolling then
 * fetches PAGE_SIZE at a time.
 */
const FIRST_PAGE_SIZE = 60;

/** Rendered beyond the viewport, top and bottom, so a fast flick stays covered. */
const OVERSCAN = 800;

/** Cards starting above this many pixels are on the first screen: their screenshots load first, not lazily. */
const FIRST_SCREEN = 900;

/**
 * Space held open below the loaded blocks while the next page is on its way.
 * A fixed number, so the wall's height is still deterministic. The next page is
 * requested two viewports before the end, so this strip is always off-screen
 * when it is replaced and the shift never reaches the viewport.
 */
const LOADING_STRIP = 420;

/** Blocks already prefetched on hover, so a pointer going back and forth asks once. */
const warmed = new Set<string>();

/** Before an open block's pairing and "similar" arrive. */
const NO_DETAIL: DetailIndex = { byId: new Map(), byPage: new Map(), byType: new Map(), captures: new Map() };

/** The URL key that holds the open block's id. Not "block": that is the block-type filter. */
const BLOCK_KEY = "open";

/** Present (`info=1`) while the open block's "More info" panel is open in the viewer. */
const INFO_KEY = "info";

/** Web unless the URL says otherwise; "All" shows both viewports mixed. */
const DEFAULT_VIEWPORT: Viewport = "desktop";

/**
 * Everything above the blocks plus the blocks, as placeholders. The route's
 * loading.tsx and the page's Suspense fallback both use this, so the first
 * paint has the same geometry as the real thing and nothing jumps when the
 * data arrives.
 */
export function WallFallback() {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex">
        <ViewportSwitch value={DEFAULT_VIEWPORT as ViewportChoice} onChange={() => undefined} withAll />
      </div>
      <FilterDrawerSkeleton />
      <WallSkeleton />
    </div>
  );
}

/**
 * Skeleton wall, exported so the route's loading.tsx shows the same shape: the
 * rows of the real wall, at the Web view's cell size unless told it is Mobile.
 */
export function WallSkeleton({ mobile }: { mobile?: boolean }) {
  return (
    <div
      className={cn(
        "grid gap-3",
        mobile
          ? "grid-cols-2 min-[560px]:grid-cols-4 min-[900px]:grid-cols-6 min-[1280px]:grid-cols-8 min-[1700px]:grid-cols-10"
          : "grid-cols-1 min-[560px]:grid-cols-2 min-[900px]:grid-cols-3 min-[1280px]:grid-cols-4 min-[1700px]:grid-cols-5",
      )}
      aria-busy="true"
      aria-label="Loading blocks"
    >
      {Array.from({ length: mobile ? 20 : 10 }, (_, i) => (
        <BlockCardSkeleton key={i} ratio={mobile ? MOBILE_RATIO : DESKTOP_RATIO} fill />
      ))}
    </div>
  );
}

/** The sample in the browser or /api/blocks, decided at build time (lib/data-source.ts). */
const source = wallSource();

export function Wall() {
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // The URL is the filter state. Nothing else holds it, so every view is a link.
  const params = useMemo(() => new URLSearchParams(searchParams.toString()), [searchParams]);
  const selected = useMemo(() => readSelected(params), [params]);
  const search = params.get(SEARCH_KEY) ?? "";
  // All, Web or Mobile, from the switch above the filters. No `vp` in the URL
  // means Web, so the plain address stays clean; All names both viewports.
  const viewport: ViewportChoice = !selected.vp?.length ? DEFAULT_VIEWPORT : selected.vp.length > 1 ? "all" : (selected.vp[0] as Viewport);
  const effective = useMemo(() => (selected.vp?.length ? selected : { ...selected, vp: [DEFAULT_VIEWPORT] }), [selected]);
  // Keyed by its JSON so a URL change that leaves the filters alone, like
  // opening a block, does not re-run the query over the whole set.
  const queryKey = useMemo(() => JSON.stringify(toQuery(effective, search)), [effective, search]);
  const query = useMemo(() => JSON.parse(queryKey) as WallQuery, [queryKey]);

  // URL changes go through the browser's own history API, which Next.js
  // follows (useSearchParams updates) without asking the server for the page
  // again: router.push and replace each waited on a round trip, so opening a
  // block or switching Web / Mobile lagged by that much.
  const replace = useCallback(
    (next: URLSearchParams) => window.history.replaceState(null, "", next.size ? `${pathname}?${next}` : pathname),
    [pathname],
  );

  const onToggle = useCallback(
    (key: FilterKey, value: string) => replace(writeSelected(params, key, toggleValue(selected[key], value))),
    [params, selected, replace],
  );

  const onSearch = useCallback(
    (value: string) => {
      const next = new URLSearchParams(params.toString());
      if (value.trim()) next.set(SEARCH_KEY, value);
      else next.delete(SEARCH_KEY);
      replace(next);
    },
    [params, replace],
  );

  // The viewport is a mode, not a filter: "Clear all" keeps it.
  const onClearAll = useCallback(() => {
    const next = new URLSearchParams();
    const vp = params.get("vp");
    if (vp) next.set("vp", vp);
    replace(next);
  }, [params, replace]);

  const onViewport = useCallback(
    (value: ViewportChoice) =>
      replace(writeSelected(params, "vp", value === DEFAULT_VIEWPORT ? [] : value === "all" ? ["desktop", "mobile"] : [value])),
    [params, replace],
  );

  const onClearOne = useCallback(
    (key: FilterKey) => replace(writeSelected(params, key, [])),
    [params, replace],
  );

  // The first page of the current query, tagged with its key. A filter change
  // asks for a new one and the appended pages below fall away with it. Until it
  // arrives the previous result stays up, marked busy, rather than flashing
  // skeletons: on the API a query is a round trip.
  const [result, setResult] = useState<{ key: string; response: WallResponse } | null>(null);
  // On the API the blocks and the counts are two requests, so the screenshots
  // never wait on the counting. A search stays one request: it is ranked once.
  const split = Boolean(source.counts) && !query.q;
  const [counts, setCounts] = useState<{ key: string; facets: WallResponse["facets"]; nearMiss?: Record<string, number> } | null>(null);
  useEffect(() => {
    if (!split || !source.counts) return;
    let alive = true;
    source.counts(query).then(
      (c) => alive && setCounts({ key: queryKey, facets: c.facets, nearMiss: c.nearMiss }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [split, query, queryKey]);
  const first = result?.response ?? null;
  const ready = result !== null;
  const settled = result?.key === queryKey;

  useEffect(() => {
    const controller = new AbortController();
    source.query({ ...query, limit: split ? FIRST_PAGE_SIZE : PAGE_SIZE }, { signal: controller.signal, ...(split && { facets: false }) }).then(
      (response) => {
        setResult({ key: queryKey, response });
        setError(null);
      },
      (e: Error) => !controller.signal.aborted && setError(e.message),
    );
    return () => controller.abort();
  }, [query, queryKey, split]);

  // Pages fetched by scrolling, tagged with the query they belong to so a stale
  // set is ignored rather than cleared in an effect.
  const [extra, setExtra] = useState<{ key: string; items: Block[]; cursor: string | null }>({ key: "", items: [], cursor: null });
  const current = settled && extra.key === queryKey;

  const items = useMemo(
    () => (current ? [...(first?.items ?? []), ...extra.items] : (first?.items ?? [])),
    [first, extra.items, current],
  );
  const cursor = !settled ? null : current ? extra.cursor : (first?.nextCursor ?? null);
  const total = first?.total ?? 0;
  // The last counts stay up until the new ones arrive, so the filters do not blank between queries.
  // The Block filter never offers the unnamed bucket (see isUnnamed in lib/blocks.ts).
  const facets = useMemo(() => {
    const all = first?.facets ?? counts?.facets ?? {};
    return all.block ? { ...all, block: namedOnly(all.block) } : all;
  }, [first, counts]);

  // Back to the top when the filters change. A DOM call, no state. Glided
  // rather than jumped, so a switch of the Web / Mobile pill reads as moving
  // to the new view; from far down the wall it skips most of the way first.
  const scrolledFor = useRef(queryKey);
  useEffect(() => {
    if (scrolledFor.current === queryKey) return;
    scrolledFor.current = queryKey;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return window.scrollTo({ top: 0 });
    if (window.scrollY > window.innerHeight * 2) window.scrollTo({ top: window.innerHeight });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [queryKey]);

  // The pill's other two views, fetched once this one is up, so switching
  // between All, Web and Mobile shows blocks at once instead of waiting.
  useEffect(() => {
    if (!API_MODE || !settled) return;
    const others: string[][] = [["desktop"], ["mobile"], ["desktop", "mobile"]].filter((vp) => vp.join(",") !== (query.vp ?? ""));
    const timer = window.setTimeout(() => {
      for (const vp of others)
        void source.query({ ...query, vp: vp.join(","), limit: split ? FIRST_PAGE_SIZE : PAGE_SIZE }, split ? { facets: false } : undefined).catch(() => undefined);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [settled, query, split]);

  const loadMore = useCallback(() => {
    if (!cursor) return;
    source.query({ ...query, cursor, limit: PAGE_SIZE }, { facets: false }).then(
      (next) =>
        setExtra((prev) => ({
          key: queryKey,
          items: prev.key === queryKey ? [...prev.items, ...next.items] : next.items,
          cursor: next.nextCursor,
        })),
      // A failed page leaves the cursor where it was; the next scroll asks again.
      () => undefined,
    );
  }, [cursor, query, queryKey]);

  // Measure the wall's own box, and the window's scroll, separately: the box
  // changes on resize, the scroll changes constantly.
  const hostRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, top: 0 });
  const [view, setView] = useState({ top: 0, height: 0 });

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    const measure = () => setBox({ width: element.clientWidth, top: element.getBoundingClientRect().top + window.scrollY });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready, total]);

  // Refreshed every render so the scroll frame below always sees the current
  // layout and cursor without re-subscribing to the scroll event.
  const latest = useRef({ layout: null as Layout | null, cursor: null as string | null, top: 0, key: "", loadMore });

  useEffect(() => {
    let frame = 0;
    // The scroll frame runs many times before React re-renders with the next
    // cursor, so without this one flick asks for the same page dozens of times
    // and every one of those is a full pass over the set. Keyed by query as
    // well as cursor, because cursors repeat from one query to the next.
    let asked = "";
    const read = () => {
      frame = 0;
      setView({ top: window.scrollY, height: window.innerHeight });

      const { layout, cursor: at, top, key, loadMore: load } = latest.current;
      if (!layout || !at || asked === `${key}:${at}`) return;
      const seen = window.scrollY - top + window.innerHeight;
      if (seen <= layout.height - window.innerHeight * 2) return;
      asked = `${key}:${at}`;
      load();
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // Positions for everything loaded, recomputed only when the set or the width
  // changes. Heights come from the contract, so nothing is measured.
  const layout = useMemo(() => (box.width > 0 ? layOut(items, box.width, viewport) : null), [items, box.width, viewport]);

  const cards = useMemo(() => {
    if (!layout) return [];
    const top = view.top - box.top;
    return visible(layout, top - OVERSCAN, top + view.height + OVERSCAN);
  }, [layout, view, box.top]);

  // Hand the scroll frame the current values. A ref write in an effect, so the
  // subscription above never has to tear down and rebuild.
  useEffect(() => {
    latest.current = { layout, cursor, top: box.top, key: queryKey, loadMore };
  });

  // The open block lives in the URL too (`?open=<id>`), so a detail view is a
  // link. Opening from the wall pushes a history entry, so Back closes it;
  // moving between blocks inside the view replaces it, so Back still closes
  // rather than stepping through everything seen.
  const openId = params.get(BLOCK_KEY);
  // What the open block's view needs, fetched when the id changes. The wall's
  // own copy of the block is handed over when it has one, read through a ref
  // so scrolling more blocks in does not refetch.
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });
  const [opened, setOpened] = useState<{ id: string; block: Block | null; detail: DetailIndex } | null>(null);
  const openedRef = useRef(opened);
  useEffect(() => {
    openedRef.current = opened;
  });
  useEffect(() => {
    if (!openId) return;
    let alive = true;
    // The wall's card, or a similar block the open one listed: either way the
    // window opens on it at once, and the pairing and "similar" fill in.
    const known = itemsRef.current.find((b) => b.id === openId) ?? openedRef.current?.detail.byId.get(openId);
    source
      .detail(openId, known, known && ((partial) => alive && setOpened({ id: openId, block: known, detail: partial })))
      .then(
        ({ block, detail }) => {
          if (!alive) return;
          setOpened({ id: openId, block, detail });
          // An old link to a block a newer capture of its page replaced arrives as the block now in its place
          // (GET /api/blocks/[id] redirects): the address follows, so it is shared and saved as the new one.
          if (block && block.id !== openId) {
            const next = new URL(window.location.href);
            next.searchParams.set(BLOCK_KEY, block.id);
            window.history.replaceState(window.history.state, "", next);
          }
        },
        () => alive && setOpened({ id: openId, block: known ?? null, detail: NO_DETAIL }),
      );
    return () => {
      alive = false;
    };
  }, [openId]);
  // Closed: forget the last block, so the next one opened from the wall does
  // not flash it. Set during render, React's pattern for state that follows a prop.
  if (!openId && opened) setOpened(null);
  // A block the wall (or the open block's "similar" row) already has opens
  // straight away, before its details arrive. One it does not have yet keeps
  // the current one up until it loads: dropping it meanwhile closed the
  // dialog, and the dialog's close event then took the visitor back to the
  // wall instead of to the block they picked.
  const instant = useMemo(
    () => (openId && opened?.id !== openId ? (items.find((b) => b.id === openId) ?? opened?.detail.byId.get(openId) ?? null) : null),
    [openId, opened, items],
  );
  const loadedOpen = !openId ? null : instant ? { id: openId, block: instant, detail: NO_DETAIL } : opened;
  const open = loadedOpen?.block ?? null;
  const detail = loadedOpen?.detail ?? null;
  const pushed = useRef(false);
  // Opened from a flow or a site's page viewer, in this tab: closing goes back there.
  const [returnOnClose] = useState(() => returnsFor(openId));

  const withBlock = useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(params.toString());
      if (id) next.set(BLOCK_KEY, id);
      else {
        next.delete(BLOCK_KEY);
        next.delete(INFO_KEY);
      }
      return next.size ? `${pathname}?${next}` : pathname;
    },
    [params, pathname],
  );

  const onOpen = useCallback(
    (block: Block) => {
      pushed.current = true;
      window.history.pushState(null, "", withBlock(block.id));
    },
    [withBlock],
  );

  const onShow = useCallback((block: Block) => window.history.replaceState(null, "", withBlock(block.id)), [withBlock]);

  // A card the pointer rests on: fetch its full screenshot, its page and its
  // "similar" now, so the viewer has them, or most of them, by the click.
  const onIntent = useCallback((block: Block) => {
    if (warmed.has(block.id)) return;
    warmed.add(block.id);
    source.prefetch?.(block);
    const image = new Image();
    image.fetchPriority = "low";
    image.decoding = "async";
    image.src = assetUrl(block.src);
  }, []);

  const onCloseBlock = useCallback(() => {
    if (!openId) return;
    if (pushed.current || returnOnClose) {
      pushed.current = false;
      clearReturn();
      router.back();
    } else {
      window.history.replaceState(null, "", withBlock(null));
    }
  }, [openId, returnOnClose, router, withBlock]);

  // "More info" opens a panel inside the viewer. In the URL, so a link can
  // open with it; replaced rather than pushed, so Back still closes the block.
  const info = Boolean(openId) && params.get(INFO_KEY) === "1";
  const onInfo = useCallback(
    (on: boolean) => {
      const next = new URLSearchParams(params.toString());
      if (on) next.set(INFO_KEY, "1");
      else next.delete(INFO_KEY);
      window.history.replaceState(null, "", next.size ? `${pathname}?${next}` : pathname);
    },
    [params, pathname],
  );

  // Opened by a pasted link, then closed by Back: nothing of ours to pop.
  useEffect(() => {
    if (openId) return;
    pushed.current = false;
    clearReturn();
  }, [openId]);

  const onStep = useMemo(() => {
    const at = open ? items.findIndex((b) => b.id === open.id) : -1;
    if (at < 0) return {};
    return {
      prev: at > 0 ? () => onShow(items[at - 1]) : undefined,
      next: at < items.length - 1 ? () => onShow(items[at + 1]) : undefined,
    };
  }, [open, items, onShow]);

  // The detail view's tech chips count the whole library, not the filtered wall.
  const [libraryCounts, setLibraryCounts] = useState<ReturnType<typeof techFromFacets> | null>(null);
  useEffect(() => {
    let alive = true;
    source.query({ limit: 1 }).then(
      (r) => alive && setLibraryCounts(techFromFacets(r.facets)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);

  // A tech chip in the detail view: close it and show only that platform, theme or app.
  const onFilterTech = useCallback(
    (key: FilterKey, value: string) => {
      pushed.current = false;
      const next = writeSelected(params, key, [value]);
      next.delete(BLOCK_KEY);
      next.delete(INFO_KEY);
      replace(next);
    },
    [params, replace],
  );

  const anyFilter = countSelected(selected) > 0 || Boolean(search.trim());

  // When nothing matches, name the one filter actually responsible rather than
  // shrugging. nearMiss counts, per dimension, how many blocks a single
  // removal would reveal, so the biggest number is the most useful advice.
  const blame = useMemo(() => {
    const near = first?.nearMiss ?? (counts?.key === queryKey ? counts.nearMiss : undefined) ?? {};
    let key: string | null = null;
    let count = 0;
    for (const [candidate, n] of Object.entries(near)) {
      // The viewport is the switch above, not a filter to remove.
      if (candidate === "vp") continue;
      if (n > count) {
        count = n;
        key = candidate;
      }
    }
    if (!key || count === 0) return null;
    if (key === "q") return { label: "the search", count, clear: () => onSearch("") };
    const spec = FILTERS.find((f) => f.key === key);
    if (!spec) return null;
    return { label: spec.label, count, clear: () => onClearOne(spec.key) };
  }, [first, counts, queryKey, onSearch, onClearOne]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ViewportSwitch value={viewport} onChange={onViewport} withAll />
        <PreviewNotice />
      </div>

      <FilterDrawer
        facets={facets}
        selected={selected}
        search={search}
        total={total}
        ready={ready}
        busy={!settled}
        onToggle={onToggle}
        onClearAll={onClearAll}
        onSearch={onSearch}
      />

      {/* A filter or search changed and its results are on the way: the blimp flies over the old ones,
          in the middle of the window (fixed, so nothing below moves). */}
      {ready && !settled && !error && <BlimpLoader overlay label={query.q ? "Searching…" : "Filtering blocks…"} />}
      {error ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <p>The block set could not be loaded ({error}).</p>
          <p className="mt-1 text-[12px]">Run the capture and export scripts, then reload.</p>
        </div>
      ) : !ready ? (
        <div className="relative">
          <BlimpLoader overlay label="Loading blocks…" />
          <WallSkeleton mobile={viewport === "mobile"} />
        </div>
      ) : total === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          {blame ? (
            <>
              <p className="text-foreground">Nothing matches. Try removing {blame.label}.</p>
              <p className="mt-1 text-[12px]">
                That alone would show {blame.count.toLocaleString("en-US")} block{blame.count === 1 ? "" : "s"}.
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <Button variant="outline" size="sm" onClick={blame.clear}>
                  Remove {blame.label}
                </Button>
                <Button variant="ghost" size="sm" onClick={onClearAll}>
                  Clear all
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>Nothing matches these filters.</p>
              {anyFilter && (
                <Button variant="outline" size="sm" className="mt-3" onClick={onClearAll}>
                  Clear all
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          ref={hostRef}
          className="relative w-full transition-opacity duration-200"
          style={{ height: (layout?.height ?? 0) + (cursor ? GAP + LOADING_STRIP : 0), opacity: settled ? 1 : 0.55 }}
          aria-busy={!settled}
          role="list"
          aria-label={`${total.toLocaleString("en-US")} blocks`}
        >
          {cards.map((card) => (
            <div
              key={card.block.id}
              role="listitem"
              // Each card is its own stacking layer; one with its Save menu open goes above its neighbours.
              className="absolute has-[[aria-expanded=true]]:z-30"
              style={{
                transform: `translate(${card.x}px, ${card.y}px)`,
                width: card.width,
                height: card.height,
              }}
            >
              <BlockCard block={card.block} onOpen={onOpen} onIntent={onIntent} width={card.width} height={card.height} fit={card.fit} priority={card.y < FIRST_SCREEN} />
            </div>
          ))}

          {/* Clipped to the strip, so the skeleton rows never add height. */}
          {cursor && layout && (
            <div className="absolute inset-x-0 overflow-hidden" style={{ top: layout.height + GAP, height: LOADING_STRIP }} aria-hidden>
              <WallSkeleton mobile={viewport === "mobile"} />
            </div>
          )}
        </div>
      )}

      <BlockViewer
        block={open}
        missing={Boolean(loadedOpen && !open)}
        detail={detail}
        info={info}
        onInfo={onInfo}
        onClose={onCloseBlock}
        onShow={onShow}
        onStep={onStep}
        onFilter={onFilterTech}
        counts={libraryCounts}
      />
    </div>
  );
}
