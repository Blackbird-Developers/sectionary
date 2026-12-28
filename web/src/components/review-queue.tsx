"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Copy, Crop, ExternalLink, EyeOff, FileText, Globe, RotateCcw, SlidersHorizontal, Tag, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { BlockCard } from "@/components/block-card";
import { BlockImage } from "@/components/sharp-image";
import { useWidth } from "@/lib/use-width";
import { RetagPicker, ReviewLine } from "@/components/flag-control";
import { pokeRetakes, RetakeProgress, useRetakeFailed } from "@/components/retake-watcher";
import { PileCards, type Pile } from "@/components/pile-cards";
import { pokeReviewSteps } from "@/components/review-frame";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { pokeLaterRetakes } from "@/components/later-retakes";
import { AboutBadge, ReviewingAbout } from "@/components/review-about";
import { autoRetakeReason, retakeWhenStep } from "@/components/retake-when";
import { SiteReviewLine } from "@/components/site-flag";
import { cn } from "@/lib/utils";
import { assetUrl } from "@/lib/data-source";
import { isUnnamed, labelFor, PAGE_TYPE_LABEL, shotsOf } from "@/lib/blocks";
import { CurrentType, typeSetBy, type TypeNow } from "@/components/current-type";
import LayoutChoice from "@/components/layout-choice";
import { layoutLabel, layoutToStartFrom } from "@/lib/layouts";
import { sameAsLast, type LastFix } from "@/lib/review-same";
import { asPage } from "@/lib/page-names";
import {
  ABOUT_LABEL, ABOUT_WORDS, actionLabel, ELEMENT_ISSUES, elementIssueLabel, elementLabel, ELEMENTS, isFlowPage, isIssue, ISSUES, issueLabel, MAX_REGIONS, PAGE_ISSUES, retakeOpened, RULE_LIMITS, saidIssue, SCREEN_HEIGHT, STATUS_LABEL,
  type Issue, type ReviewRecord, type ReviewRegion, type SiteReviewRecord,
} from "@/lib/review-rules";
import { reviewApi, ReviewApiError, setFlagged, setKnownType, siteReviewApi, type AlikeGroup, type AlikeTile, type Neighbour, type QueueAges, type QueueCounts, type QueueItem, type QueueSource, type RetakeWhen, type ReviewListItem, type ReviewOutcome } from "@/lib/reviews";

/**
 * Fix blocks, a tab of Sites (/review/blocks), and the retakes waiting in Retakes (/review/retakes): the staff queue of blocks
 * (lib/review-steps.ts for the steps). A pile is a wall of cards, like the Blocks page: the reviewer sees
 * what is waiting at a glance and opens the one they want. Opening a card shows that block large,
 * between the blocks cut above and below it on its page (so a bad cut shows), with its decision
 * beside it; the arrows go on to the next card of the pile without going back to the wall. The decision
 * is a guide read from top to bottom (components/review-step-guide.tsx): 1 what to do, 2 what is wrong
 * (or the right type), 3 the part, 4 a comment, then Submit, grey until the needed steps are done.
 * In the open view everything is on the keyboard:
 *
 *   Step 1: H hide from the wall · K keep (brings a hidden one back) · R retake the page · T correct the type
 *   Enter submits · 1 to 9 what is wrong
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
 * Sites is the same queue for whole stores (components/site-review-queue.tsx, /review/sites). Rate
 * design rates how good each store's design is (components/design-rate-queue.tsx, /review/design).
 *
 * A hide here only takes the block off the wall; it stays on its page. A block whose page is wrong
 * gets a page retake (the server opens one when a blank or whole-page block is hidden).
 */

/** The piles, in the order they are worked: what needs a decision first, then the two big ones to browse, then what waits for the crawler. */
const PILES: (Pile<QueueSource> & { about: string; empty: string })[] = [
  {
    key: "open", label: "Flagged", sub: "Someone or a capture rule flagged it",
    about: "Blocks someone flagged on the wall (one press of the flag) and left there for a decision, and blocks a capture rule suspects: blank, a whole page cut as one block, or an empty strip. A rule’s flag hides nothing, and says what the rule measured. Hide it, keep it, correct its type, or retake it. Set “Reviewed by” to AI to see only what the rules flagged.",
    empty: "No flags are waiting for a decision.",
  },
  {
    key: "ai-unsure", label: "AI unsure", sub: "The AI was not sure of it",
    about: "Blocks an AI review scored in the middle or passed to a person, that nobody has looked at since.",
    empty: "Nothing an AI review was unsure of.",
  },
  {
    key: "unreviewed", label: "Not yet reviewed", sub: "On the wall, nobody has looked",
    about: "Every block on the public wall that has no review yet, in the wall’s own order. Nothing is wrong with them: this is for working through the wall when you want to clean it.",
    empty: "Every block on the wall has been reviewed.",
  },
  {
    key: "hidden", label: "Hidden", sub: "Off the wall, still on its page",
    about: "Blocks already hidden from the wall, newest first. Most were hidden by the AI review of 26 November; a capture rule may hide a blank block or an empty strip when an import is run that way. They are still on their store’s page; K brings one back to the wall. Set “Reviewed by” to AI to see only what the AI hid.",
    empty: "Nothing is hidden from the wall.",
  },
  {
    key: "retakes", label: "Retakes waiting", sub: "Needs you, or with the crawler",
    about: "Retakes asked for and not done yet. Each says what it is for: one block, the full page or the whole site. The crawler captures the page again either way. It goes up when you press Retake, or hide a block as Blank, Whole page or Cut mid-section. A plain hide or a flag does not add to it. A page whose retakes did not fix it twice waits here for a person: R gives it one more try, K closes it. One the crawler could not capture says so: open it and press Try again.",
    empty: "No retakes are waiting.",
  },
];
const PAGE_TYPES = ["home", "collection", "product", "cart"];
const BATCH = 20;
/**
 * The type this person last set by hand in this tab, for "Same as previous" (lib/review-same.ts). Outside React on
 * purpose: each block mounts its own panel, and the offer has to outlive it. Forgotten on reload and on Undo.
 */
let lastFix: LastFix | null = null;

type Filters = { host: string; page: string; block: string; issue: string; vp: string; by: string };
const NO_FILTERS: Filters = { host: "", page: "", block: "", issue: "", vp: "", by: "" };
type Kind = "hide" | "keep" | "retake" | "retag";
/** A block's type and style tags as the queue shows them: what a retag changes, and what its undo puts back. */
type Tagging = Pick<QueueItem, "type" | "blockType" | "tags" | "tagSource" | "layout" | "alsoTypes">;
/** What a decision did to a queue entry, kept so Z can take it back. */
type Result = { text: string; reviewId: string; to: "open" | "rejected"; before?: Tagging };
type Entry = QueueItem & { result?: Result };

