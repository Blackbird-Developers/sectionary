"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, LoaderCircle } from "lucide-react";
import { waitingPages } from "@/components/later-retakes";
import { RetakeWatcher, useRetakeStatus } from "@/components/retake-watcher";
import { cn } from "@/lib/utils";
import { incomingApi, type IncomingSummary } from "@/lib/incoming";
import { reviewApi, siteReviewApi, type QueueAges, type QueueCounts, type SiteQueueCounts } from "@/lib/reviews";
import { designReviewApi, type DesignQueueCounts } from "@/lib/design-review";
import { abReviewApi, type AbReviewCounts } from "@/lib/ab-review";
import { isActive } from "@/lib/retake-progress";
import {
  AREAS, fixCard, incomingCard, learnedCard, retakesCard, STEP_ORDER, STEPS, type BlockStep, type ReviewArea, type StepCard,
} from "@/lib/review-steps";

/**
 * The frame of every Review screen but the home (lib/review-steps.ts): a way back to the Review home, what the area
 * is, and for Blocks the four steps as cards, each with how much waits in it and what to do next, then what the
 * step is for and where each decision in it sends things. It also keeps the retakes watched (their toasts), once
 * per screen.
 */

const CHANGED = "blimp:review-changed";

/** A decision was made: the step cards ask their numbers again, a moment later. */
export function pokeReviewSteps() {
  window.dispatchEvent(new Event(CHANGED));
}

export type ReviewNumbers = {
  incoming: IncomingSummary | null;
  counts: QueueCounts | null;
  ages: QueueAges | null;
  sites: SiteQueueCounts | null;
  design: DesignQueueCounts | null;
  /** The A/B tests review: tests to decide, and every live test. */
  ab: AbReviewCounts | null;
  mine: number | null;
  /** Pages left in Retakes to start: they wait for Start all. */
  later: number;
  /** Retake jobs on their way in AWS now; null before the watcher's first answer. */
  running: number | null;
  /** Pages whose retake failed and waits for Try again. */
  stuck: number;
  /** Which numbers could not be had. */
  failed: ReadonlySet<string>;
};

/**
 * The numbers the step cards and the Review home show: on arrival, a moment after each decision (pokeReviewSteps),
 * when the tab comes back to the front, and when a retake starts or ends. `all` adds Sites, A/B tests, Rate design
 * and My reviews (the home's tiles). A failure keeps the numbers already shown.
 */
