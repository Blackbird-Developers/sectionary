"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowRight, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CaptureDatePicker } from "@/components/capture-date-picker";
import { cn } from "@/lib/utils";
import { API_MODE, assetUrl } from "@/lib/data-source";
import type { BlockHistory } from "@/contracts/api";
import { BlockClip } from "@/components/block-clip";
import { labelFor, shotsOf, typeOf, type Block } from "@/lib/blocks";

type Capture = BlockHistory["captures"][number];
type Mode = "side" | "swipe";
type View = "block" | "page";

/** Screenshots are taken at two image pixels per CSS pixel. */
const CAPTURE_SCALE = 2;

const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Time machine state for one block: every capture of its page, and which two
 * are being compared (newest on the right). Shared by the stage (the image
 * pane) and the controls (the side panel). With `enabled` false nothing is
 * fetched yet: the block viewer turns it on when its time machine tab opens.
 * A whole page (the page viewer) passes `pageOnly` with any block of the page
 * at the viewport shown: its captures are the page's, and it compares the
 * full-page screenshots only.
 */
export function useTimeMachine(block: Block, enabled = true, pageOnly = false) {
  const [history, setHistory] = useState<BlockHistory | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "sample" | "error">(API_MODE ? "loading" : "sample");
  const [before, setBefore] = useState(1);
  const [after, setAfter] = useState(0);
  const [mode, setMode] = useState<Mode>("side");
  const [view, setView] = useState<View>(pageOnly ? "page" : "block");

  useEffect(() => {
    if (!API_MODE || !enabled) return;
    // The dialog remounts this hook per block (keyed by id), so it starts in "loading".
    let alive = true;
    fetch(`/api/blocks/${encodeURIComponent(block.id)}/history`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((h: BlockHistory) => {
        if (!alive) return;
        setHistory(h);
        setAfter(0);
        setBefore(Math.min(1, h.captures.length - 1));
        setStatus("ready");
      })
      .catch(() => alive && setStatus("error"));
    return () => {
      alive = false;
    };
  }, [block.id, enabled]);

  const captures = useMemo(() => history?.captures ?? [], [history]);
  return { block, status, captures, before, setBefore, after, setAfter, mode, setMode, view, setView, pageOnly };
}
export type TimeMachine = ReturnType<typeof useTimeMachine>;

function Shot({ capture, view, block }: { capture: Capture; view: View; block: Block }) {
  // A tall full page (fullPageParts) or block (shotsOf) comes in slices, stacked here into one picture.
  const parts = view === "page" ? (capture.fullPageParts ?? (capture.fullPage ? [capture.fullPage] : [])) : capture.block ? shotsOf(capture.block) : [];
  const shot = parts[0] ?? null;
  if (capture.withheld) {
    // A newer approved capture replaced this one (migration 0045): its date and what changed stay, its pictures are not shown.
    return (
      <div className="grid aspect-[4/3] place-items-center rounded-md border border-dashed p-4 text-center text-[12px] text-muted-foreground">
        A newer capture of this page replaced this one, so its screenshots are no longer shown.
      </div>
    );
  }
  if (!shot) {
    return (
      <div className="grid aspect-[4/3] place-items-center rounded-md border border-dashed p-4 text-center text-[12px] text-muted-foreground">
        {view === "page" ? "No full-page screenshot for this capture." : `No ${labelFor(typeOf(block)).toLowerCase()} on the page that day.`}
      </div>
    );
  }
  const alt = `${view === "page" ? "Full page" : labelFor(typeOf(block))} on ${date(capture.capturedAt)}`;
  return (
    <div className="relative" style={{ background: capture.block?.bg }}>
      {parts.map((p, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={p.src} src={assetUrl(p.src)} alt={i === 0 ? alt : ""} width={p.w} height={p.h} loading={i === 0 ? undefined : "lazy"} className="block h-auto w-full" />
      ))}
      {/* What moved that day plays over the screenshot while it is on screen, as in the block and page viewers. */}
      {view === "block" ? capture.block && <BlockClip block={capture.block} mode="view" label /> : <PageClips clips={capture.clips ?? []} parts={parts} />}
    </div>
  );
}

/**
 * A capture's moving blocks over its full-page screenshot, each where it starts (`top`), as PageClips in the page
 * viewer does: only blocks that span the page, since a block's left edge is not stored.
 */
function PageClips({ clips, parts }: { clips: (Block & { top: number })[]; parts: { w: number; h: number }[] }) {
  const pageW = (parts[0]?.w ?? 0) / CAPTURE_SCALE;
  const pageH = parts.reduce((sum, p) => sum + p.h, 0) / CAPTURE_SCALE;
  if (!pageW || !pageH) return null;
  return clips.map((block) =>
    block.w < pageW - 2 ? null : (
      <div key={block.id} className="pointer-events-none absolute left-0 w-full" style={{ top: `${(block.top / pageH) * 100}%`, height: `${(block.h / pageH) * 100}%` }}>
        <BlockClip block={block} mode="view" label />
      </div>
    ),
  );
}

/**
 * The image pane: two captures side by side, or one over the other with a swipe handle.
 * `cover` is the picture shown while there is nothing to compare (a page's thumbnail); else the block's.
 */
export function TimeMachineStage({ tm, cover }: { tm: TimeMachine; cover?: { src: string; w?: number; h?: number } | null }) {
  const [split, setSplit] = useState(50);
  const { status, captures, before, after, mode, view, block } = tm;

  if (status !== "ready" || captures.length < 2) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={assetUrl(cover?.src ?? block.src)} alt="" width={cover ? cover.w : block.w} height={cover ? cover.h : block.h} className="max-h-[50vh] w-auto max-w-full rounded-md border object-contain opacity-80" />
        <p className="max-w-sm text-[13px] text-muted-foreground">
          {status === "loading"
            ? "Loading the captures of this page…"
            : status === "error"
              ? "The capture history could not be loaded."
              : "This is the only capture of this page so far. Each recapture adds a date here, so you can put any two side by side."}
        </p>
      </div>
    );
  }

  const a = captures[before], b = captures[after];
  if (mode === "side") {
    return (
      <div className="grid grid-cols-2 gap-2 p-2 sm:gap-3 sm:p-3">
        {[a, b].map((c, i) => (
          <figure key={i} className="min-w-0">
            <figcaption className="sticky top-0 z-[1] mb-1.5 rounded bg-card/90 px-1.5 py-1 font-mono text-[11px] tabular-nums backdrop-blur">
              {i === 0 ? "Before" : "After"} · {date(c.capturedAt)}
            </figcaption>
            <Shot capture={c} view={view} block={block} />
          </figure>
        ))}
      </div>
    );
  }
  return (
    <div className="p-2 sm:p-3">
      <div className="mb-2 flex items-center gap-2 font-mono text-[11px] tabular-nums">
        <span>{date(a.capturedAt)}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label="Swipe between the two captures"
          className="flex-1 accent-[var(--primary)]"
        />
        <span>{date(b.capturedAt)}</span>
      </div>
      <div className="relative">
        <Shot capture={b} view={view} block={block} />
        <div className="absolute inset-0 overflow-hidden" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}>
          <Shot capture={a} view={view} block={block} />
        </div>
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary" style={{ left: `${split}%` }} aria-hidden />
      </div>
    </div>
  );
}

