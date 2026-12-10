// Pictures of a block compared pixel by pixel (AB-09: a survey's table, and since 9 Dec 2026 the blocks a pinned run
// pictures when the reading sees no change: choosePictured). Whether two versions of a
// block look different on screen, whatever the difference is: size, spacing, borders, a background picture, a photo
// swapped under the same address. The reading of a block (src/ab-pin.ts readLooks: its visible text, the addresses
// of its pictures, the colours and fonts of its headings, buttons and links) misses those, so a test can change a
// block that the reading calls unchanged. The survey of 9 Dec 2026 found nine stores whose test changed no block by
// the reading; this tells whether the change is on the page and the reading misses it, or it is not on the page.
//
// Version 1's blocks are pictured twice in its visit, a few seconds apart, so a block that changes on its own (a
// slideshow, a video, a countdown) is told apart from one the test changes. A survey keeps nothing; a pinned run keeps
// the pictures of the blocks chosen (src/ab-pin-visit.ts).
import sharp from 'sharp';
import type { PixelVerdict } from './ab-pin.js';

export const PIXEL_LIMITS = {
  /** Pictures are compared on a grid this many cells wide (and as tall as the first picture's shape, up to maxRows). */
  grid: 160,
  maxRows: 480,
  /** A cell differs when any colour differs by more than this (of 255): JPEG noise stays under it. */
  level: 24,
  /** A picture differs when more than this share of its cells differ (a badge on a few product cards is about 0.4%). */
  share: 0.002,
  /** Or when its size differs by more than this many CSS pixels either way. */
  sizePx: 4,
  /** Blocks pictured in each visit, in page order. */
  blocks: 30,
  /** Version 1's second pictures are taken at least this long after its first. */
  againMs: 5_000,
  /** Blocks described in the survey's table, for each test. */
  listed: 6,
};

/** A picture of a block: the file, and the block's size in CSS pixels. */
export type PixelShot = { file: string; width: number; height: number };

/** Two pictures compared: their sizes when they differ, the share of cells that differ, and where (CSS pixels of the first). */
export type PixelDiff = { size: [string, string] | null; share: number; box: { x: number; y: number; w: number; h: number } | null };

/** Cells of two same-sized raw pictures (`channels` bytes a cell) that differ by more than `level` on any channel. */
export function gridDiff(a: Buffer, b: Buffer, width: number, height: number, channels: number, level = PIXEL_LIMITS.level): { share: number; box: { x: number; y: number; w: number; h: number } | null } {
  const cells = width * height;
  if (!cells || a.length < cells * channels || b.length < cells * channels) return { share: 0, box: null };
  let n = 0;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      let off = false;
      for (let c = 0; c < channels && !off; c++) off = Math.abs(a[i + c] - b[i + c]) > level;
      if (!off) continue;
      n++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return { share: n / cells, box: n ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null };
}

/** Whether two pictures of a block look different (PIXEL_LIMITS.share, sizePx). */
export const differs = (d: PixelDiff | null): boolean => !!d && (d.size !== null || d.share > PIXEL_LIMITS.share);

/** Two pictures of a block compared on PIXEL_LIMITS.grid (see the top of this file). Throws when a file cannot be read. */
export async function pictureDiff(a: PixelShot, b: PixelShot): Promise<PixelDiff> {
  const near = (x: number, y: number) => Math.abs(x - y) <= PIXEL_LIMITS.sizePx;
  const size: [string, string] | null = near(a.width, b.width) && near(a.height, b.height) ? null : [`${a.width}x${a.height}`, `${b.width}x${b.height}`];
  const width = PIXEL_LIMITS.grid;
  const height = Math.max(1, Math.min(PIXEL_LIMITS.maxRows, Math.round((width * Math.max(1, a.height)) / Math.max(1, a.width))));
  const cells = (file: string) => sharp(file).resize({ width, height, fit: 'fill' }).removeAlpha().raw().toBuffer();
  const [pa, pb] = await Promise.all([cells(a.file), cells(b.file)]);
  const d = gridDiff(pa, pb, width, height, 3);
  const sx = a.width / width;
  const sy = a.height / height;
  const box = d.box ? { x: Math.round(d.box.x * sx), y: Math.round(d.box.y * sy), w: Math.round(d.box.w * sx), h: Math.round(d.box.h * sy) } : null;
  return { size, share: d.share, box };
}

