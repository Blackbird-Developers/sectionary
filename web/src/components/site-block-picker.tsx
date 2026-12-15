"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { BlockImage } from "@/components/sharp-image";
import { labelFor } from "@/lib/blocks";
import { pageLabel } from "@/lib/page-names";
import { siteReviewApi, type SiteBlock } from "@/lib/reviews";

const PAGE_ORDER = ["home", "collection", "product", "cart"];
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return url;
  }
};

/** A site's blocks that can show on the wall: null until they have loaded. Raise `version` to read them again. */
export function useSiteBlocks(host: string, version = 0): { blocks: SiteBlock[] | null; error: string | null } {
  const [loaded, setLoaded] = useState<{ host: string; blocks: SiteBlock[] | null; error: string | null }>({ host, blocks: null, error: null });
  useEffect(() => {
    let alive = true;
    siteReviewApi.blocksOf(host).then(
      (blocks) => alive && setLoaded({ host, blocks, error: null }),
      (e: Error) => alive && setLoaded({ host, blocks: null, error: e.message }),
    );
    return () => {
      alive = false;
    };
    // `version`: asked again when the caller says the blocks changed (some were hidden or brought back).
  }, [host, version]);
  // Another site's blocks are never shown for this one while its own are on their way.
  return loaded.host === host ? { blocks: loaded.blocks, error: loaded.error } : { blocks: null, error: null };
}

/**
 * A site's blocks that can show on the wall, page by page, each one a small card to press: the
 * pressed ones are the blocks a "hide" takes off the wall, instead of every block of the site. For
 * a store where most is fine and a few blocks are wrong.
 *
 * `chosen` is owned by whoever does the hiding; this only draws the blocks and toggles them.
 */
export function SiteBlockPicker({ host, chosen, onChange, className }: { host: string; chosen: string[]; onChange: (ids: string[]) => void; className?: string }) {
  const { blocks, error } = useSiteBlocks(host);

  // Page by page, the home page first; web before mobile on each.
  const pages = useMemo(() => {
    const groups = new Map<string, { url: string; type: string; name?: string; blocks: SiteBlock[] }>();
    for (const b of blocks ?? []) {
      const g = groups.get(b.pageUrl) ?? { url: b.pageUrl, type: b.pageType, name: b.pageName, blocks: [] };
      g.blocks.push(b);
      groups.set(b.pageUrl, g);
    }
    const at = (type: string) => PAGE_ORDER.indexOf(type) + 1 || PAGE_ORDER.length + 1;
    return [...groups.values()].sort((a, b) => at(a.type) - at(b.type) || a.url.localeCompare(b.url));
  }, [blocks]);

  if (error) return <p className={cn("text-[12px] text-destructive", className)}>Its blocks could not be loaded: {error}</p>;
  if (!blocks) return <div className={cn("shimmer h-24 rounded-lg bg-muted", className)} aria-busy />;
  if (blocks.length === 0) return <p className={cn("text-[12px] text-muted-foreground", className)}>None of its blocks are on the wall.</p>;

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {pages.map((page) => (
        <section key={page.url} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2 text-[12px]">
            <p className="min-w-0 truncate">
              <span className="font-medium">{pageLabel(page)}</span>
              <span className="font-mono text-[11px] text-muted-foreground"> {pathOf(page.url)}</span>
            </p>
            <ChooseAll blocks={page.blocks} chosen={chosen} onChange={onChange} />
          </div>
          <BlockTiles blocks={page.blocks} chosen={chosen} onChange={onChange} />
        </section>
      ))}
    </div>
  );
}

