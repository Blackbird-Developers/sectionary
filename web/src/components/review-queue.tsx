"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, Crop, ExternalLink, EyeOff, RotateCcw, SlidersHorizontal, Tag, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { BlockCard } from "@/components/block-card";
import { BlockImage } from "@/components/sharp-image";
import { useWidth } from "@/lib/use-width";
import { RetagPicker, ReviewLine } from "@/components/flag-control";
import { SiteQueue } from "@/components/site-review-queue";
import { DesignRateQueue } from "@/components/design-rate-queue";
import { pokeRetakes, RetakeProgress, RetakeWatcher } from "@/components/retake-watcher";
import { SiteReviewLine } from "@/components/site-flag";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { labelFor, PAGE_TYPE_LABEL, shotsOf } from "@/lib/blocks";
import {
  ACTION_LABEL, ELEMENT_ISSUES, elementIssueLabel, elementLabel, ELEMENTS, isFlowPage, isIssue, ISSUES, issueLabel, MAX_REGIONS, PAGE_ISSUES, retakeOpened, RULE_LIMITS, SCREEN_HEIGHT, STATUS_LABEL,
  type Issue, type ReviewRecord, type ReviewRegion, type SiteReviewRecord,
} from "@/lib/review-rules";
import { reviewApi, ReviewApiError, setFlagged, setKnownType, siteReviewApi, type Neighbour, type QueueAges, type QueueCounts, type QueueItem, type QueueSource, type ReviewListItem, type ReviewOutcome } from "@/lib/reviews";

/**
 * /review · the staff queue. A pile is a wall of cards, like the Blocks page: the reviewer sees
 * what is waiting at a glance and opens the one they want. Opening a card shows that block large,
 * between the blocks cut above and below it on its page (so a bad cut shows), with its decision
 * beside it; the arrows go on to the next card of the pile without going back to the wall. In the
 * open view everything is on the keyboard:
 *
 *   H hide from the wall · K keep (brings a hidden one back) · R retake the page
 *   T correct the type (type to search, Enter to set) · 1 to 9 what is wrong
 *   S the whole section for the store · C comment
 *   M mark a part of the block (drag over it; the decision carries the marks)
 *   arrows move · Z undo the last decision
 *
 * A marked part is a box drawn over the screenshot. First it is named: what kind of element it is
 * (a button, a badge, a label…), from one closed list. Only when something is wrong with it does it
 * also say what (blank, cut off, broken…) and why. It is stored on the review
 * (block_reviews.regions) and read back by the MCP review tools, so an agent sees what a person
 * looked at and what they called it, not only the verdict.
 *
 * The Sites tab is the same queue for whole stores (components/site-review-queue.tsx). The Rate
 * design tab rates how good each store's design is (components/design-rate-queue.tsx).
 *
 * A hide here only takes the block off the wall; it stays on its page. A block whose page is wrong
 * gets a page retake (the server opens one when a blank or whole-page block is hidden).
 */

/** The piles, in the order they are worked: what needs a decision first, then the two big ones to browse, then what waits for the crawler. */
const PILES: { key: QueueSource; label: string; about: string; empty: string }[] = [
  {
    key: "open", label: "Flagged",
    about: "Blocks someone flagged on the wall (one press of the flag) and left there for a decision, and blocks a capture rule suspects: blank, a whole page cut as one block, or an empty strip. A rule’s flag hides nothing, and says what the rule measured. Hide it, keep it, correct its type, or send its page for a retake. Set “Reviewed by” to AI to see only what the rules flagged.",
    empty: "No flags are waiting for a decision.",
  },
  {
    key: "ai-unsure", label: "AI unsure",
    about: "Blocks an AI review scored in the middle or passed to a person, that nobody has looked at since.",
    empty: "Nothing an AI review was unsure of.",
  },
  {
    key: "unreviewed", label: "Not yet reviewed",
    about: "Every block on the public wall that has no review yet, in the wall’s own order. Nothing is wrong with them: this is for working through the wall when you want to clean it.",
    empty: "Every block on the wall has been reviewed.",
  },
  {
    key: "hidden", label: "Hidden",
    about: "Blocks already hidden from the wall, newest first. Most were hidden by the AI review of 26 November; a capture rule may hide a blank block or an empty strip when an import is run that way. They are still on their store’s page; K brings one back to the wall. Set “Reviewed by” to AI to see only what the AI hid.",
    empty: "Nothing is hidden from the wall.",
  },
  {
    key: "retakes", label: "Retakes waiting",
    about: "Pages asked to be captured again. It goes up when you press Retake page, or hide a block as Blank, Whole page or Cut mid-section. A plain hide or a flag does not add to it. A page whose retakes did not fix it twice waits here for a person: R gives it one more try, K closes it.",
    empty: "No page retakes are waiting.",
  },
];
const PAGE_TYPES = ["home", "collection", "product", "cart"];
const BATCH = 20;

type Filters = { host: string; page: string; block: string; issue: string; vp: string; by: string };
const NO_FILTERS: Filters = { host: "", page: "", block: "", issue: "", vp: "", by: "" };
type Kind = "hide" | "keep" | "retake" | "retag";
/** A block's type and style tags as the queue shows them: what a retag changes, and what its undo puts back. */
type Tagging = Pick<QueueItem, "type" | "blockType" | "tags" | "tagSource">;
/** What a decision did to a queue entry, kept so Z can take it back. */
type Result = { text: string; reviewId: string; to: "open" | "rejected"; before?: Tagging };
type Entry = QueueItem & { result?: Result };

const keyOfEntry = (e: QueueItem) => `${e.block.id}:${e.reviewId ?? ""}`;
/** A block's reviews with the ones a decision just wrote: each takes the place of its earlier self, or goes first. */
const withReviews = (list: ReviewRecord[], ...fresh: (ReviewRecord | null)[]) =>
  fresh.reduce<ReviewRecord[]>((all, r) => (!r ? all : all.some((x) => x.id === r.id) ? all.map((x) => (x.id === r.id ? r : x)) : [r, ...all]), list);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

type Tab = "queue" | "sites" | "design" | "mine";
const TAB_LABEL: Record<Tab, string> = { queue: "Blocks", sites: "Sites", design: "Rate design", mine: "My reviews" };

