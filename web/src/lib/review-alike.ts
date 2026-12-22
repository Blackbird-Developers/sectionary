// "Keep all like this": which blocks of a page may be kept together with the one being reviewed (server/reviews.ts
// alikeOf, and the strip of them in the review panel). A collection page cut into fifty product cards is fifty reviews
// of the same section; this is the rule that says which of them are the same enough to share one decision.
//
// Narrow on purpose: the same section type, next to each other on the page with nothing else between, and about the
// same height. Anything else is left for a review of its own.

/** One block of a page, in the order it sits on it (one viewport). */
export type AlikeBlock = {
  id: string;
  /** Its section type, a "-part" taken as its section (as the wall does). */
  section: string;
  height: number;
  /** It can take a copied Keep: on the wall, nothing waiting on it, and not already reviewed by this person. */
  free: boolean;
};

/** How far a block's height may be from the reviewed one's and still count as the same: a quarter either way. */
export const ALIKE_HEIGHT = 0.25;
/** More than this are left for another go. */
export const ALIKE_MAX = 200;

/**
 * The blocks that may be kept with `sourceId`, in page order, without it. They sit in the unbroken run of its section
 * type around it (a block of another type ends the run), are within ALIKE_HEIGHT of its height, and are free. A block
 * in the run that is not free, or is a different size, is left out and does not end the run.
 */
export function alikeRun(blocks: readonly AlikeBlock[], sourceId: string): string[] {
  const at = blocks.findIndex((b) => b.id === sourceId);
  if (at < 0) return [];
  const source = blocks[at];
  if (!(source.height > 0)) return [];
  let from = at, to = at;
  while (from > 0 && blocks[from - 1].section === source.section) from--;
  while (to < blocks.length - 1 && blocks[to + 1].section === source.section) to++;
  return blocks.slice(from, to + 1)
    .filter((b) => b.id !== source.id && b.free && Math.abs(b.height - source.height) <= source.height * ALIKE_HEIGHT)
    .map((b) => b.id)
    .slice(0, ALIKE_MAX);
}
