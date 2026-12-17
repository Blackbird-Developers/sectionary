"use client";

// When a page retake starts (migration 0047): the step every review panel shows when what it is about to do opens
// a page retake, by choice (Retake) or by the hide rules (lib/review-rules.ts, hideChecks: a page-fault issue, or a
// block taller than half its page). Now, later (Retakes on Review: Start all, or 02:00 UTC), or,
// for the retake a hide would open by itself, not at all.

import { Clock, EyeOff, RotateCcw } from "lucide-react";
import { ChoiceCard, type GuideStep } from "@/components/review-step-guide";
import { hideChecks, type ReviewAbout } from "@/lib/review-rules";
import type { RetakeWhen } from "@/lib/reviews";

/**
 * Why a hide would also retake the page, in words, or null when it would not: the server's own rule, run here so the
 * panel says so before Submit. `pageHeight` null (not known) leaves out the "taller than half its page" part.
 */
export function autoRetakeReason(of: { host: string; issue: string | null; blockHeight: number; pageHeight: number | null; pageType?: string | null }): string | null {
  const cause = hideChecks({ host: of.host, issue: of.issue, blockHeight: of.blockHeight, pageHeight: of.pageHeight, storeKeepsOthers: true, pageType: of.pageType ?? undefined }).find((c) => c.opensRetake);
  return cause ? cause.message.replace(/\s*The block is hidden for now and a retake of it is opened\.$/, "") : null;
}

/** The choices: Now, Later, and (`none`, for a hide's own retake) Don't retake. `keys` shows N, L and D on them. */
export function RetakeWhenChoices({ value, onChange, none, keys = false, pages = 1 }: {
  value: RetakeWhen | null; onChange: (when: RetakeWhen) => void; none?: boolean; keys?: boolean;
  /** How many pages the retake takes, for the time it says. */
  pages?: number;
}) {
  return (
    <div role="radiogroup" aria-label="When to retake" className="grid gap-2">
      <ChoiceCard on={value === "now"} onClick={() => onChange("now")} icon={<RotateCcw />} kbd={keys ? "N" : undefined} title="Now"
        about={pages > 1 ? `Starts within seconds, in AWS. About a minute a page after the first few.` : "Starts within seconds, in AWS. Takes about 4 minutes."} />
      <ChoiceCard on={value === "later"} onClick={() => onChange("later")} icon={<Clock />} kbd={keys ? "L" : undefined} title="Later, with others"
        about="Waits in Retakes on Review. Someone presses Start all, or it starts by itself at 02:00 UTC." />
      {none && (
        <ChoiceCard on={value === "none"} onClick={() => onChange("none")} icon={<EyeOff />} kbd={keys ? "D" : undefined} title="Don’t retake" about="Only hide. The page stays as it was captured." />
      )}
    </div>
  );
}

const TITLE: Record<ReviewAbout, string> = {
  block: "When should this block be retaken?", page: "When should the full page be retaken?", site: "When should the whole site be retaken?",
};
/** What the retake is for, and what the crawler does: it captures pages, so a block is retaken with its page. */
const WHAT: Record<ReviewAbout, string> = {
  block: "This retake is for this block. The crawler captures its page again to fix it.",
  page: "This retake is for the full page, not one block.",
  site: "This retake is for the whole site, not one page or block.",
};

/** The step itself, for a StepGuide. `about`: what the retake is asked for. */
export function retakeWhenStep({ about, value, onChange, none, keys, pages, hint }: {
  about: ReviewAbout; value: RetakeWhen | null; onChange: (when: RetakeWhen) => void; none?: boolean; keys?: boolean; pages?: number; hint?: string;
}): GuideStep {
  return {
    key: "when",
    title: TITLE[about],
    state: value ? "done" : "needed",
    hint: `${hint ? `${hint} ` : ""}${WHAT[about]}`,
    body: <RetakeWhenChoices value={value} onChange={onChange} none={none} keys={keys} pages={pages} />,
  };
}