export function ReviewQueue({ initialTab = "queue" }: { initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  return (
    <div className="flex flex-col gap-3 py-2">
      {/* What is reviewed (the tabs, underlined like the sort tabs on Sites) reads apart from which pile of it (the pills below). */}
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 border-b">
        <h1 className="pb-2 font-heading text-[20px] font-extrabold tracking-[-0.03em]">Review</h1>
        <div role="tablist" aria-label="Review" className="flex gap-5">
          {(["queue", "sites", "design", "mine"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cn(
                "-mb-px h-9 border-b-2 text-[14px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
        {/* New captures wait in Incoming until they are approved (migration 0026): its own screen, since the unit there is the page, not the block. */}
        <Link href="/review/incoming" className="ml-auto mb-2 rounded-sm text-[13px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Incoming: new captures to approve
        </Link>
        <Link href="/review/lessons" className="mb-2 rounded-sm text-[13px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          What the learner has learned
        </Link>
        {/* Blimp's own model, version by version (docs/AI.md): read from its database in AWS. */}
        <Link href="/review/model" className="mb-2 rounded-sm text-[13px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Blimp&apos;s model
        </Link>
      </div>
      {tab === "queue" ? <Queue /> : tab === "sites" ? <SiteQueue /> : tab === "design" ? <DesignRateQueue /> : <MyReviews />}
      {/* Instant retakes (migration 0035): how each page's retake is getting on, and a toast when one is done. */}
      <RetakeWatcher />
    </div>
  );
}

function Queue() {
  const [source, setSource] = useState<QueueSource>("open");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<QueueCounts | null>(null);
  const [ages, setAges] = useState<QueueAges | null>(null);
  // Asked again when a pile or filter loads, or by hand after an error.
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  // The card that is open, large, with its decision; closed, the pile is a wall of cards.
  const [viewing, setViewing] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  // Which pile and filters the loaded entries answer; until it matches what is asked for, the queue is loading.
  const [loaded, setLoaded] = useState<{ key: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);

  const queryKey = `${source}|${JSON.stringify(filters)}|${attempt}`;

  // The numbers on the pills: their own small request, on arrival and a moment after each decision,
  // so they never wait for a page of blocks. A failure keeps the numbers already shown.
  const countsTimer = useRef(0);
  const refreshCounts = useCallback((after = 0) => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(() => void reviewApi.counts().then((r) => {
      setCounts(r.counts);
      setAges(r.ages ?? null);
    }, () => {}), after);
  }, []);
  useEffect(() => {
    refreshCounts();
    return () => window.clearTimeout(countsTimer.current);
  }, [refreshCounts]);
  const query = useCallback(
    (offset: number) => {
      const params = new URLSearchParams({ source, limit: String(BATCH), offset: String(offset) });
      for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
      return reviewApi.queue(params);
    },
    [source, filters],
  );
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : (loaded?.error ?? null);

  // A new pile or filter: start again from its first block.
  useEffect(() => {
    let alive = true;
    query(0).then(
      (r) => {
        if (!alive) return;
        setEntries(r.items);
        setTotal(r.total);
        setAt(0);
        setViewing(false);
        setLast(null);
        setNotice(null);
        setLoaded({ key: queryKey });
      },
      (e: Error) => alive && setLoaded({ key: queryKey, error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [query, queryKey]);

  // The next blocks of the pile. A decided block has left its pile on the server, so the next ones
  // start after those still undecided here.
  const fetching = useRef(false);
  const [fetchingMore, setFetchingMore] = useState(false);
  const hasMore = !loading && entries.length > 0 && entries.length < total;
  const loadMore = useCallback(() => {
    if (loading || fetching.current || entries.length === 0 || entries.length >= total) return;
    const decided = entries.filter((e) => e.result).length;
    fetching.current = true;
    setFetchingMore(true);
    query(entries.length - decided)
      .then((r) => {
        setTotal(r.total + decided);
        setEntries((have) => {
          const seen = new Set(have.map(keyOfEntry));
          return [...have, ...r.items.filter((i) => !seen.has(keyOfEntry(i)))];
        });
      })
      .catch(() => {})
      .finally(() => {
        fetching.current = false;
        setFetchingMore(false);
      });
  }, [entries, total, loading, query]);
  // Going through the open cards, the next ones are fetched before the last is reached; on the wall, when its end scrolls into view.
  useEffect(() => {
    if (viewing && at >= entries.length - 3) loadMore();
  }, [viewing, at, entries.length, loadMore]);

  const entry = loading ? undefined : entries[at];
  const entryKey = entry ? keyOfEntry(entry) : null;

  const move = useCallback((by: number) => setAt((i) => Math.min(Math.max(i + by, 0), Math.max(entries.length - 1, 0))), [entries.length]);
  const patch = (key: string, change: Partial<Entry>) => setEntries((all) => all.map((e) => (keyOfEntry(e) === key ? { ...e, ...change } : e)));

  const decided = (key: string, result: Result, out: ReviewOutcome, blockId: string, now?: Tagging) => {
    // The entry keeps what the server wrote: the review as decided (with its marked parts) and the retake it opened.
    setEntries((all) => all.map((e) => (keyOfEntry(e) === key ? { ...e, result, hidden: out.hidden, reviews: withReviews(e.reviews, out.review, out.retake), ...now } : e)));
    if (now) setKnownType(blockId, now.type);
    setFlagged(blockId, out.review.status === "open" || out.review.status === "needs_person" || Boolean(out.retake));
    setLast(key);
    setNotice(null);
    refreshCounts(600);
    // A retake opened (Retake page, One more try, or a hide that needs one): its run starts in AWS within seconds.
    if (out.retake || out.review.action === "retake") pokeRetakes();
    move(1);
  };

  const undo = useCallback(async () => {
    const target = entries.find((e) => keyOfEntry(e) === last);
    if (!target?.result || busy) return;
    setBusy(true);
    try {
      const out = await reviewApi.decide(target.result.reviewId, { decision: "undo", to: target.result.to });
      // Its review is waiting again (or withdrawn), and the retake that went with it is closed: shown as it now stands.
      patch(keyOfEntry(target), { result: undefined, hidden: out.hidden, reviews: withReviews(target.reviews, out.review).filter((r) => !(r.parentId === out.review.id && r.action === "retake")), ...target.result.before });
      if (target.result.before) setKnownType(target.block.id, target.result.before.type);
      setFlagged(target.block.id, out.review.status === "open" || out.review.status === "needs_person");
      setAt(entries.indexOf(target));
      setLast(null);
      setNotice("Undone.");
      refreshCounts(600);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [entries, last, busy, refreshCounts]);

  const pile = PILES.find((p) => p.key === source)!;
  const active = Object.values(filters).filter((v) => v.trim()).length;
  const filtered = active > 0;

  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {PILES.map((p) => (
          <button
            key={p.key}
            type="button"
            aria-pressed={source === p.key}
            onClick={() => setSource(p.key)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              source === p.key ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {p.label}
            {counts && <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{counts[p.key].toLocaleString("en-GB")}</span>}
          </button>
        ))}
      </div>
      <div className="flex items-start justify-between gap-3">
        <div className="flex max-w-3xl flex-col gap-1">
          <p className="text-[13px] text-pretty text-muted-foreground">{pile.about}</p>
          {ages && counts && <Waited source={source} waiting={counts[source]} ages={ages} />}
        </div>
        <Button size="sm" variant={showFilters || filtered ? "secondary" : "outline"} className="shrink-0" aria-expanded={showFilters || filtered} onClick={() => setShowFilters((on) => !on)}>
          <SlidersHorizontal /> Filters{active > 0 && <span className="font-mono text-[11px] tabular-nums">{active}</span>}
        </Button>
      </div>
      {/* Out of the way until asked for, and always shown while one is in force. Keyed by the filters: the fields start again from them when they change (Clear). */}
      {(showFilters || filtered) && <FilterBar key={JSON.stringify(filters)} filters={filters} onChange={setFilters} noReview={source === "unreviewed"} />}

      {error ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6 text-[13px]">
          <p className="text-destructive">This pile could not be loaded: {error}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <div className="shimmer h-[60dvh] rounded-xl border bg-muted" aria-busy />
      ) : !entry || !entryKey ? (
        <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">{filtered ? "No blocks match these filters." : pile.empty}</p>
      ) : (
        <>
          <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {Math.max(total, entries.length).toLocaleString("en-GB")} {Math.max(total, entries.length) === 1 ? "block" : "blocks"} · click one to review it
          </p>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-x-3 gap-y-4">
            {entries.map((e, i) => (
              <Tile
                key={keyOfEntry(e)}
                entry={e}
                onOpen={() => {
                  setAt(i);
                  setViewing(true);
                }}
              />
            ))}
          </ul>
          {hasMore && <More busy={fetchingMore} left={total - entries.length} onMore={loadMore} />}
          {/* The open card. Wide and tall: the block is shown at the width it was captured where the window allows. */}
          <Dialog open={viewing} onClose={() => setViewing(false)} label="Review this block" className="h-[calc(100dvh-2rem)] max-w-[1500px] lg:overflow-hidden">
            {viewing && (
              // Keyed by the block: each one starts with its own flag's issue and marks, and an empty comment.
              <Bench
                key={entryKey}
                stage={(marks) => <Stage item={entry} marks={marks} />}
                entry={entry}
                decision={(marks) => (
                  <Decision
                    marks={marks}
                    entry={entry}
                    entryKey={entryKey}
                    position={`${at + 1} / ${Math.max(total, entries.length).toLocaleString("en-GB")}`}
                    ends={{ first: at === 0, last: at >= entries.length - 1 }}
                    busy={busy}
                    setBusy={setBusy}
                    notice={notice}
                    canUndo={Boolean(last)}
                    onMove={move}
                    onDecided={decided}
                    onUndo={undo}
                  />
                )}
              />
            )}
          </Dialog>
        </>
      )}
    </>
  );
}

/** How long ago, in whole days, the way a person says it. */
const waitedFor = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "less than a day" : days === 1 ? "1 day" : `${days.toLocaleString("en-GB")} days`;
};

/**
 * How long a waiting pile has waited, in a line: its oldest review, how many are overdue, and for
 * the flags whether they come in faster than they are decided. Amber once anything is overdue: a
 * pile nobody works is how fresh content stops reaching the wall. Nothing for a pile that does not
 * wait for anyone (Hidden, Not yet reviewed), or an empty one.
 */
function Waited({ source, waiting, ages }: { source: QueueSource; waiting: number; ages: QueueAges }) {
  if (source !== "open" && source !== "retakes" && source !== "ai-unsure") return null;
  const age = ages[source];
  if (!waiting || !age.oldest) return null;
  const { cameIn, decided, days } = ages.flow;
  return (
    <p className={cn("font-mono text-[11px] tabular-nums", age.overdue > 0 ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
      Oldest has waited {waitedFor(age.oldest)} · {age.overdue.toLocaleString("en-GB")} over {ages.overdueDays} days
      {source === "open" && (
        <span className="text-muted-foreground">
          {" "}
          · last {days} days: {cameIn.toLocaleString("en-GB")} came in, {decided.toLocaleString("en-GB")} decided
        </span>
      )}
    </p>
  );
}

/** How tall a card on the review wall is: every card the same, so the rows line up. */
const TILE_HEIGHT = 190;
/** A card's width is at least this (the grid's column minimum); how wide one is drawn is measured (Tile). */
const TILE_WIDTH = 250;

/** Why a block is in the pile, in a line: its flag, its hide, or only where it is from. */
function whyOf(e: Entry): string {
  const waiting = e.reviews.find((r) => r.id === e.reviewId);
  if (waiting) {
    const what = waiting.action === "retake"
      ? waiting.status === "needs_person" ? "Retake: needs a person" : waiting.attempt ? `Retake waiting, try ${waiting.attempt}` : "Retake waiting"
      : waiting.action === "retag" && waiting.proposedType ? `Type → ${labelFor(waiting.proposedType)}` : waiting.status === "needs_person" ? "Needs a person" : "Flagged";
    return [what, waiting.issue ? issueLabel(waiting.issue) : waiting.action === "hide" ? "no reason given" : null, waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ");
  }
  if (e.hidden) return `Hidden${e.hiddenReason ? ` · ${e.hiddenReason.replace(/^review: /, "")}` : ""}`;
  return `${PAGE_TYPE_LABEL[e.block.pageType] ?? e.block.pageType} page · ${e.block.viewport === "mobile" ? "Mobile" : "Web"}`;
}

/**
 * One block of the pile as a card: the same card the Blocks page draws (store, share, Save and the
 * flag on hover), at one height so the rows line up, with a line under it saying why it is here.
 * A block decided a moment ago stays in its place, dimmed, with what was done.
 */
function Tile({ entry, onOpen }: { entry: Entry; onOpen: () => void }) {
  const b = entry.block;
  // How wide the card is drawn: the grid stretches its columns, and the card tells the browser this
  // width so it fetches the full capture when the thumbnail would be stretched (the wall does the same).
  const [frame, measured] = useWidth<HTMLDivElement>();
  const width = measured || TILE_WIDTH;
  // A block wider than the card's shape (a header, a banner) is shown whole; a taller one is cut from the top, as on the wall.
  const fit = b.w / b.h > width / TILE_HEIGHT ? "contain" : "cover";
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <div ref={frame} className={cn("relative transition-opacity duration-150", entry.result && "opacity-55")} style={{ height: TILE_HEIGHT }}>
        {/* The card declares 85% of its width (SIZES_FACTOR in block-card.tsx, tuned for the wall); here the true width is declared, so nothing is ever upscaled. */}
        <BlockCard block={b} onOpen={onOpen} width={width / 0.85} height={TILE_HEIGHT} fit={fit} />
      </div>
      <button type="button" onClick={onOpen} className="min-w-0 rounded-sm px-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="block truncate text-[13px]">
          <span className="font-medium">{labelFor(entry.type)}</span>
          <span className="text-muted-foreground"> · {b.host}</span>
        </span>
        {entry.result ? (
          <span className="flex items-center gap-1 text-[12px] text-foreground">
            <Check className="size-3 shrink-0 text-primary" strokeWidth={3} aria-hidden />
            <span className="truncate">{entry.result.text}</span>
          </span>
        ) : (
          <span className="block truncate text-[12px] text-muted-foreground">{whyOf(entry)}</span>
        )}
      </button>
      {/* The page's retake on its way: the step, the time left and a bar, then done or failed. */}
      <RetakeProgress host={b.host} url={b.pageUrl} compact className="px-0.5" />
    </li>
  );
}

/** The end of what is loaded: the next cards come when it scrolls into view, or when the button is pressed. */
function More({ busy, left, onMore }: { busy: boolean; left: number; onMore: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useRef(onMore);
  useEffect(() => {
    more.current = onMore;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && more.current(), { rootMargin: "400px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={ref} className="flex justify-center py-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={onMore}>
        {busy ? "Loading…" : `Show more (${left.toLocaleString("en-GB")} left)`}
      </Button>
    </div>
  );
}

/** The parts of the block marked for this review, and whether the next drag over the screenshot marks one. */
type Marks = { regions: ReviewRegion[]; setRegions: (next: ReviewRegion[]) => void; marking: boolean; setMarking: (on: boolean) => void; locked: boolean };

/** One block on the bench: its screenshot and its decision share the marks drawn on it. */
function Bench({ entry, stage, decision }: { entry: Entry; stage: (marks: Marks) => React.ReactNode; decision: (marks: Marks) => React.ReactNode }) {
  // A flag that already carries marks starts with them; a block decided a moment ago shows the marks its decision carried.
  const [regions, setRegions] = useState<ReviewRegion[]>(
    () => entry.reviews.find((r) => (entry.result ? r.id === entry.result.reviewId : r.id === entry.reviewId && (r.status === "open" || r.status === "needs_person")))?.regions ?? [],
  );
  const [marking, setMarking] = useState(false);
  const locked = Boolean(entry.result);
  const marks: Marks = { regions, setRegions, marking: marking && !locked && regions.length < MAX_REGIONS, setMarking, locked };
  return (
    <div className="grid lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_390px]">
      {stage(marks)}
      {decision(marks)}
    </div>
  );
}

/** The side of the queue where one block is decided, and the keyboard for all of it. */
function Decision({
  entry, entryKey, marks, position, ends, busy, setBusy, notice, canUndo, onMove, onDecided, onUndo,
}: {
  entry: Entry;
  marks: Marks;
  entryKey: string;
  position: string;
  ends: { first: boolean; last: boolean };
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** What the queue has to say (an undo, an error from it). */
  notice: string | null;
  canUndo: boolean;
  onMove: (by: number) => void;
  onDecided: (key: string, result: Result, out: ReviewOutcome, blockId: string, now?: Tagging) => void;
  onUndo: () => void;
}) {
  /** The review this entry is in the queue for, while it still waits for a decision. */
  const waiting = useMemo(() => entry.reviews.find((r) => r.id === entry.reviewId && (r.status === "open" || r.status === "needs_person")) ?? null, [entry]);
  const [issue, setIssue] = useState<Issue | null>(waiting && isIssue(waiting.issue) ? waiting.issue : null);
  const [comment, setComment] = useState("");
  const [section, setSection] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  // A hide that needs an "anyway": pressing H again confirms it.
  const [confirm, setConfirm] = useState<{ codes: string[]; message: string } | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  // T: the type picker takes the place of the issues until a type is set or Escape leaves it.
  const [retagging, setRetagging] = useState(false);
  // The marked parts go with whatever is decided; none marked sends nothing.
  const { regions, setRegions, marking, setMarking } = marks;
  const marked = regions.length ? regions : undefined;
  /** What a marked part still has to say before anything is decided: what it is, and the comment "Other" needs. */
  const unsaid = useMemo(() => {
    const unnamed = regions.findIndex((r) => !r.element);
    if (unnamed >= 0) return `Say what part ${unnamed + 1} is first: a button, a badge, a label…`;
    const bare = regions.findIndex((r) => (r.element === "other" || r.issue === "other") && !r.note?.trim());
    return bare >= 0 ? `Part ${bare + 1} is set to "Other": say what in its comment.` : null;
  }, [regions]);
  // Naming a part answers the hint that asked for it.
  const setPart = (n: number, change: Partial<ReviewRegion>) => {
    setHint(null);
    setRegions(regions.map((x, i) => (i === n ? { ...x, ...change } : x)));
  };
  const dropPart = (n: number) => {
    setHint(null);
    setRegions(regions.filter((_, i) => i !== n));
  };

  /** Set the block's type by hand: on its waiting review when there is one, as a review of its own otherwise. */
  const retag = useCallback(
    async (type: string, tags: string[] | undefined) => {
      if (busy || entry.result) return;
      if (unsaid) return setHint(unsaid);
      const note = comment.trim() || undefined;
      const before: Tagging = { type: entry.type, blockType: entry.blockType, tags: entry.tags, tagSource: entry.tagSource };
      const now: Tagging = { type, blockType: type, tags: tags ?? entry.tags, tagSource: "manual" };
      setBusy(true);
      setHint(null);
      try {
        if (waiting && waiting.action !== "retake") {
          const out = await reviewApi.decide(waiting.id, { decision: "retag", type, tags, note, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open", before }, out, entry.block.id, now);
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: "retag", type, tags, issue: issue ?? undefined, comment: note, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected", before }, out, entry.block.id, now);
        }
      } catch (e) {
        setHint((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, waiting, comment, issue, onDecided, marked, unsaid],
  );

  const act = useCallback(
    async (kind: Exclude<Kind, "retag">) => {
      if (busy) return;
      if (entry.result) return setHint("Already decided. Z takes it back.");
      if (unsaid) return setHint(unsaid);
      const chosen = issue ?? (waiting && isIssue(waiting.issue) ? waiting.issue : null);
      const note = comment.trim() || undefined;
      const decideIt = waiting && !(waiting.action === "retake" && kind === "hide");
      // A retake waiting for a person goes back to the crawler for one more try; one waiting for the crawler is on its way already.
      const sendBack = waiting?.action === "retake" && waiting.status === "needs_person" && kind === "retake";
      if (waiting?.action === "retake" && kind === "retake" && !sendBack) return setHint("This page is already waiting for a retake.");
      // An agent's own issue label stands for a hide of its flag; anything a person starts needs one from the list.
      if (kind !== "keep" && !sendBack && !chosen && !(decideIt && kind === "hide" && waiting?.issue)) return setHint("Say what is wrong first: 1 to 9.");
      if (chosen === "other" && !note && !waiting?.comment && kind !== "keep" && !sendBack) return setHint('"Other" needs a comment: press C.');
      const confirmed = confirm && kind === "hide" ? confirm.codes : undefined;
      setBusy(true);
      setHint(null);
      try {
        if (decideIt && waiting) {
          const out = await reviewApi.decide(waiting.id, { decision: kind, issue: issue ?? undefined, note, scope: section ? "section" : undefined, confirm: confirmed, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open" }, out, entry.block.id);
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: kind, issue: chosen, comment: note, scope: kind === "hide" && section ? "section" : undefined, confirm: confirmed, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected" }, out, entry.block.id);
        }
      } catch (e) {
        if (e instanceof ReviewApiError && e.code === "CONFIRM_REQUIRED") {
          const needed = e.checks.filter((c) => c.confirm);
          setConfirm({ codes: needed.map((c) => c.code), message: needed.map((c) => c.message).join(" ") });
        } else setHint((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, issue, waiting, comment, section, confirm, onDecided, marked, unsaid],
  );

  // The keyboard, but not while typing a comment or a filter.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      // An Escape that leaves a field or stops marking is used up: it must not also close the open card.
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        if (event.key === "Escape") {
          event.preventDefault();
          target.blur();
        }
        return;
      }
      if (event.key === "Escape" && marking) {
        event.preventDefault();
        return setMarking(false);
      }
      const key = event.key.toLowerCase();
      const run = (job: () => void) => {
        event.preventDefault();
        job();
      };
      if (key === "h") run(() => void act("hide"));
      else if (key === "k") run(() => void act("keep"));
      else if (key === "r") run(() => void act("retake"));
      else if (key === "t") run(() => !entry.result && setRetagging(true));
      else if (key === "z") run(onUndo);
      else if (key === "s") run(() => setSection((on) => !on));
      else if (key === "c") run(() => commentRef.current?.focus());
      else if (key === "m") run(() => !entry.result && setMarking(!marking));
      else if (key === "arrowright" || key === "arrowdown") run(() => onMove(1));
      else if (key === "arrowleft" || key === "arrowup") run(() => onMove(-1));
      else if (/^[1-9]$/.test(key)) run(() => setIssue(ISSUES[Number(key) - 1].key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, onUndo, onMove, entry.result, marking, setMarking]);

  return (
    <aside aria-label="Decision" className="flex flex-col border-t bg-card text-[13px] lg:h-full lg:min-h-0 lg:border-t-0 lg:border-l">
      {/* Where in the pile, and on to the next: never scrolled away. The window's own close button sits to the right of it. */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 pr-14">
        <Button size="icon-sm" variant="outline" aria-label="Previous block" disabled={ends.first} onClick={() => onMove(-1)}>
          <ArrowLeft />
        </Button>
        <Button size="icon-sm" variant="outline" aria-label="Next block" disabled={ends.last} onClick={() => onMove(1)}>
          <ArrowRight />
        </Button>
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
      </div>

      <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      <About item={entry} />

      {entry.result ? (
        <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
          <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
          <span className="min-w-0 flex-1 text-pretty">{entry.result.text}</span>
        </p>
      ) : retagging ? (
        <Suspense fallback={<p className="text-[12px] text-muted-foreground">Loading the block types…</p>}>
          <RetagPicker
            current={waiting?.proposedType ?? entry.blockType}
            tags={waiting?.proposedTags ?? entry.tags}
            busy={busy}
            onPick={(type, tags) => void retag(type, tags)}
            onCancel={() => setRetagging(false)}
          />
        </Suspense>
      ) : (
        <>
          {waiting?.action === "retag" && waiting.proposedType && (
            <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
              {waiting.reviewer.label} suggests the type <span className="font-medium">{labelFor(waiting.proposedType)}</span>. <Kbd>T</Kbd> then Enter sets it; <Kbd>K</Kbd> leaves the type as it is.
            </p>
          )}
          <fieldset>
            <legend className="mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">What is wrong</legend>
            <div className="grid grid-cols-2 gap-1">
              {ISSUES.map((i, n) => (
                <button
                  key={i.key}
                  type="button"
                  title={i.hint}
                  aria-pressed={issue === i.key}
                  onClick={() => setIssue(issue === i.key ? null : i.key)}
                  className={cn(
                    "flex h-8 items-center gap-2 rounded-lg border px-2 text-left text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-10",
                    issue === i.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  <Kbd on={issue === i.key}>{n + 1}</Kbd>
                  <span className="truncate">{i.label}</span>
                </button>
              ))}
            </div>
          </fieldset>
          {/* shrink-0: the panel scrolls when it is taller than the window. Without it this column squeezed the box to a sliver with a scrollbar. */}
          <label className="flex shrink-0 flex-col gap-1.5">
            <span className="flex items-center gap-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
              Comment <Kbd>C</Kbd>
            </span>
            <textarea
              ref={commentRef}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={2}
              maxLength={2000}
              placeholder={issue === "other" ? "Say what is wrong (needed with Other)" : "Optional"}
              className="min-h-14 w-full shrink-0 resize-none rounded-lg border bg-background px-2.5 py-1.5 leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
          </label>
          <div className="flex shrink-0 flex-col gap-1.5">
            <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Part of the block</span>
            {regions.map((r, n) => (
              <div key={n} className={cn("flex flex-col gap-1.5 rounded-lg border bg-background/60 p-1.5", r.earlier && "border-dashed")}>
                {r.earlier && <p className="text-[11px] text-pretty text-muted-foreground">Marked on an earlier capture. The block has changed since: remove it if it no longer applies.</p>}
                <div className="flex items-center gap-1.5">
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded-full font-mono text-[10px] font-semibold tabular-nums", r.issue ? "bg-amber-500 text-neutral-950" : "bg-primary text-primary-foreground")}>
                    {n + 1}
                  </span>
                  {/* First what it is… */}
                  <PartSelect label={`What part ${n + 1} is`} value={r.element ?? ""} onChange={(element) => setPart(n, { element: element || null })} className={cn("min-w-0 flex-1", !r.element && "border-primary")}>
                    <option value="" disabled>
                      What is it?
                    </option>
                    {ELEMENTS.map((e) => (
                      <option key={e.key} value={e.key} title={e.hint}>
                        {e.label}
                      </option>
                    ))}
                  </PartSelect>
                  {/* …then, only if something is wrong with it, what. */}
                  <PartSelect label={`What is wrong with part ${n + 1}`} value={r.issue ?? ""} onChange={(wrong) => setPart(n, { issue: wrong || null })} className="min-w-0 flex-1">
                    <option value="">Nothing wrong</option>
                    {ELEMENT_ISSUES.map((i) => (
                      <option key={i.key} value={i.key} title={i.hint}>
                        {i.label}
                      </option>
                    ))}
                  </PartSelect>
                  <Button size="icon-sm" variant="ghost" aria-label={`Remove part ${n + 1}`} onClick={() => dropPart(n)}>
                    <X />
                  </Button>
                </div>
                {/* The comment comes with a fault, or with "Other", which has to say what it is. */}
                {(r.issue || r.element === "other" || r.note != null) && (
                  <input
                    value={r.note ?? ""}
                    onChange={(e) => setPart(n, { note: e.target.value })}
                    maxLength={500}
                    placeholder={r.issue === "other" || r.element === "other" ? "Say what (needed with Other)" : r.issue ? "Why is it wrong? (optional)" : "Comment (optional)"}
                    aria-label={`Comment on part ${n + 1}`}
                    className="h-8 w-full rounded-lg border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
                  />
                )}
              </div>
            ))}
            <Button size="sm" variant={marking ? "default" : "outline"} className="self-start" disabled={regions.length >= MAX_REGIONS} aria-pressed={marking} onClick={() => setMarking(!marking)}>
              <Crop /> {marking ? "Drag over the block…" : regions.length ? "Mark another part" : "Mark a part"} <Kbd on={marking}>M</Kbd>
            </Button>
            {regions.length === 0 && !marking && (
              <p className="text-[12px] text-pretty text-muted-foreground">Draw a box over one element of the block and say what it is: a button, a badge, a label. If something is wrong with it, say what and why.</p>
            )}
          </div>
          <label className="flex items-start gap-2 text-[12px] text-muted-foreground">
            <input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
            <span className="text-pretty">
              <Kbd>S</Kbd> Hide every {labelFor(entry.type).toLowerCase()} block of {entry.block.host} ({entry.block.viewport === "mobile" ? "mobile" : "web"})
            </span>
          </label>
          {issue && PAGE_ISSUES.includes(issue) && (
            <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
              {issueLabel(issue)} usually means the page was captured wrongly. A retake is the fix; hiding also opens one.
            </p>
          )}
        </>
      )}

      {entry.reviews.length > 0 && (
        <div className="flex flex-col gap-2 border-t pt-3">
          <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Earlier reviews</span>
          <ul className="flex flex-col gap-2">
            {entry.reviews.map((r) => (
              <li key={r.id} className="text-[12px] leading-snug">
                <ReviewLine review={r} />
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>

      {/* The decision itself, pinned under whatever the panel holds: the four things that can be done are always in reach. */}
      <div className="flex shrink-0 flex-col gap-2 border-t p-3">
        <RetakeProgress host={entry.block.host} url={entry.block.pageUrl} />
        {confirm && !entry.result && <p className="text-[12px] text-pretty text-destructive">{confirm.message} Press H again to hide it anyway.</p>}
        {(hint ?? notice) && (
          <p role="status" className="text-[12px] text-pretty text-muted-foreground">
            {hint ?? notice}
          </p>
        )}
        {!entry.result && !retagging && (
          <div className="grid grid-cols-2 gap-1.5">
            <Button size="sm" disabled={busy} onClick={() => act("hide")}>
              <EyeOff /> {confirm ? "Hide anyway" : "Hide"} <Kbd on>H</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("keep")}>
              <Check /> {entry.hidden ? "Bring back" : "Keep"} <Kbd>K</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act("retake")}>
              <RotateCcw /> {waiting?.action === "retake" && waiting.status === "needs_person" ? "One more try" : "Retake page"} <Kbd>R</Kbd>
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setRetagging(true)}>
              <Tag /> Correct type <Kbd>T</Kbd>
            </Button>
          </div>
        )}
        <Button size="sm" variant="ghost" className="self-start" disabled={busy || !canUndo} onClick={onUndo}>
          <Undo2 /> Undo last <Kbd>Z</Kbd>
        </Button>
      </div>
    </aside>
  );
}

const textOf = (out: ReviewOutcome) => {
  // An open retake with a note was sent back to the crawler by a person: the note says so, with its try.
  const base = out.review.status === "open" ? (out.review.action === "retake" ? (out.review.resolutionNote ?? "Page retake requested.") : "Left open.") : (out.review.resolutionNote ?? "Done.");
  // A hide on a flow page says so: the block is off the wall and still in the store's flow.
  const flow = out.review.checks.find((c) => c.code === "flow-step")?.message;
  return [base, out.retake && out.review.action !== "retake" ? retakeOpened(out.retake) : null, flow].filter(Boolean).join(" ");
};

/**
 * A dropdown on a marked part. Picked with the pointer it gives the keyboard back at once, so H, K
 * and the rest work without a click elsewhere first; picked on the keyboard it keeps focus (typing
 * a few letters finds "Price" past "Popup"), and Escape leaves it.
 */
function PartSelect({ label, value, onChange, className, children }: { label: string; value: string; onChange: (value: string) => void; className?: string; children: React.ReactNode }) {
  const byPointer = useRef(false);
  return (
    <select
      value={value}
      aria-label={label}
      onPointerDown={() => {
        byPointer.current = true;
      }}
      onKeyDown={() => {
        byPointer.current = false;
      }}
      onChange={(e) => {
        onChange(e.target.value);
        if (byPointer.current) e.currentTarget.blur();
      }}
      className={cn("h-8 rounded-lg border bg-background px-1.5 text-[12px] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30", className)}
    >
      {children}
    </select>
  );
}

function Kbd({ children, on }: { children: React.ReactNode; on?: boolean }) {
  return (
    <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none", on ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>
      {children}
    </kbd>
  );
}

function FilterBar({ filters, onChange, noReview }: { filters: Filters; onChange: (f: Filters) => void; /** The pile has no reviews to filter by (not yet reviewed). */ noReview: boolean }) {
  // Text filters apply on Enter or when the field is left, so the queue does not reload on every letter.
  const [draft, setDraft] = useState(filters);
  const commit = () => (draft.host !== filters.host || draft.block !== filters.block) && onChange({ ...filters, host: draft.host, block: draft.block });
  const field = "h-8 rounded-lg border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";
  const text = (key: "host" | "block", placeholder: string) => (
    <input
      value={draft[key]}
      onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      placeholder={placeholder}
      aria-label={placeholder}
      className={cn(field, "w-44")}
    />
  );
  const select = (key: "page" | "issue" | "vp" | "by", label: string, options: [string, string][]) => (
    <select value={filters[key]} onChange={(e) => onChange({ ...filters, [key]: e.target.value })} aria-label={label} className={field}>
      <option value="">{label}</option>
      {options.map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
  const any = Object.values(filters).some((v) => v);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {text("host", "Store (host)")}
      {select("page", "Any page type", PAGE_TYPES.map((p) => [p, PAGE_TYPE_LABEL[p] ?? p]))}
      {text("block", "Block type")}
      {!noReview && select("issue", "Any issue", ISSUES.map((i) => [i.key, i.label]))}
      {!noReview && select("by", "Reviewed by anyone", [["agent", "Reviewed by AI"], ["person", "Reviewed by people"]])}
      {select("vp", "Web and mobile", [["desktop", "Web"], ["mobile", "Mobile"]])}
      {any && (
        <Button size="sm" variant="ghost" onClick={() => onChange(NO_FILTERS)}>
          Clear
        </Button>
      )}
    </div>
  );
}

/** Which store and page, how big, and where it sits on the wall now. */
function About({ item }: { item: Entry }) {
  const b = item.block;
  const screen = SCREEN_HEIGHT[b.viewport] ?? SCREEN_HEIGHT.desktop;
  // The thresholds the capture rules flag by (lib/review-rules.ts): far taller than the screen, or a strip.
  const shape = b.h > screen * RULE_LIMITS.tallScreens ? `Taller than ${RULE_LIMITS.tallScreens} screens` : b.h < RULE_LIMITS.sliverHeight ? `Under ${RULE_LIMITS.sliverHeight}px tall` : null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href={`/sites/${encodeURIComponent(b.host)}`} className="rounded-sm font-heading text-[15px] font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {b.host}
        </Link>
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", item.hidden ? "bg-amber-400/25 text-foreground" : "bg-muted text-muted-foreground")}>
          {item.hidden ? "Hidden from the wall" : "On its page"}
        </span>
      </div>
      <p>
        <span className="font-medium">{labelFor(item.type)}</span>
        <span className="text-muted-foreground">
          {item.tagSource === "manual" ? " · type set by hand" : item.blockType ? " · type from the tagger" : " · not tagged yet"}
          {item.tags.length > 0 && ` · ${item.tags.join(", ")}`}
        </span>
      </p>
      <p className="text-muted-foreground">
        {PAGE_TYPE_LABEL[b.pageType] ?? b.pageType} page · {b.viewport === "mobile" ? "Mobile" : "Web"}{" "}
        <span className="font-mono text-[12px] tabular-nums">
          {b.w}×{b.h}
        </span>
      </p>
      <p className="text-muted-foreground">
        Block {item.page.at} of {item.page.of} on the page{item.capturedAt ? ` · captured ${day(item.capturedAt)}` : ""}
      </p>
      {isFlowPage(b.pageType) && (
        <p className="text-muted-foreground">
          A step in{" "}
          <a href={`/sites/${encodeURIComponent(b.host)}/flow`} target="_blank" rel="noopener noreferrer" className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
            the store’s flow
          </a>
          : a hide leaves it there.
        </p>
      )}
      {shape && <p className="font-medium text-amber-700 dark:text-amber-400">{shape}</p>}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
        <a href={b.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Source page <ExternalLink className="size-3" aria-hidden />
        </a>
        <a href={`/?open=${encodeURIComponent(b.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open the block <ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
    </div>
  );
}

/** The block at the width it was captured, between a strip of the block above and of the one below. */
function Stage({ item, marks }: { item: Entry; marks: Marks }) {
  const b = item.block;
  const shots = shotsOf(b);
  // What an earlier review marked, drawn faintly: the newest review that marked anything, other than the one being decided.
  const earlier = marks.regions.length ? [] : (item.reviews.find((r) => r.regions.length > 0 && r.id !== item.reviewId)?.regions ?? []);
  return (
    <div className="max-h-[55dvh] overflow-auto bg-muted/40 p-4 [scrollbar-width:thin] lg:h-full lg:max-h-none lg:min-h-0">
      <div className="mx-auto flex flex-col gap-1.5" style={{ maxWidth: b.w }}>
        <Strip block={item.page.above} side="above" />
        <div className="relative overflow-hidden rounded-md ring-2 ring-primary" style={{ background: b.bg }}>
          {b.src && <MarkLayer marks={marks} earlier={earlier} />}
          {b.src ? (
            shots.map((shot, n) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={shot.src} src={assetUrl(shot.src)} alt={n === 0 ? `${labelFor(item.type)} block from ${b.host}` : ""} width={shot.w} height={shot.h} decoding="async" className="block h-auto w-full" />
            ))
          ) : (
            <p className="p-8 text-center text-[13px] text-muted-foreground">No screenshot was stored for this block.</p>
          )}
        </div>
        <Strip block={item.page.below} side="below" />
      </div>
    </div>
  );
}

const clamp01 = (n: number) => Math.min(Math.max(n, 0), 1);
/** A marked part in a few words: "Badge", "Badge · Blank". */
const partName = (r: ReviewRegion) => [r.element ? elementLabel(r.element) : "Part", r.issue && elementIssueLabel(r.issue)].filter(Boolean).join(" · ");
const boxStyle = (r: { x: number; y: number; w: number; h: number }) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });

/**
 * The marked parts over the screenshot, and the drag that makes one. Boxes are kept in fractions of
 * the block, so they sit right at any width the screenshot is drawn at. While marking, the layer
 * takes the pointer; otherwise only a box's remove button does, and the screenshot scrolls as before.
 */
function MarkLayer({ marks, earlier }: { marks: Marks; earlier: ReviewRegion[] }) {
  const { regions, setRegions, marking, setMarking, locked } = marks;
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const at = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
  };
  const drawn = draft && { x: Math.min(draft.x0, draft.x1), y: Math.min(draft.y0, draft.y1), w: Math.abs(draft.x1 - draft.x0), h: Math.abs(draft.y1 - draft.y0) };
  return (
    <div
      className={cn("absolute inset-0 z-10", marking ? "cursor-crosshair touch-none bg-black/10" : "pointer-events-none")}
      onPointerDown={(e) => {
        if (!marking || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const p = at(e);
        setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
      }}
      onPointerMove={(e) => {
        if (!draft) return;
        const p = at(e);
        setDraft({ ...draft, x1: p.x, y1: p.y });
      }}
      onPointerUp={() => {
        // A click, or a box too small to mean anything, marks nothing and leaves marking on.
        if (drawn && drawn.w >= 0.02 && drawn.h >= 0.01) {
          setRegions([...regions, { ...drawn, element: null, issue: null, note: null }]);
          setMarking(false);
        }
        setDraft(null);
      }}
      onPointerCancel={() => setDraft(null)}
    >
      {earlier.map((r, n) => (
        <div key={`earlier:${n}`} title={`Marked in an earlier review: ${partName(r)}${r.note ? ` · ${r.note}` : ""}`} className="absolute rounded-sm border-2 border-dashed border-amber-500/80 bg-amber-400/10" style={boxStyle(r)} />
      ))}
      {regions.map((r, n) => (
        // Amber once something is wrong with it; the app's own colour while it is only named. Dashed when it was
        // marked on a capture before this one and the block came back different: where the part was, not where it is.
        <div key={n} title={r.earlier ? "Marked on an earlier capture: the block has changed since, so the box may not line up. Remove it and mark again if it still applies." : undefined}
          className={cn("absolute rounded-sm border-2 shadow-[0_0_0_1px_rgb(255_255_255/0.7)]", r.earlier && "border-dashed", r.issue ? "border-amber-500 bg-amber-400/15" : "border-primary bg-primary/15")} style={boxStyle(r)}>
          <span className={cn("absolute top-0 left-0 flex h-5 max-w-full min-w-5 -translate-y-px items-center gap-1 overflow-hidden rounded-br-md px-1.5 text-[10px] font-semibold whitespace-nowrap", r.issue ? "bg-amber-500 text-neutral-950" : "bg-primary text-primary-foreground")}>
            <span className="font-mono tabular-nums">{n + 1}</span>
            {r.element && <span className="truncate">{partName(r)}</span>}
          </span>
          {!locked && !marking && (
            <button
              type="button"
              aria-label={`Remove part ${n + 1}`}
              onClick={() => setRegions(regions.filter((_, i) => i !== n))}
              className={cn("pointer-events-auto absolute top-0 right-0 grid size-5 place-items-center rounded-bl-md outline-none hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring", r.issue ? "bg-amber-500 text-neutral-950" : "bg-primary text-primary-foreground")}
            >
              <X className="size-3" aria-hidden />
            </button>
          )}
        </div>
      ))}
      {drawn && <div className="absolute rounded-sm border-2 border-primary bg-primary/20" style={boxStyle(drawn)} />}
    </div>
  );
}

/** The edge of a neighbouring block that touches the reviewed one: the bottom of the one above, the top of the one below. */
function Strip({ block, side }: { block: Neighbour | null; side: "above" | "below" }) {
  if (!block) return <p className="py-1 text-center font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{side === "above" ? "Top of the page" : "End of the page"}</p>;
  const src = block.thumb ?? block.src;
  return (
    <div className="relative h-20 overflow-hidden rounded-md opacity-60" style={{ background: block.bg }}>
      {src && (
        // As wide as the reviewed block: the thumbnail alone would be stretched, so the full capture is offered too.
        <BlockImage thumb={block.thumb} src={block.src} w={block.w} h={block.h} className={cn("block h-full w-full object-cover", side === "above" ? "object-bottom" : "object-top")} />
      )}
      <span className="absolute top-1.5 left-1.5 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] tracking-wider uppercase">
        {side}: {labelFor(block.type)}
      </span>
    </div>
  );
}

/** The signed-in reviewer's own reviews, newest first, each with its status and what was done about it. */
function MyReviews() {
  const [list, setList] = useState<{ items: ReviewListItem[]; total: number } | null>(null);
  const [sites, setSites] = useState<SiteReviewRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    reviewApi.mine().then((r) => alive && setList(r), (e: Error) => alive && setError(e.message));
    // The sites are a second, shorter list: without them the blocks still show.
    siteReviewApi.mine().then((r) => alive && setSites(r.items), () => {});
    return () => {
      alive = false;
    };
  }, []);
  if (error) return <p className="rounded-xl border bg-card p-6 text-[13px] text-destructive">{error}</p>;
  if (!list) return <div className="shimmer h-40 rounded-xl border bg-muted" aria-busy />;
  if (list.items.length === 0 && sites.length === 0) return <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">You have not reviewed a block or a site yet.</p>;
  return (
    <>
    {sites.length > 0 && (
      <section className="flex flex-col gap-2">
        <h2 className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Sites</h2>
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {sites.map((r) => (
            <li key={r.id} className="flex items-start gap-3 p-3 text-[13px]">
              <p className="min-w-0 flex-1 leading-snug">
                <Link href={`/sites/${encodeURIComponent(r.host)}`} className="rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                  {r.host}
                </Link>{" "}
                · <SiteReviewLine review={r} />
              </p>
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", r.status === "open" || r.status === "needs_person" ? "bg-amber-400/25" : "bg-muted text-muted-foreground")}>
                {STATUS_LABEL[r.status]}
              </span>
            </li>
          ))}
        </ul>
      </section>
    )}
    {list.items.length > 0 && sites.length > 0 && <h2 className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Blocks</h2>}
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {list.items.map(({ review: r, shot, hidden }) => (
        <li key={r.id} className="flex items-start gap-3 p-3 text-[13px]">
          <div className="h-14 w-24 shrink-0 overflow-hidden rounded-md border" style={{ background: shot?.bg }}>
            {shot && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={assetUrl(shot.thumb ?? shot.src)} alt="" loading="lazy" decoding="async" className="block h-full w-full object-cover object-top" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate">
              <span className="font-medium">{ACTION_LABEL[r.action]}</span>
              {r.issue && <span> · {issueLabel(r.issue)}</span>}
              <span className="text-muted-foreground">
                {" "}
                · {r.key.host} · {labelFor(r.key.type)} · {day(r.createdAt)}
              </span>
            </p>
            {r.comment && <p className="truncate text-muted-foreground">“{r.comment}”</p>}
            {r.action === "retake" && r.attempt != null && <p className="text-pretty text-muted-foreground">Try {r.attempt}: {r.recipe ?? "nothing different"}.</p>}
            <p className="text-pretty text-muted-foreground">
              {r.resolutionNote ?? (r.action === "retake" ? "Waiting for the crawler." : "Waiting for a decision.")}
              {r.resolvedBy && r.resolvedBy !== r.reviewer.label ? ` (${r.resolvedBy})` : ""}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", r.status === "open" || r.status === "needs_person" ? "bg-amber-400/25" : "bg-muted text-muted-foreground")}>
              {STATUS_LABEL[r.status]}
            </span>
            {r.blockId ? (
              <a href={`/?open=${encodeURIComponent(r.blockId)}`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-link underline-offset-4 hover:underline">
                {hidden ? "Hidden · open" : "Open"}
              </a>
            ) : (
              <span className="text-[12px] text-muted-foreground">Recaptured</span>
            )}
          </div>
        </li>
      ))}
    </ul>
    </>
  );
}
