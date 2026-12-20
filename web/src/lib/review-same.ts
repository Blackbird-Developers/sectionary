/**
 * "Same as previous": the type a reviewer last set by hand, offered on the next block of the same page.
 *
 * A page cut into many of the same thing (product cards, tiles) gets the same correction many times. The
 * panel remembers the last one and offers it with one key. It never applies itself: the reviewer sees it
 * filled in and presses Submit, so each block is still looked at and gets a review of its own.
 */

/** What the last correction left a block as, and where it was. */
export type LastFix = { pageUrl: string; viewport: string; type: string; layout?: string | null; also?: string[] };

/** The block the offer is for. `layout` and `alsoTypes` are undefined where those fields are off. */
export type SameTarget = { pageUrl: string; viewport: string; blockType: string | null; layout?: string | null; alsoTypes?: string[] };

export type SameOffer = { type: string; layout?: string | null; also?: string[] };

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * The correction to offer for `block`, or null: only on the same page and viewport as the last one, and only
 * when it would change something. Layout and "also" types are carried only where the block has those fields.
 */
export function sameAsLast(last: LastFix | null, block: SameTarget): SameOffer | null {
  if (!last || last.pageUrl !== block.pageUrl || last.viewport !== block.viewport) return null;
  const offer: SameOffer = { type: last.type };
  if (block.layout !== undefined && last.layout !== undefined) offer.layout = last.layout;
  if (block.alsoTypes !== undefined && last.also !== undefined) offer.also = last.also.filter((t) => t !== last.type);
  const changes = block.blockType !== offer.type
    || (offer.layout !== undefined && (block.layout ?? null) !== (offer.layout ?? null))
    || (offer.also !== undefined && !sameList(block.alsoTypes ?? [], offer.also));
  return changes ? offer : null;
}
