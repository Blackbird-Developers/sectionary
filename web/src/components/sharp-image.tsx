"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { captureFiles } from "@/lib/blocks";
import { useWidth } from "@/lib/use-width";

// Previews that are never blurry, the way the wall's cards are not (block-card.tsx): the browser is
// offered the 600-pixel thumbnail and the full capture, and told how wide the picture is drawn
// here. It takes the thumbnail only while that has pixels to spare for this width on this screen,
// and the full capture as soon as it would not: a wide preview, a retina screen, a zoomed page.
// Nothing is stretched, and the big file is only fetched where it is needed.

/**
 * What the thumbnail is declared as. It is 600 pixels wide, but it is a small, compressed copy: drawn
 * near its own size the fine print of a page is soft. Declared as 420, the browser uses it only
 * where it has pixels to spare (a picture up to 210 CSS pixels wide on a retina screen, 420 on an
 * ordinary one) and takes the full capture for anything larger, which it scales down itself.
 */
const THUMB_WIDTH = 420;
/** Captures are taken at two image pixels per CSS pixel. */
const CAPTURE_SCALE = 2;

/**
 * A block's screenshot at whatever size it is drawn. `thumb` is offered only when it shows the
 * whole block: the pipeline crops a thumbnail at 1,200 pixels tall, so a block more than twice as
 * tall as it is wide gets the full image (thumbOf in lib/blocks.ts), unless `fromTop` says only the
 * top of the block is shown here, which the cropped thumbnail has. The picture keeps the class it
 * is given: how it fills its frame is the caller's.
 */
export function BlockImage({
  thumb, src, w, h, fromTop = false, alt = "", className, eager = false,
}: {
  thumb: string | null | undefined;
  src: string | null | undefined;
  /** The block's size in CSS pixels, as captured. */
  w: number;
  h: number;
  /** Only the top of the block is drawn (a card cut from the top): a thumbnail that stops partway down will do. */
  fromTop?: boolean;
  alt?: string;
  className?: string;
  eager?: boolean;
}) {
  const [ref, width] = useWidth<HTMLImageElement>();
  const small = thumb && (fromTop || h <= w * 2) ? thumb : null;
  const first = small ?? src ?? thumb;
  if (!first) return null;
  // Both files and the drawn width, once it is known: until then the small one, which is there at once.
  const both = small && src && width > 0;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      src={assetUrl(first)}
      srcSet={both ? `${assetUrl(small)} ${THUMB_WIDTH}w, ${assetUrl(src)} ${Math.round(w * CAPTURE_SCALE)}w` : undefined}
      sizes={both ? `${width}px` : undefined}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      className={className}
    />
  );
}

// Whether a page's full capture is one file or cut into slices, which only loading it tells
// (captureFiles in lib/blocks.ts): remembered by its thumbnail, so each page is asked once.
const captureForm = new Map<string, "whole" | "sliced" | "none">();

/**
 * The top of a page, from its real capture, at whatever size it is drawn. `thumb` is the page's
 * 600-pixel thumbnail; beside it the pipeline stores the capture itself ("desktop.webp", or
 * "desktop_s000.webp" onward when the page is taller than one file holds), 2,880 pixels wide for a
 * desktop page and 780 for a phone one. The capture is tried whole, then as its first slice, and
 * failing both the thumbnail stays.
 */
export function PageImage({ thumb, mobile = false, alt = "", className, eager = false }: { thumb: string; mobile?: boolean; alt?: string; className?: string; eager?: boolean }) {
  const [ref, width] = useWidth<HTMLImageElement>();
  const files = captureFiles(thumb);
  const [form, setForm] = useState<"whole" | "sliced" | "none">(() => captureForm.get(thumb) ?? "whole");
  const full = !files || form === "none" ? null : form === "whole" ? files.whole : files.slice(0);
  const both = full && width > 0;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      src={assetUrl(thumb)}
      srcSet={both ? `${assetUrl(thumb)} ${THUMB_WIDTH}w, ${assetUrl(full)} ${mobile ? 780 : 2880}w` : undefined}
      sizes={both ? `${width}px` : undefined}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      onLoad={(e) => {
        if (full && e.currentTarget.currentSrc.endsWith(assetUrl(full))) captureForm.set(thumb, form);
      }}
      onError={(e) => {
        // The capture is not in the form tried: the next one, and in the end the thumbnail alone.
        if (!full || !e.currentTarget.currentSrc.endsWith(assetUrl(full))) return;
        const next = form === "whole" ? "sliced" : "none";
        captureForm.set(thumb, next);
        setForm(next);
      }}
      className={cn("block h-full w-full object-cover object-top", className)}
    />
  );
}

/**
 * A whole page as captured, at full resolution, for looking at closely (the Rate design tab): the
 * capture itself, never the thumbnail, drawn across its frame at its own height, so its frame
 * scrolls it top to bottom. One file ("desktop.webp"), or the slices of a page taller than one file
 * holds ("desktop_s000.webp" onward), one under the other, each asked for once the one above has
 * arrived. Nothing soft stands in while it loads: a shimmer the shape of a page lies under it until
 * the first file can be painted. Only when no capture is stored at all is the thumbnail shown.
 */
export function FullPageImage({ thumb, mobile = false, alt = "" }: { thumb: string; mobile?: boolean; alt?: string }) {
  const files = captureFiles(thumb);
  const [found, setFound] = useState(() => ({ form: files ? (captureForm.get(thumb) ?? "whole") : "none", count: 1, last: false }));
  const [seen, setSeen] = useState(false);
  const list = !files || found.form === "none" ? [] : found.form === "whole" ? [files.whole] : Array.from({ length: found.count }, (_, n) => files.slice(n));
  // eslint-disable-next-line @next/next/no-img-element
  if (!list.length) return <img src={assetUrl(thumb)} alt={alt} decoding="async" className="block h-auto w-full" />;
  return (
    <div className="relative" aria-busy={!seen} style={seen ? undefined : { aspectRatio: mobile ? "9 / 19.5" : "4 / 5" }}>
      {!seen && <div className="shimmer absolute inset-0 bg-muted" aria-hidden />}
      {list.map((src, n) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={assetUrl(src)}
          alt={n === 0 ? alt : ""}
          loading={n === 0 ? "eager" : "lazy"}
          decoding="async"
          onLoad={(e) => {
            if (n === 0) {
              captureForm.set(thumb, found.form);
              // The shimmer goes once the file can be painted, not just when it arrives.
              e.currentTarget.decode().then(() => setSeen(true), () => setSeen(true));
            }
            if (found.form === "sliced" && !found.last && n === found.count - 1) setFound({ ...found, count: found.count + 1 });
          }}
          onError={() => {
            // Not one file: its slices. No first slice either: the thumbnail. A missing later slice: the page ends there.
            if (found.form === "whole") setFound({ form: "sliced", count: 1, last: false });
            else if (n === 0) {
              captureForm.set(thumb, "none");
              setFound({ form: "none", count: 1, last: true });
            } else setFound({ ...found, count: n, last: true });
          }}
          className="relative block h-auto w-full"
        />
      ))}
    </div>
  );
}
