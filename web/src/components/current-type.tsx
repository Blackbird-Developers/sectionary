import { cn } from "@/lib/utils";
import { isUnnamed, labelFor } from "@/lib/blocks";
import type { ReviewRecord } from "@/lib/review-rules";

/** What a review panel knows about a block's type: the Blimp type (null until tagged), the crawler's own name for it, and whose the type is. */
export type TypeNow = { blockType: string | null; typeHint: string; tagSource: "ai" | "manual"; setBy: string | null };

/**
 * Who set the type a block has now, from its reviews (newest first): the person who applied the
 * correction to this type. Null when no review says (a type the tagger gave, or one carried over
 * from an earlier capture).
 */
export function typeSetBy(reviews: ReviewRecord[], blockType: string | null): string | null {
  if (!blockType) return null;
  const set = reviews.find((r) => r.action === "retag" && r.status === "applied" && r.proposedType === blockType);
  return set ? (set.resolvedBy ?? set.reviewer.label) : null;
}

/**
 * "Current type: Hero, set by the tagger", or that there is none yet with the crawler's name for
 * the block said as a hint, so that name is never read as a Blimp type.
 */
export function CurrentType({ now, className }: { now: TypeNow; className?: string }) {
  if (!now.blockType)
    return (
      <p className={cn("text-pretty", className)}>
        <span className="text-muted-foreground">Current type:</span> <span className="font-medium">none yet</span>
        <span className="text-muted-foreground">
          . {isUnnamed(now.typeHint) ? "The crawler gave it no name." : <>The crawler called it: {labelFor(now.typeHint)}</>}
        </span>
      </p>
    );
  return (
    <p className={cn("text-pretty", className)}>
      <span className="text-muted-foreground">Current type:</span> <span className="font-medium">{labelFor(now.blockType)}</span>
      <span className="text-muted-foreground">
        {now.tagSource === "manual" ? `, set by ${now.setBy ?? "a person"} and kept from the tagger` : ", set by the tagger"}
      </span>
    </p>
  );
}
