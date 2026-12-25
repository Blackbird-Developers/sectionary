"use client";

import { BlimpLoader } from "@/components/blimp-loader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ExternalLink, Route } from "lucide-react";
import { StoreIcon } from "@/components/store-icon";
import { BlockViewer } from "@/components/block-viewer";
import { LiveDot } from "@/components/block-tests";
import { StoreTests, StoreTestsSkeleton, useSiteTests } from "@/components/store-tests";
import { ViewportSwitch } from "@/components/viewport-switch";
import { BackToPageButton, PageModeSwitch, PageViewer, preloadCapture, type PageBlocks, type PageMode } from "@/components/page-viewer";
import { cn } from "@/lib/utils";
import { PREVIEW_BLUR, useCanWatch, usePreviewOnly } from "@/lib/account";
import { assetUrl } from "@/lib/data-source";
import { loadPageBlocks, loadSimilarPages, loadSiteView, prefetchSimilarPages, wallSource, type SimilarPage } from "@/lib/load-blocks";
import { flowOf } from "@/lib/flows";
import { markReturn } from "@/lib/return-to";
import { BackLink } from "@/components/back-link";
import { SaveToBoard } from "@/components/save-to-board";
import { FollowButton } from "@/components/follow-button";
import { WatchStoreButton } from "@/components/watch-store-button";
import { SiteFlagControl } from "@/components/site-flag";
import { samePage, useWaitingRetakes, WaitingRetakeBadge } from "@/components/later-retakes";
import type { Block } from "@/lib/blocks";
import { asPage, pageLabel } from "@/lib/page-names";
import { industryLabel, platformLabel, rankLabel } from "@/lib/stores";
import { CartRevealScope, CartVeil, useCartShown, useCartState } from "@/components/cart-cover";
import type { ProfilePage, SiteView } from "@/lib/site-profile";
import type { DetailIndex } from "@/lib/block-detail";
import type { FilterKey } from "@/lib/filters";
import type { Viewport } from "@/contracts/block";
import type { AbTestBlock, SiteTests } from "@/contracts/api";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const when = (iso: string | null) => (iso ? dateFormat.format(new Date(iso)) : "Date not recorded");

/** Page thumbnails are cut to this shape, tall enough to show a page's opening screens. */
const THUMB_RATIO = 5 / 4;

/**
 * A site's profile (SEC-19): who the store is, what it runs on, every page we
 * captured, and when. Loads on the client, like the wall, because the sample
 * set is only on the client; with NEXT_PUBLIC_SITES_SRC set it reads the API.
 * A store with A/B tests on record gets a second tab beside its pages, kept in
 * the URL (?tab=tests) so a link can open on it.
 */