const keyOfEntry = (e: QueueItem) => `${e.block.id}:${e.reviewId ?? ""}`;
/** A block's reviews with the ones a decision just wrote: each takes the place of its earlier self, or goes first. */
const withReviews = (list: ReviewRecord[], ...fresh: (ReviewRecord | null)[]) =>
  fresh.reduce<ReviewRecord[]>((all, r) => (!r ? all : all.some((x) => x.id === r.id) ? all.map((x) => (x.id === r.id ? r : x)) : [r, ...all]), list);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** Which piles a screen works: step 2 decides flags and browses the wall, step 3 decides the retakes that wait. */
const SCREENS = {
  fix: { todo: ["open", "ai-unsure"], browse: ["unreviewed", "hidden"] },
  retakes: { todo: ["retakes"], browse: [] },
} as const satisfies Record<string, { todo: readonly QueueSource[]; browse: readonly QueueSource[] }>;

const pileOf = (key: QueueSource) => PILES.find((p) => p.key === key)!;

/** The block queue of a step: `fix` is step 2 (Fix blocks), `retakes` the page retakes that wait in step 3. */
export function BlockQueue({ screen }: { screen: keyof typeof SCREENS }) {
  return <Queue todo={SCREENS[screen].todo} browse={SCREENS[screen].browse} />;
}