/** One block of the capture, its pictures in each version compared with version 1's. */
export type PixelBlock = {
  index: number;
  typeHint: string;
  /** The block's text in the capture, to tell which it is. */
  text: string;
  /** Version k's picture against version 1's; null for version 1 and where either has none. */
  diffs: (PixelDiff | null)[];
  /** Version 1's picture against its second one, a few seconds later: the block changing on its own. */
  again: PixelDiff | null;
  /** Whether the reading (readLooks) found the block different between version 1 and version k. */
  seen: boolean[];
};

const pct = (share: number) => `${share >= 0.1 ? Math.round(share * 100) : (share * 100).toFixed(1)}%`;

/** How version k's picture differs from version 1's, in words. */
function diffWords(d: PixelDiff): string {
  const where = d.box ? `, at ${d.box.x},${d.box.y} ${d.box.w}x${d.box.h}` : '';
  if (d.size) return `is ${d.size[1]} where version 1 is ${d.size[0]} (${pct(d.share)} of the picture differs${where})`;
  return `differs in ${pct(d.share)} of the picture${where}`;
}

/**
 * The survey's line on a test's pictures (its "pictures" row): a verdict, which blocks look different between the
 * versions, whether the reading saw it, and whether the block changes on its own.
 * - unseen: a block looks different between versions, does not change on its own, and the reading saw no change in it.
 * - seen: blocks look different between versions and the reading saw each one.
 * - moving: only blocks that change on their own look different.
 * - same: no block looks different between the versions.
 * - not-compared: no two versions of any block were pictured.
 */
export function pixelRow(blocks: PixelBlock[]): { pixels: PixelVerdict; verdict: string; details: string[] } {
  const compared = blocks.filter((b) => b.diffs.some(Boolean));
  if (!compared.length) return { pixels: 'not-compared', verdict: 'not compared: no two versions of a block were pictured', details: [] };
  const moving = (b: PixelBlock) => differs(b.again);
  const changed = compared.filter((b) => b.diffs.some(differs));
  const real = changed.filter((b) => !moving(b));
  const missed = (b: PixelBlock) => b.diffs.some((d, k) => differs(d) && !b.seen[k]);
  const unseen = real.filter(missed);
  const pixels: PixelVerdict = unseen.length ? 'unseen' : real.length ? 'seen' : changed.length ? 'moving' : 'same';
  const verdict = {
    unseen: `${unseen.length} block(s) look different between the versions on screen and the reading saw no change`,
    seen: `${real.length} block(s) look different between the versions on screen, and the reading saw it`,
    moving: `only block(s) that change on their own look different (${changed.length})`,
    same: 'no block looks different between the versions on screen',
    'not-compared': '',
  }[pixels];
  const rank = (b: PixelBlock) => (moving(b) ? 2 : missed(b) ? 0 : 1);
  const details = [...changed].sort((a, b) => rank(a) - rank(b) || a.index - b.index).slice(0, PIXEL_LIMITS.listed).map((b) => {
    const text = b.text.replace(/\s+/g, ' ').trim().slice(0, 50);
    const how = b.diffs.flatMap((d, k) => (differs(d) ? [`version ${k + 1} ${diffWords(d!)}${b.seen[k] ? '' : ', the reading saw no change'}`] : []));
    return `block ${b.index} (${b.typeHint}${text ? `, "${text}"` : ''}): ${how.join('; ')}${moving(b) ? `; it changes on its own (${pct(b.again!.share)} a few seconds later)` : ''}`;
  });
  const still = compared.filter(moving).length;
  details.push(`${compared.length} block(s) compared${still ? `, ${still} of them change on their own` : ''}${changed.length > PIXEL_LIMITS.listed ? `; ${changed.length - PIXEL_LIMITS.listed} more look different` : ''}`);
  return { pixels, verdict, details };
}

