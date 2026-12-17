"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ArrowRight, Check, Copy, ExternalLink, Link2, Lock, MoreHorizontal, Store, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StoreIcon } from "@/components/store-icon";
import { SaveToBoard } from "@/components/save-to-board";
import { FlagControl } from "@/components/flag-control";
import { BlockClip } from "@/components/block-clip";
import { useViewCheck, ViewLimitPanel } from "@/components/view-limit";
import { useAccess } from "@/lib/account";
import { ViewportSwitch } from "@/components/viewport-switch";
import { TimeMachineStage, useTimeMachine } from "@/components/time-machine";
import { BlockInfoPanel, copyImage, TABS, zoomWidth, type Tab } from "@/components/block-info";
import { AbTestBadge, testsTabLabel, useBlockTests } from "@/components/block-tests";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { labelFor, PAGE_TYPE_LABEL, shotsOf, thumbOf, typeOf, type Block } from "@/lib/blocks";
import { pageLabel } from "@/lib/page-names";
import { useBlockType } from "@/lib/reviews";
import { capturesOf, counterpartOf, similarTo, type DetailIndex } from "@/lib/block-detail";
import type { FilterKey } from "@/lib/filters";
import type { TechCounts } from "@/lib/tech";
import type { Viewport } from "@/contracts/block";

/** Gap round the window on a wide screen. Phones get the whole screen. */
export const INSET = "min-[700px]:m-6 min-[700px]:h-[calc(100dvh-48px)]";

/** A block opened from a shared board: the client sees its note, and none of the library's tools. */
export type SharedContext = { note: string | null; position: string };

const NO_DETAIL: DetailIndex = { byId: new Map(), byPage: new Map(), byType: new Map(), captures: new Map() };

/** A shared board offers the details tab only: no brief to generate, no history to browse. */
const SHARED_TABS = TABS.filter(([t]) => t === "details");

type ViewerProps = {
  block: Block | null;
  /** The URL names a block the loaded set does not have. */
  missing?: boolean;
  /** Pairs, similar blocks and captures; without it the window shows the block alone. */
  detail?: DetailIndex | null;
  /** The "More info" side panel is open. */
  info: boolean;
  onInfo: (open: boolean) => void;
  onClose: () => void;
  /** Show another block in place: a similar one. Without it, no "See similar". */
  onShow?: (block: Block) => void;
  /** Previous and next; absent at the ends, or when the block is not in a list. */
  onStep: { prev?: () => void; next?: () => void };
  /** "Found in" chips and tech-stack chips: show every block with that value. */
  onFilter?: (key: FilterKey, value: string) => void;
  /** Library-wide counts for the tech-stack chips. */
  counts?: TechCounts | null;
  /** Opened from a shared board, by a client. */
  shared?: SharedContext;
  /** Extra controls at the start of the header's right side (a row of their own on phones): a site page's switches. */
  toolbar?: React.ReactNode;
  /** The block's own Web / Mobile switch; off when the toolbar switches the whole list instead. */
  viewportSwitch?: boolean;
};

/**
 * The block viewer: one screenshot in a window of its own, the way Mobbin
 * opens a screen. A click on a block anywhere in the app opens it: the wall,
 * a site's pages, a flow, a board, a shared board.
 *
 * The screenshot is the full-resolution capture (2x), not the wall's
 * thumbnail, fitted whole to the window, however tall the block, and never
 * drawn wider than the block was captured, so it stays sharp. The thumbnail
 * the wall already loaded sits underneath while it arrives, so the picture is
 * there at once and sharpens. A click goes closer (a tall block to the width
 * it reads at, any other to the capture's real pixels); a second click fits
 * it again.
 *
 * Arrows (on screen and on the keyboard) step through the list it was opened
 * from. "More info" opens the details (and the brief and time machine) in a
 * panel on the right of the window; Escape closes that panel first. "See
 * similar" scrolls to the same kind of block from other stores, below.
 */
