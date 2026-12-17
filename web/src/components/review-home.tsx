"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { MyDayCard } from "@/components/review-day";
import { RetakeWatcher } from "@/components/retake-watcher";
import { stepCards, useReviewNumbers } from "@/components/review-frame";
import { cn } from "@/lib/utils";
import { abTile, AREA_ORDER, AREAS, blocksTile, designTile, incomingTile, mineTile, sitesTile, STEP_ORDER, type ReviewArea, type StepCard } from "@/lib/review-steps";

/**
 * /review: pick what to review (lib/review-steps.ts). Six tiles (AREA_ORDER), each with how much waits in it and
 * what to do next; each opens its own screen, with a way back here. Blocks has no tile: a block is reviewed from
 * inside its site's review, or in Fix blocks, a tab of Sites. Incoming (new captures to approve) and Retakes have their own.
 */
export function ReviewHome({ day = false }: { day?: boolean }) {
  const numbers = useReviewNumbers(true);
  const steps = stepCards(numbers);
  const failedTile = (key: string, card: StepCard): StepCard => (card.loading && numbers.failed.has(key) ? { count: null, sub: "", next: "The number could not be loaded.", act: false } : card);
  const tiles: Record<ReviewArea, StepCard> = {
    blocks: blocksTile(STEP_ORDER.map((k) => steps[k])),
    incoming: incomingTile(steps.incoming),
    sites: failedTile("sites", sitesTile(numbers.sites && numbers.counts ? { open: numbers.sites.open, blocks: numbers.counts.open + numbers.counts["ai-unsure"] } : null)),
    retakes: failedTile("counts", steps.retakes),
    ab: failedTile("ab", abTile(numbers.ab ? { open: numbers.ab.open, all: numbers.ab.all } : null)),
    design: failedTile("design", designTile(numbers.design ? { rate: numbers.design.rate, second: numbers.design.second, settle: numbers.design.settle } : null)),
    mine: failedTile("mine", mineTile(numbers.mine)),
  };
  return (
    <div className="flex flex-col gap-4 py-2">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">Review</h1>
        <p className="text-[13px] text-muted-foreground">Pick what to review. Each one has its own steps and a way back here.</p>
      </header>
      {day && <MyDayCard />}
      <ul className="grid gap-3 sm:grid-cols-2">
        {AREA_ORDER.map((area) => (
          <li key={area} className="flex">
            <Tile area={area} card={tiles[area]} />
          </li>
        ))}
      </ul>
      <p className="text-[13px] text-muted-foreground">
        Someone wrote in to see or delete their data?{" "}
        <Link href="/review/accounts" className="text-link underline-offset-4 hover:underline">Accounts</Link>
      </p>
      <p className="text-[13px] text-muted-foreground">
        A store owner asked us to remove their store?{" "}
        <Link href="/review/removals" className="text-link underline-offset-4 hover:underline">Store removals</Link>
      </p>
      {/* Instant retakes (migration 0035): a toast when one is done, wherever in Review you are. */}
      <RetakeWatcher />
    </div>
  );
}

function Tile({ area, card }: { area: ReviewArea; card: StepCard }) {
  const a = AREAS[area];
  return (
    <Link
      href={a.href}
      className="group flex w-full flex-col gap-1 rounded-xl border bg-card px-4 py-3.5 outline-none transition-colors duration-150 hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[16px] font-bold tracking-[-0.01em]">{a.title}</span>
        {card.loading ? (
          <span className="shimmer h-7 w-12 rounded-md bg-muted" aria-busy />
        ) : (
          card.count !== null && <span className="font-heading text-[26px] leading-tight font-extrabold tabular-nums tracking-[-0.03em]">{card.count.toLocaleString("en-GB")}</span>
        )}
      </span>
      <span className="text-[13px] text-pretty text-muted-foreground">{a.tile}</span>
      <span className="mt-1 flex items-center justify-between gap-2">
        <span className={cn("text-[12px] font-medium text-pretty", card.act ? "text-link" : "text-muted-foreground")}>{card.next}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
      </span>
    </Link>
  );
}