/** A block's pictures, for choosing by them (choosePictured). */
export type PictureBlock = PixelBlock & {
  ref: string;
  /** The capture's own picture of the block against each version's; null where either has none. */
  capture: (PixelDiff | null)[];
  /** The block holds what the test says it changes (hinted), or what another live test changes (other): src/ab-pin.ts holdsHint. */
  hinted: boolean;
  other: boolean;
};

/**
 * The blocks a pinned test changes, chosen by their pictures when the reading sees no change in any (Ben, 9 Dec 2026:
 * Alya's badge, Aurabora's banner height, Magic Mind's stars), at most `blocks`, and the version the capture shows. A
 * block is chosen only when all of these hold:
 *   - a version's picture looks different from version 1's (differs);
 *   - it is no block that changes on its own: version 1's two pictures look the same, or the versions differ in size
 *     and version 1's size holds (a banner that grows with a slideshow inside it);
 *   - it holds no text or picture another live test changes, and when the test says what it changes, it holds that;
 *   - the capture's own picture of it looks like one version's (by size alone for a block that changes on its own), so a
 *     slideshow stilled on another slide in each visit is never taken for the test. Blocks that disagree on which
 *     version the capture shows are not taken together.
 * More than `unhinted` such blocks and a test that does not say what it changes: none, no telling which are its own.
 * `note` is null when no block looks different at all; otherwise it says why none was chosen.
 */
export function choosePictured(blocks: PictureBlock[], opts: { hints: boolean; blocks: number; unhinted: number }): { refs: string[]; dealt: number | null; note: string | null } {
  const none = (note: string | null) => ({ refs: [], dealt: null, note });
  const changed = blocks.filter((b) => b.diffs.some(differs));
  if (!changed.length) return none(null);
  const still = (b: PictureBlock) => !!b.again && !differs(b.again);
  const sized = (b: PictureBlock) => !!b.again && b.again.size === null && b.diffs.some((d) => differs(d) && !!d!.size);
  const like = (b: PictureBlock) => b.capture.flatMap((d, k) => (d && (still(b) ? !differs(d) : d.size === null) ? [k] : []));
  const steady = changed.filter((b) => still(b) || sized(b));
  const fair = steady.filter((b) => !b.other && (!opts.hints || b.hinted));
  const known = fair.filter((b) => like(b).length > 0).sort((a, b) => a.index - b.index);
  if (!known.length) {
    const why = [
      changed.length > steady.length && `${changed.length - steady.length} change on their own`,
      steady.length > fair.length && `${steady.length - fair.length} ${opts.hints ? "hold nothing the test says it changes, or hold what another test changes" : 'hold what another test changes'}`,
      fair.length > known.length && `${fair.length - known.length} look like no version in the capture`,
    ].filter(Boolean);
    return none(`on screen ${changed.length} block(s) look different between the versions: ${why.join(', ')}`);
  }
  if (!opts.hints && known.length > opts.unhinted) return none(`on screen ${known.length} blocks look different between the versions and the test does not say which are its own: left alone`);
  const refs: string[] = [];
  let dealt = new Set(like(known[0]));
  for (const b of known) {
    if (refs.length >= opts.blocks) break;
    const both = new Set(like(b).filter((k) => dealt.has(k)));
    if (!both.size) continue;
    dealt = both;
    refs.push(b.ref);
  }
  return { refs, dealt: dealt.size === 1 ? [...dealt][0] : null, note: null };
}