export function BlockViewer({ block, missing = false, detail, info, onInfo, onClose, ...rest }: ViewerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const show = Boolean(block || missing);
  // The Free plan's daily cap (SEC-28); null until the count answers, and in
  // sample mode. A client opening a shared board is not counted.
  const check = useViewCheck(block && !rest.shared ? block.id : null);
  const limited = check?.allowed === false;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (show && !d.open) d.showModal();
    if (!show && d.open) d.close();
  }, [show]);

  return (
    <dialog
      ref={ref}
      aria-label={block ? `${labelFor(typeOf(block))} from ${block.host}` : "Block"}
      onClose={onClose}
      onCancel={(e) => {
        // Escape closes the info panel before the window.
        if (info) {
          e.preventDefault();
          onInfo(false);
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-dvh w-screen max-w-none overflow-y-auto overscroll-contain bg-transparent p-0 backdrop:bg-black/75 backdrop:backdrop-blur-sm"
    >
      {block && limited && check ? (
        <div className="flex min-h-dvh items-center justify-center p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
          <ViewLimitPanel check={check} onClose={onClose} />
        </div>
      ) : block ? (
        <Window key={block.id} block={block} detail={detail ?? NO_DETAIL} info={info} onInfo={onInfo} onClose={onClose} {...rest} />
      ) : missing ? (
        <div className="flex min-h-dvh items-center justify-center p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
          <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl border bg-card p-8 text-center text-card-foreground">
            <p className="text-foreground">This block is not in the loaded set.</p>
            <p className="text-[12px] text-muted-foreground">It may come from a newer capture than the one this page is reading.</p>
            <Button variant="outline" size="sm" onClick={onClose}>
              Back to the wall
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

function Window({
  block: opened,
  detail,
  info,
  onInfo,
  onClose,
  onShow,
  onStep,
  onFilter,
  counts = null,
  shared,
  toolbar,
  viewportSwitch = true,
}: Omit<ViewerProps, "block" | "missing" | "detail"> & { block: Block; detail: DetailIndex }) {
  // Earlier captures of this block, once recapture gives it any; the newest
  // is shown, and the info panel steps back through the rest.
  const captures = useMemo(() => capturesOf(detail, opened), [detail, opened]);
  const [captureAt, setCaptureAt] = useState(captures.length - 1);
  const current = captures[captureAt] ?? opened;

  // The same block at the other viewport, when the page has one. Switching to
  // it is local: the arrows still step from the block that was opened.
  const pair = useMemo(() => counterpartOf(detail, current), [detail, current]);
  const pairSwitch = Boolean(pair) && viewportSwitch;
  const [viewport, setViewport] = useState<Viewport>(opened.viewport);
  const block = viewport === current.viewport ? current : (pair ?? current);
  const similar = useMemo(() => (shared || !onShow ? [] : similarTo(detail, block)), [detail, block, shared, onShow]);
  const mobile = block.viewport === "mobile";
  // Its name on the button; the filter behind it is the wall's, which goes by type.
  const typeLabel = PAGE_TYPE_LABEL[block.pageType] ?? block.pageType;
  // The type it is named and filtered by: a reviewer's correction shows here as soon as it is made.
  const kind = useBlockType(block);

  // The info panel's tab. The time machine fetches its history only once
  // its tab is open, and shows its comparison where the screenshot was.
  const [tab, setTab] = useState<Tab>("details");
  // The store's A/B tests (A/B test tracking brief): a badge over the block and a tab of their own, only
  // when there is a test to show. Never on a client's shared board.
  const abTests = useBlockTests(block.id, !shared);
  const testsShown = Boolean(abTests?.badge);
  const tabs: [Tab, string][] = shared ? SHARED_TABS : abTests && testsShown ? [...TABS, ["tests", testsTabLabel(abTests)]] : TABS;
  const shownTab: Tab = shared || (tab === "tests" && !testsShown) ? "details" : tab;
  // Pro tools (SEC-28). A shared board keeps the source link it always had.
  const access = useAccess();
  const sourceOk = Boolean(shared) || access.can("source-link");
  const history = info && tab === "history" && !shared && access.can("history");
  const tm = useTimeMachine(block, history);
  const panel = usePresence(info, PANEL_MS);

  const similarRef = useRef<HTMLElement>(null);

  // Arrow keys step through the list, but not while typing (the brief).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft" && onStep.prev) {
        event.preventDefault();
        onStep.prev();
      } else if (event.key === "ArrowRight" && onStep.next) {
        event.preventDefault();
        onStep.next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep]);

  const store = (
    <>
      <StoreIcon host={block.host} brand={block.host} size={34} className="rounded-lg" />
      <span className="truncate font-heading text-[17px] font-semibold min-[700px]:text-[19px]">{block.host}</span>
    </>
  );

  return (
    <>
      <div
        className={cn(
          "relative flex h-dvh flex-col bg-card text-card-foreground shadow-2xl min-[700px]:rounded-2xl min-[700px]:border",
          INSET,
        )}
      >
        <header className="flex h-14 shrink-0 items-center gap-3 px-3 min-[700px]:h-16 min-[700px]:px-5">
          {shared ? (
            <div className="flex min-w-0 items-center gap-2.5">{store}</div>
          ) : (
            <Link
              href={`/sites/${encodeURIComponent(block.host)}`}
              className="flex min-w-0 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={`${block.host}: every captured page`}
            >
              {store}
            </Link>
          )}
          <div className="ml-auto flex items-center gap-1">
            {toolbar && <div className="mr-2 hidden items-center gap-2 sm:flex">{toolbar}</div>}
            {pairSwitch && <ViewportSwitch value={viewport} onChange={setViewport} size="sm" className="mr-2 hidden sm:inline-flex" />}
            {/* Staff only: flag the block shown, beside the Web / Mobile switch. Never on a client's shared board. */}
            {!shared && <FlagControl key={block.id} block={block} variant="bar" />}
            <CopyLink />
            {sourceOk ? (
              <a
                href={block.pageUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open the source page"
                title="Open the source page"
                className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
              >
                <ExternalLink className="size-[18px]" />
              </a>
            ) : (
              <Link
                href="/account"
                aria-label="The source page link comes with Pro"
                title="The source page link comes with Pro"
                className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
              >
                <Lock className="size-4" />
              </Link>
            )}
            <span aria-hidden className="mx-2 h-6 w-px bg-border" />
            <button
              type="button"
              autoFocus
              aria-label="Close"
              onClick={onClose}
              className="inline-flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground outline-none transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
            >
              <X className="size-[18px]" />
            </button>
          </div>
        </header>

        {(toolbar || pairSwitch) && (
          <div className="flex justify-center gap-2 pb-2 sm:hidden">
            {toolbar}
            {pairSwitch && <ViewportSwitch value={viewport} onChange={setViewport} size="sm" />}
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 border-t">
          <div className="relative flex min-w-0 flex-1 flex-col">
            {history ? (
              <div className="min-h-0 flex-1 overflow-auto">
                <TimeMachineStage tm={tm} />
              </div>
            ) : (
              <Stage key={block.id} block={block} />
            )}

            {/* Not over the time machine, whose dated captions sit at the top; its tab stays in the panel. */}
            {abTests && testsShown && !history && (
              <AbTestBadge
                tests={abTests}
                open={info && shownTab === "tests"}
                onClick={() => {
                  if (info && shownTab === "tests") onInfo(false);
                  else {
                    setTab("tests");
                    onInfo(true);
                  }
                }}
                className="absolute top-3 right-3 z-10 min-[700px]:right-5"
              />
            )}

            <Arrow side="left" onClick={onStep.prev} />
            <Arrow side="right" onClick={onStep.next} />

            <footer className="flex shrink-0 items-center justify-between gap-2 px-3 py-3 min-[700px]:px-5 min-[700px]:py-4 md:grid md:grid-cols-[1fr_auto_1fr] md:gap-3">
              <div className="hidden min-w-0 items-center gap-2 text-[13px] md:flex">
                {shared ? (
                  <>
                    <span className="shrink-0 font-mono text-[12px] text-muted-foreground tabular-nums">{shared.position}</span>
                    {shared.note && (
                      <span className="truncate" title={shared.note}>
                        {shared.note}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="shrink-0 text-muted-foreground">Found in</span>
                    <FoundIn label={pageLabel({ type: block.pageType, name: block.pageName })} title={`Every block from ${typeLabel.toLowerCase()} pages`} onClick={onFilter && (() => onFilter("page", block.pageType))} />
                    <FoundIn
                      label={labelFor(kind)}
                      title={`Every ${labelFor(kind).toLowerCase()} block`}
                      onClick={onFilter && (() => onFilter("block", kind))}
                    />
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 md:col-start-2">
                {!shared && <SaveToBoard block={block} up className="h-10 rounded-full px-5 text-[14px] touch:h-11" />}
                {access.can("copy-image") ? (
                  <CopyImage block={block} />
                ) : (
                  // A client on a shared board never had copy; elsewhere it shows locked.
                  !shared && (
                    <Link href="/account" title="Copy image comes with Pro" className={LOCKED}>
                      <Lock className="size-4" /> Copy
                    </Link>
                  )
                )}
                <More block={block} site={!shared} source={sourceOk} />
              </div>
              <div className="flex min-w-0 flex-col items-end text-right text-[13px] leading-tight">
                <span className="hidden truncate text-muted-foreground sm:block">
                  {mobile ? "Mobile" : "Desktop"} <span className="font-mono text-[12px] tabular-nums">({block.w}×{block.h})</span>
                </span>
                <button
                  type="button"
                  onClick={() => onInfo(!info)}
                  aria-expanded={info}
                  aria-controls="block-info"
                  className={cn(
                    "rounded-sm font-medium whitespace-nowrap underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:py-3",
                    info && "text-primary",
                  )}
                >
                  {info ? "Hide info" : "More info"}
                </button>
              </div>
            </footer>
          </div>

          {panel.mounted && (
            <aside
              id="block-info"
              aria-label="Block info"
              data-open={panel.shown}
              className={cn(
                "group/info overflow-hidden bg-card ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
                // Wide: the panel's column widens from nothing and the
                // screenshot eases over to make room, as Mobbin's does.
                "min-[900px]:w-0 min-[900px]:shrink-0 min-[900px]:transition-[width] min-[900px]:duration-300 min-[900px]:data-[open=true]:w-[360px]",
                // Narrow: it covers the window, rising and fading in.
                "max-[899px]:absolute max-[899px]:inset-0 max-[899px]:z-20 max-[899px]:translate-y-6 max-[899px]:opacity-0 max-[899px]:transition-[transform,opacity] max-[899px]:duration-300 max-[899px]:data-[open=true]:translate-y-0 max-[899px]:data-[open=true]:opacity-100 min-[700px]:max-[899px]:rounded-b-2xl",
              )}
            >
              {/* Drawn at its full width from the start, so the text does not
                  reflow while the column opens; it fades and slides in over it. */}
              <div className="flex h-full flex-col overflow-y-auto transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none min-[900px]:w-[360px] min-[900px]:translate-x-6 min-[900px]:border-l min-[900px]:opacity-0 min-[900px]:group-data-[open=true]/info:translate-x-0 min-[900px]:group-data-[open=true]/info:opacity-100">
                <div className="sticky top-0 z-10 flex h-12 shrink-0 items-center justify-between border-b bg-card px-4">
                  <h3 className="font-heading text-[15px] font-semibold">Info</h3>
                  <button
                    type="button"
                    onClick={() => onInfo(false)}
                    aria-label="Close info"
                    className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <BlockInfoPanel
                  block={block}
                  tab={shownTab}
                  onTab={setTab}
                  tm={tab === "history" && !shared ? tm : null}
                  captures={captures}
                  captureAt={captureAt}
                  onCaptureAt={setCaptureAt}
                  counts={counts}
                  onFilter={shared ? undefined : onFilter}
                  tabs={tabs}
                  abTests={abTests}
                />
              </div>
            </aside>
          )}
        </div>

        {similar.length > 0 && (
          <button
            type="button"
            onClick={() => similarRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="absolute bottom-0 left-1/2 z-10 hidden -translate-x-1/2 translate-y-1/2 items-center gap-1.5 rounded-full border bg-card px-4 py-2 text-[13px] font-medium shadow-lg outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring min-[700px]:inline-flex"
          >
            See similar <ArrowDown className="size-4" />
          </button>
        )}
      </div>

      {similar.length > 0 && onShow && (
        <section ref={similarRef} aria-labelledby="similar-heading" className="mx-auto max-w-[1600px] scroll-mt-6 px-3 pt-8 pb-12 min-[700px]:px-6">
          <h3 id="similar-heading" className="mb-4 font-heading text-[17px] font-semibold text-white">
            {/* Named by the type the list was fetched for, which a correction made in this window has not changed yet. */}
            More {labelFor(typeOf(block)).toLowerCase()} blocks
          </h3>
          <ul
            className={cn(
              "grid gap-3",
              mobile ? "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
            )}
          >
            {similar.map((b) => (
              <li key={b.id}>
                <SimilarCard block={b} onOpen={onShow} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** How long the info panel takes to open or close. */
export const PANEL_MS = 300;

/**
 * Keeps something mounted for `ms` after `open` turns false, so it can
 * animate out, and reports `shown` a frame after it mounts, so it can
 * animate in from its closed state.
 */
export function usePresence(open: boolean, ms: number): { mounted: boolean; shown: boolean } {
  const [mounted, setMounted] = useState(open);
  const [entered, setEntered] = useState(false);
  // Mounting is set during render, React's pattern for state that follows a prop.
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open) {
      // Two frames: the closed state has to be painted before the open one,
      // or the browser skips straight to the end. The timer is a fallback
      // for a page that is not painting (a hidden tab), which runs no frames.
      let inner = 0;
      const outer = requestAnimationFrame(() => {
        inner = requestAnimationFrame(() => setEntered(true));
      });
      const fallback = window.setTimeout(() => setEntered(true), 100);
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
        window.clearTimeout(fallback);
      };
    }
    const timer = window.setTimeout(() => {
      setMounted(false);
      setEntered(false);
    }, ms);
    return () => window.clearTimeout(timer);
  }, [open, ms]);

  return { mounted, shown: open && entered };
}

/**
 * Where the screenshot sits: always fitted whole to the room, however tall the
 * block is, so a block opens as the block and never as a part of it. A click
 * goes closer (see zoomedWidth): a tall block, small when fitted, to the width
 * it reads at, scrolled top to bottom; a second click fits it again.
 */
function Stage({ block }: { block: Block }) {
  const mobile = block.viewport === "mobile";
  const scroller = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const thumb = thumbOf(block);
  // The screenshot's files: one, or the slices of a block too tall for one
  // (see shotsOf). A slice that was worked out and is not there is left out.
  const shots = shotsOf(block);
  const [missing, setMissing] = useState<string[]>([]);
  // The file's own shape, once it is in: a few captures are a little taller or
  // shorter than the size recorded for the block, and fitting by the recorded
  // one would cut the bottom off those.
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const shape = shots.length > 1 ? { w: shots[0].w, h: shots.reduce((sum, shot) => sum + (shot.h * shots[0].w) / shot.w, 0) } : (natural ?? { w: block.w, h: block.h });
  // How many pixels wide the screenshot is: the file says, and until it is in, twice the block (captures are 2x).
  const pixels = shots.length > 1 ? shots[0].w : (natural?.w ?? block.w * 2);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const style = getComputedStyle(el);
      setRoom({
        w: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        h: el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fitted = room && room.w > 0 && room.h > 0 ? fit(block, shape, room) : null;

  // Zoomed width in CSS pixels, and the point that was clicked, so the zoomed
  // picture can be scrolled to keep that point under the pointer. `reading` is
  // a tall block at the width it reads at: that follows the room (a scrollbar
  // appearing narrows it), so it never scrolls sideways.
  const [zoom, setZoom] = useState<{ w: number; reading: boolean } | null>(null);
  const anchor = useRef<{ fx: number; fy: number; x: number; y: number } | null>(null);

  const toggleZoom = (at: { clientX: number; clientY: number }) => {
    const img = image.current, el = scroller.current;
    if (!img || !el || !room) return;
    if (zoom) {
      setZoom(null);
      return;
    }
    const box = img.getBoundingClientRect(), view = el.getBoundingClientRect();
    const width = zoomedWidth(block, img.naturalWidth || pixels, box.width, room, window.devicePixelRatio || 1);
    if (width <= box.width * 1.05) return;
    // Measured over the whole picture, every slice of it, not the first file alone.
    const whole = img.parentElement?.getBoundingClientRect() ?? box;
    anchor.current = { fx: (at.clientX - whole.left) / whole.width, fy: (at.clientY - whole.top) / whole.height, x: at.clientX - view.left, y: at.clientY - view.top };
    setZoom({ w: width, reading: width <= room.w });
  };

  useLayoutEffect(() => {
    const frame = image.current?.parentElement, el = scroller.current, at = anchor.current;
    anchor.current = null;
    if (!zoom || !frame || !el || !at) return;
    const box = frame.getBoundingClientRect(), view = el.getBoundingClientRect();
    el.scrollLeft += box.left + at.fx * box.width - (view.left + at.x);
    el.scrollTop += box.top + at.fy * box.height - (view.top + at.y);
  }, [zoom]);

  const width = zoom ? (zoom.reading && room ? Math.min(zoom.w, Math.floor(room.w)) : zoom.w) : (fitted?.w ?? 0);
  const canZoom = Boolean(fitted && room && zoomedWidth(block, pixels, fitted.w, room, 2) > fitted.w * 1.05);

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-auto px-3 py-2 min-[700px]:px-20 min-[700px]:py-3 [scrollbar-width:thin]"
    >
      {/* m-auto rather than centring the flex row: it centres while there is
          room and lets a zoomed picture overflow to the right and bottom,
          where it can be scrolled, instead of off the left edge. */}
      <div className="flex min-h-full">
        {!block.src ? (
          // A capture whose screenshot never reached storage: say so, rather than shimmer for good.
          <p className="m-auto max-w-xs text-center text-[13px] text-muted-foreground">No screenshot was stored for this block.</p>
        ) : fitted ? (
          <div
            className={cn("relative m-auto shrink-0 overflow-hidden ring-1 ring-border", !mobile && "rounded-lg", !zoom && "shadow-xl")}
            // The recorded shape holds the room until the screenshot is in; then the frame takes the picture's own.
            // A phone's corners, in proportion: a tall block fitted whole is narrow, and full-size corners would round it into a pill.
            style={{ width, aspectRatio: loaded ? undefined : `${shape.w} / ${shape.h}`, background: block.bg, borderRadius: mobile ? Math.min(28, width * 0.072) : undefined }}
          >
            {/* What the wall already loaded, so there is a picture at once. */}
            {!loaded && thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={assetUrl(thumb)} alt="" aria-hidden className="absolute inset-0 h-full w-full object-cover object-top" />
            )}
            {!loaded && !thumb && <div className="shimmer absolute inset-0 opacity-70" aria-hidden />}
            {shots
              .filter((shot) => !missing.includes(shot.src))
              .map((shot, n) => (
                // Each file across the frame at its own shape, one under the other: never stretched to the block's recorded size.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={shot.src}
                  ref={n === 0 ? image : undefined}
                  src={assetUrl(shot.src)}
                  alt={n === 0 ? `${labelFor(typeOf(block))} block from ${block.host}, ${block.viewport}` : ""}
                  width={shot.w}
                  height={shot.h}
                  decoding="async"
                  fetchPriority={n === 0 ? "high" : "auto"}
                  onLoad={
                    n === 0
                      ? (e) => {
                          const img = e.currentTarget;
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) setNatural({ w: img.naturalWidth, h: img.naturalHeight });
                          setLoaded(true);
                        }
                      : undefined
                  }
                  onError={n === 0 ? undefined : () => setMissing((gone) => [...gone, shot.src])}
                  onClick={(e) => canZoom && toggleZoom(e)}
                  className={cn(
                    "relative block h-auto w-full transition-opacity duration-200",
                    loaded ? "opacity-100" : "opacity-0",
                    canZoom && (zoom ? "cursor-zoom-out" : "cursor-zoom-in"),
                  )}
                />
              ))}
            {/* A block that moves plays its clip over the screenshot while it is on screen; clicks still zoom. */}
            <BlockClip block={block} mode="view" label />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The screenshot's width in the room: the widest at which all of it shows,
 * whatever its shape (`shape` is the picture's own, in any unit). Never wider
 * than the block was captured: the capture is 2x, so up to its own width it is
 * sharp on any screen. Rounded down, so the fitted picture never overflows the
 * room by a fraction of a pixel and grows a scrollbar.
 */
function fit(block: Block, shape: { w: number; h: number }, room: { w: number; h: number }): { w: number } {
  const cap = Math.min(block.w, room.w);
  const whole = Math.min(cap, (room.h / shape.h) * shape.w);
  return { w: Math.max(1, Math.floor(whole)) };
}

/**
 * How wide a click draws the screenshot, in CSS pixels. A block fitted by its
 * height sits small in the room (a long page section, most phone captures): it
 * goes to the width it reads at, the one it was captured at or the room's if
 * that is less, so it scrolls top to bottom and never sideways. One that
 * already fills most of that width goes to its real pixels (see zoomWidth).
 */
function zoomedWidth(block: Block, natural: number, fitted: number, room: { w: number; h: number }, dpr: number): number {
  const reading = Math.min(block.w, room.w);
  return reading >= fitted * 1.5 ? reading : zoomWidth(natural, fitted, dpr);
}

function Arrow({ side, onClick }: { side: "left" | "right"; onClick?: () => void }) {
  if (!onClick) return null;
  const Icon = side === "left" ? ArrowLeft : ArrowRight;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={side === "left" ? "Previous block" : "Next block"}
      className={cn(
        "absolute top-1/2 z-10 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full border bg-card/90 text-foreground shadow-md backdrop-blur outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring min-[700px]:size-11",
        side === "left" ? "left-2 min-[700px]:left-5" : "right-2 min-[700px]:right-5",
      )}
    >
      <Icon className="size-5" />
    </button>
  );
}

function FoundIn({ label, title, onClick }: { label: string; title: string; onClick?: () => void }) {
  if (!onClick) return <span className="max-w-40 truncate rounded-lg bg-muted px-2.5 py-1 font-medium">{label}</span>;
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="max-w-40 truncate rounded-lg bg-muted px-2.5 py-1 font-medium outline-none transition-colors duration-150 hover:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_8%)] focus-visible:ring-2 focus-visible:ring-ring touch:py-2.5"
    >
      {label}
    </button>
  );
}

/** Briefly says "Copied" (or that it could not) after a clipboard write. */
function useFlash(): [string | null, (job: () => Promise<void>) => void] {
  const [state, setState] = useState<string | null>(null);
  useEffect(() => {
    if (!state) return;
    const timer = window.setTimeout(() => setState(null), 1800);
    return () => window.clearTimeout(timer);
  }, [state]);
  const run = useCallback(
    (job: () => Promise<void>) =>
      job().then(
        () => setState("Copied"),
        () => setState("Could not copy"),
      ),
    [],
  );
  return [state, run];
}

/** A Pro-only action for Free viewers: the pill it replaces, dashed, with a lock, linking to the plans. */
const LOCKED =
  "inline-flex h-10 items-center gap-1.5 rounded-full border border-dashed px-5 text-[14px] font-medium text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:h-11";

function CopyImage({ block }: { block: Block }) {
  const [state, run] = useFlash();
  return (
    <>
      <Button
        variant="secondary"
        className="h-10 rounded-full px-5 text-[14px] touch:h-11"
        onClick={() => run(() => copyImage(assetUrl(block.src)))}
      >
        {state === "Copied" ? <Check /> : <Copy />}
        {state ?? "Copy"}
      </Button>
      <span className="sr-only" aria-live="polite">
        {state ?? ""}
      </span>
    </>
  );
}

function CopyLink() {
  const [state, run] = useFlash();
  return (
    <button
      type="button"
      onClick={() => run(() => navigator.clipboard.writeText(window.location.href))}
      aria-label={state ?? "Copy link"}
      title={state ?? "Copy link"}
      className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring touch:size-11"
    >
      {state === "Copied" ? <Check className="size-[18px]" /> : <Link2 className="size-[18px]" />}
    </button>
  );
}

/** The "…" menu: the less common actions. */
function More({ block, site, source }: { block: Block; site: boolean; source: boolean }) {
  const [open, setOpen] = useState(false);
  const [state, run] = useFlash();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    // Capture phase: Escape closes the menu, not the viewer behind it.
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);

  const item =
    "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] outline-none transition-colors duration-150 hover:bg-muted focus-visible:bg-muted [&_svg]:size-4 [&_svg]:text-muted-foreground";

  return (
    <div ref={ref} className="relative">
      <Button
        variant="secondary"
        size="icon"
        className="size-10 rounded-full touch:size-11"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreHorizontal />
      </Button>
      {open && (
        <div role="menu" className="absolute bottom-full left-1/2 z-20 mb-2 w-52 -translate-x-1/2 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg">
          <button type="button" role="menuitem" className={item} onClick={() => run(() => navigator.clipboard.writeText(window.location.href))}>
            {state === "Copied" ? <Check /> : <Link2 />}
            {state ?? "Copy link"}
          </button>
          {source ? (
            <a role="menuitem" href={block.pageUrl} target="_blank" rel="noopener noreferrer" className={item} onClick={() => setOpen(false)}>
              <ExternalLink />
              Open source page
            </a>
          ) : (
            <Link role="menuitem" href="/account" title="The source page link comes with Pro" className={item}>
              <Lock />
              Source page (Pro)
            </Link>
          )}
          {site && (
            <Link role="menuitem" href={`/sites/${encodeURIComponent(block.host)}`} className={item}>
              <Store />
              View {block.host}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function SimilarCard({ block, onOpen }: { block: Block; onOpen: (b: Block) => void }) {
  const mobile = block.viewport === "mobile";
  const thumb = thumbOf(block);
  const [full, setFull] = useState(false);
  return (
    <button
      type="button"
      onClick={() => onOpen(block)}
      className="group block w-full overflow-hidden rounded-xl border border-white/10 bg-card text-left outline-none transition-colors duration-150 hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${labelFor(typeOf(block))} block from ${block.host}`}
    >
      <div className="overflow-hidden" style={{ aspectRatio: mobile ? "9 / 16" : "16 / 10", background: block.bg }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={assetUrl(!full && thumb ? thumb : block.src)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={thumb && !full ? () => setFull(true) : undefined}
          className="block h-full w-full object-cover object-top"
        />
      </div>
      <span className="flex items-center gap-2 px-3 py-2 text-[12px]">
        <StoreIcon host={block.host} brand={block.host} size={18} />
        <span className="truncate text-muted-foreground">{block.host}</span>
      </span>
    </button>
  );
}
