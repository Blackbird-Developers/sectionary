// Where the versions of an A/B test differ on a block, so their small pictures can show that part (Art, 2 Jan 2027).
//
// A version's picture is the whole block the test changes (src/ab-versions.ts, src/ab-pin-visit.ts). On the app it is
// shown small, next to the other versions, and a change of one row of a tall buy box, or of a button under each card
// of a grid, cannot be seen without opening the full picture. The image pipeline (src/images.ts) asks this file where
// the versions of one test differ on one block, and cuts every version's small picture to that same part. The full
// picture stays whole.
//
// The versions are laid over each other from the top left, never stretched to fit: a version that adds a row is taller,
// and stretching would make every part of it differ. Where one is taller or wider than another, the part only one of
// them has counts as differing. No environment and no network: pictures come in as buffers.
//
// The platform's backfill (platform/src/ab-focus.ts) loads this file too, and only the platform's own packages are
// installed where its tests run: so sharp is not imported at the top. The crawler's own copy is loaded when needed;
// the platform hands in its own.
import type Sharp from 'sharp';

export const FOCUS_LIMITS = {
  /** Pictures are compared on cells this many across the widest picture. */
  grid: 200,
  /** A cell differs when any colour differs by more than this (of 255): JPEG noise stays under it. */
  level: 24,
  /** Fewer differing cells than this share of the picture is noise: no part is chosen. */
  share: 0.0015,
  /** A size difference under this many pixels is the page settling, not the test. */
  sizePx: 4,
  /** Room left around what differs: this share of the picture's width, and at least this many pixels. */
  pad: 0.06,
  padPx: 24,
  /** The part shown is never narrower than this share of the picture's width, nor than this many pixels. */
  minWidth: 0.45,
  minWidthPx: 360,
  /** Nor taller than its width times this, nor flatter than its width divided by this. */
  tall: 1,
  flat: 2.5,
  /** A part covering more than this share of the picture is not worth cutting to. */
  whole: 0.85,
};

/** A rectangle of a picture, in its own pixels. */
export type Box = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };
/** A picture on the grid: `cols` x `rows` cells of three bytes (RGB). */
export type Cells = { cols: number; rows: number; data: Buffer };

/**
 * The cells where any picture differs from the first, as one box in cells, with the share of the largest picture's
 * cells that differ. Pictures are laid over each other from the top left; a cell only one of two has differs.
 */
export function cellsDiffer(pictures: Cells[], level = FOCUS_LIMITS.level): { box: { x: number; y: number; w: number; h: number } | null; share: number } {
  const [first, ...rest] = pictures;
  if (!first || !rest.length) return { box: null, share: 0 };
  const cols = Math.max(...pictures.map((p) => p.cols));
  const rows = Math.max(...pictures.map((p) => p.rows));
  let n = 0, x0 = cols, y0 = rows, x1 = -1, y1 = -1;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let off = false;
      const inA = x < first.cols && y < first.rows;
      for (const b of rest) {
        const inB = x < b.cols && y < b.rows;
        if (inA !== inB) { off = true; break; }
        if (!inA) continue;
        const i = (y * first.cols + x) * 3, j = (y * b.cols + x) * 3;
        if (Math.abs(first.data[i] - b.data[j]) > level || Math.abs(first.data[i + 1] - b.data[j + 1]) > level || Math.abs(first.data[i + 2] - b.data[j + 2]) > level) { off = true; break; }
      }
      if (!off) continue;
      n++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return { box: n ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null, share: n / (cols * rows) };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The part of a picture `width` x `height` to show for a change found in `differs` (the picture's own pixels): the
 * change with room around it, wide enough to read in its place, and no taller than it is wide (a change that runs
 * down the whole block is shown from its top). Null when that is most of the picture anyway.
 */
export function focusAround(differs: Box, { width, height }: Size, limits = FOCUS_LIMITS): Box | null {
  if (width <= 0 || height <= 0 || differs.width <= 0 || differs.height <= 0) return null;
  const pad = Math.max(limits.padPx, Math.round(width * limits.pad));
  const w = Math.round(clamp(differs.width + 2 * pad, Math.min(width, Math.max(limits.minWidthPx, width * limits.minWidth)), width));
  const h = Math.round(clamp(differs.height + 2 * pad, Math.min(height, w / limits.flat), Math.min(height, w * limits.tall)));
  // Centred on the change across; down the page, centred when it fits, else from the change's top.
  const left = Math.round(clamp(differs.left + differs.width / 2 - w / 2, 0, width - w));
  const fits = differs.height + 2 * pad <= h;
  const top = Math.round(clamp(fits ? differs.top + differs.height / 2 - h / 2 : differs.top - pad, 0, height - h));
  if ((w * h) / (width * height) > limits.whole) return null;
  return { left, top, width: w, height: h };
}

/** A box cut to what a picture of `size` holds; null when nothing of it is left. */
export function boxWithin(box: Box, size: Size): Box | null {
  const left = clamp(box.left, 0, size.width), top = clamp(box.top, 0, size.height);
  const width = Math.min(box.width, size.width - left), height = Math.min(box.height, size.height - top);
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

/**
 * The part of a block to show for a test whose versions these pictures are (two or more, of the same block at the
 * same width, in any order), in the pictures' own pixels. Null when they look the same, differ nearly everywhere, or
 * cannot be read: each small picture is then made as any other.
 */
export async function focusOf(pictures: Buffer[], limits = FOCUS_LIMITS, lib?: typeof Sharp): Promise<Box | null> {
  if (pictures.length < 2) return null;
  const sharp = lib ?? (await import('sharp')).default;
  try {
    const sizes: Size[] = [];
    for (const p of pictures) {
      const m = await sharp(p, { limitInputPixels: false }).metadata();
      if (!m.width || !m.height) return null;
      sizes.push({ width: m.width, height: m.height });
    }
    const widest = Math.max(...sizes.map((s) => s.width)), tallest = Math.max(...sizes.map((s) => s.height));
    // One scale for all, so a cell is the same part of the page in each.
    const scale = Math.min(1, limits.grid / widest);
    const cells: Cells[] = [];
    for (const [i, p] of pictures.entries()) {
      // A few pixels' difference in size is rounded away: the pictures are then compared as equals.
      const near = (v: number, most: number) => (most - v <= limits.sizePx ? most : v);
      const cols = Math.max(1, Math.round(near(sizes[i].width, widest) * scale)), rows = Math.max(1, Math.round(near(sizes[i].height, tallest) * scale));
      cells.push({ cols, rows, data: await sharp(p, { limitInputPixels: false }).resize(cols, rows, { fit: 'fill' }).removeAlpha().raw().toBuffer() });
    }
    const d = cellsDiffer(cells, limits.level);
    if (!d.box || d.share < limits.share) return null;
    const differs: Box = { left: Math.floor(d.box.x / scale), top: Math.floor(d.box.y / scale), width: Math.ceil(d.box.w / scale), height: Math.ceil(d.box.h / scale) };
    return focusAround(differs, { width: widest, height: tallest }, limits);
  } catch {
    return null;
  }
}