/** The side panel: pick two dates, how to compare them, and see what changed on each recapture. */
export function TimeMachineControls({ tm }: { tm: TimeMachine }) {
  const { status, captures, before, setBefore, after, setAfter, mode, setMode, view, setView, pageOnly } = tm;
  // Each date field is a calendar with the days we have a capture of marked (capture-date-picker.tsx).
  const dates = captures.map((c) => ({ capturedAt: c.capturedAt, note: c.withheld ? "replaced" : c.block || pageOnly ? undefined : "not on page" }));

  return (
    <div className="flex flex-col gap-3 overflow-auto px-4 py-3 text-[13px]">
      <p className="flex items-center gap-1.5 text-muted-foreground">
        <History className="size-3.5" aria-hidden />
        {status === "ready" ? `${captures.length} capture${captures.length === 1 ? "" : "s"} of this page` : status === "loading" ? "Loading…" : "One capture so far"}
      </p>

      {status === "ready" && captures.length >= 2 && (
        <>
          <div className="flex items-center gap-1.5">
            <CaptureDatePicker label="Before" captures={dates} value={before} onChange={setBefore} className="flex-1" />
            <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <CaptureDatePicker label="After" captures={dates} value={after} onChange={setAfter} className="flex-1" />
          </div>
          <div className="flex flex-wrap gap-1">
            <div className="flex gap-1" role="group" aria-label="Compare as">
              {(
                [
                  ["side", "Side by side"],
                  ["swipe", "Swipe"],
                ] as const
              ).map(([m, l]) => (
                <Button key={m} variant="outline" size="sm" active={mode === m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                  {l}
                </Button>
              ))}
            </div>
            {!pageOnly && <div className="flex gap-1" role="group" aria-label="Show">
              {(
                [
                  ["block", "Block"],
                  ["page", "Full page"],
                ] as const
              ).map(([v, l]) => (
                <Button key={v} variant="outline" size="sm" active={view === v} aria-pressed={view === v} onClick={() => setView(v)}>
                  {l}
                </Button>
              ))}
            </div>}
          </div>
        </>
      )}

      {status === "ready" && (
        <ol className="flex flex-col">
          {captures.map((c, i) => (
            <li key={c.capturedAt} className={cn("flex items-baseline gap-2 border-t py-1.5 first:border-t-0", (i === before || i === after) && "text-foreground", i !== before && i !== after && "text-muted-foreground")}>
              <span className="font-mono text-[11px] tabular-nums">{date(c.capturedAt)}</span>
              <span className="ml-auto text-[11px]">
                {c.diff ? `+${c.diff.added} −${c.diff.removed} ~${c.diff.changed} blocks` : i === captures.length - 1 ? "first capture" : "no change recorded"}
              </span>
            </li>
          ))}
        </ol>
      )}

      {status === "sample" && (
        <p className="text-[12px] text-muted-foreground">
          The sample data holds one capture per page. With the database connected, every recapture of this page appears here and any two dates can be compared.
        </p>
      )}
    </div>
  );
}