function Queue({ todo, browse }: { todo: readonly QueueSource[]; browse: readonly QueueSource[] }) {
  const [source, setSource] = useState<QueueSource>(todo[0]);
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
    (offset: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({ source, limit: String(BATCH), offset: String(offset) });
      for (const [key, value] of Object.entries(filters)) if (value.trim()) params.set(key, value.trim());
      return reviewApi.queue(params, signal);
    },
    [source, filters],
  );
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : (loaded?.error ?? null);

  // A new pile or filter: start again from its first block.
  useEffect(() => {
    let alive = true;
    // Leaving drops the request too, so the server stops its reads instead of finishing them for nobody.
    const leave = new AbortController();
    query(0, leave.signal).then(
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
      leave.abort();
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
    // The blocks kept with it have left the pile too: each says so, and the walk goes on past them.
    const copies = new Set(out.copies ?? []);
    setEntries((all) => all.map((e) => (keyOfEntry(e) === key ? { ...e, result, hidden: out.hidden, reviews: withReviews(e.reviews, out.review, out.retake), ...now }
      : copies.has(e.block.id) && !e.result ? { ...e, result: { text: "Kept with the block like it.", reviewId: result.reviewId, to: "rejected" } } : e)));
    if (now) setKnownType(blockId, now.type);
    setFlagged(blockId, out.review.status === "open" || out.review.status === "needs_person" || Boolean(out.retake));
    setLast(key);
    setNotice(null);
    refreshCounts(600);
    pokeReviewSteps();
    // A retake opened (Retake page, One more try, or a hide that needs one): its run starts in AWS within seconds.
    if (out.retake || out.review.action === "retake") pokeRetakes();
    setAt((i) => {
      let to = i + 1;
      while (to < entries.length - 1 && copies.has(entries[to].block.id)) to++;
      return Math.min(to, Math.max(entries.length - 1, 0));
    });
  };

  const undo = useCallback(async () => {
    const target = entries.find((e) => keyOfEntry(e) === last);
    if (!target?.result || busy) return;
    setBusy(true);
    try {
      const out = await reviewApi.decide(target.result.reviewId, { decision: "undo", to: target.result.to });
      pokeLaterRetakes();
      // Its review is waiting again (or withdrawn), and the retake that went with it is closed: shown as it now stands.
      patch(keyOfEntry(target), { result: undefined, hidden: out.hidden, reviews: withReviews(target.reviews, out.review).filter((r) => !(r.parentId === out.review.id && r.action === "retake")), ...target.result.before });
      // The blocks kept with it are open again.
      const copied = target.result.reviewId;
      setEntries((all) => all.map((e) => (e.block.id !== target.block.id && e.result?.reviewId === copied ? { ...e, result: undefined } : e)));
      if (target.result.before) setKnownType(target.block.id, target.result.before.type);
      setFlagged(target.block.id, out.review.status === "open" || out.review.status === "needs_person");
      setAt(entries.indexOf(target));
      setLast(null);
      setNotice("Undone.");
      refreshCounts(600);
      pokeReviewSteps();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [entries, last, busy, refreshCounts]);

  const pile = pileOf(source);
  const active = Object.values(filters).filter((v) => v.trim()).length;
  const filtered = active > 0;

  return (
    <>
      {/* One pile alone (the retakes in step 3) needs no picking. */}
      {todo.length + browse.length > 1 && <PileCards todo={todo.map(pileOf)} browse={browse.map(pileOf)} value={source} counts={counts} onPick={setSource} label="Block piles" />}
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
            {Math.max(total, entries.length).toLocaleString("en-GB")} {Math.max(total, entries.length) === 1 ? (source === "retakes" ? "retake" : "block") : source === "retakes" ? "retakes" : "blocks"} · click one to review it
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

/**
 * One block opened on its own, from a site's review (components/site-review-queue.tsx): the same view and
 * steps as a block opened from its pile, over the site, with a way back to the site in place of the arrows.
 * It is the block's waiting flag that is decided, when it has one. `onDecided` runs after each decision and
 * undo, so the site's list of blocks is read again.
 */
export function SingleBlockReview({ blockId, onClose, onDecided }: { blockId: string | null; onClose: () => void; onDecided?: () => void }) {
  const [loaded, setLoaded] = useState<{ id: string; entry: Entry | null; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    if (!blockId) return;
    let alive = true;
    reviewApi.queueItem(blockId).then(
      (item) => alive && setLoaded({ id: blockId, entry: item, error: item ? null : "This block is no longer captured." }),
      (e: Error) => alive && setLoaded({ id: blockId, entry: null, error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [blockId]);
  const current = blockId && loaded?.id === blockId ? loaded : null;
  const entry = current?.entry ?? null;
  const entryKey = entry ? keyOfEntry(entry) : null;
  const patch = (change: (e: Entry) => Entry) => setLoaded((l) => (l?.entry ? { ...l, entry: change(l.entry) } : l));

  const decided = (key: string, result: Result, out: ReviewOutcome, id: string, now?: Tagging) => {
    patch((e) => ({ ...e, result, hidden: out.hidden, reviews: withReviews(e.reviews, out.review, out.retake), ...now }));
    if (now) setKnownType(id, now.type);
    setFlagged(id, out.review.status === "open" || out.review.status === "needs_person" || Boolean(out.retake));
    setLast(key);
    setNotice(null);
    pokeReviewSteps();
    if (out.retake || out.review.action === "retake") pokeRetakes();
    onDecided?.();
  };
  const undo = async () => {
    if (!entry?.result || busy || last !== entryKey) return;
    const result = entry.result;
    setBusy(true);
    try {
      const out = await reviewApi.decide(result.reviewId, { decision: "undo", to: result.to });
      pokeLaterRetakes();
      patch((e) => ({ ...e, result: undefined, hidden: out.hidden, reviews: withReviews(e.reviews, out.review).filter((r) => !(r.parentId === out.review.id && r.action === "retake")), ...result.before }));
      if (result.before) setKnownType(entry.block.id, result.before.type);
      setFlagged(entry.block.id, out.review.status === "open" || out.review.status === "needs_person");
      setLast(null);
      setNotice({ id: entry.block.id, text: "Undone." });
      pokeReviewSteps();
      onDecided?.();
    } catch (e) {
      setNotice({ id: entry.block.id, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={blockId !== null} onClose={onClose} label="Review this block" className="h-[calc(100dvh-2rem)] max-w-[1500px] lg:overflow-hidden">
      {blockId && (current?.error ? (
        <div className="flex flex-col items-start gap-3 p-6 text-[13px]">
          <p className="text-destructive">This block could not be opened: {current.error}</p>
          <Button size="sm" variant="outline" onClick={onClose}>
            <ArrowLeft /> Back to the site
          </Button>
        </div>
      ) : !entry || !entryKey ? (
        <div className="shimmer h-full min-h-[60dvh] bg-muted" aria-busy />
      ) : (
        <Bench
          key={entryKey}
          stage={(marks) => <Stage item={entry} marks={marks} />}
          entry={entry}
          decision={(marks) => (
            <Decision
              marks={marks}
              entry={entry}
              entryKey={entryKey}
              position="A block of this site"
              ends={{ first: true, last: true }}
              busy={busy}
              setBusy={setBusy}
              notice={notice?.id === entry.block.id ? notice.text : null}
              canUndo={last === entryKey}
              onMove={() => {}}
              onDecided={decided}
              onUndo={() => void undo()}
              onBack={onClose}
            />
          )}
        />
      ))}
    </Dialog>
  );
}

/**
 * A store's blocks reviewed one after another, in place: the guided review a store opens in from My day
 * (components/review-wizard.tsx). The same view, steps and keys as a block opened from its pile; which block is shown,
 * and where Next and Back lead, is the wizard's. `onDecided` runs after each decision, and `onUndone` with the block whose
 * decision Z took back, which may be the one before the block on screen.
 */
export function BlockWalk({ blockId, position, ends, onMove, onDecided, onUndone }: {
  blockId: string; position: string; ends: { first: boolean; last: boolean }; onMove: (by: number) => void;
  /** `copies`: the blocks kept with it in the same go, or opened again with its undo. */
  onDecided: (blockId: string, copies: string[]) => void; onUndone: (blockId: string, copies: string[]) => void;
}) {
  const [loaded, setLoaded] = useState<Record<string, { entry: Entry | null; error: string | null }>>({});
  const asked = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (asked.current.has(blockId)) return;
    asked.current.add(blockId);
    reviewApi.queueItem(blockId).then(
      (item) => setLoaded((all) => ({ ...all, [blockId]: { entry: item, error: item ? null : "This block is no longer captured." } })),
      (e: Error) => setLoaded((all) => ({ ...all, [blockId]: { entry: null, error: e.message } })),
    );
  }, [blockId, attempt]);
  const current = loaded[blockId];
  const entry = current?.entry ?? null;
  const entryKey = entry ? keyOfEntry(entry) : null;
  const patch = (id: string, change: (e: Entry) => Entry) => setLoaded((all) => (all[id]?.entry ? { ...all, [id]: { entry: change(all[id].entry!), error: null } } : all));
  /** Blocks whose reviews changed without being on screen (kept with another, or that undone): read again when next opened. */
  const forget = (ids: string[]) => {
    if (!ids.length) return;
    for (const id of ids) asked.current.delete(id);
    setLoaded((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !ids.includes(id))));
  };

  const decided = (_key: string, result: Result, out: ReviewOutcome, id: string, now?: Tagging) => {
    patch(id, (e) => ({ ...e, result, hidden: out.hidden, reviews: withReviews(e.reviews, out.review, out.retake), ...now }));
    if (now) setKnownType(id, now.type);
    setFlagged(id, out.review.status === "open" || out.review.status === "needs_person" || Boolean(out.retake));
    setLast(id);
    setNotice(null);
    if (out.retake || out.review.action === "retake") pokeRetakes();
    forget(out.copies ?? []);
    onDecided(id, out.copies ?? []);
  };
  const undo = async () => {
    const target = last ? loaded[last]?.entry : null;
    if (!last || !target?.result || busy) return;
    const result = target.result;
    setBusy(true);
    try {
      const out = await reviewApi.decide(result.reviewId, { decision: "undo", to: result.to });
      pokeLaterRetakes();
      patch(last, (e) => ({ ...e, result: undefined, hidden: out.hidden, reviews: withReviews(e.reviews, out.review).filter((r) => !(r.parentId === out.review.id && r.action === "retake")), ...result.before }));
      if (result.before) setKnownType(last, result.before.type);
      setFlagged(last, out.review.status === "open" || out.review.status === "needs_person");
      setNotice({ id: last, text: "Undone." });
      setLast(null);
      forget(out.copies ?? []);
      onUndone(last, out.copies ?? []);
    } catch (e) {
      setNotice({ id: blockId, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (current?.error) {
    return (
      <div className="flex flex-col items-start gap-3 p-6 text-[13px]">
        <p className="text-destructive">This block could not be opened: {current.error}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { asked.current.delete(blockId); setLoaded((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== blockId))); setAttempt((n) => n + 1); }}>
            Try again
          </Button>
          <Button size="sm" variant="outline" disabled={ends.last} onClick={() => onMove(1)}>
            Next <ArrowRight />
          </Button>
        </div>
      </div>
    );
  }
  if (!entry || !entryKey) return <div className="shimmer h-full min-h-[60dvh] bg-muted" aria-busy />;
  return (
    <Bench
      key={entryKey}
      stage={(marks) => <Stage item={entry} marks={marks} />}
      entry={entry}
      decision={(marks) => (
        <Decision
          marks={marks}
          entry={entry}
          entryKey={entryKey}
          position={position}
          ends={ends}
          arrows={false}
          busy={busy}
          setBusy={setBusy}
          notice={notice?.id === entry.block.id ? notice.text : null}
          canUndo={Boolean(last)}
          onMove={onMove}
          onDecided={decided}
          onUndo={() => void undo()}
        />
      )}
    />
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

/** Why a block is in the pile, in a line: its flag, its hide, or only where it is from. `failed`: its page's retake failed and waits for Try again. */
function whyOf(e: Entry, failed: boolean): string {
  const waiting = e.reviews.find((r) => r.id === e.reviewId);
  if (waiting) {
    const what = waiting.action === "retake"
      ? waiting.status === "needs_person" ? `${ABOUT_LABEL[waiting.about]} retake: needs a person` : `${ABOUT_LABEL[waiting.about]} retake ${failed ? "failed" : "waiting"}${waiting.attempt ? `, try ${waiting.attempt}` : ""}`
      : waiting.action === "retag" && waiting.proposedType ? `Type → ${labelFor(waiting.proposedType)}` : waiting.status === "needs_person" ? "Needs a person" : "Flagged";
    return [what, waiting.issue ? saidIssue(waiting.issue) : waiting.action === "hide" ? "no reason given" : null, waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ");
  }
  if (e.hidden) return `Hidden${e.hiddenReason ? ` · ${e.hiddenReason.replace(/^review: /, "")}` : ""}`;
  return `${asPage({ type: e.block.pageType, name: e.block.pageName })} · ${e.block.viewport === "mobile" ? "Mobile" : "Web"}`;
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
  const about = entry.reviews.find((r) => r.id === entry.reviewId)?.about ?? "block";
  const failed = useRetakeFailed(b.host, b.pageUrl);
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
          {/* A retake of the full page or the whole site: the block only stands in for it, so it is not named. */}
          <span className="font-medium">{about === "block" ? labelFor(entry.type) : ABOUT_LABEL[about]}</span>
          <span className="text-muted-foreground"> · {b.host}{about === "block" ? "" : new URL(b.pageUrl).pathname}</span>
        </span>
        {entry.result ? (
          <span className="flex items-center gap-1 text-[12px] text-foreground">
            <Check className="size-3 shrink-0 text-primary" strokeWidth={3} aria-hidden />
            <span className="truncate">{entry.result.text}</span>
          </span>
        ) : (
          <span className="block truncate text-[12px] text-muted-foreground">{whyOf(entry, failed)}</span>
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
    <div className="grid lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_390px] xl:grid-cols-[minmax(0,1fr)_440px] 2xl:grid-cols-[minmax(0,1fr)_480px]">
      {stage(marks)}
      {decision(marks)}
    </div>
  );
}

/** The side of the queue where one block is decided, and the keyboard for all of it. */
function Decision({
  entry, entryKey, marks, position, ends, busy, setBusy, notice, canUndo, onMove, onDecided, onUndo, onBack, arrows = true,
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
  /** Opened on its own from a site's review: a way back to the site in place of the arrows through a pile. */
  onBack?: () => void;
  /** False where the screen around it has its own Back and Next (the guided review): the arrow keys still move. */
  arrows?: boolean;
}) {
  /** The review this entry is in the queue for, while it still waits for a decision. */
  const waiting = useMemo(() => entry.reviews.find((r) => r.id === entry.reviewId && (r.status === "open" || r.status === "needs_person")) ?? null, [entry]);
  const [issue, setIssue] = useState<Issue | null>(waiting && isIssue(waiting.issue) ? waiting.issue : null);
  const [comment, setComment] = useState("");
  const [section, setSection] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  // A hide that needs an "anyway": submitting again confirms it.
  const [confirm, setConfirm] = useState<{ codes: string[]; message: string } | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  // Step 1: what is to be done. Nothing goes until Submit.
  const [kind, setKind] = useState<Kind | null>(null);
  // When the page retake that comes with the decision starts (migration 0047): asked only when there is one.
  const [when, setWhen] = useState<RetakeWhen | null>(null);
  // With "Correct the type": the type picked in step 2, sent on Submit.
  const [newType, setNewType] = useState<{ type: string; tags: string[] | undefined; layout?: string | null; also?: string[] } | null>(null);
  // "Same as previous": the last correction made on this page, when it would change this block. Read once, as the block opens.
  const [same] = useState(() => (entry.result || (waiting && waiting.action === "retake") ? null
    : sameAsLast(lastFix, { pageUrl: entry.block.pageUrl, viewport: entry.block.viewport, blockType: entry.blockType, layout: entry.layout, alsoTypes: entry.alsoTypes })));
  // The blocks like this one on its page, which a Keep can take with it (lib/review-alike.ts). Asked for as the block
  // opens, so a quick K and Enter never goes before the list is here. Null while it loads.
  const canShare = !waiting && !entry.hidden && !entry.result;
  const [asked, setAsked] = useState<{ ask: number; group: AlikeGroup } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [alikeAsk, setAlikeAsk] = useState(0);
  const sourceId = entry.block.id;
  const alike = asked?.ask === alikeAsk ? asked.group : null;
  useEffect(() => {
    if (!canShare) return;
    let alive = true;
    const have = (group: AlikeGroup) => {
      if (!alive) return;
      setAsked({ ask: alikeAsk, group });
      setPicked(new Set(group.blocks.map((b) => b.id)));
    };
    reviewApi.alike(sourceId).then(have, () => have({ type: "", blocks: [] }));
    return () => {
      alive = false;
    };
  }, [sourceId, canShare, alikeAsk]);
  /** The blocks that go with a Keep of this one: the ticked ones. */
  const together = useMemo(() => (kind === "keep" && canShare && alike ? alike.blocks.filter((b) => picked.has(b.id)) : []), [kind, canShare, alike, picked]);
  const alikeShown = kind === "keep" && canShare && (alike?.blocks.length ?? 0) > 0;
  const tickAll = (on: boolean) => setPicked(new Set(on && alike ? alike.blocks.map((b) => b.id) : []));
  // The marked parts go with whatever is decided; none marked sends nothing.
  const { regions, setRegions, marking, setMarking } = marks;
  const marked = regions.length ? regions : undefined;
  /** What a marked part still has to say before anything is decided: what it is, and the comment "Other" needs. */
  const unsaid = useMemo(() => {
    const unnamed = regions.findIndex((r) => !r.element);
    if (unnamed >= 0) return `say what part ${unnamed + 1} is (a button, a badge, a label…)`;
    const bare = regions.findIndex((r) => (r.element === "other" || r.issue === "other") && !r.note?.trim());
    return bare >= 0 ? `part ${bare + 1} is set to "Other": say what in its comment` : null;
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
  const choose = (next: Kind) => {
    setHint(null);
    setConfirm(null);
    setKind(next);
    setWhen(null);
  };
  /** Fill in "Correct the type" with the last correction. Nothing is sent: Submit still does that. */
  const fillSame = () => {
    if (!same || entry.result) return;
    choose("retag");
    setNewType({ type: same.type, tags: undefined, layout: same.layout, also: same.also });
  };
  const undoIt = () => {
    lastFix = null;
    onUndo();
  };

  // What the chosen action asks for (the same rules the server keeps).
  const chosenIssue = issue ?? (waiting && isIssue(waiting.issue) ? waiting.issue : null);
  /** What is being decided: this block, unless the entry is a retake asked for its full page or its whole site (the block then only stands in for it). */
  const about = waiting?.action === "retake" ? waiting.about : "block";
  /** A retake is being decided: Keep closes it, the block (if hidden) stays as it is. */
  const onRetake = waiting?.action === "retake";
  const decideIt = Boolean(waiting) && !(waiting?.action === "retake" && kind === "hide");
  // A retake waiting for a person goes back to the crawler for one more try; one waiting for the crawler is on its way already.
  const sendBack = waiting?.action === "retake" && waiting.status === "needs_person" && kind === "retake";
  const retakeWaiting = waiting?.action === "retake" && !(waiting.status === "needs_person");
  /** The retake being decided failed: the crawler is not on it any more, Try again (above Submit) sends it back. */
  const retakeFailed = useRetakeFailed(entry.block.host, entry.block.pageUrl) && retakeWaiting;
  // An agent's own issue label stands for a hide of its flag; anything a person starts needs one from the list.
  const issueNeeded = (kind === "hide" || kind === "retake") && !sendBack && !(decideIt && kind === "hide" && waiting?.issue);
  const commentNeeded = chosenIssue === "other" && !comment.trim() && !waiting?.comment && kind !== null && kind !== "keep" && !sendBack;
  /**
   * A hide the server will pair with a page retake (lib/review-rules.ts hideChecks: a page-fault issue, or a
   * block taller than half its page). The same rule, run here, so Submit says so before it is pressed.
   */
  const autoRetake = useMemo(
    () => (kind === "hide" ? autoRetakeReason({ host: entry.block.host, issue: chosenIssue, blockHeight: entry.block.h, pageHeight: entry.page.height, pageType: entry.block.pageType }) : null),
    [kind, chosenIssue, entry],
  );
  // A decision that opens a page retake asks when it starts: now, later (Retakes to start), or, for a hide, not at all.
  const askWhen = !entry.result && ((kind === "hide" && autoRetake !== null) || (kind === "retake" && !retakeWaiting));
  const missing: string | null =
    !kind ? "choose what to do (step 1)."
    : kind === "retake" && retakeWaiting ? (retakeFailed ? "press Try again to send this page back to the crawler, or choose something else in step 1." : "this page is already waiting for a retake: choose something else in step 1.")
    : kind === "retag" && !newType ? "pick the right type (step 2)."
    : issueNeeded && !chosenIssue ? "say what is wrong (step 2)."
    : kind === "keep" && canShare && !alike ? "one moment: looking for blocks like this one on its page."
    : unsaid ? `${unsaid} (step ${alikeShown ? 4 : 3}).`
    : commentNeeded ? "\"Other\" needs a comment saying what is wrong (step 4)."
    : askWhen && !when ? "choose when the retake starts (the last step)."
    : null;

  /** Set the block's type by hand: on its waiting review when there is one, as a review of its own otherwise. */
  const retag = useCallback(
    async (type: string, tags: string[] | undefined, layout?: string | null, also?: string[]) => {
      if (busy || entry.result) return;
      if (unsaid) return setHint(`To submit: ${unsaid}.`);
      const note = comment.trim() || undefined;
      const before: Tagging = { type: entry.type, blockType: entry.blockType, tags: entry.tags, tagSource: entry.tagSource, layout: entry.layout, alsoTypes: entry.alsoTypes };
      const now: Tagging = { type, blockType: type, tags: tags ?? entry.tags, tagSource: "manual", layout: layout !== undefined ? layout : entry.layout, alsoTypes: entry.alsoTypes && (also ?? entry.alsoTypes).filter((t) => t !== type) };
      const fix: LastFix = { pageUrl: entry.block.pageUrl, viewport: entry.block.viewport, type, layout: now.layout, also: now.alsoTypes };
      setBusy(true);
      setHint(null);
      try {
        if (waiting && waiting.action !== "retake") {
          const out = await reviewApi.decide(waiting.id, { decision: "retag", type, tags, layout, also, note, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open", before }, out, entry.block.id, now);
          lastFix = fix;
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: "retag", type, tags, layout, also, issue: issue ?? undefined, comment: note, regions: marked });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected", before }, out, entry.block.id, now);
          lastFix = fix;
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
      const note = comment.trim() || undefined;
      const confirmed = confirm && kind === "hide" ? confirm.codes : undefined;
      const retake = askWhen && when ? when : undefined;
      setBusy(true);
      setHint(null);
      try {
        if (decideIt && waiting) {
          const out = await reviewApi.decide(waiting.id, { decision: kind, issue: issue ?? undefined, note, scope: section ? "section" : undefined, confirm: confirmed, regions: marked, retake });
          onDecided(entryKey, { text: textOf(out), reviewId: waiting.id, to: "open" }, out, entry.block.id);
        } else {
          const out = await reviewApi.create({ blockId: entry.block.id, action: kind, issue: chosenIssue, comment: note, scope: kind === "hide" && section ? "section" : undefined, confirm: confirmed, regions: marked, retake,
            alike: kind === "keep" && together.length ? together.map((b) => b.id) : undefined });
          onDecided(entryKey, { text: textOf(out), reviewId: out.review.id, to: "rejected" }, out, entry.block.id);
        }
        if (retake === "later") pokeLaterRetakes();
      } catch (e) {
        if (e instanceof ReviewApiError && e.code === "CONFIRM_REQUIRED") {
          const needed = e.checks.filter((c) => c.confirm);
          setConfirm({ codes: needed.map((c) => c.code), message: needed.map((c) => c.message).join(" ") });
        } else {
          // The list of blocks like it went stale (someone reviewed one meanwhile): it is read again, nothing was kept.
          if (e instanceof ReviewApiError && e.code === "ALIKE_CHANGED") setAlikeAsk((n) => n + 1);
          setHint((e as Error).message);
        }
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, issue, chosenIssue, waiting, decideIt, comment, section, confirm, onDecided, marked, askWhen, when, together],
  );

  /** The last step: only when every needed step is done. */
  const submit = useCallback(() => {
    if (busy || entry.result) return;
    if (missing) return setHint(`To submit: ${missing}`);
    if (kind === "retag") return void (newType && retag(newType.type, newType.tags, newType.layout, newType.also));
    if (kind) void act(kind);
  }, [busy, entry.result, missing, kind, newType, retag, act]);

  // The keyboard, but not while typing a comment or a filter. H, K, R and T choose step 1; Enter submits.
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
      if (key === "enter") run(submit);
      else if (key === "h") run(() => !entry.result && choose("hide"));
      else if (key === "k") run(() => !entry.result && choose("keep"));
      else if (key === "r") run(() => !entry.result && choose("retake"));
      else if (key === "t") run(() => !entry.result && choose("retag"));
      else if (askWhen && key === "n") run(() => setWhen("now"));
      else if (askWhen && key === "l") run(() => setWhen("later"));
      else if (askWhen && kind === "hide" && key === "d") run(() => setWhen("none"));
      else if (key === "z") run(undoIt);
      else if (key === "p" && same) run(fillSame);
      else if (key === "s") run(() => setSection((on) => !on));
      else if (key === "a" && alikeShown) run(() => tickAll(together.length === 0));
      else if (key === "c") run(() => commentRef.current?.focus());
      else if (key === "m") run(() => !entry.result && setMarking(!marking));
      else if (!onBack && (key === "arrowright" || key === "arrowdown")) run(() => onMove(1));
      else if (!onBack && (key === "arrowleft" || key === "arrowup")) run(() => onMove(-1));
      else if (/^[1-9]$/.test(key)) run(() => setIssue(ISSUES[Number(key) - 1].key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tickAll only reads `alike`, which `together` follows
  }, [submit, onUndo, onMove, onBack, entry.result, marking, setMarking, askWhen, kind, alikeShown, together, same]);

  const needsPerson = waiting?.action === "retake" && waiting.status === "needs_person";
  const submitLabel =
    kind === "hide" ? (confirm ? "Hide it anyway" : section ? `Hide every ${labelFor(entry.type).toLowerCase()} block`
      : !autoRetake || when === "none" ? "Hide this block" : when === "later" ? "Hide this block, retake it later" : "Hide and retake this block")
    : kind === "keep" ? (entry.hidden && !onRetake ? "Bring it back to the wall" : onRetake ? `Close the retake of ${ABOUT_WORDS[about]}`
      : together.length ? `Keep all ${together.length + 1} ${labelFor(entry.type).toLowerCase()} blocks` : "Keep it on the wall")
    : kind === "retake" ? (needsPerson ? (when === "later" ? "Send for one more try, later" : "Send for one more try") : when === "later" ? "Retake this block later" : "Retake this block now")
    : kind === "retag" ? (newType ? `${newType.type === entry.blockType ? "Keep the type as" : "Set the type to"} ${labelFor(newType.type)}` : "Correct the type")
    : "Submit";

  const steps: GuideStep[] = [
    {
      key: "do",
      title: onRetake ? `What do you want to do about this retake of ${ABOUT_WORDS[about]}?` : "What do you want to do with this block?",
      state: kind ? "done" : "needed",
      hint: kind ? null : "Pick one. Nothing is saved until you press Submit at the bottom.",
      body: (
        <div className="flex flex-col gap-1.5">
        {same && !entry.result && (
          <button
            type="button" onClick={fillSame} disabled={busy}
            className={cn("flex items-center gap-2 rounded-lg border border-dashed border-primary/50 bg-primary/5 px-2.5 py-2 text-left text-[12px] outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring",
              kind === "retag" && newType?.type === same.type && "border-solid border-primary")}
          >
            <Copy className="size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">Same as previous:</span> {labelFor(same.type)}
              {same.layout ? <span className="text-muted-foreground"> · {layoutLabel(same.layout)} layout</span> : null}
              {same.also?.length ? <span className="text-muted-foreground"> · also {same.also.map(labelFor).join(", ")}</span> : null}
              <span className="block text-[11px] text-muted-foreground">What you set on the last block of this page. It fills in the type; you still press Submit.</span>
            </span>
            <Kbd>P</Kbd>
          </button>
        )}
        <div role="radiogroup" aria-label="What to do" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <ChoiceCard on={kind === "hide"} onClick={() => choose("hide")} icon={<EyeOff />} kbd="H" title="Hide this block" about={about === "block" ? "Something is wrong with it: take it off the wall. It stays on its page." : `Only the block shown, not ${ABOUT_WORDS[about]}. The retake still waits.`} />
          <ChoiceCard
            on={kind === "keep"} onClick={() => choose("keep")} icon={<Check />} kbd="K"
            title={onRetake ? "No retake needed" : entry.hidden ? "Bring it back" : "Keep it"}
            about={onRetake ? `Closes this retake: ${ABOUT_WORDS[about]} is fine as it is.` : entry.hidden ? "It should not be hidden: put it back on the wall." : "Nothing is wrong: it stays on the wall."}
          />
          <ChoiceCard
            on={kind === "retake"} onClick={() => choose("retake")} icon={<RotateCcw />} kbd="R"
            title={needsPerson ? "One more try" : onRetake ? `Retake ${ABOUT_WORDS[about]}` : "Retake this block"}
            about={needsPerson ? `Its retakes ran out: the crawler tries ${ABOUT_WORDS[about]} once more.` : retakeFailed ? "It failed. Press Try again at the bottom to send it back to the crawler." : onRetake ? "Already asked: it waits for the crawler." : "This block was captured wrongly. The crawler captures its page again to fix it."}
            disabled={retakeWaiting}
          />
          <ChoiceCard on={kind === "retag"} onClick={() => choose("retag")} icon={<Tag />} kbd="T" title="Correct the type" about={about === "block" ? "The block is fine, but it is called the wrong kind of section." : "Only the block shown: it is called the wrong kind of section."}
            note={<><span className="text-muted-foreground">Now:</span> <span className="truncate font-semibold">{typeBadgeOf(entry)}</span></>}
          />
        </div>
        </div>
      ),
    },
    ...(alikeShown && alike ? [{
      key: "alike",
      title: `${alike.blocks.length} more like it on this page`,
      state: together.length ? "done" : "optional",
      hint: together.length ? `The ${together.length} ticked ${together.length === 1 ? "is" : "are"} kept with this one. Untick any that look different: ${together.length === alike.blocks.length ? "those" : "the unticked ones"} stay to be reviewed.`
        : "None ticked: only this block is kept.",
      body: (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" disabled={together.length === alike.blocks.length} onClick={() => tickAll(true)}>Tick all</Button>
            <Button size="sm" variant="outline" disabled={together.length === 0} onClick={() => tickAll(false)}>Just this one</Button>
            <span className="text-[11px] text-muted-foreground"><Kbd>A</Kbd> all or none</span>
          </div>
          <AlikeTiles blocks={alike.blocks} picked={picked} onToggle={(id) => setPicked((now) => {
            const next = new Set(now);
            if (!next.delete(id)) next.add(id);
            return next;
          })} />
        </div>
      ),
    } satisfies GuideStep] : []),
    kind === "retag"
      ? {
          key: "what",
          title: "Pick the right type",
          state: newType ? "done" : "needed",
          hint: newType ? null : entry.alsoTypes ? "Type to search, then press the main type (or Enter). Two things at once? Press “+ Also” first." : "Type to search, then press the type (or Enter).",
          body: newType ? (
            <div className="flex flex-col gap-3">
            <p className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-[12px]">
              <span>
                New type: <span className="font-semibold">{labelFor(newType.type)}</span>{" "}
                    <span className="text-muted-foreground">{entry.blockType === newType.type ? "(the same as now)" : entry.blockType ? `(was ${labelFor(entry.blockType)})` : "(no type before)"}</span>
                {(newType.also ?? (entry.alsoTypes ?? []).filter((t) => t !== newType.type)).length > 0 && <span className="text-muted-foreground"> · also {(newType.also ?? (entry.alsoTypes ?? []).filter((t) => t !== newType.type)).map(labelFor).join(", ")}</span>}
              </span>
              <button type="button" onClick={() => setNewType(null)} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                Change
              </button>
            </p>
            {entry.layout !== undefined && (
              <LayoutChoice
                value={newType.layout !== undefined ? newType.layout : layoutToStartFrom(waiting?.proposedLayout, entry.layout) ?? null}
                onChange={(layout) => setNewType({ ...newType, layout })}
                disabled={busy}
              />
            )}
            </div>
          ) : (
            <Suspense fallback={<p className="text-[12px] text-muted-foreground">Loading the block types…</p>}>
              <RetagPicker
                now={typeNowOf(entry)}
                suggested={waiting?.proposedType ?? null}
                pageType={entry.block.pageType}
                tags={waiting?.proposedTags ?? entry.tags}
                layout={layoutToStartFrom(waiting?.proposedLayout, entry.layout)}
                also={entry.alsoTypes && (waiting?.proposedAlso ?? entry.alsoTypes)}
                busy={busy}
                onPick={(type, tags, layout, also) => setNewType({ type, tags, layout, also })}
                onCancel={() => setKind(null)}
              />
            </Suspense>
          ),
        }
      : {
          key: "what",
          title: "What is wrong with it?",
          state: !kind ? "waiting" : kind === "keep" || (sendBack && !chosenIssue) ? "skipped" : chosenIssue ? "done" : issueNeeded ? "needed" : "optional",
          hint: !kind ? "Do step 1 first." : kind === "keep" ? (onRetake ? "Not needed when you close the retake." : "Not needed when you keep it.") : sendBack ? "Not needed: the page goes back to the crawler as it is." : issueNeeded ? "Pick the one that fits best (or press 1 to 9)." : "Optional: the flag already says why.",
          body: (
            <>
              {waiting?.action === "retag" && waiting.proposedType && (
                <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
                  {waiting.reviewer.label} suggests the type <span className="font-medium">{labelFor(waiting.proposedType)}</span>. Choose <span className="font-medium">Correct the type</span> in step 1 to set it, or <span className="font-medium">Keep it</span> to leave the type as it is.
                </p>
              )}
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
              {issue && PAGE_ISSUES.includes(issue) && kind !== "hide" && (
                <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
                  {issueLabel(issue)} is usually a capture fault. A retake of this block is the fix; hiding it also opens one.
                </p>
              )}
            </>
          ),
        },
    {
      key: "part",
      title: "Point at the part (if one part is wrong)",
      state: !kind ? "waiting" : unsaid ? "needed" : regions.length ? "done" : "optional",
      hint: !kind ? "Do step 1 first." : regions.length ? null : "Optional. Draw a box over one element of the block and say what it is: a button, a badge, a label.",
      body: (
        <div className="flex shrink-0 flex-col gap-1.5">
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
        </div>
      ),
    },
    {
      key: "comment",
      title: "Add a comment",
      state: !kind ? "waiting" : commentNeeded ? "needed" : comment.trim() ? "done" : "optional",
      hint: !kind ? "Do step 1 first." : commentNeeded ? "Needed: you picked \"Other\", so say what is wrong." : "Optional. Anything the next person should know.",
      body: (
        <>
          <textarea
            ref={commentRef}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            maxLength={2000}
            aria-label="Comment"
            placeholder={commentNeeded ? "Say what is wrong (needed with Other)" : "Optional · C to jump here"}
            className={cn(
              "min-h-14 w-full shrink-0 resize-none rounded-lg border bg-background px-2.5 py-1.5 leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30",
              commentNeeded && "border-primary",
            )}
          />
          {kind === "hide" && (
            <label className="flex items-start gap-2 text-[12px] text-muted-foreground">
              <input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
              <span className="text-pretty">
                <Kbd>S</Kbd> Hide every {labelFor(entry.type).toLowerCase()} block of {entry.block.host} ({entry.block.viewport === "mobile" ? "mobile" : "web"}), not just this one
              </span>
            </label>
          )}
        </>
      ),
    },
    ...(askWhen
      ? [retakeWhenStep({ about, value: when, onChange: setWhen, none: kind === "hide", keys: true, hint: kind === "hide" ? "This hide also asks for a retake. Pick when." : undefined })]
      : []),
  ];

  return (
    <aside aria-label="Decision" className="flex flex-col border-t bg-card text-[13px] lg:h-full lg:min-h-0 lg:border-t-0 lg:border-l">
      {/* Where in the pile, and on to the next: never scrolled away. The window's own close button sits to the right of it. */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 pr-14">
        {onBack ? (
          <Button size="sm" variant="outline" onClick={onBack}>
            <ArrowLeft /> Back to the site
          </Button>
        ) : arrows && (
          <>
            <Button size="icon-sm" variant="outline" aria-label="Previous block" disabled={ends.first} onClick={() => onMove(-1)}>
              <ArrowLeft />
            </Button>
            <Button size="icon-sm" variant="outline" aria-label="Next block" disabled={ends.last} onClick={() => onMove(1)}>
              <ArrowRight />
            </Button>
          </>
        )}
        <span className="min-w-0 truncate font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
        {/* Undo lives up here, not under Submit: the pinned part below stays short, so the steps get the room. */}
        <Button size="sm" variant="ghost" className="ml-auto shrink-0" disabled={busy || !canUndo} onClick={undoIt}>
          <Undo2 /> Undo <Kbd>Z</Kbd>
        </Button>
      </div>

      <div className="flex flex-col gap-4 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      <About item={entry} />

      {entry.result ? (
        <div className="flex flex-col items-start gap-2">
          <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
            <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-3" strokeWidth={3} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 text-pretty">{entry.result.text}</span>
          </p>
          {onBack && (
            <Button size="sm" onClick={onBack}>
              <ArrowLeft /> Back to the site
            </Button>
          )}
        </div>
      ) : (
        <>
          {about === "block" ? (
            <ReviewingAbout about="block">{waiting?.action === "retake" ? "A retake was asked for this block: its page is captured again to fix it." : onBack ? "To review the full page or the whole site, go back to the site." : null}</ReviewingAbout>
          ) : (
            <p className="flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[12px] text-pretty">
              <AboutBadge about={about} />
              <span className="min-w-0 flex-1 pt-px">
                <span className="font-medium">This retake was asked for {ABOUT_WORDS[about]}, not for one block.</span>{" "}
                <span className="text-muted-foreground">The block shown is only the first one of the page.</span>
              </span>
            </p>
          )}
          <StepGuide steps={steps} label="Review this block, step by step" />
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

      {/* The last step, pinned under whatever the panel holds: grey until the steps above are done. */}
      <div className="flex shrink-0 flex-col gap-2 border-t p-3">
        <RetakeProgress host={entry.block.host} url={entry.block.pageUrl} />
        {confirm && !entry.result && <p className="text-[12px] text-pretty text-destructive">{confirm.message} Submit again to hide it anyway.</p>}
        {autoRetake && kind === "hide" && when !== "none" && !entry.result && (
          <p role="note" className="flex items-start gap-2 rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">
            <RotateCcw className="mt-0.5 size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
            <span>
              <span className="font-medium">This also retakes this block.</span> {autoRetake}{" "}
              {when === "now" ? "Submit hides the block and starts the retake now."
                : when === "later" ? "Submit hides the block; its retake waits in Retakes to start."
                : "Choose when in step 5, or not at all."}
            </span>
          </p>
        )}
        {(hint ?? notice) && (
          <p role="status" className="text-[12px] text-pretty text-muted-foreground">
            {hint ?? notice}
          </p>
        )}
        {!entry.result && <SubmitStep compact step={steps.length + 1} label={submitLabel} missing={missing} busy={busy} onSubmit={submit} />}
      </div>
    </aside>
  );
}

/**
 * The blocks that can be kept with the one being reviewed, small, each a tick box: ticked ones share its Keep. Wide
 * blocks (a product card in a list) are shown whole; tall ones from their top.
 */
function AlikeTiles({ blocks, picked, onToggle }: { blocks: AlikeTile[]; picked: ReadonlySet<string>; onToggle: (id: string) => void }) {
  return (
    <ul aria-label="Blocks like this one" className="grid max-h-72 grid-cols-2 gap-1.5 overflow-y-auto p-0.5 [scrollbar-width:thin]">
      {blocks.map((b) => {
        const on = picked.has(b.id);
        return (
          <li key={b.id}>
            <button
              type="button" role="checkbox" aria-checked={on} aria-label={`Block ${b.at} on this page`} title={`Block ${b.at} on this page`} onClick={() => onToggle(b.id)}
              className={cn(
                "relative block w-full overflow-hidden rounded-md border outline-none transition-[opacity,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                on ? "border-primary ring-1 ring-primary" : "opacity-50 hover:opacity-80",
              )}
              style={{ aspectRatio: Math.min(Math.max(b.w / Math.max(b.h, 1), 1), 5), backgroundColor: b.bg }}
            >
              <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} fromTop className="block h-full w-full object-cover object-top" />
              <span className={cn("absolute top-1 left-1 grid size-4 place-items-center rounded-sm border", on ? "border-primary bg-primary text-primary-foreground" : "bg-background")} aria-hidden>
                {on && <Check className="size-3" strokeWidth={3} />}
              </span>
              <span className="absolute right-1 bottom-1 rounded-sm bg-background/85 px-1 font-mono text-[10px] leading-4 tabular-nums text-muted-foreground" aria-hidden>{b.at}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const textOf = (out: ReviewOutcome) => {
  // An open retake with a note was sent back to the crawler by a person: the note says so, with its try.
  const base = out.review.status === "open"
    ? (out.review.action === "retake" ? (out.review.later ? retakeOpened(out.review) : (out.review.resolutionNote ?? retakeOpened(out.review))) : "Left open.")
    : (out.review.resolutionNote ?? "Done.");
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

/** What a block's type is now, for the line that says it and for the picker: the crawler's name for the block is a hint, not a type. */
/** The type a block has now, in a few words for a badge: its Blimp type, or that it has none with the crawler's name as the hint. */
const typeBadgeOf = (item: QueueItem): string => (item.blockType ? labelFor(item.blockType) : isUnnamed(item.block.typeHint) ? "No type yet" : `No type yet · crawler: ${labelFor(item.block.typeHint)}`);
const typeNowOf = (item: QueueItem): TypeNow => ({ blockType: item.blockType, typeHint: item.block.typeHint, tagSource: item.tagSource, setBy: typeSetBy(item.reviews, item.blockType) });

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
        {shape && <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">{shape}</span>}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
        <a href={b.pageUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Source page <ExternalLink className="size-3" aria-hidden />
        </a>
        <a href={`/blocks?open=${encodeURIComponent(b.id)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open the block <ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
      {/* The facts about the block are not what the reviewer decides by: one line, opened on demand. */}
      <details className="group/about">
        <summary className="flex cursor-pointer list-none items-center gap-1 rounded-sm text-[12px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 shrink-0 transition-transform duration-150 group-open/about:rotate-90" aria-hidden />
          <span className="min-w-0 truncate">
            Details: {item.blockType ? labelFor(item.blockType) : isUnnamed(b.typeHint) ? "no type yet" : `${labelFor(b.typeHint)} (crawler's name)`} · {asPage({ type: b.pageType, name: b.pageName })} · {b.viewport === "mobile" ? "Mobile" : "Web"}
          </span>
        </summary>
        <div className="mt-1.5 flex flex-col gap-1.5 pl-[18px]">
          <CurrentType now={typeNowOf(item)} />
          {(item.alsoTypes?.length ?? 0) > 0 && <p className="text-muted-foreground">Also: {item.alsoTypes!.map(labelFor).join(", ")}</p>}
          {item.layout && <p className="text-muted-foreground">Layout: {layoutLabel(item.layout)}</p>}
          {item.tags.length > 0 && <p className="text-muted-foreground">Style tags: {item.tags.join(", ")}</p>}
          <p className="text-muted-foreground">
            {asPage({ type: b.pageType, name: b.pageName })} · {b.viewport === "mobile" ? "Mobile" : "Web"}{" "}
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
        </div>
      </details>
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
        {/* The type the block has now, on the picture: the first thing to judge it by. Outside the picture's box so it never covers the block. */}
        <p className="-mb-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold", item.blockType ? "bg-primary text-primary-foreground" : "border border-dashed bg-background text-muted-foreground")}>
            <Tag className="size-3" aria-hidden />
            <span className="sr-only">Current type: </span>{typeBadgeOf(item)}
          </span>
          {item.layout && <span className="rounded-md border bg-background px-1.5 py-0.5 text-muted-foreground">{layoutLabel(item.layout)} layout</span>}
          {(item.alsoTypes?.length ?? 0) > 0 && <span className="rounded-md border bg-background px-1.5 py-0.5 text-muted-foreground">also {item.alsoTypes!.map(labelFor).join(", ")}</span>}
        </p>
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
/** My reviews (/review/mine): the blocks and sites you decided, newest first, and what became of each. */
export function MyReviews() {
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
    {list.items.length > 0 && sites.length > 0 && <h2 className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Blocks and retakes</h2>}
    <ul className="flex flex-col divide-y rounded-xl border bg-card">
      {list.items.map(({ review: r, shot, hidden }) => (
        <li key={r.id} className="flex items-start gap-3 p-3 text-[13px]">
          <div className="h-14 w-24 shrink-0 overflow-hidden rounded-md border" style={{ background: shot?.bg }}>
            {r.about !== "block" && (
              <span className="grid h-full place-items-center bg-muted text-muted-foreground">{r.about === "page" ? <FileText className="size-5" aria-hidden /> : <Globe className="size-5" aria-hidden />}</span>
            )}
            {shot && r.about === "block" && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={assetUrl(shot.thumb ?? shot.src)} alt="" loading="lazy" decoding="async" className="block h-full w-full object-cover object-top" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate">
              <AboutBadge about={r.about} className="mr-1.5 align-middle" />
              <span className="font-medium">{r.action === "hide" && (r.status === "open" || r.status === "needs_person") ? "Flag" : actionLabel(r)}</span>
              {saidIssue(r.issue) && <span> · {saidIssue(r.issue)}</span>}
              <span className="text-muted-foreground">
                {" "}
                · {r.key.host}{r.about === "block" ? ` · ${labelFor(r.key.type)}` : r.about === "page" ? ` · ${new URL(r.key.url).pathname}` : ""} · {day(r.createdAt)}
              </span>
            </p>
            {r.comment && <p className="truncate text-muted-foreground">“{r.comment}”</p>}
            {r.action === "retake" && r.attempt != null && <p className="text-pretty text-muted-foreground">Try {r.attempt}: {r.recipe ?? "nothing different"}.</p>}
            <p className="text-pretty text-muted-foreground">
              {r.resolutionNote ?? (r.action === "retake" ? "Not done yet." : "Waiting for a decision.")}
              {r.resolvedBy && r.resolvedBy !== r.reviewer.label ? ` (${r.resolvedBy})` : ""}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", r.status === "open" || r.status === "needs_person" ? "bg-amber-400/25" : "bg-muted text-muted-foreground")}>
              {STATUS_LABEL[r.status]}
            </span>
            {r.blockId ? (
              <a href={`/blocks?open=${encodeURIComponent(r.blockId)}`} target="_blank" rel="noopener noreferrer" className="text-[12px] text-link underline-offset-4 hover:underline">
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
