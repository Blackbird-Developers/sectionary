"use client";

import { ArrowLeft, ArrowRight, Film, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BlockClip } from "@/components/block-clip";
import { BlockImage } from "@/components/sharp-image";
import { assetUrl } from "@/lib/data-source";
import { issueLabel } from "@/lib/review-rules";
import type { IncomingCut } from "@/lib/incoming";
import { cn } from "@/lib/utils";

// Incoming, block by block: a block of the capture waiting for a decision beside the block it replaces in the
// capture users see now, both at full size, with their clips playing. The arrows walk down the incoming page;
// the block it is compared with is a best guess (matchCut) that the reviewer can change.

const kindOf = (type: string) => type.replace(/-part$/, "");

/**
 * The block of `to` that block `at` of `from` most likely is on the other capture of the same page: the same
 * kind of block nearest the same point down the page, or just the nearest point when `to` has none of that kind.
 * Null when `to` has no blocks.
 */
export function matchCut(from: IncomingCut[], at: number, to: IncomingCut[]): number | null {
  if (!to.length || !from[at]) return null;
  const spot = (cuts: IncomingCut[], i: number) => (cuts.length > 1 ? i / (cuts.length - 1) : 0);
  const here = spot(from, at), kind = kindOf(from[at].type);
  let best = -1, bestKind = -1;
  to.forEach((c, i) => {
    const d = Math.abs(spot(to, i) - here);
    if (best < 0 || d < Math.abs(spot(to, best) - here)) best = i;
    if (kindOf(c.type) === kind && (bestKind < 0 || d < Math.abs(spot(to, bestKind) - here))) bestKind = i;
  });
  return bestKind >= 0 ? bestKind : best;
}

export function BlockCompare({ cuts, liveCuts, at, liveAt, mobile, incomingLabel, liveLabel, onAt, onLiveAt, onClose }: {
  /** The incoming capture's blocks at this viewport, top to bottom. */
  cuts: IncomingCut[];
  /** The live capture's, or null for a new page. */
  liveCuts: IncomingCut[] | null;
  at: number;
  liveAt: number | null;
  mobile: boolean;
  incomingLabel: string;
  liveLabel: string;
  onAt: (at: number) => void;
  onLiveAt: (at: number) => void;
  onClose: () => void;
}) {
  const cut = cuts[at];
  const old = liveCuts && liveAt != null ? liveCuts[liveAt] ?? null : null;
  // Captures from before each had its own folder in storage share one file per block (src/images.ts captureFolder):
  // the retake overwrote it, so the old block shows the new picture. Said rather than shown as "no change".
  // Addresses carry their capture after `?v=` (versioned in server/blocks.ts), so the file is compared without it.
  const file = (src: string | undefined) => src?.split("?")[0];
  const sameFile = Boolean(file(old?.block?.src) && file(old?.block?.src) === file(cut?.block?.src));
  return (
    <div className="flex flex-col gap-3">
      <div className="sticky top-0 z-10 -mx-4 -mt-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur">
        <Button size="sm" variant="outline" onClick={onClose}><X /> Back to the page</Button>
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="outline" aria-label="Previous block" disabled={at <= 0} onClick={() => onAt(at - 1)}><ArrowLeft /></Button>
          <Button size="icon-sm" variant="outline" aria-label="Next block" disabled={at >= cuts.length - 1} onClick={() => onAt(at + 1)}><ArrowRight /></Button>
        </div>
        <span className="text-[13px] font-medium">Block {at + 1} of {cuts.length}{cut ? ` · ${cut.type}` : ""}</span>
        {liveCuts && liveCuts.length > 0 && (
          <label className="ml-auto flex items-center gap-1.5 text-[12px] text-muted-foreground">
            Compare with
            <select value={liveAt ?? ""} onChange={(e) => onLiveAt(Number(e.target.value))}
              className="h-7 max-w-56 rounded-md border bg-background px-1.5 text-[12px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {liveCuts.map((c, i) => <option key={c.id} value={i}>Live block {i + 1} · {c.type}</option>)}
            </select>
          </label>
        )}
      </div>

      {sameFile && (
        <p role="note" className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-pretty text-amber-900 dark:text-amber-200">
          These two captures share one picture file: they were taken before each capture got its own folder in storage, so the retake
          overwrote the live block&apos;s picture and both sides show the new one. Retakes from now on keep the old picture to compare with.
        </p>
      )}

      <div className={cn("grid items-start gap-4", liveCuts && "md:grid-cols-2", mobile && !liveCuts && "mx-auto w-full max-w-sm")}>
        {liveCuts && (
          old ? <Side cut={old} label={`${liveLabel} · block ${(liveAt ?? 0) + 1}`} mobile={mobile} />
            : <p className="rounded-lg border bg-muted p-6 text-center text-[13px] text-muted-foreground">The live capture has nothing at this width.</p>
        )}
        {cut ? <Side cut={cut} label={`${incomingLabel} · block ${at + 1}`} mobile={mobile} />
          : <p className="rounded-lg border bg-muted p-6 text-center text-[13px] text-muted-foreground">No block here.</p>}
      </div>
      <p className="text-[12px] text-muted-foreground">← → walk down the page · Esc goes back to the whole page.</p>
    </div>
  );
}

/** One block at full size, its clip playing over it, with what it is under it. */
function Side({ cut, label, mobile }: { cut: IncomingCut; label: string; mobile: boolean }) {
  const b = cut.block;
  const clip = b?.clip;
  return (
    <figure className={cn("flex min-w-0 flex-col gap-2", mobile && "mx-auto w-full max-w-sm")}>
      <figcaption className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
        <span className="font-medium text-foreground">{label}</span>
        <span>· {cut.type}</span>
        {b && <span className="font-mono tabular-nums">· {b.w}×{b.h}</span>}
        {clip && <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 text-foreground"><Film className="size-3" aria-hidden /> Clip · {clip.kind} · {(clip.ms / 1000).toFixed(1)} s</span>}
        {cut.issue && <span className="rounded-full bg-destructive/10 px-1.5 text-destructive">{issueLabel(cut.issue)}</span>}
        {cut.hidden && <span className="rounded-full bg-muted px-1.5">Hidden from the wall</span>}
      </figcaption>
      <div className="relative overflow-hidden rounded-lg border bg-muted">
        {!b ? <p className="p-6 text-center text-[13px] text-muted-foreground">No picture for this block.</p>
          : b.slices?.length ? b.slices.map((s) => (
            // eslint-disable-next-line @next/next/no-img-element -- the block's own capture, in its slices
            <img key={s.src} src={assetUrl(s.src)} alt="" width={s.w} height={s.h} loading="lazy" className="block h-auto w-full" />
          )) : <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} eager className="block h-auto w-full" />}
        {b && <BlockClip block={b} mode="view" />}
      </div>
      {b?.headline && <p className="text-[12px] text-pretty text-muted-foreground">“{b.headline}”</p>}
    </figure>
  );
}
