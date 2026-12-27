// Making a page's two kinds of picture agree (Art, 27 Dec 2026: a store's reviews block came out whole in its own
// picture and as empty cards on the picture of the page).
//
// A block is pictured while it is on screen and has loaded (src/block-settle.ts). The page is pictured afterwards,
// in parts and without scrolling (src/page-picture.ts), so something that only draws while it is on screen (an
// embedded post, a video player, a slider) can be there in the one and missing in the other. It goes the other way
// too: a block pictured a moment too early is empty in its own picture and whole on the page's, taken later.
//
// So after both are taken, each block's picture is laid beside the same place on the page's picture:
//   - the page shows empty stretches where the block has content: the block's picture is put on the page's;
//   - the block shows empty stretches where the page has content: the block's picture is cut from the page's;
//   - they differ but neither is the emptier one (a slider on another slide, a video on another frame): both stay.
// "Empty" is judged in small cells, so words the two have in common do not hide a hole beside them. Nothing is
// repaired when the block is not the size it has on the page (the page moved since), and a failure repairs nothing:
// the pictures stay as they were taken.
import { rename, rm } from 'node:fs/promises';
import sharp, { type OverlayOptions } from 'sharp';
import { oneAtATime } from './page-picture.js';

export const REPAIR = {
  /** The pictures are compared this wide, in pixels: enough to tell a card with a photo from an empty one. */
  width: 240,
  /** The side of a cell, in those pixels. */
  cell: 6,
  /** A cell with at least this much change from pixel to pixel has something in it; one under `flat` has nothing. */
  content: 3,
  flat: 1,
  /** How much of a block must be empty in one picture and filled in the other before it is repaired. */
  share: 0.12,
  /** And at least this many cells, so a thin strip is not repaired for one stray cell. */
  cells: 4,
  /** The other picture may be empty in at most this part of as many cells, or neither is the better one. */
  ratio: 1 / 3,
  /** A block's picture may be this many pixels off the size it has on the page. */
  slack: 3,
} as const;

/** Where a block is on the page, in CSS pixels from the page's top left. */
export type Box = { left: number; top: number; width: number; height: number };
export type RepairBlock = Box & { ref: string; path: string };
export type Repaired = { page: string[]; blocks: string[] };

type Grey = { data: Buffer; width: number; height: number };

/** How much each cell of a grey picture changes from pixel to pixel: its mean step to the right and down. */
export function cellDetail(g: Grey, cell: number = REPAIR.cell): number[] {
  const cols = Math.max(1, Math.floor(g.width / cell)), rows = Math.max(1, Math.floor(g.height / cell));
  const out: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x1 = Math.min(g.width, (c + 1) * cell), y1 = Math.min(g.height, (r + 1) * cell);
      let sum = 0, n = 0;
      for (let y = r * cell; y < y1; y++) {
        for (let x = c * cell; x < x1; x++) {
          const p = g.data[y * g.width + x];
          if (x + 1 < g.width) { sum += Math.abs(p - g.data[y * g.width + x + 1]); n++; }
          if (y + 1 < g.height) { sum += Math.abs(p - g.data[(y + 1) * g.width + x]); n++; }
        }
      }
      out.push(n ? sum / n : 0);
    }
  }
  return out;
}

/**
 * Which of a block's two pictures is missing something the other has: 'page' (the page's is the emptier one),
 * 'block', or null when they agree or neither is clearly emptier.
 */
export function emptier(block: number[], page: number[]): 'page' | 'block' | null {
  const n = Math.min(block.length, page.length);
  let pageLost = 0, blockLost = 0;
  for (let i = 0; i < n; i++) {
    if (block[i] >= REPAIR.content && page[i] < REPAIR.flat) pageLost++;
    else if (page[i] >= REPAIR.content && block[i] < REPAIR.flat) blockLost++;
  }
  const enough = (lost: number, other: number) => lost >= REPAIR.cells && lost >= n * REPAIR.share && other <= lost * REPAIR.ratio;
  return enough(pageLost, blockLost) ? 'page' : enough(blockLost, pageLost) ? 'block' : null;
}

const cut = (g: Grey, x: number, y: number, width: number, height: number): Grey => {
  const data = Buffer.alloc(width * height);
  for (let row = 0; row < height; row++) g.data.copy(data, row * width, (y + row) * g.width + x, (y + row) * g.width + x + width);
  return { data, width, height };
};

