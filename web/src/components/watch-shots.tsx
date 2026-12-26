"use client";

// The pictures of a watched page (Competitor Watch, migration 72), as a store's history shows them: the whole page in
// a frame that scrolls, with a numbered outline round each change, and one section cut out of the same picture. Both
// are drawn from the one image a check keeps: an outline and a cut are CSS over it, never another file.
//
// A picture is asked for at a path of this app (WatchShot.url), which answers only an account that watches the store.
// One that does not load says so through onError, and the history falls back to its words.

import { useEffect, useRef, type Ref } from "react";
import type { WatchBox, WatchShot } from "@/contracts/api";
import { cn } from "@/lib/utils";

/** A change's outline on a picture: its number in the week's list, what to call it, and where it is. */
export type ShotMark = { n: number; label: string; box: WatchBox };

const pct = (part: number, whole: number) => `${(Math.max(0, part) / Math.max(1, whole)) * 100}%`;

/**
 * A picture drawn by the server can fail before this page's code is listening, and then says nothing. So look once it
 * is: one that has finished with nothing to show did not load.
 */
function useFailed(onError: () => void) {
  const img = useRef<HTMLImageElement>(null);
  const failed = useRef(onError);
  useEffect(() => { failed.current = onError; });
  useEffect(() => { if (img.current?.complete && img.current.naturalWidth === 0) failed.current(); }, []);
  return img;
}

/** Scroll a picture's frame so a box is near its top. The frame's content is the picture alone, so heights map straight. */
export function scrollToBox(frame: HTMLElement | null, shot: WatchShot, box: WatchBox) {
  if (!frame) return;
  const still = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  frame.scrollTo({ top: Math.max(0, (frame.scrollHeight * box.top) / Math.max(1, shot.height) - 16), behavior: still ? "auto" : "smooth" });
}

export function ShotPane({ shot, title, when, alt, marks, active, onPick, onError, frameRef, chip }: {
  shot: WatchShot;
  /** "Before", "After", or what the picture is of. */
  title: string;
  when: string | null;
  alt: string;
  marks: ShotMark[];
  active: number | null;
  onPick: (n: number) => void;
  onError: () => void;
  frameRef?: Ref<HTMLDivElement>;
  chip?: string | null;
}) {
  const img = useFailed(onError);
  return (
    <figure className="flex min-w-0 flex-col gap-1.5">
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        <span>{title}{when && ` · ${when}`}</span>
        {chip && <span className="rounded-full bg-foreground px-1.5 text-[10px] leading-4 font-medium tracking-normal whitespace-nowrap text-background normal-case">{chip}</span>}
      </figcaption>
      {/* Focusable, so the keyboard can scroll a page taller than the frame. */}
      <div ref={frameRef} tabIndex={0} role="group" aria-label={`${alt}. Scroll to see the whole page.`}
        className="max-h-[70vh] overflow-y-auto overscroll-contain rounded-lg border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-h-[34rem]">
        <div className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- served by this app to signed-in accounts only, never through the image optimiser */}
          <img ref={img} src={shot.url} alt={alt} width={shot.width} height={shot.height} decoding="async" onError={onError} className="block h-auto w-full" />
          {marks.map((m) => (
            <button key={m.n} type="button" onClick={() => onPick(m.n)} aria-pressed={active === m.n} aria-label={`Change ${m.n}: ${m.label}`}
              style={{ top: pct(m.box.top, shot.height), height: pct(m.box.height, shot.height) }}
              className={cn(
                "absolute inset-x-0 rounded-sm border-2 border-primary outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                active === m.n ? "bg-primary/15" : "bg-transparent hover:bg-primary/10",
              )}>
              <span aria-hidden className="absolute top-1 left-1 inline-flex size-5 items-center justify-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground tabular-nums shadow-sm">{m.n}</span>
            </button>
          ))}
        </div>
      </div>
    </figure>
  );
}

/** One section of a picture, cut out with CSS. A section taller than `tallest` times the page's width shows its top. */
export function ShotCrop({ shot, box, alt, onError, tallest = 0.75 }: { shot: WatchShot; box: WatchBox; alt: string; onError: () => void; tallest?: number }) {
  const height = Math.min(box.height, Math.round(shot.width * tallest));
  const img = useFailed(onError);
  return (
    <div className="relative w-full overflow-hidden rounded-md border bg-muted" style={{ aspectRatio: `${shot.width} / ${Math.max(1, height)}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
      <img ref={img} src={shot.url} alt={alt} width={shot.width} height={shot.height} loading="lazy" decoding="async" onError={onError}
        className="absolute top-0 left-0 block h-auto w-full max-w-none" style={{ transform: `translateY(-${pct(box.top, shot.height)})` }} />
    </div>
  );
}
