// What a review is about: one block, a full page, or a whole site (block_reviews.about, migration 0050). Shown the
// same way on every review panel, on each retake that waits and on each line of a review's history, so nobody sends a
// page for a retake thinking it was a block, or the other way round. The same word goes to the LLMs that read the reviews.

import type { ReactNode } from "react";
import { FileText, Globe, SquareDashed } from "lucide-react";
import { ABOUT_LABEL, type ReviewAbout } from "@/lib/review-rules";
import { cn } from "@/lib/utils";

const LOOK: Record<ReviewAbout, { icon: typeof FileText; className: string }> = {
  block: { icon: SquareDashed, className: "bg-primary/12 text-primary" },
  page: { icon: FileText, className: "bg-foreground text-background" },
  site: { icon: Globe, className: "bg-background text-foreground ring-1 ring-foreground ring-inset" },
};

/** The pill: Block, Full page or Whole site. */
export function AboutBadge({ about, className }: { about: ReviewAbout; className?: string }) {
  const { icon: Icon, className: look } = LOOK[about];
  return (
    <span className={cn("inline-flex w-fit shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", look, className)}>
      <Icon className="size-3" aria-hidden /> {ABOUT_LABEL[about]}
    </span>
  );
}

const SAYS: Record<ReviewAbout, string> = {
  block: "You are reviewing one block, not its page.",
  page: "You are reviewing the full page, not one block.",
  site: "You are reviewing the whole site: every page of it.",
};

/** The line at the top of a review panel: what is being reviewed, in a pill and a sentence. `children` add to the sentence. */
export function ReviewingAbout({ about, children, className }: { about: ReviewAbout; children?: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[12px] text-pretty", className)}>
      <AboutBadge about={about} />
      <span className="min-w-0 flex-1 pt-px">
        <span className="font-medium">{SAYS[about]}</span>
        {children && <span className="text-muted-foreground"> {children}</span>}
      </span>
    </p>
  );
}