/**
 * Repairs the page's picture from the blocks' and the blocks' from the page's, in place. `scale`: picture pixels to a
 * CSS pixel. Says which blocks' places were repaired on the page and which blocks were cut again from it. Never
 * throws: what cannot be read or written is left as it was.
 */
export async function repairPictures(o: { pagePath: string; scale: number; quality: number; blocks: RepairBlock[] }): Promise<Repaired> {
  const done: Repaired = { page: [], blocks: [] };
  try {
    const meta = await sharp(o.pagePath, { limitInputPixels: false }).metadata();
    const W = meta.width ?? 0, H = meta.height ?? 0;
    if (!W || !H || !o.blocks.length) return done;
    const k = REPAIR.width / W;
    const small = await sharp(o.pagePath, { limitInputPixels: false }).resize({ width: REPAIR.width, height: Math.max(1, Math.round(H * k)), fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const page: Grey = { data: small.data, width: small.info.width, height: small.info.height };

    const ontoPage: OverlayOptions[] = [];
    const fromPage: { ref: string; path: string; area: { left: number; top: number; width: number; height: number } }[] = [];
    for (const b of o.blocks) {
      const area = { left: Math.round(b.left * o.scale), top: Math.round(b.top * o.scale), width: Math.round(b.width * o.scale), height: Math.round(b.height * o.scale) };
      // Wholly on the picture, and the size its own picture has: otherwise the page has moved since, and nothing is known.
      if (area.left < 0 || area.top < 0 || area.width < 1 || area.height < 1 || area.left + area.width > W || area.top + area.height > H) continue;
      const own = await sharp(b.path).metadata().catch(() => null);
      if (!own?.width || !own.height || Math.abs(own.width - area.width) > REPAIR.slack || Math.abs(own.height - area.height) > REPAIR.slack) continue;
      const x = Math.min(page.width - 1, Math.round(area.left * k)), y = Math.min(page.height - 1, Math.round(area.top * k));
      const w = Math.min(page.width - x, Math.round(area.width * k)), h = Math.min(page.height - y, Math.round(area.height * k));
      if (w < REPAIR.cell || h < REPAIR.cell) continue;
      const mine = await sharp(b.path).resize({ width: w, height: h, fit: 'fill' }).greyscale().raw().toBuffer().catch(() => null);
      if (!mine) continue;
      const which = emptier(cellDetail({ data: mine, width: w, height: h }), cellDetail(cut(page, x, y, w, h)));
      if (which === 'page') {
        // Cut to the place it has, should it be a pixel or two larger.
        const input = await sharp(b.path).resize({ width: area.width, height: area.height, fit: 'fill' }).toBuffer();
        ontoPage.push({ input, left: area.left, top: area.top });
        done.page.push(b.ref);
      } else if (which === 'block') fromPage.push({ ref: b.ref, path: b.path, area });
    }

    // The blocks first, from the page as it was taken: a place repaired on the page is never the source of a block.
    for (const f of fromPage) {
      const next = `${f.path}.repair`;
      try {
        await sharp(o.pagePath, { limitInputPixels: false }).extract(f.area).jpeg({ quality: o.quality }).toFile(next);
        await rename(next, f.path);
        done.blocks.push(f.ref);
      } catch { await rm(next, { force: true }).catch(() => {}); }
    }
    if (ontoPage.length) {
      const next = `${o.pagePath}.repair`;
      try {
        await oneAtATime(() => sharp(o.pagePath, { limitInputPixels: false }).composite(ontoPage).jpeg({ quality: o.quality }).toFile(next));
        await rename(next, o.pagePath);
      } catch {
        await rm(next, { force: true }).catch(() => {});
        done.page = [];
      }
    }
  } catch { /* the pictures stay as they were taken */ }
  return done;
}

/** What was repaired, for the capture's log, or null when nothing was. */
export function repairNote(r: Repaired): string | null {
  const said = [
    r.page.length ? `${r.page.length} block place(s) on the page picture filled from the block's own` : '',
    r.blocks.length ? `${r.blocks.length} block picture(s) cut again from the page picture` : '',
  ].filter(Boolean);
  return said.length ? said.join('; ') : null;
}