export function useReviewNumbers(all = false): ReviewNumbers {
  const [incoming, setIncoming] = useState<IncomingSummary | null>(null);
  const [counts, setCounts] = useState<{ counts: QueueCounts; ages: QueueAges | null } | null>(null);
  const [sites, setSites] = useState<SiteQueueCounts | null>(null);
  const [design, setDesign] = useState<DesignQueueCounts | null>(null);
  const [ab, setAb] = useState<AbReviewCounts | null>(null);
  const [mine, setMine] = useState<number | null>(null);
  const [later, setLater] = useState(0);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const status = useRetakeStatus();
  const running = status ? status.jobs.filter((j) => isActive(j.state)).length : null;
  // Failed, and nothing tries them again by itself: they need a person as the ones whose tries ran out do.
  const stuck = status ? status.jobs.filter((j) => j.again).length : 0;

  const load = useCallback(() => {
    const ok = (key: string) => setFailed((f) => (f.has(key) ? new Set([...f].filter((k) => k !== key)) : f));
    const fail = (key: string) => () => setFailed((f) => new Set(f).add(key));
    incomingApi.summary().then((s) => {
      setIncoming(s);
      ok("incoming");
    }, fail("incoming"));
    reviewApi.counts().then((r) => {
      setCounts({ counts: r.counts, ages: r.ages ?? null });
      ok("counts");
    }, fail("counts"));
    // Without it the card only says less, so a failure is not shown.
    reviewApi.later().then((r) => setLater(waitingPages(r)), () => {});
    if (!all) return;
    siteReviewApi.counts().then((c) => {
      setSites(c);
      ok("sites");
    }, fail("sites"));
    designReviewApi.counts().then((c) => {
      setDesign(c);
      ok("design");
    }, fail("design"));
    abReviewApi.counts().then((c) => {
      setAb(c);
      ok("ab");
    }, fail("ab"));
    reviewApi.mine().then((r) => {
      setMine(r.total);
      ok("mine");
    }, fail("mine"));
  }, [all]);

  const timer = useRef(0);
  useEffect(() => {
    const soon = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(load, 700);
    };
    const onVisible = () => document.visibilityState === "visible" && load();
    load();
    window.addEventListener(CHANGED, soon);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener(CHANGED, soon);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  // A retake that starts takes a page out of Incoming's way; one that ends brings a page back to it.
  const lastRunning = useRef<number | null>(null);
  useEffect(() => {
    if (running === null) return;
    if (lastRunning.current !== null && lastRunning.current !== running) {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(load, 700);
    }
    lastRunning.current = running;
  }, [running, load]);

  return { incoming, counts: counts?.counts ?? null, ages: counts?.ages ?? null, sites, design, ab, mine, later, running, stuck, failed };
}

const COULD_NOT: StepCard = { count: null, sub: "The number could not be loaded.", next: "", act: false };

/** The four step cards from the numbers. */
export function stepCards(n: ReviewNumbers): Record<BlockStep, StepCard> {
  const or = (key: string, card: StepCard) => (card.loading && n.failed.has(key) ? COULD_NOT : card);
  return {
    incoming: or("incoming", incomingCard(n.incoming)),
    blocks: or("counts", fixCard(n.counts ? { open: n.counts.open, unsure: n.counts["ai-unsure"] } : null)),
    retakes: or(
      "counts",
      retakesCard(n.counts && n.ages && n.running !== null ? { running: n.running, waiting: n.counts.retakes, needs: (n.ages.retakesNeedPerson ?? 0) + n.stuck, later: n.later } : null),
    ),
    learned: learnedCard(),
  };
}

export function ReviewFrame({ area, step, children }: { area: ReviewArea; step?: BlockStep; children: React.ReactNode }) {
  const a = AREAS[area];
  return (
    <div className="flex flex-col gap-4 py-2">
      <header className="flex flex-col gap-1">
        <Link
          href="/review"
          className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> Back to Review
        </Link>
        <h1 className="font-heading text-[22px] font-extrabold tracking-[-0.03em]">{a.title}</h1>
        <p className="text-[13px] text-muted-foreground">{a.about}</p>
      </header>
      {area === "blocks" && step && (
        <>
          <StepStrip current={step} />
          <StepHead step={step} />
        </>
      )}
      {/* Fix blocks is a tab of Sites, and Retakes an area of its own: what the step is for, without the four steps. */}
      {area === "sites" && <SitesTabs current={step === "blocks" ? "blocks" : "sites"} />}
      {area !== "blocks" && step && (
        <div className="flex flex-col gap-2">
          <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">{STEPS[step].about}</p>
          <Flows step={step} />
        </div>
      )}
      {children}
      {/* Instant retakes (migration 0035): how each page's retake is getting on, and a toast when one is done. */}
      <RetakeWatcher />
    </div>
  );
}

function StepStrip({ current }: { current: BlockStep }) {
  const numbers = useReviewNumbers();
  const cards = stepCards(numbers);
  return (
    <nav aria-label="Steps" className="-mx-1 overflow-x-auto px-1 pb-1">
      <ol className="grid min-w-[720px] grid-cols-4 gap-3">
        {STEP_ORDER.map((key, i) => (
          <li key={key} className="relative flex">
            <StepCardLink step={key} card={cards[key]} on={key === current} spin={key === "retakes" && (numbers.running ?? 0) > 0} />
            {i < STEP_ORDER.length - 1 && (
              <ArrowRight className="absolute top-1/2 -right-[13px] z-10 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function StepCardLink({ step, card, on, spin }: { step: BlockStep; card: StepCard; on: boolean; spin: boolean }) {
  const s = STEPS[step];
  return (
    <Link
      href={s.href}
      aria-current={on ? "step" : undefined}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-xl border px-3.5 py-3 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary bg-primary/8" : "bg-card hover:border-foreground/25",
      )}
    >
      <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Step {s.num}</span>
      <span className="flex items-center gap-1.5 text-[14px] font-semibold">
        {s.name}
        {spin && <LoaderCircle className="size-3.5 animate-spin text-primary motion-reduce:animate-none" aria-label="A retake is running" />}
      </span>
      {card.loading ? (
        <span className="shimmer my-1 h-7 w-12 rounded-md bg-muted" aria-busy />
      ) : (
        card.count !== null && <span className="font-heading text-[26px] leading-tight font-extrabold tabular-nums tracking-[-0.03em]">{card.count.toLocaleString("en-GB")}</span>
      )}
      <span className="text-[12px] text-pretty text-muted-foreground">{card.sub}</span>
      {card.next && <span className={cn("mt-1 text-[12px] font-medium text-pretty", card.act ? "text-link" : "text-muted-foreground")}>{card.next}</span>}
    </Link>
  );
}

function StepHead({ step }: { step: BlockStep }) {
  const s = STEPS[step];
  return (
    <section aria-label={`Step ${s.num}`} className="flex flex-col gap-2">
      <h2 className="text-[16px] font-bold tracking-[-0.01em]">
        Step {s.num} · {s.name}: {s.title.charAt(0).toLowerCase() + s.title.slice(1)}
      </h2>
      <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">{s.about}</p>
      <Flows step={step} />
    </section>
  );
}

/** Where each decision of a step sends things. */
function Flows({ step }: { step: BlockStep }) {
  return (
    <ul aria-label="Where it goes next" className="flex flex-wrap gap-1.5">
      {STEPS[step].flows.map((f) => (
        <li key={f.what} className="inline-flex h-7 items-center gap-1.5 rounded-full border bg-card px-2.5 text-[12px]">
          <span className="font-medium">{f.what}</span>
          <ArrowRight className="size-3 text-muted-foreground" aria-hidden />
          <span className="text-muted-foreground">{f.goes}</span>
        </li>
      ))}
    </ul>
  );
}

/** Step 4's two screens: what the review learner learned, and Blimp's own model. */
export function LearnedTabs({ current }: { current: "lessons" | "model" }) {
  return (
    <nav aria-label="Learned" className="flex gap-5 border-b">
      <Tab on={current === "lessons"} href="/review/lessons">What the learner learned</Tab>
      <Tab on={current === "model"} href="/review/model">Blimp’s model</Tab>
    </nav>
  );
}

/** Sites' two screens: whole stores, and the flagged blocks of all of them, with how many of each wait for a decision. */
function SitesTabs({ current }: { current: "sites" | "blocks" }) {
  const { counts } = useReviewNumbers();
  const blocks = counts ? counts.open + counts["ai-unsure"] : 0;
  return (
    <nav aria-label="Sites" className="flex gap-5 border-b">
      <Tab on={current === "sites"} href="/review/sites">Sites</Tab>
      <Tab on={current === "blocks"} href="/review/blocks">
        Fix blocks
        {blocks > 0 && <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">{blocks.toLocaleString("en-GB")}</span>}
      </Tab>
    </nav>
  );
}

function Tab({ on, href, children }: { on: boolean; href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={on ? "page" : undefined}
      className={cn(
        "-mb-px h-9 border-b-2 text-[14px] leading-9 font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}
