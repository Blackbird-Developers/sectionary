// The picture of a whole page, taken in parts and joined (Ben, 16 Dec 2026: reMarkable's home page came out with
// page-coloured holes over its hero while the hero's own picture was fine).
//
// Chrome paints a page in tiles and only has memory for so many of them. One shot of a long page at double sharpness
// asks for more than fit, and Chrome does not say so: it hands over the picture with the missing tiles in the page's
// own background colour. Taking it again gives the same holes. On reMarkable every desktop picture above about
// 19,000 pixels had them; a page with more layers of its own gets there sooner. A shot of at most PAGE_PICTURE.part
// CSS pixels never asks for that many. (Chrome has a second limit at 16,384 pixels, where some shots start again from
// the top of the page; parts stay far below that one too.)
//
// A shot asked for right after another may come too early as well: the browser is still putting the page back from the
// last one, and hands over the next part before it has painted it, nearly all in the page's colour. Measured on 16 Dec
// 2026 in Chromium: 37 of 108 parts with three pages at once, none after a pause of two frames (betweenShots). Chrome,
// which the crawler uses in AWS, gave none in 288 either way.
//
// The parts are cut where a block begins when one begins near enough, so something that moves between two shots (a
// ticker, a countdown) is whole in one of them.
//
// Where each block sits is measured with the picture: a list that loaded late pushes what is under it down, and the
// screens draw the blocks' edges over this picture (Incoming, the history view).
import type { Page } from 'playwright';
import sharp, { type OverlayOptions } from 'sharp';

export const PAGE_PICTURE = {
  /** The most of the page one shot takes, in CSS pixels. */
  part: 2000,
  /** A part is never cut shorter than this to end where a block begins. */
  least: 1000,
  /** A page whose blocks moved or whose height changed while its parts were taken is taken this many times at most. */
  tries: 2,
} as const;

export type Part = { top: number; height: number };
export type Place = { top: number; height: number };

/** The parts of a page `height` tall, top to bottom, without a gap: each ends where a block begins (`tops`) when one does between `least` and `part`. */
export function partsOf(height: number, tops: readonly number[] = [], part: number = PAGE_PICTURE.part, least: number = PAGE_PICTURE.least): Part[] {
  const parts: Part[] = [];
  for (let y = 0; y < height; ) {
    let end = Math.min(y + part, height);
    if (end < height) {
      const starts = tops.filter((t) => Number.isInteger(t) && t >= y + least && t <= end);
      if (starts.length) end = Math.max(...starts);
    }
    parts.push({ top: y, height: end - y });
    y = end;
  }
  return parts;
}

/** Runs in the page: how tall it is, and where each block sits from the top of the page. */
function measure(refs: string[]): { height: number; places: Record<string, { top: number; height: number }>; sides: Record<string, { left: number; width: number }> } {
  const places: Record<string, { top: number; height: number }> = {};
  const sides: Record<string, { left: number; width: number }> = {};
  for (const ref of refs) {
    const el = document.querySelector(`[data-secref="${ref}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    // As in collectBlocks (src/page-script.ts): a pinned element sits where the screen is.
    const top = Math.round(getComputedStyle(el).position === 'fixed' ? r.top : r.top + window.scrollY);
    if (r.width > 0 && r.height > 0) {
      places[ref] = { top, height: Math.round(r.height) };
      sides[ref] = { left: Math.round(r.left + window.scrollX), width: Math.round(r.width) };
    }
  }
  return { height: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0), places, sides };
}

/** Whether the page is laid out differently from a moment ago: another height, or a block somewhere else. */
export function moved(a: { height: number; places: Record<string, Place> }, b: { height: number; places: Record<string, Place> }): boolean {
  if (Math.abs(a.height - b.height) > 2) return true;
  return Object.entries(a.places).some(([ref, p]) => !b.places[ref] || Math.abs(b.places[ref].top - p.top) > 2);
}

/** Lets the page draw two frames, so it is back from the last shot before the next. Never waits long: a page may have stopped its own frames. */
async function betweenShots(page: Page): Promise<void> {
  const frames = page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))).catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([frames, new Promise<void>((done) => { timer = setTimeout(done, 500); })]);
  clearTimeout(timer);
}

let joining: Promise<unknown> = Promise.resolve();

/** Work on a whole page's picture, one page at a time: the tallest (65,000 pixels) takes over 1 GB while it is joined, and stores are captured side by side. */
export function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const mine = joining.then(work);
  joining = mine.catch(() => {});
  return mine;
}

export type PagePicture = {
  /** How much of the page the picture shows, in CSS pixels. */
  height: number;
  /** Where each block sits on it, by data-secref. A block that is gone or folded away has none. */
  places: Record<string, Place>;
  /** Where each of those blocks begins from the left of the page and how wide it is (src/picture-repair.ts). Kept apart from `places`, which the capture writes down as it is. */
  sides: Record<string, { left: number; width: number }>;
};

/**
 * Takes the whole page, `width` CSS pixels wide, into one JPEG at `path`. The page must be as it should show: at its
 * top, with what floats over it hidden. Throws when it cannot be taken.
 * Always clipped to the viewport's width: a full-page shot is as wide as the document scrolls, so one marquee or
 * slider sticking out to the right (vegamour.com, 3 Dec 2026: 6754px wide instead of 2880) shrank the page into the
 * left of a mostly empty picture.
 */
export async function takePagePicture(
  page: Page,
  o: { path: string; width: number; scale: number; least: number; most: number; quality: number; refs: string[] },
): Promise<PagePicture> {
  for (let tryNo = 1; ; tryNo++) {
    const last = tryNo >= PAGE_PICTURE.tries;
    const at = await page.evaluate(measure, o.refs);
    const height = Math.min(Math.max(at.height, o.least), o.most);
    const shots: OverlayOptions[] = [];
    try {
      for (const p of partsOf(height, Object.values(at.places).map((b) => b.top))) {
        await betweenShots(page);
        // Moving parts stand still at their start, as in the blocks' own pictures, so two shots of one ticker meet.
        const input = await page.screenshot({ fullPage: true, type: 'png', animations: 'disabled', clip: { x: 0, y: p.top, width: o.width, height: p.height } });
        shots.push({ input, left: 0, top: Math.round(p.top * o.scale) });
      }
      if (!last && moved(at, await page.evaluate(measure, o.refs))) continue;
    } catch (e) {
      // A page that became shorter while it was taken has no such part any more.
      if (last) throw e;
      continue;
    }
    const size = { width: Math.round(o.width * o.scale), height: Math.round(height * o.scale) };
    await oneAtATime(() => sharp({ create: { ...size, channels: 3, background: '#ffffff' }, limitInputPixels: false }).composite(shots).jpeg({ quality: o.quality }).toFile(o.path));
    return { height, places: at.places, sides: at.sides };
  }
}