export function SiteProfileView({ host }: { host: string }) {
  const [state, setState] = useState<{ host: string; view: SiteView | null; error: string | null } | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canWatch = useCanWatch();
  const siteTests = useSiteTests(host);
  // The test's block on its way to the block viewer (its page's blocks are loading).
  const [opening, setOpening] = useState<string | null>(null);
  // The open page: whole ("page") or block by block in the block viewer
  // ("blocks"), at which viewport, and which block. Its blocks are null while
  // they load; the window opens at once and fills in.
  const [open, setOpen] = useState<OpenPage | null>(null);

  // `from` is the store the page belongs to: this profile's, or another's for a similar page.
  const openPage = useCallback((page: ProfilePage, from: string) => {
    const viewport: Viewport = page.desktopBlocks.length || page.desktop || !(page.mobileBlocks.length || page.mobile) ? "desktop" : "mobile";
    setOpen({ page, host: from, blocks: null, viewport, mode: "page", at: 0 });
    blocksOf(page, from).then(
      (blocks) => setOpen((o) => (o?.page.key === page.key ? { ...o, blocks } : o)),
      () => setOpen((o) => (o?.page.key === page.key ? { ...o, blocks: { desktop: [], mobile: [] } } : o)),
    );
  }, []);

  // Each window closes only its own mode: switching modes closes one dialog
  // and opens the other, and that close must not close the page.
  const closeMode = useCallback((mode: PageMode) => setOpen((o) => (o?.mode === mode ? null : o)), []);
  const setMode = useCallback((mode: PageMode) => setOpen((o) => (o ? { ...o, mode } : o)), []);
  // Block by block, Web / Mobile moves to the same part of the page at the other
  // viewport. The match is a best guess and does not reverse cleanly, so the
  // block switched from is remembered: switching straight back (without
  // stepping) returns to it rather than guessing again and landing a block off.
  const setBlocksViewport = useCallback(
    (viewport: Viewport) =>
      setOpen((o) => {
        if (!o?.blocks || o.viewport === viewport) return o;
        const back = o.cameFrom;
        const at = back && back.viewport === viewport && back.landed === o.at ? back.at : matchAt(o.blocks[o.viewport], o.at, o.blocks[viewport]);
        return { ...o, viewport, at, cameFrom: { viewport: o.viewport, at: o.at, landed: at } };
      }),
    [],
  );
  const bothViewports = Boolean(open?.blocks?.desktop.length && open.blocks.mobile.length);

  // The same kind of page from other stores, for the full page's "See similar".
  const [similar, setSimilar] = useState<{ key: string; pages: SimilarPage[] } | null>(null);
  const openKey = open?.page.key ?? null;
  const profileStore = state?.host === host ? (state.view?.store ?? null) : null;
  useEffect(() => {
    if (!openKey || !profileStore || !open) return;
    let alive = true;
    loadSimilarPages(profileStore, open.page).then(
      (pages) => alive && setSimilar({ key: openKey, pages }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
    // Only a different page asks again; switching Full page / Blocks or the viewport does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openKey, profileStore]);
  const similarPages = similar && similar.key === openKey ? similar.pages : [];

  useEffect(() => {
    let alive = true;
    loadSiteView(host).then(
      (view) => {
        if (alive) setState({ host, view, error: null });
        // Then what a page's "See similar" will need.
        prefetchSimilarPages();
      },
      (e: Error) => alive && setState({ host, view: null, error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [host]);

  // Pages whose retake waits in Retakes to start (staff only): marked on their card and in the page window.
  const waiting = useWaitingRetakes(host);
  // ?page=<address>: open that page once the store is in (the Retakes to start list links here). Once per address.
  const askedPage = params.get("page");
  const openedAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!askedPage || !state?.view || state.host !== host || openedAsked.current === askedPage) return;
    const page = state.view.pages.find((p) => samePage(p.url) === samePage(askedPage));
    if (!page) return;
    openedAsked.current = askedPage;
    const timer = window.setTimeout(() => openPage(page, state.view!.store.host), 0);
    return () => window.clearTimeout(timer);
  }, [askedPage, state, host, openPage]);

  if (!state || state.host !== host) return <SiteProfileSkeleton />;

  if (state.error) {
    return (
      <Empty>
        <p>This profile could not be loaded ({state.error}).</p>
      </Empty>
    );
  }

  if (!state.view) {
    return (
      <Empty>
        <p className="text-foreground">We have no store at {host}.</p>
        <p className="mt-1 text-[12px]">It is not in the validated list and nothing from it has been captured.</p>
        <Link href="/sites" className="mt-3 inline-block rounded-sm text-[13px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:py-3">
          Browse every site
        </Link>
      </Empty>
    );
  }

  const { store, listed, pages, captures } = state.view;
  const blockTotal = pages.reduce((n, p) => n + p.blockCount, 0);
  const hasFlow = flowOf(pages).captured > 0;

  // The tests tab is there once the store has a test on record, and while a link to it waits for them.
  const askedForTests = params.get("tab") === "tests";
  const testCount = siteTests.tests?.count ?? 0;
  const tab: StoreTab = askedForTests && (siteTests.loading || testCount > 0) ? "tests" : "pages";
  const tabs = testCount > 0 || tab === "tests";
  const setTab = (next: StoreTab) => {
    const query = new URLSearchParams(params.toString());
    if (next === "tests") query.set("tab", "tests");
    else query.delete("tab");
    router.replace(query.size ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  // A test's block: its page, block by block, opened at that block once the page's blocks are in. A block
  // of an older capture is not on the page any more: the wall shows it on its own, and closing it comes back.
  const openBlock = (found: AbTestBlock) => {
    const toWall = () => {
      markReturn(found.blockId);
      router.push(`/blocks?open=${encodeURIComponent(found.blockId)}`);
    };
    const page = pages.find((p) => p.url === found.pageUrl);
    if (!page) return toWall();
    setOpening(found.blockId);
    blocksOf(page, store.host)
      .then((blocks) => {
        const at = sectionsAt(blocks, found.viewport).findIndex((b) => b.id === found.blockId);
        if (at < 0) return toWall();
        setOpen({ page, host: store.host, blocks, viewport: found.viewport, mode: "blocks", at });
      }, toWall)
      .finally(() => setOpening((o) => (o === found.blockId ? null : o)));
  };

  return (
    <CartRevealScope key={host}>
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-3">
        {/* Back to wherever the person came from (a flow, a search, the wall); Sites when opened directly. */}
        <BackLink fallbackHref="/sites" fallbackLabel="Sites" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <StoreIcon key={store.host} host={store.host} brand={store.brand} size={44} className="rounded-lg" />
          <div className="min-w-0">
            <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em]">{store.brand}</h1>
            <a
              href={`https://${store.host}/`}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 rounded-sm font-mono text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:-my-3 touch:h-11"
            >
              {store.host} <ExternalLink className="size-3" />
            </a>
          </div>
          {/* Staff only (it draws nothing for anyone else): flag the site, and judge it in the popup. Beside the other actions. */}
          {/* With Watch, a row of its own on phones: the Watch panel opens under all of it (relative). Everyone else's stays beside the name. */}
          <div className={cn("flex flex-wrap items-center gap-2 sm:ml-auto", canWatch && "relative w-full sm:w-auto")}>
            <SiteFlagControl host={store.host} brand={store.brand} variant="button" />
            {/* Hear when the store starts or ends an A/B test (A/B tests, Following; the email about followed stores). */}
            <FollowButton host={store.host} brand={store.brand} className="h-8 rounded-lg px-2.5 text-[13px] touch:h-11" />
            {/* Watch pilot only (draws nothing for anyone else): a reviewed weekly note on this store's home page. Apart from Follow. */}
            <WatchStoreButton host={store.host} brand={store.brand} className="h-8 rounded-lg px-2.5 text-[13px] touch:h-11" />
            {blockTotal > 0 && (
              <>
                {/* The whole site into Saved or a folder (Boards' Sites tab). */}
                <SaveToBoard target={{ kind: "site", store }} variant="outline" className="h-8 rounded-lg px-2.5 text-[13px] touch:h-11" />
                {hasFlow && (
                  <Link
                    href={`/sites/${encodeURIComponent(store.host)}/flow`}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-2.5 text-[13px] font-medium transition-colors duration-150 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring dark:border-input dark:bg-input/30 dark:hover:bg-input/50 touch:h-11 touch:px-3.5"
                  >
                    <Route className="size-3.5" /> View flow
                  </Link>
                )}
                <Link
                  href={`/blocks?host=${encodeURIComponent(store.host)}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-[13px] font-medium text-primary-foreground transition-colors duration-150 outline-none hover:bg-primary/80 focus-visible:ring-2 focus-visible:ring-ring touch:h-11 touch:px-3.5"
                >
                  See all {blockTotal.toLocaleString("en-US")} blocks <ArrowRight className="size-3.5" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <aside className="flex flex-col gap-3 lg:sticky lg:top-16 lg:order-2 lg:w-[320px] lg:shrink-0">
          <Card title="Tech stack">
            <Facts>
              <Fact label="Platform">{platformLabel(store.platform)}</Fact>
              <Fact label="Theme">
                {store.theme ?? <Unknown />}
                {store.themeVersion && <span className="font-mono text-[11px] text-muted-foreground"> {store.themeVersion}</span>}
              </Fact>
              {store.builder && <Fact label="Page builder">{store.builder}</Fact>}
              <Fact label="Apps">
                {store.apps.length ? (
                  <span className="flex flex-wrap gap-1">
                    {store.apps.map((a) => (
                      <span key={a} className="rounded-full bg-muted px-2 py-0.5 text-[11px]">
                        {a}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="text-muted-foreground">None detected</span>
                )}
              </Fact>
            </Facts>
          </Card>
          <Card title="About">
            {listed ? (
              <Facts>
                <Fact label="Industry">{industryLabel(store.industry)}</Fact>
                <Fact label="Country">{store.country ?? <Unknown />}</Fact>
                <Fact label="Currency">{store.currency ?? <Unknown />}</Fact>
                <Fact label="Traffic rank">
                  <span className="font-mono text-[12px] tabular-nums">{rankLabel(store.rank)}</span>
                </Fact>
              </Facts>
            ) : (
              <p className="text-[12px] text-muted-foreground">
                Not in the validated store list yet, so industry, country and traffic rank are unknown. Everything here
                comes from its captures.
              </p>
            )}
          </Card>
          <Timeline captures={captures} className="hidden lg:block" />
        </aside>

        <section className="min-w-0 flex-1 lg:order-1" aria-label={tabs ? undefined : "Captured pages"}>
          {/* The same row with one tab or two, so the A/B tests tab arriving moves nothing. */}
          {tabs ? (
            <StoreTabs tab={tab} onTab={setTab} pages={pages.length} tests={siteTests.tests} />
          ) : (
            <h2 className="mb-3 flex h-9 items-center gap-2 border-b text-[13px] font-medium touch:h-11">
              Pages
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{pages.length}</span>
            </h2>
          )}
          <div role={tabs ? "tabpanel" : undefined} id={tabs ? STORE_PANEL : undefined} aria-labelledby={tabs ? `${STORE_PANEL}-${tab}` : undefined}>
            {tab === "tests" ? (
              siteTests.tests ? <StoreTests tests={siteTests.tests} opening={opening} onOpenBlock={openBlock} /> : <StoreTestsSkeleton />
            ) : pages.length === 0 ? (
              <Empty>
                <p>Not captured yet.</p>
                <p className="mt-1 text-[12px]">This store is on the list; its pages will appear here after the next crawl.</p>
              </Empty>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                {pages.map((page) => (
                  <li key={page.key}>
                    <PageCard page={page} host={store.host} busy={open?.page.key === page.key && !open.blocks} waiting={waiting.has(samePage(page.url))} onOpen={() => openPage(page, store.host)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* On one column the history reads after the pages, not before them. */}
        <Timeline captures={captures} className="lg:hidden" />
      </div>

      <PageViewer
        page={open?.mode === "page" ? open.page : null}
        blocks={open?.blocks ?? null}
        viewport={open?.viewport ?? "desktop"}
        onViewport={(viewport) => setOpen((o) => (o ? { ...o, viewport, at: 0, cameFrom: undefined, left: undefined } : o))}
        onBlock={(at, top) =>
          setOpen((o) => (o ? { ...o, mode: "blocks", at, cameFrom: undefined, left: top === undefined ? undefined : { at, viewport: o.viewport, top } } : o))
        }
        onMode={setMode}
        focus={open?.at ?? 0}
        restore={open?.left && open.left.at === open.at && open.left.viewport === open.viewport ? open.left.top : null}
        onClose={() => closeMode("page")}
        siteHost={store.host}
        pageHost={open?.host}
        coverCarts
        // Staff only (it draws nothing for anyone else): flag this one page of the store it belongs to, for the review queue.
        actions={open && (
          <>
            {open.host === store.host && waiting.has(samePage(open.page.url)) && <WaitingRetakeBadge className="mr-1" />}
            <SiteFlagControl key={`${open.host} ${open.page.url}`} host={open.host} brand={open.host === store.host ? store.brand : open.host} variant="button" page={{ url: open.page.url, type: open.page.type }} className="mr-1" />
          </>
        )}
        similar={similarPages.length > 0 ? <SimilarPages pages={similarPages} onOpen={openPage} /> : undefined}
      />
      <SectionViewer
        sections={open?.mode === "blocks" && open.blocks ? sectionsAt(open.blocks, open.viewport) : []}
        at={open?.mode === "blocks" ? open.at : null}
        onAt={(at) => setOpen((o) => (o ? { ...o, at } : o))}
        toolbar={
          <>
            {/* Back to the page the block was opened from, where it was left. */}
            <BackToPageButton onClick={() => setMode("page")} />
            <PageModeSwitch value="blocks" onChange={setMode} />
            {bothViewports && <ViewportSwitch value={open?.viewport ?? "desktop"} onChange={setBlocksViewport} size="sm" />}
          </>
        }
        viewportSwitch={!bothViewports}
        onClose={() => closeMode("blocks")}
      />
    </div>
    </CartRevealScope>
  );
}

type StoreTab = "pages" | "tests";
const STORE_TABS: StoreTab[] = ["pages", "tests"];
const STORE_PANEL = "store-panel";

/**
 * Pages and A/B tests, underlined like the tabs on Review. The tests tab counts them, with a dot while one
 * is live; until they answer (a link asked for the tab) it has no number yet.
 */
function StoreTabs({ tab, onTab, pages, tests }: { tab: StoreTab; onTab: (tab: StoreTab) => void; pages: number; tests: SiteTests | null }) {
  const count: Record<StoreTab, number | null> = { pages, tests: tests?.count ?? null };
  return (
    <div
      role="tablist"
      aria-label="What to show"
      className="mb-3 flex h-9 gap-5 border-b touch:h-11"
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const next = STORE_TABS[(STORE_TABS.indexOf(tab) + 1) % STORE_TABS.length];
        onTab(next);
        document.getElementById(`${STORE_PANEL}-${next}`)?.focus();
      }}
    >
      {STORE_TABS.map((t) => {
        const on = t === tab;
        return (
          <button
            key={t}
            id={`${STORE_PANEL}-${t}`}
            type="button"
            role="tab"
            aria-selected={on}
            aria-controls={STORE_PANEL}
            tabIndex={on ? 0 : -1}
            onClick={() => onTab(t)}
            className={cn(
              "-mb-px inline-flex items-center gap-2 border-b-2 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t === "tests" && tests && tests.live > 0 && <LiveDot />}
            {t === "pages" ? "Pages" : "A/B tests"}
            {count[t] !== null && <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{count[t]}</span>}
            {t === "tests" && tests && tests.live > 0 && <span className="sr-only">, {tests.live} live</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Pages like the open one from other stores: a click opens that page in the same window. */
function SimilarPages({ pages, onOpen }: { pages: SimilarPage[]; onOpen: (page: ProfilePage, from: string) => void }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
      {pages.map(({ store, page }) => (
        <li key={page.key}>
          <button
            type="button"
            onClick={() => onOpen(page, store.host)}
            onPointerEnter={() => preloadCapture(page.desktop ?? page.mobile)}
            onFocus={() => preloadCapture(page.desktop ?? page.mobile)}
            aria-label={`${asPage(page)} from ${store.host}`}
            className="group block w-full overflow-hidden rounded-xl border border-white/10 bg-card text-left outline-none transition-colors duration-150 hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PageThumb page={page} host={store.host} />
            <span className="flex items-center gap-2 border-t px-3 py-2 text-[12px]">
              <StoreIcon host={store.host} brand={store.brand} size={18} />
              <span className="truncate text-muted-foreground">{store.host}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function PageCard({ page, host, busy, waiting = false, onOpen }: { page: ProfilePage; host: string; busy: boolean; waiting?: boolean; onOpen: () => void }) {
  const path = page.url.replace(/^https?:\/\/[^/]+/, "") || "/";
  return (
    <button
      type="button"
      onClick={onOpen}
      // About to be opened: start on its full-size screenshot, so the page opens sharp.
      onPointerEnter={() => preloadCapture(page.desktop ?? page.mobile)}
      onFocus={() => preloadCapture(page.desktop ?? page.mobile)}
      aria-busy={busy}
      disabled={page.blockCount === 0}
      className={cn(
        "group flex w-full cursor-zoom-in flex-col overflow-hidden rounded-lg border bg-card text-left transition-[border-color,opacity] duration-150 outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:border-border",
        busy && "cursor-wait opacity-70",
      )}
    >
      <PageThumb page={page} host={host} />
      <span className="flex flex-col gap-0.5 border-t px-2.5 py-2">
        <span className="flex items-baseline gap-2">
          <span className="text-[13px] font-medium">
            {pageLabel(page)}
            <span className="sr-only"> page,</span>
          </span>
          <span className="ml-auto font-mono text-[11px] text-muted-foreground tabular-nums">{page.blockCount} blocks</span>
        </span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">{path}</span>
        {waiting && <WaitingRetakeBadge className="mt-1" />}
      </span>
    </button>
  );
}

/**
 * The page's opening screens. A full-page screenshot when the source has one;
 * otherwise the page's own blocks stacked in order, which is the page. The
 * mobile capture sits over the corner, so both viewports read at a glance.
 */
function PageThumb({ page, host }: { page: ProfilePage; host: string }) {
  // A cart page is blurred under its note until it is shown in the page window (components/cart-cover.tsx).
  const isCart = page.type === "cart";
  const cart = useCartState(host, isCart ? page : null);
  const [cartShown] = useCartShown(isCart ? page.url : null);
  const covered = isCart && cart !== "not-a-cart" && !cartShown;
  return (
    <span className="relative block overflow-hidden bg-muted" style={{ aspectRatio: `1 / ${THUMB_RATIO}` }}>
      {covered && <CartVeil revealable={false} />}
      <Stack src={page.desktop} blocks={page.desktopBlocks} ratio={THUMB_RATIO} />
      {(page.mobile || page.mobileBlocks.length > 0) && (
        <span
          className="absolute right-2 bottom-2 block w-[28%] overflow-hidden rounded-md border-2 border-card shadow-lg"
          style={{ aspectRatio: "9 / 19" }}
        >
          <Stack src={page.mobile} blocks={page.mobileBlocks} ratio={19 / 9} />
        </span>
      )}
    </span>
  );
}

/** Enough of the page to fill a frame of height `ratio` × width, and no more. */
export function Stack({ src, blocks, ratio }: { src: string | null; blocks: Block[]; ratio: number }) {
  // Signed out, or Free after the trial: blurred, like the wall (see usePreviewOnly).
  const preview = usePreviewOnly();
  if (src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={assetUrl(src)} alt="" loading="lazy" decoding="async" className={cn("block h-full w-full object-cover object-top", preview && PREVIEW_BLUR)} />;
  }
  const shown: Block[] = [];
  let filled = 0;
  for (const block of blocks) {
    shown.push(block);
    filled += block.h / block.w;
    if (filled >= ratio) break;
  }
  return (
    <span className="block h-full w-full overflow-hidden">
      {shown.map((b) => (
        <span key={b.id} className="block" style={{ aspectRatio: `${b.w} / ${b.h}`, background: b.bg }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={assetUrl(b.src)} alt="" loading="lazy" decoding="async" className={cn("block h-full w-full", preview && PREVIEW_BLUR)} />
        </span>
      ))}
    </span>
  );
}

type OpenPage = {
  page: ProfilePage;
  /** The store the page belongs to, which need not be the host in its URL. */
  host: string;
  blocks: PageBlocks | null;
  viewport: Viewport;
  mode: PageMode;
  at: number;
  /** The last Web / Mobile switch: from which block, and where it landed. */
  cameFrom?: { viewport: Viewport; at: number; landed: number };
  /** Where the full page was left for the Blocks view: the block clicked, and how far down the page was scrolled. */
  left?: { at: number; viewport: Viewport; top: number };
};

/**
 * A page's blocks at both viewports, top to bottom: the sample carries them,
 * the API sends them on request, for the store (`host`) the page belongs to.
 */
async function blocksOf(page: ProfilePage, host: string): Promise<PageBlocks> {
  if (page.desktopBlocks.length || page.mobileBlocks.length) return { desktop: page.desktopBlocks, mobile: page.mobileBlocks };
  if (page.blockCount === 0) return { desktop: [], mobile: [] };
  // By the store's host, which is how the API files its pages: the page's own
  // URL is often on another one ("www.ulta.com" for ulta.com), and asking under
  // that finds no blocks, which left the page as its small thumbnail blown up.
  const { desktop, mobile, shots } = await loadPageBlocks(host, page.url);
  return { desktop, mobile, shots };
}

/**
 * The sections the block viewer walks: the chosen viewport's, or the other's
 * when the page was captured at one only. The viewer's own Web / Mobile switch
 * shows each section's other viewport.
 */
function sectionsAt(blocks: PageBlocks, viewport: Viewport): Block[] {
  const other = viewport === "desktop" ? blocks.mobile : blocks.desktop;
  return blocks[viewport].length ? blocks[viewport] : other;
}

/**
 * Where block `at` of `from` lands in `to`, the same page at the other
 * viewport: the same kind of block nearest the same point down the page, or
 * just that point when the other viewport has none of that kind.
 */
function matchAt(from: Block[], at: number, to: Block[]): number {
  if (!to.length) return 0;
  const target = from.length > 1 ? Math.round((at / (from.length - 1)) * (to.length - 1)) : 0;
  const kind = from[at]?.typeHint;
  let best = -1;
  to.forEach((b, i) => {
    if (b.typeHint === kind && (best < 0 || Math.abs(i - target) < Math.abs(best - target))) best = i;
  });
  return best >= 0 ? best : target;
}

/**
 * A page opened block by block: its sections in the block viewer, one at a
 * time at full resolution, the arrows walking down the page. The toolbar's
 * switch goes back to the full page.
 */
function SectionViewer({
  sections,
  at,
  onAt,
  toolbar,
  viewportSwitch,
  onClose,
}: {
  sections: Block[];
  at: number | null;
  onAt: (at: number) => void;
  toolbar?: React.ReactNode;
  viewportSwitch?: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [info, setInfo] = useState(false);
  const block = at === null ? null : (sections[at] ?? null);

  // Pairs (for the Web / Mobile switch) and similar blocks, as on the wall.
  const [detail, setDetail] = useState<{ id: string; index: DetailIndex } | null>(null);
  useEffect(() => {
    if (!block) return;
    let alive = true;
    wallSource()
      .detail(block.id, block, (partial) => alive && setDetail({ id: block.id, index: partial }))
      .then(
        (d) => alive && setDetail({ id: block.id, index: d.detail }),
        () => undefined,
      );
    return () => {
      alive = false;
    };
  }, [block]);

  const step = useMemo(() => {
    if (at === null) return {};
    return {
      prev: at > 0 ? () => onAt(at - 1) : undefined,
      next: at < sections.length - 1 ? () => onAt(at + 1) : undefined,
    };
  }, [at, sections.length, onAt]);

  // A similar block or a "Found in" chip leads to the wall; closing the
  // similar block there comes back here.
  const onShow = useCallback(
    (b: Block) => {
      markReturn(b.id);
      router.push(`/blocks?open=${encodeURIComponent(b.id)}`);
    },
    [router],
  );
  const onFilter = useCallback((key: FilterKey, value: string) => router.push(`/blocks?${key}=${encodeURIComponent(value)}`), [router]);

  return (
    <BlockViewer
      block={block}
      detail={detail?.id === block?.id ? detail?.index : null}
      info={info}
      onInfo={setInfo}
      onClose={onClose}
      onShow={onShow}
      onStep={step}
      onFilter={onFilter}
      toolbar={toolbar}
      viewportSwitch={viewportSwitch}
    />
  );
}

/** When the site was captured, newest first. */
function Timeline({ captures, className }: { captures: SiteView["captures"]; className?: string }) {
  return (
    <Card title="Capture history" className={className}>
      {captures.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">No captures yet.</p>
      ) : (
        <ol className="flex flex-col">
          {captures.map((c, i) => (
            <li key={c.capturedAt ?? "undated"} className="relative flex gap-3 pb-3 last:pb-0">
              {/* The rail: a dot per capture, joined by a line. */}
              <span className="relative flex w-3 shrink-0 justify-center">
                <span className={cn("mt-1 size-2 rounded-full", i === 0 ? "bg-primary" : "bg-muted-foreground/50")} />
                {i < captures.length - 1 && <span className="absolute top-3.5 bottom-[-4px] w-px bg-border" />}
              </span>
              <span className="flex flex-1 items-baseline gap-2 text-[13px]">
                {when(c.capturedAt)}
                <span className="ml-auto font-mono text-[11px] text-muted-foreground tabular-nums">
                  {c.pages} page{c.pages === 1 ? "" : "s"}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      {captures.length === 1 && (
        <p className="mt-2 text-[12px] text-muted-foreground">One capture so far. Weekly recaptures will add to this line.</p>
      )}
    </Card>
  );
}

function Card({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card px-4 py-3", className)} aria-label={title}>
      <h2 className="mb-2.5 text-[12px] font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Facts({ children }: { children: React.ReactNode }) {
  return <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-[13px]">{children}</dl>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

function Unknown() {
  return <span className="text-muted-foreground">Unknown</span>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">{children}</div>;
}

/** The profile's shape with nothing in it, so nothing jumps when it loads. */
export function SiteProfileSkeleton() {
  return (
    <div className="relative flex flex-col gap-5" aria-busy="true" aria-label="Loading site">
      <BlimpLoader overlay label="Loading site…" />
      <div className="flex flex-col gap-3">
        <div className="shimmer h-3 w-12 rounded bg-muted" />
        <div className="shimmer h-6 w-48 rounded bg-muted" />
        <div className="shimmer h-3 w-32 rounded bg-muted" />
      </div>
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <div className="flex flex-col gap-3 lg:order-2 lg:w-[320px]">
          <div className="shimmer h-40 rounded-lg bg-muted" />
          <div className="shimmer h-28 rounded-lg bg-muted" />
        </div>
        <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-3 lg:order-1 xl:grid-cols-4">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="shimmer rounded-lg bg-muted" style={{ aspectRatio: `1 / ${THUMB_RATIO + 0.2}` }} />
          ))}
        </div>
      </div>
    </div>
  );
}