/** Choose every block of one page, or let them all go. */
export function ChooseAll({ blocks, chosen, onChange }: { blocks: SiteBlock[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const ids = blocks.map((b) => b.id);
  const all = ids.length > 0 && ids.every((id) => chosen.includes(id));
  return (
    <button
      type="button"
      onClick={() => onChange(all ? chosen.filter((id) => !ids.includes(id)) : [...new Set([...chosen, ...ids])])}
      className="shrink-0 rounded-sm text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {all ? "Clear this page" : `Choose all ${ids.length}`}
    </button>
  );
}

/** A block being looked at closer: which one, where its card is on screen, and what the preview is drawn inside. */
type Peek = { block: SiteBlock; card: DOMRect; host: HTMLElement };
/** How long the pointer rests on a card before its preview opens: passing over the cards on the way somewhere opens none. */
const PEEK_AFTER_MS = 180;

/**
 * Blocks as small cards to press: pressed is chosen. `min` is the least a card is wide.
 *
 * A card is too small to judge a block by, so resting the pointer on one (or reaching it with the
 * keyboard) opens the block larger beside it. The preview takes no clicks and leaves with the
 * pointer; pressing the card still chooses it.
 *
 * With `onOpen` (a site's review), pressing a card opens that block to review it on its own, the way
 * a block is reviewed in its queue; the tick in its corner chooses it for a hide of several at once.
 */
export function BlockTiles({ blocks, chosen, onChange, min = 120, onOpen }: { blocks: SiteBlock[]; chosen: string[]; onChange: (ids: string[]) => void; min?: number; onOpen?: (block: SiteBlock) => void }) {
  const picked = new Set(chosen);
  const toggle = (id: string) => onChange(picked.has(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const [peek, setPeek] = useState<Peek | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const open = (block: SiteBlock, el: HTMLElement, after: number) => {
    window.clearTimeout(timer.current);
    // Drawn inside the dialog the cards are in: a modal dialog covers everything outside it.
    timer.current = window.setTimeout(() => setPeek({ block, card: el.getBoundingClientRect(), host: el.closest<HTMLElement>("dialog") ?? document.body }), after);
  };
  const close = () => {
    window.clearTimeout(timer.current);
    setPeek(null);
  };
  // The cards scroll under a preview fixed to the window: it goes rather than point at the wrong one.
  useEffect(() => {
    if (!peek) return;
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [peek]);
  return (
    <>
      {peek && createPortal(<BlockPeek peek={peek} />, peek.host)}
            <ul className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))` }}>
              {blocks.map((b) => {
                const on = picked.has(b.id);
                const shot = b.thumb ?? b.src;
                const kind = `${labelFor(b.type)} · ${b.viewport === "mobile" ? "Mobile" : "Web"}`;
                return (
                  <li key={b.id} className="relative">
                    <button
                      type="button"
                      aria-pressed={onOpen ? undefined : on}
                      aria-label={onOpen ? `Review this block: ${kind}` : kind}
                      title={onOpen ? "Review this block on its own" : undefined}
                      onClick={() => {
                        if (!onOpen) return toggle(b.id);
                        close();
                        onOpen(b);
                      }}
                      onPointerEnter={(e) => e.pointerType === "mouse" && open(b, e.currentTarget, PEEK_AFTER_MS)}
                      onPointerLeave={close}
                      onFocus={(e) => e.currentTarget.matches(":focus-visible") && open(b, e.currentTarget, 0)}
                      onBlur={close}
                      className={cn(
                        "relative block h-20 w-full overflow-hidden rounded-md border outline-none transition-[border-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "border-primary ring-2 ring-primary" : "hover:border-primary/60",
                      )}
                      style={{ background: b.bg }}
                    >
                      {shot && (
                        // A block wider than the card's shape (a header) is shown whole; a taller one from its top.
                        <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} fromTop className={cn("block h-full w-full", b.w / b.h > 1.5 ? "object-contain" : "object-cover object-top", on && "opacity-70")} />
                      )}
                      <span className="absolute inset-x-0 bottom-0 truncate bg-background/85 px-1.5 py-0.5 text-left text-[10px] leading-tight backdrop-blur-sm">{kind}</span>
                      {on && !onOpen && (
                        <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow">
                          <Check className="size-3" strokeWidth={3} aria-hidden />
                        </span>
                      )}
                      {!onOpen && <span className="sr-only">{on ? "Chosen to hide" : "Not chosen"}</span>}
                    </button>
                    {/* Opening is the card; choosing it for a hide of several is the tick in its corner. */}
                    {onOpen && (
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        aria-label={`Choose to hide: ${kind}`}
                        title={on ? "Chosen to hide. Press to let it go" : "Choose it to hide with others"}
                        onClick={() => toggle(b.id)}
                        className={cn(
                          "absolute top-1 right-1 grid size-6 place-items-center rounded-md border shadow-sm outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                          on ? "border-primary bg-primary text-primary-foreground" : "bg-background/90 text-transparent hover:text-muted-foreground",
                        )}
                      >
                        <Check className="size-3.5" strokeWidth={3} aria-hidden />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
    </>
  );
}

/**
 * The block a card stands for, larger, beside the card: to its right when there is room, else to
 * its left. Inside a popup it stays inside the popup, as long as the popup has the room beside the
 * card; otherwise inside the window. A tall block is shown from its top, as far as fits.
 *
 * It is placed by where the card is in the window, so it is put in the browser's top layer, where
 * `fixed` is always measured from the window. Left inside the popup it was measured from the
 * popup's own corner (the popup's opening animation makes it the thing `fixed` is measured from)
 * and cut off at the popup's edge: a card near the right had its preview half outside.
 */
function BlockPeek({ peek }: { peek: Peek }) {
  const { block: b, card, host } = peek;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    // A browser without the top layer keeps the preview where it is drawn.
    if (!el || typeof el.showPopover !== "function") return;
    el.popover = "manual";
    el.showPopover();
  }, []);
  const vw = window.innerWidth, vh = window.innerHeight, edge = 12, gap = 10, caption = 30;
  const width = Math.min(b.viewport === "mobile" ? 300 : 540, vw - edge * 2);
  const shown = Math.min(Math.round((width * b.h) / b.w), Math.round(vh * 0.72) - caption);
  const height = shown + caption;
  // The room there is: the window, and the popup the cards are in (the part of it in the window).
  const win = { left: edge, right: vw - edge, top: edge, bottom: vh - edge };
  const box = host === document.body ? null : host.getBoundingClientRect();
  const popup = box && { left: Math.max(box.left, 0) + edge, right: Math.min(box.right, vw) - edge, top: Math.max(box.top, 0) + edge, bottom: Math.min(box.bottom, vh) - edge };
  const toRight = card.right + gap, toLeft = card.left - gap - width;
  const fits = (left: number, room: { left: number; right: number }) => left >= room.left && left + width <= room.right;
  const rooms = popup ? [popup, win] : [win];
  // Beside the card, in the first room that has a side free. With no side free anywhere (a narrow window) it goes over the card, inside the window.
  let left = Math.min(Math.max(toLeft, win.left), Math.max(win.right - width, win.left));
  for (const room of rooms) {
    if (fits(toRight, room)) left = toRight;
    else if (fits(toLeft, room)) left = toLeft;
    else continue;
    break;
  }
  const tall = popup && popup.bottom - popup.top >= height ? popup : win;
  const top = Math.min(Math.max(card.top + card.height / 2 - height / 2, tall.top), Math.max(tall.bottom - height, tall.top));
  const cut = shown < Math.round((width * b.h) / b.w);
  const shot = b.src ?? b.thumb;
  return (
    <div
      role="img"
      aria-label={`${labelFor(b.type)} block, larger`}
      ref={ref}
      // `m-0 p-0` and the open right and bottom: the browser's own centring of a top-layer element is not wanted.
      className="pointer-events-none fixed z-50 m-0 overflow-hidden rounded-xl border bg-popover p-0 text-popover-foreground shadow-2xl"
      style={{ left, top, right: "auto", bottom: "auto", width, height }}
    >
      <div className="relative overflow-hidden" style={{ height: shown, background: b.bg }}>
        {shot ? (
          // The thumbnail or the full capture, whichever has the pixels for this width on this screen.
          <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} fromTop eager className="block h-auto w-full" />
        ) : (
          <p className="grid h-full place-items-center text-[12px] text-muted-foreground">No screenshot was stored for this block.</p>
        )}
        {/* A block taller than the preview goes on below: the fade says so. */}
        {cut && <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-popover to-transparent" aria-hidden />}
      </div>
      <p className="flex items-center justify-between gap-2 px-2.5 text-[11px] text-popover-foreground" style={{ height: caption }}>
        <span className="truncate font-medium">
          {labelFor(b.type)} · {b.viewport === "mobile" ? "Mobile" : "Web"}
        </span>
        <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
          {b.w}×{b.h}
          {cut ? " · top shown" : ""}
        </span>
      </p>
    </div>
  );
}
