"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Anchor, ArrowLeft, ArrowRight, Check, ExternalLink, Pencil, Star, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { PageImage, BlockImage, FullPageImage } from "@/components/sharp-image";
import { StoreIcon } from "@/components/store-icon";
import { useSiteBlocks } from "@/components/site-block-picker";
import { ViewportSwitch } from "@/components/viewport-switch";
import type { Viewport } from "@/contracts/block";
import { cn } from "@/lib/utils";
import { DayTimer } from "@/components/review-day";
import { PileCards, type Pile } from "@/components/pile-cards";
import { StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { labelFor, PAGE_TYPE_LABEL } from "@/lib/blocks";
import { industryLabel, platformLabel, rankLabel } from "@/lib/stores";
import { siteVerdictLabel } from "@/lib/review-rules";
import type { SiteBlock } from "@/lib/reviews";
import { DESIGN_STRENGTHS, DESIGN_TIERS, FEW_COMPARISONS, strengthLabel, tierLabel, weaknessLabel, type DesignTier } from "@/lib/design-rating";
import {
  designReviewApi, type AnchorStore, type DesignQueueCounts, type DesignQueueItem, type DesignQueueSource, type DesignReport,
} from "@/lib/design-review";

/**
 * /review, Rate design tab · how good each store's design is, in the team's judgement (design quality
 * ranking brief). One store at a time: its home, collection, product and cart pages one at a time,
 * desktop and phone side by side as full-resolution captures of the whole page, and its design
 * profile beside them. Sites only for now: blocks are rated in the Blocks tab (RATE_BLOCKS_HERE).
 * The panel is a guide read from top to bottom (components/review-step-guide.tsx): 1 what it does well and
 * 2 what it does badly (at least one of each), 3 why (optional), 4 the score from 1 to 4, last, once the store is
 * looked at; then Submit, grey until all but the why are done. On the keyboard:
 *
 *   1 to 4 picks the score · Enter submits
 *   letters tick strengths (shown on each chip) · Shift and the same letter ticks it a weak point
 *   E the note
 *   [ and ] the previous and next page of the store · V switches Web and Mobile
 *   A shows a rated store as an anchor of its tier · X dismisses an agent's suggestion
 *   arrows move · Z undoes the last rating or pick
 *
 * Calibration before volume: in "To rate" and "Second opinion" another person's tier is kept from you
 * until you have rated the store, so two people rate the first stores apart and the report compares
 * them. The anchors show what each tier looks like.
 */

const PILES: (Pile<DesignQueueSource> & { about: string; empty: string })[] = [
  {
    key: "rate", label: "To rate", sub: "Nobody has rated it yet",
    about: "Stores nobody has rated, the most visited first, so the stores users see most are rated first. Only stores judged of value, or not judged yet, are here: a store with capture problems is fixed first in the Sites tab.",
    empty: "Every store that can be rated has a rating.",
  },
  {
    key: "second", label: "Second opinion", sub: "Rated once, needs another",
    about: "Stores one other person rated that need a second: the first 50 stores (the calibration) and every Exceptional. Their tier is hidden until you rate, so the two ratings stay apart.",
    empty: "No store is waiting for a second opinion.",
  },
  {
    key: "settle", label: "Settle", sub: "Two ratings far apart",
    about: "Two raters were two tiers or more apart. Look at both ratings and their notes, then rate it: your rating decides the store's tier.",
    empty: "No disagreements to settle.",
  },
  {
    key: "check", label: "Check again", sub: "Redesigned since it was rated",
    about: "Rated stores whose design changed substantially between captures. The old tier stands until you rate it again.",
    empty: "No rated store has been redesigned since it was rated.",
  },
  {
    key: "suggested", label: "Suggested", sub: "An agent suggested a tier",
    about: "Stores an agent suggested a tier for, with its reasons. A suggestion is never a rating: rate the store yourself, or dismiss the suggestion (X).",
    empty: "No suggestions are waiting.",
  },
  {
    key: "rated", label: "Rated", sub: "Every rated store",
    about: "Every rated store, newest first. Rate one again to change your rating; the anchors are chosen from here (A).",
    empty: "No store has been rated yet.",
  },
];
/** What waits for a rating, then the lists to browse. */
const TODO: readonly DesignQueueSource[] = ["rate", "second", "settle"];
const BROWSE: readonly DesignQueueSource[] = ["check", "suggested", "rated"];
const pileOf = (key: DesignQueueSource) => PILES.find((p) => p.key === key)!;
const BATCH = 12;
/**
 * Whether an open store also lists its blocks to mark staff picks (P, or a block's star). Off for now:
 * this tab rates sites, and blocks are rated in the Blocks tab. The code stays for turning it back on.
 */
const RATE_BLOCKS_HERE = false;
const PAGE_ORDER = ["home", "collection", "product", "cart"];

type Result = { text: string; ratingId: string; seconds: number };
type Entry = DesignQueueItem & { result?: Result };
type Undo = { kind: "rating"; key: string; id: string } | { kind: "pick"; blockId: string; was: boolean; key: string };

const WAITS = "Raters disagree on this store, so it waits for someone else to settle it.";
const keyOf = (e: DesignQueueItem) => e.store.host;
const tierChip = (tier: DesignTier) => `${tier} · ${tierLabel(tier)}`;

/** `task`: opened from My day on one store, with its timer (components/review-day.tsx). */
export function DesignRateQueue({ task, report = true }: { task?: { id: string; host: string; source: DesignQueueSource }; report?: boolean }) {
  const [view, setView] = useState<"pile" | "report">("pile");
  const [source, setSource] = useState<DesignQueueSource>(task?.source ?? "rate");
  const [host, setHost] = useState(task?.host ?? "");
  const [draft, setDraft] = useState(task?.host ?? "");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<DesignQueueCounts | null>(null);
  const [anchors, setAnchors] = useState<AnchorStore[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  const [viewing, setViewing] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo[]>([]);
  // How long each store took, this session: the aim is under a minute.
  const [times, setTimes] = useState<number[]>([]);
  // Web or Mobile in the open store: kept from one store to the next.
  const [viewport, setViewport] = useState<Viewport>("desktop");

  const queryKey = `${source}|${host}|${attempt}`;
  const refresh = useCallback(() => {
    void designReviewApi.counts().then(setCounts, () => {});
    void designReviewApi.anchors().then(setAnchors, () => {});
  }, []);
  useEffect(refresh, [refresh]);
  const query = useCallback((offset: number) => {
    const params = new URLSearchParams({ source, limit: String(BATCH), offset: String(offset) });
    if (host) params.set("host", host);
    return designReviewApi.queue(params);
  }, [source, host]);
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : (loaded?.error ?? null);

  useEffect(() => {
    let alive = true;
    query(0).then(
      (r) => {
        if (!alive) return;
        setEntries(r.items);
        setTotal(r.total);
        setAt(0);
        setViewing(Boolean(task) && host === task?.host && r.items.length === 1);
        setNotice(null);
        setLoaded({ key: queryKey });
      },
      (e: Error) => alive && setLoaded({ key: queryKey, error: e.message }),
    );
    return () => {
      alive = false;
    };
  }, [query, queryKey, task, host]);

  const fetching = useRef(false);
  const loadMore = useCallback(() => {
    if (loading || fetching.current || entries.length === 0 || entries.length >= total) return;
    const done = entries.filter((e) => e.result).length;
    fetching.current = true;
    // Rated stores leave "To rate" on the server: the next ones start after those still here undecided.
    query(source === "rated" ? entries.length : entries.length - done)
      .then((r) => {
        setTotal(r.total + (source === "rated" ? 0 : done));
        setEntries((have) => {
          const seen = new Set(have.map(keyOf));
          return [...have, ...r.items.filter((i) => !seen.has(keyOf(i)))];
        });
      })
      .catch(() => {})
      .finally(() => {
        fetching.current = false;
      });
  }, [entries, total, loading, query, source]);
  useEffect(() => {
    if (viewing && at >= entries.length - 3) loadMore();
  }, [viewing, at, entries.length, loadMore]);

  const entry = loading ? undefined : entries[at];
  const move = useCallback((by: number) => setAt((i) => Math.min(Math.max(i + by, 0), Math.max(entries.length - 1, 0))), [entries.length]);
  const update = (key: string, change: (e: Entry) => Entry) => setEntries((all) => all.map((e) => (keyOf(e) === key ? change(e) : e)));

  const takeBack = useCallback(async () => {
    const last = undo[undo.length - 1];
    if (!last || busy) return setNotice(last ? null : "Nothing to undo.");
    setBusy(true);
    try {
      if (last.kind === "rating") {
        const out = await designReviewApi.undo(last.id);
        update(last.key, (e) => ({ ...e, result: undefined, mine: null, state: out.state ?? e.state, canSettle: out.state?.settle ?? e.canSettle }));
        setAt(Math.max(0, entries.findIndex((e) => keyOf(e) === last.key)));
        setTimes((t) => t.slice(0, -1));
      } else {
        const out = await designReviewApi.pick(last.blockId, last.was);
        update(last.key, (e) => ({ ...e, picks: out.pick ? [...new Set([...e.picks, out.blockId])] : e.picks.filter((id) => id !== out.blockId) }));
      }
      setUndo((u) => u.slice(0, -1));
      setNotice("Undone.");
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [undo, busy, entries, refresh]);

  const pile = PILES.find((p) => p.key === source)!;
  const commit = () => draft.trim().toLowerCase() !== host && setHost(draft.trim().toLowerCase());
  const average = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null;

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <PileCards
          todo={TODO.map(pileOf)}
          browse={BROWSE.map(pileOf)}
          value={view === "pile" ? source : null}
          counts={counts}
          onPick={(key) => {
            setView("pile");
            setSource(key);
          }}
          label="Design piles"
        />
        {report && <button
          type="button"
          aria-pressed={view === "report"}
          onClick={() => setView("report")}
          className={cn(
            "ml-auto inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
            view === "report" ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          Calibration report
        </button>}
      </div>

      {view === "report" ? (
        <Report />
      ) : (
        <>
          <p className="max-w-3xl text-[13px] text-pretty text-muted-foreground">{pile.about}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => e.key === "Enter" && commit()}
              placeholder="Store (host)"
              aria-label="Store (host)"
              className="h-8 w-56 rounded-lg border bg-background px-2.5 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
            />
            {host && (
              <Button size="sm" variant="ghost" onClick={() => (setDraft(""), setHost(""))}>
                Clear
              </Button>
            )}
            {average !== null && (
              <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
                {times.length} rated this session · {average} s a store on average
              </span>
            )}
          </div>

          {error ? (
            <div className="flex flex-col items-start gap-3 rounded-xl border bg-card p-6 text-[13px]">
              <p className="text-destructive">This pile could not be loaded: {error}</p>
              <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </div>
          ) : loading ? (
            <div className="shimmer h-[60dvh] rounded-xl border bg-muted" aria-busy />
          ) : !entry ? (
            <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">{host ? "No store matches that host in this pile." : pile.empty}</p>
          ) : (
            <>
              <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {Math.max(total, entries.length).toLocaleString("en-GB")} {Math.max(total, entries.length) === 1 ? "store" : "stores"} · click one to rate it
              </p>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-x-3 gap-y-4">
                {entries.map((e, i) => (
                  <StoreTile key={keyOf(e)} entry={e} onOpen={() => (setAt(i), setViewing(true))} />
                ))}
              </ul>
              {entries.length < total && (
                <div className="flex justify-center py-2">
                  <Button size="sm" variant="outline" onClick={loadMore}>
                    Show more ({(total - entries.length).toLocaleString("en-GB")} left)
                  </Button>
                </div>
              )}
              <Dialog open={viewing} onClose={() => setViewing(false)} label="Rate this store's design" className="h-[calc(100dvh-2rem)] max-w-[1500px] lg:overflow-hidden">
                {viewing && (
                  <Rater
                    key={keyOf(entry)}
                    taskId={entry.store.host === task?.host ? task.id : undefined}
                    entry={entry}
                    source={source}
                    anchors={anchors}
                    viewport={viewport}
                    onViewport={setViewport}
                    position={`${at + 1} / ${Math.max(total, entries.length).toLocaleString("en-GB")}`}
                    ends={{ first: at === 0, last: at >= entries.length - 1 }}
                    busy={busy}
                    setBusy={setBusy}
                    notice={notice}
                    canUndo={undo.length > 0}
                    onMove={move}
                    onUndo={takeBack}
                    onRated={(out, seconds) => {
                      const key = keyOf(entry);
                      update(key, (e) => ({
                        ...e, state: out.state, canSettle: Boolean(out.canSettle), mine: out.rating, others: out.others, othersHidden: 0, suggestions: [],
                        result: { text: `Rated ${tierChip(out.rating.tier!)}${out.rating.settles ? ", settled" : ""}`, ratingId: out.rating.id, seconds },
                      }));
                      setUndo((u) => [...u, { kind: "rating", key, id: out.rating.id }]);
                      setTimes((t) => [...t, seconds]);
                      setNotice(null);
                      refresh();
                      move(1);
                    }}
                    onPicked={(blockId, pick, was) => {
                      const key = keyOf(entry);
                      update(key, (e) => ({ ...e, picks: pick ? [...new Set([...e.picks, blockId])] : e.picks.filter((id) => id !== blockId) }));
                      setUndo((u) => [...u, { kind: "pick", key, blockId, was }]);
                    }}
                    onChanged={(change) => {
                      update(keyOf(entry), change);
                      refresh();
                    }}
                  />
                )}
              </Dialog>
            </>
          )}
        </>
      )}
    </>
  );
}

/** A store's pages in the order a shopper meets them. */
const inOrder = (pages: DesignQueueItem["pages"]) => {
  const at = (type: string) => PAGE_ORDER.indexOf(type) + 1 || PAGE_ORDER.length + 1;
  return [...pages].sort((a, b) => at(a.type) - at(b.type) || a.url.localeCompare(b.url));
};

/** Why a store is in the pile, in a line. Another person's tier only when it is not kept apart. */
function whyOf(e: Entry): string {
  if (e.state.settle) return `Raters disagree · ${e.others.map((o) => o.tier).filter(Boolean).join(" and ")}`;
  if (e.state.checkAgainAt) return `Redesigned since it was rated${e.state.tier ? ` · was ${tierChip(e.state.tier)}` : ""}`;
  if (e.suggestions.length && e.suggestions[0].tier) return `Agent suggests ${tierChip(e.suggestions[0].tier)}`;
  if (e.othersHidden) return `${e.othersHidden} other ${e.othersHidden === 1 ? "rating" : "ratings"} kept apart until you rate`;
  if (e.state.tier && !e.othersHidden) return `${tierChip(e.state.tier)} · ${e.state.raters} ${e.state.raters === 1 ? "rater" : "raters"}`;
  return [industryLabel(e.store.industry), e.store.rank != null ? `rank ${rankLabel(e.store.rank)}` : null].filter(Boolean).join(" · ");
}

function StoreTile({ entry, onOpen }: { entry: Entry; onOpen: () => void }) {
  const s = entry.store;
  const coverPage = inOrder(entry.pages).find((p) => p.desktop ?? p.mobile) ?? null;
  const cover = coverPage ? (coverPage.desktop ?? coverPage.mobile) : null;
  return (
    <li className="min-w-0">
      <button type="button" onClick={onOpen} className="group flex w-full min-w-0 flex-col gap-1.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className={cn("relative block w-full overflow-hidden rounded-lg border bg-card transition-[border-color,opacity] duration-150 group-hover:border-primary/60", entry.result && "opacity-55")} style={{ aspectRatio: "16 / 10" }}>
          {cover ? (
            <PageImage thumb={cover} mobile={!coverPage?.desktop} />
          ) : (
            <span className="grid h-full place-items-center">
              <StoreIcon host={s.host} brand={s.brand} size={44} className="rounded-xl" />
            </span>
          )}
          {entry.state.anchor && (
            <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium backdrop-blur">
              <Anchor className="size-3" aria-hidden /> Anchor
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-2 px-0.5">
          <StoreIcon host={s.host} brand={s.brand} size={28} className="shrink-0 rounded-lg" />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">{s.brand}</span>
            {entry.result ? (
              <span className="flex items-center gap-1 text-[12px]">
                <Check className="size-3 shrink-0 text-primary" strokeWidth={3} aria-hidden />
                <span className="truncate">{entry.result.text}</span>
              </span>
            ) : (
              <span className="block truncate text-[12px] text-muted-foreground">{whyOf(entry)}</span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

/** One store open: its pages and blocks on the left, the rating on the right, and the keyboard for all of it. */
function Rater({
  taskId, entry, source, anchors, viewport, onViewport, position, ends, busy, setBusy, notice, canUndo, onMove, onUndo, onRated, onPicked, onChanged,
}: {
  taskId?: string;
  entry: Entry;
  source: DesignQueueSource;
  anchors: AnchorStore[];
  viewport: Viewport;
  onViewport: (viewport: Viewport) => void;
  position: string;
  ends: { first: boolean; last: boolean };
  busy: boolean;
  setBusy: (busy: boolean) => void;
  notice: string | null;
  canUndo: boolean;
  onMove: (by: number) => void;
  onUndo: () => void;
  onRated: (out: Awaited<ReturnType<typeof designReviewApi.rate>>, seconds: number) => void;
  onPicked: (blockId: string, pick: boolean, was: boolean) => void;
  onChanged: (change: (e: Entry) => Entry) => void;
}) {
  const s = entry.store;
  // Starts from the reviewer's own last rating, so rating again only changes what changed.
  const [strengths, setStrengths] = useState<string[]>(entry.mine?.strengths ?? []);
  const [weaknesses, setWeaknesses] = useState<string[]>(entry.mine?.weaknesses ?? []);
  const [note, setNote] = useState(entry.mine?.note ?? "");
  const [pending, setPending] = useState<DesignTier | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [shownTier, setShownTier] = useState<DesignTier | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const opened = useRef(0);
  useEffect(() => {
    opened.current = Date.now();
  }, []);
  // The page shown, of the store's pages in the order a shopper meets them ([ and ] move).
  const pages = useMemo(() => inOrder(entry.pages), [entry.pages]);
  const [pageAt, setPageAt] = useState(0);
  // Raters disagree: this reviewer's rating decides it, from any pile, or it waits for whoever may settle it.
  const settling = entry.canSettle;
  const waits = entry.state.settle && !settling;
  // A store you already rated (or, in Rated, one that has a tier) opens on its score, locked: it changes only after
  // "Change my score" (R). Not in Check again or Settle, where rating it again is what the pile is for.
  const rated = !settling && source !== "check" && (entry.mine?.tier != null || (source === "rated" && entry.state.tier !== null));
  const [again, setAgain] = useState(false);
  const locked = (waits || (rated && !again)) && !entry.result;
  const whyLocked = waits ? WAITS : "Already rated. Press Change my score (R) to rate it again.";
  const rateAgain = useCallback(() => {
    if (waits) return setHint(WAITS);
    setAgain(true);
    setHint(null);
    setPending(entry.mine?.tier ?? null);
  }, [entry.mine, waits]);
  const keepScore = useCallback(() => {
    setAgain(false);
    setHint(null);
    setPending(null);
    setStrengths(entry.mine?.strengths ?? []);
    setWeaknesses(entry.mine?.weaknesses ?? []);
    setNote(entry.mine?.note ?? "");
  }, [entry.mine]);

  const rate = useCallback(async (tier: DesignTier) => {
    if (busy) return;
    if (entry.result) return setHint("Already rated. Z takes it back.");
    const why = note.trim();
    setBusy(true);
    setHint(null);
    try {
      const out = await designReviewApi.rate({ host: s.host, tier, strengths, weaknesses, note: why || undefined, settle: settling || undefined });
      setPending(null);
      onRated(out, Math.round((Date.now() - opened.current) / 1000));
    } catch (e) {
      setHint((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, entry.result, note, strengths, weaknesses, s.host, settling, setBusy, onRated]);

  const pick = useCallback(async (blockId: string) => {
    if (busy) return;
    const was = entry.picks.includes(blockId);
    setBusy(true);
    try {
      const out = await designReviewApi.pick(blockId, !was);
      onPicked(out.blockId, out.pick, was);
      setHint(out.pick ? "Marked a staff pick. Z takes it back." : "Staff pick taken off.");
    } catch (e) {
      setHint((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, entry.picks, onPicked, setBusy]);

  // Only once its tier may be seen: an anchor says it.
  const mayAnchor = entry.state.tier !== null && (Boolean(entry.mine) || entry.othersHidden === 0);
  const anchor = useCallback(async () => {
    if (busy) return;
    if (!mayAnchor) return setHint("Rate the store first: an anchor shows what its tier looks like.");
    setBusy(true);
    try {
      const out = await designReviewApi.anchor(s.host, !entry.state.anchor);
      onChanged((e) => ({ ...e, state: out.state }));
      setHint(out.state.anchor ? `Shown as an anchor of ${tierChip(out.state.tier!)}.` : "No longer an anchor.");
    } catch (e) {
      setHint((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [busy, mayAnchor, s.host, entry.state.anchor, onChanged, setBusy]);

  const dismiss = useCallback(async () => {
    const first = entry.suggestions[0];
    if (!first || busy) return setHint(first ? null : "No suggestion to dismiss.");
    setBusy(true);
    try {
      await designReviewApi.dismiss(first.id);
      onChanged((e) => ({ ...e, suggestions: e.suggestions.slice(1) }));
      setHint("Suggestion dismissed.");
    } catch (e) {
      setHint((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [entry.suggestions, busy, onChanged, setBusy]);

  /** The last step, the score: look first (steps 1 to 3), then give the number. Picking one only chooses it; Submit (or Enter) sends it. */
  const choose = useCallback((tier: DesignTier) => {
    setHint(null);
    setPending(tier);
  }, []);
  // What it does well and what it does badly are both needed (at least one each); why is optional.
  const missing: string | null =
    !strengths.length ? "tick at least one thing it does well (step 1)."
    : !weaknesses.length ? "tick at least one thing it does badly (step 2)."
    : pending === null ? "give the design a score from 1 to 4 (step 4)."
    : null;
  const submit = useCallback(() => {
    if (busy || entry.result) return;
    if (locked) return setHint(whyLocked);
    if (missing || pending === null) return setHint(`To submit: ${missing ?? "give the design a score from 1 to 4 (step 4)."}`);
    void rate(pending);
  }, [busy, entry.result, locked, whyLocked, missing, pending, rate]);

  // An area is a strength or a weak point, never both: ticking one takes the other off.
  const toggle = (value: string) => {
    setStrengths((all) => (all.includes(value) ? all.filter((v) => v !== value) : [...all, value]));
    setWeaknesses((all) => all.filter((v) => v !== value));
  };
  const toggleWeak = (value: string) => {
    setWeaknesses((all) => (all.includes(value) ? all.filter((v) => v !== value) : [...all, value]));
    setStrengths((all) => all.filter((v) => v !== value));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        if (event.key === "Escape") {
          event.preventDefault();
          target.blur();
        } else if (event.key === "Enter" && !event.shiftKey && target === noteRef.current && pending) {
          event.preventDefault();
          submit();
        }
        return;
      }
      const key = event.key.toLowerCase();
      const run = (job: () => void) => {
        event.preventDefault();
        job();
      };
      if (key === "enter") return run(submit);
      if (locked) {
        if (key === "r") return run(rateAgain);
        if (/^[1-4]$/.test(key)) return run(() => setHint(whyLocked));
      }
      if (/^[1-4]$/.test(key)) return run(() => !entry.result && choose(Number(key) as DesignTier));
      if (key === "z") return run(onUndo);
      if (key === "e") return run(() => noteRef.current?.focus());
      if (key === "[" || key === "]") return run(() => setPageAt((i) => (pages.length ? (i + (key === "]" ? 1 : -1) + pages.length) % pages.length : 0)));
      if (key === "v") return run(() => onViewport(viewport === "desktop" ? "mobile" : "desktop"));
      if (RATE_BLOCKS_HERE && key === "p") return run(() => (hovered ? void pick(hovered) : setHint("Rest the pointer on a block first, then P.")));
      if (key === "a") return run(() => void anchor());
      if (key === "x") return run(() => void dismiss());
      if (key === "arrowright" || key === "arrowdown") return run(() => onMove(1));
      if (key === "arrowleft" || key === "arrowup") return run(() => onMove(-1));
      const strength = DESIGN_STRENGTHS.find((st) => st.key === key);
      if (strength && !entry.result && !locked) run(() => (event.shiftKey ? toggleWeak(strength.value) : toggle(strength.value)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit, choose, pick, anchor, dismiss, onUndo, onMove, hovered, pending, entry.result, locked, whyLocked, rateAgain, pages.length, viewport, onViewport]);

  const facts = [platformLabel(s.platform), s.theme, industryLabel(s.industry), s.rank != null ? `rank ${rankLabel(s.rank)}` : null].filter(Boolean).join(" · ");
  const guideTier = shownTier ?? pending;
  const chip = (on: boolean, weak = false) =>
    cn(
      "inline-flex h-7 items-center gap-1.5 rounded-full border px-2 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
      on ? (weak ? "border-destructive bg-destructive text-white" : "border-primary bg-primary text-primary-foreground") : "bg-background hover:bg-muted",
    );
  const [scoreStep, ...lookSteps]: GuideStep[] = [
    {
      key: "score",
      title: settling ? "Give it a score from 1 to 4: yours decides" : "Give the design a score from 1 to 4",
      state: pending ? "done" : "needed",
      hint: pending
        ? DESIGN_TIERS.find((t) => t.tier === pending)!.meaning
        : "Every rating needs a number. 1 is Weak, 4 is Exceptional. Most stores are a 2. Not sure? Rest on a number to see what it means.",
      body: (
        <div className="flex flex-col gap-1">
          <div role="radiogroup" aria-label="Design score, 1 to 4" className="grid grid-cols-4 gap-1.5">
            {[...DESIGN_TIERS].sort((a, b) => a.tier - b.tier).map((t) => {
              const on = pending === t.tier;
              return (
                <button
                  key={t.tier}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={`${t.tier}, ${t.label}`}
                  title={t.meaning}
                  disabled={busy}
                  onPointerEnter={() => setShownTier(t.tier)}
                  onPointerLeave={() => setShownTier(null)}
                  onFocus={() => setShownTier(t.tier)}
                  onBlur={() => setShownTier(null)}
                  onClick={() => choose(t.tier)}
                  className={cn(
                    "flex flex-col items-center gap-1 rounded-lg border px-1 py-2 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                    on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:border-primary/60 hover:bg-muted",
                  )}
                >
                  <span className="font-heading text-[26px] leading-none font-extrabold tabular-nums">{t.tier}</span>
                  <span className={cn("text-[11px] font-medium", on ? "text-primary-foreground" : "text-muted-foreground")}>{t.label}</span>
                </button>
              );
            })}
          </div>
          <div className="flex justify-between px-0.5 text-[10px] text-muted-foreground" aria-hidden>
            <span>← weaker</span>
            <span>stronger →</span>
          </div>
        </div>
      ),
    },
    {
      key: "strengths",
      title: "What it does well",
      state: strengths.length ? "done" : "needed",
      hint: strengths.length ? "Tick any others that stand out (or press the letter)." : "Needed: tick at least one thing it does well (or press the letter).",
      body: (
        <div className="flex flex-wrap gap-1">
          {DESIGN_STRENGTHS.map((st) => {
            const on = strengths.includes(st.value);
            return (
              <button key={st.value} type="button" aria-pressed={on} onClick={() => toggle(st.value)} className={chip(on)}>
                <Kbd on={on}>{st.key.toUpperCase()}</Kbd> {st.label}
              </button>
            );
          })}
        </div>
      ),
    },
    {
      key: "weak",
      title: "What it does badly",
      state: weaknesses.length ? "done" : "needed",
      hint: weaknesses.length ? "Tick any other weak points (or Shift and the letter)." : "Needed: tick at least one weak point (or Shift and the letter).",
      body: (
        <div className="flex flex-wrap gap-1">
          {DESIGN_STRENGTHS.map((st) => {
            const on = weaknesses.includes(st.value);
            return (
              <button key={st.value} type="button" aria-pressed={on} aria-label={weaknessLabel(st.value)} onClick={() => toggleWeak(st.value)} className={chip(on, true)}>
                <Kbd on={on}>⇧{st.key.toUpperCase()}</Kbd> {st.label}
              </button>
            );
          })}
        </div>
      ),
    },
    {
      key: "why",
      title: "Why, in a line",
      state: note.trim() ? "done" : "optional",
      hint: "Optional. E jumps here.",
      body: (
        <textarea
          ref={noteRef}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          maxLength={500}
          aria-label="Why, in a line"
          placeholder="Optional"
          className={cn(
            "min-h-14 w-full shrink-0 resize-none rounded-lg border bg-background px-2.5 py-1.5 leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30",
          )}
        />
      ),
    },
  ];
  // What it does well, what it does badly and why come first; the score is the last step, given once the store is looked at.
  const steps: GuideStep[] = [...lookSteps, scoreStep];
  return (
    <div className="grid lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_400px]">
      <div className={cn("max-h-[55dvh] overflow-auto bg-muted/40 [scrollbar-width:thin] lg:h-full lg:max-h-none lg:min-h-0", !RATE_BLOCKS_HERE && "flex flex-col lg:overflow-hidden")}>
        <Pages pages={pages} at={pageAt} onPage={setPageAt} viewport={viewport} onViewport={onViewport} />
        {RATE_BLOCKS_HERE && <BlockPicks host={s.host} picks={entry.picks} onPick={pick} onHover={setHovered} />}
      </div>

      <aside aria-label="Rating" className="flex flex-col border-t bg-card text-[13px] lg:h-full lg:min-h-0 lg:border-t-0 lg:border-l">
        {taskId && <DayTimer id={taskId} decided={Boolean(entry.result)} />}
        <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 pr-14">
          <Button size="icon-sm" variant="outline" aria-label="Previous store" disabled={ends.first} onClick={() => onMove(-1)}>
            <ArrowLeft />
          </Button>
          <Button size="icon-sm" variant="outline" aria-label="Next store" disabled={ends.last} onClick={() => onMove(1)}>
            <ArrowRight />
          </Button>
          <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
        </div>

        <div className="flex flex-col gap-3 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          <div className="flex items-center gap-2.5">
            <StoreIcon key={s.host} host={s.host} brand={s.brand} size={36} className="rounded-lg" />
            <div className="min-w-0">
              <Link href={`/sites/${encodeURIComponent(s.host)}`} className="block truncate rounded-sm font-heading text-[15px] font-semibold outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                {s.brand}
              </Link>
              <a href={`https://${s.host}/`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-sm font-mono text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                {s.host} <ExternalLink className="size-3" aria-hidden />
              </a>
            </div>
          </div>
          {facts && <p className="text-muted-foreground">{facts}</p>}
          <Standing entry={entry} settling={settling} />
          <Profile entry={entry} />

          {entry.suggestions.map((g) => (
            <div key={g.id} className="rounded-lg border border-dashed px-2.5 py-2 text-[12px]">
              <p className="font-medium">
                {g.reviewer.label} suggests {g.tier ? tierChip(g.tier) : "a tier"} <span className="font-normal text-muted-foreground">· a suggestion, not a rating</span>
              </p>
              {g.note && <p className="mt-0.5 text-pretty text-muted-foreground">{g.note}</p>}
              {g.strengths.length > 0 && <p className="mt-0.5 text-muted-foreground">Strengths: {g.strengths.map(strengthLabel).join(", ")}</p>}
            </div>
          ))}

          {entry.result ? (
            <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
              <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                <Check className="size-3" strokeWidth={3} aria-hidden />
              </span>
              <span className="min-w-0 flex-1 text-pretty">{entry.result.text} in {entry.result.seconds} s.</span>
            </p>
          ) : locked ? (
            <RatedCard entry={entry} onRateAgain={waits ? undefined : rateAgain} busy={busy} />
          ) : (
            <>
              {again && (
                <p className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-400/15 px-2.5 py-1.5 text-pretty">
                  <span className="min-w-0 flex-1">Changing {entry.mine ? "your" : "the"} score. The old one stands until you submit.</span>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={keepScore}>Keep the old score</Button>
                </p>
              )}
              <StepGuide steps={steps} label="Rate this design, step by step" />
            </>
          )}

          <Guide tier={guideTier} anchors={anchors} host={s.host} />
        </div>

        {/* The last step, pinned: grey until the store has a strength, a weak point and a score. */}
        <div className="flex shrink-0 flex-col gap-2 border-t p-3">
          {(hint ?? notice) && (
            <p role="status" className="text-[12px] text-pretty text-muted-foreground">
              {hint ?? notice}
            </p>
          )}
          {!entry.result && !locked && <SubmitStep step={steps.length + 1} label={pending ? `${settling ? "Settle at" : "Submit score"} ${tierChip(pending)}` : "Submit score"} missing={missing} busy={busy} onSubmit={submit} />}
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" disabled={busy || !canUndo} onClick={onUndo}>
              <Undo2 /> Undo last <Kbd>Z</Kbd>
            </Button>
            {mayAnchor && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={anchor} title="Show it in the pile as what its tier looks like">
                <Anchor /> {entry.state.anchor ? "Not an anchor" : "Anchor"} <Kbd>A</Kbd>
              </Button>
            )}
            {entry.suggestions.length > 0 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={dismiss}>
                <X /> Dismiss suggestion <Kbd>X</Kbd>
              </Button>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

/** A store already rated, opened again: its score, locked, and a way to change it. */
function RatedCard({ entry, onRateAgain, busy }: { entry: Entry; /** Left out while raters disagree on it: someone else settles it. */ onRateAgain?: () => void; busy: boolean }) {
  const mine = entry.mine?.tier != null ? entry.mine : null;
  const tier = mine?.tier ?? entry.state.tier;
  if (tier == null) return null;
  const t = DESIGN_TIERS.find((d) => d.tier === tier)!;
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border p-3">
      <div className="flex items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-primary font-heading text-[26px] leading-none font-extrabold text-primary-foreground tabular-nums">{tier}</span>
        <div className="min-w-0">
          <p className="font-semibold">{mine ? "Your score" : "Its score"}: {tierChip(tier)}</p>
          <p className="text-[12px] text-muted-foreground">
            {mine ? `Rated by you on ${new Date(mine.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : "Rated by the team. You have not rated it."}
          </p>
        </div>
      </div>
      <p className="text-pretty text-muted-foreground">{t.meaning}</p>
      {mine && mine.strengths.length > 0 && <p className="text-pretty"><span className="text-muted-foreground">Does well:</span> {mine.strengths.map(strengthLabel).join(", ")}</p>}
      {mine && mine.weaknesses.length > 0 && <p className="text-pretty"><span className="text-muted-foreground">Does badly:</span> {mine.weaknesses.map(strengthLabel).join(", ")}</p>}
      {mine?.note && <p className="text-pretty"><span className="text-muted-foreground">Why:</span> “{mine.note}”</p>}
      {onRateAgain && <Button variant="outline" className="self-start" disabled={busy} onClick={onRateAgain}>
        <Pencil /> {mine ? "Change my score" : "Add my score"} <Kbd>R</Kbd>
      </Button>}
    </div>
  );
}

/** How the store stands: its verdict, tier, other ratings (or that they are kept apart), and a redesign. */
function Standing({ entry, settling }: { entry: Entry; settling: boolean }) {
  const st = entry.state;
  const visible = entry.othersHidden === 0 || Boolean(entry.mine);
  const waits = st.settle && !settling;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex flex-wrap gap-1">
        {entry.verdict && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Judged: {siteVerdictLabel(entry.verdict)}</span>}
        {visible && st.tier !== null && (
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium">
            Now {tierChip(st.tier)} · {st.raters} {st.raters === 1 ? "rater" : "raters"}
          </span>
        )}
        {st.checkAgainAt && <span className="rounded-full bg-amber-400/25 px-2 py-0.5 text-[11px] font-medium">Redesigned since it was rated</span>}
        {st.anchor && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Anchor</span>}
      </p>
      {settling && <p className="rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">{entry.result ? "You and another rater are two tiers or more apart. You settle disagreements, so it is in your Settle pile now." : `${entry.mine ? "You and another rater are" : "Two raters were"} two tiers or more apart. Read the notes, look again, and rate it: your rating decides its tier until someone rates it again.`}</p>}
      {waits && <p className="rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">{entry.mine ? "You and another rater are two tiers or more apart. Someone else settles it: there is nothing more for you to do." : WAITS}</p>}
      {entry.othersHidden > 0 && !entry.mine && (
        <p className="text-[12px] text-pretty text-muted-foreground">
          {entry.othersHidden} other {entry.othersHidden === 1 ? "person has" : "people have"} rated it. Kept apart until you rate, so the two ratings can be compared.
        </p>
      )}
      {(entry.mine || entry.others.length > 0) && (
        <ul className="flex flex-col gap-1 text-[12px]">
          {[...(entry.mine ? [entry.mine] : []), ...entry.others].map((r) => (
            <li key={r.id} className="leading-snug">
              <span className="font-medium">{r === entry.mine ? "You" : r.reviewer.label}</span>: {r.tier ? tierChip(r.tier) : "?"}
              {r.settles && " (settled)"}
              {r.strengths.length > 0 && <span className="text-muted-foreground"> · {r.strengths.map(strengthLabel).join(", ")}</span>}
              {r.weaknesses?.length > 0 && <span className="text-destructive"> · {r.weaknesses.map(weaknessLabel).join(", ")}</span>}
              {r.note && <span className="text-muted-foreground"> · &ldquo;{r.note}&rdquo;</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The store's design profile in brief: fonts, colours, shape and how consistent it is. */
function Profile({ entry }: { entry: Entry }) {
  const p = entry.profile;
  if (!p) return <p className="text-[12px] text-muted-foreground">No design profile yet: none of its captures were made with design metadata.</p>;
  const fonts = [p.fonts.heading && `headings ${p.fonts.heading}`, p.fonts.body && `body ${p.fonts.body}`, p.fonts.ui && `buttons ${p.fonts.ui}`].filter(Boolean).join(" · ");
  return (
    <section className="flex flex-col gap-1.5 rounded-lg border px-2.5 py-2 text-[12px]">
      <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Design profile</span>
      {p.summary && <p className="text-pretty">{p.summary}</p>}
      {fonts && <p className="text-muted-foreground">{fonts}</p>}
      {p.palette.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {p.palette.map((c) => (
            <span key={`${c.role}:${c.colour}`} title={`${c.role} ${c.colour}`} className="size-5 rounded border" style={{ background: c.colour }} />
          ))}
        </div>
      )}
      {p.consistency && (
        <p className="text-muted-foreground">
          {p.consistency.families} font families · {p.consistency.sizes} sizes · {p.consistency.textColours} text colours · {p.consistency.buttonVariants} button styles{p.shape ? ` · ${p.shape} corners` : ""}
        </p>
      )}
    </section>
  );
}

/** What a tier means, its short guide, and its anchors: shown for the tier under the pointer, or all four. */
function Guide({ tier, anchors, host }: { tier: DesignTier | null; anchors: AnchorStore[]; host: string }) {
  const tiers = tier ? DESIGN_TIERS.filter((t) => t.tier === tier) : DESIGN_TIERS;
  return (
    <details className="group rounded-lg border px-2.5 py-2 text-[12px]" open={tier !== null || undefined}>
      <summary className="cursor-pointer font-mono text-[10px] tracking-wider text-muted-foreground uppercase outline-none">What each tier looks like</summary>
      <div className="mt-2 flex flex-col gap-3">
        {tiers.map((t) => {
          const mine = anchors.filter((a) => a.tier === t.tier && a.host !== host);
          return (
            <div key={t.tier} className="flex flex-col gap-1">
              <p>
                <span className="font-medium">{tierChip(t.tier)}</span> <span className="text-muted-foreground">· {t.meaning} {t.share}.</span>
              </p>
              <ul className="list-disc pl-4 text-muted-foreground">
                {t.guide.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
              {mine.length > 0 ? (
                <div className="grid grid-cols-5 gap-1">
                  {mine.map((a) => (
                    <a key={a.host} href={`/sites/${encodeURIComponent(a.host)}`} target="_blank" rel="noopener noreferrer" title={`${a.brand}: a ${t.tier}`} className="block overflow-hidden rounded border outline-none focus-visible:ring-2 focus-visible:ring-ring" style={{ aspectRatio: "4 / 5" }}>
                      {a.cover ? <PageImage thumb={a.cover} mobile={a.mobile} /> : <span className="block truncate p-1 text-[10px]">{a.brand}</span>}
                    </a>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">No anchors yet: rate a store that shows it well and press A.</p>
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}

/**
 * One page of the store at a time, picked from tabs (or [ and ]), at one viewport, picked from the Web /
 * Mobile pill (or V): the desktop capture across the whole panel, the phone one at a phone's width. Each
 * is the full-resolution capture of the entire page, never the small thumbnail, and scrolls: a reviewer
 * sees every page sharp, top to bottom, before rating it.
 */
function Pages({
  pages, at, onPage, viewport, onViewport,
}: {
  pages: DesignQueueItem["pages"];
  at: number;
  onPage: (at: number) => void;
  viewport: Viewport;
  onViewport: (viewport: Viewport) => void;
}) {
  if (!pages.length) return <p className="p-10 text-center text-[13px] text-muted-foreground">No page of this store is live.</p>;
  const page = pages[Math.min(at, pages.length - 1)];
  // Two pages of a kind (two collections) are numbered, so the tabs can be told apart.
  const seen = new Map<string, number>();
  const labels = pages.map((p) => {
    const n = (seen.get(p.type) ?? 0) + 1;
    seen.set(p.type, n);
    const base = PAGE_TYPE_LABEL[p.type] ?? p.type;
    return pages.filter((q) => q.type === p.type).length > 1 ? `${base} ${n}` : base;
  });
  return (
    <div className="flex flex-col lg:min-h-0 lg:flex-1">
      <div className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center gap-1.5 border-b bg-card px-3 py-2">
        {pages.map((p, i) => (
          <button
            key={p.url}
            type="button"
            aria-pressed={p === page}
            title={p.url}
            onClick={() => onPage(i)}
            className={cn(
              "inline-flex h-7 items-center rounded-full border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              p === page ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {labels[i]}
          </button>
        ))}
        {pages.length > 1 && (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Kbd>[</Kbd>
            <Kbd>]</Kbd>
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-1.5">
          <ViewportSwitch
            value={viewport}
            onChange={onViewport}
            size="sm"
            // A viewport this page was not captured at is shown, but cannot be picked (unless it is the one on).
            disabled={(["desktop", "mobile"] as const).filter((v) => v !== viewport && !page[v])}
          />
          <Kbd>V</Kbd>
        </span>
        <a href={page.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 rounded-sm text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          <span className="truncate">Source page</span> <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      </div>
      <div key={`${page.url}|${viewport}`} className="flex justify-center p-3 lg:min-h-0 lg:flex-1">
        {viewport === "desktop" ? (
          <Shot thumb={page.desktop} label="Web" className="w-full" />
        ) : (
          <Shot thumb={page.mobile} label="Mobile" mobile className="w-full max-w-[430px]" />
        )}
      </div>
    </div>
  );
}

function Shot({ thumb, label, mobile = false, className }: { thumb: string | null; label: string; mobile?: boolean; className?: string }) {
  return (
    <figure className={cn("flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card", className)}>
      <figcaption className="shrink-0 border-b px-2 py-1 text-[11px] font-medium text-muted-foreground">{label}</figcaption>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {thumb ? <FullPageImage thumb={thumb} mobile={mobile} alt={label} /> : <span className="grid h-full min-h-40 place-items-center p-2 text-center text-[11px] text-muted-foreground">No {label.toLowerCase()} shot</span>}
      </div>
    </figure>
  );
}

/** The store's blocks for marking staff picks: off in this tab for now (RATE_BLOCKS_HERE), blocks are rated in the Blocks tab. */
function BlockPicks({ host, picks, onPick, onHover }: { host: string; picks: string[]; onPick: (id: string) => void; onHover: (id: string | null) => void }) {
  const { blocks, error } = useSiteBlocks(host);
  return (
    <section className="flex flex-col gap-2 border-t p-4">
      <h3 className="text-[13px] font-medium">
        Blocks <span className="font-normal text-muted-foreground">· a standout block, whatever the store&rsquo;s tier: rest on it and press P, or press its star</span>
      </h3>
      {error ? (
        <p className="text-[12px] text-destructive">Its blocks could not be loaded: {error}</p>
      ) : !blocks ? (
        <div className="shimmer h-20 rounded-lg bg-muted" aria-busy />
      ) : blocks.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">None of its blocks are on the wall.</p>
      ) : (
        <PickTiles blocks={blocks} picks={picks} onPick={onPick} onHover={onHover} />
      )}
    </section>
  );
}

/** The store's blocks on the wall, each with a star: a pressed star is a staff pick. The block under the pointer is the one P marks. */
function PickTiles({ blocks, picks, onPick, onHover }: { blocks: SiteBlock[]; picks: string[]; onPick: (id: string) => void; onHover: (id: string | null) => void }) {
  const picked = new Set(picks);
  return (
    <ul className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}>
      {blocks.map((b) => {
        const on = picked.has(b.id);
        const kind = `${labelFor(b.type)} · ${b.viewport === "mobile" ? "Phone" : "Web"} · ${PAGE_TYPE_LABEL[b.pageType] ?? b.pageType}`;
        return (
          <li key={b.id} onPointerEnter={() => onHover(b.id)} onPointerLeave={() => onHover(null)}>
            <button
              type="button"
              aria-pressed={on}
              aria-label={`${kind}: ${on ? "staff pick" : "mark a staff pick"}`}
              onClick={() => onPick(b.id)}
              onFocus={() => onHover(b.id)}
              className={cn(
                "relative block h-24 w-full overflow-hidden rounded-md border outline-none transition-[border-color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                on ? "border-amber-500 ring-2 ring-amber-500" : "hover:border-primary/60",
              )}
              style={{ background: b.bg }}
            >
              {(b.thumb ?? b.src) && <BlockImage thumb={b.thumb} src={b.src} w={b.w} h={b.h} fromTop className={cn("block h-full w-full", b.w / b.h > 1.5 ? "object-contain" : "object-cover object-top")} />}
              <span className="absolute inset-x-0 bottom-0 truncate bg-background/85 px-1.5 py-0.5 text-left text-[10px] leading-tight backdrop-blur-sm">{kind}</span>
              <span className={cn("absolute top-1 right-1 grid size-6 place-items-center rounded-full shadow", on ? "bg-amber-500 text-white" : "bg-background/90 text-muted-foreground")}>
                <Star className="size-3.5" fill={on ? "currentColor" : "none"} aria-hidden />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Kbd({ children, on }: { children: React.ReactNode; on?: boolean }) {
  return (
    <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none", on ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>
      {children}
    </kbd>
  );
}

const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");
/** A reviewer's lean as words: within a quarter of a tier either way is even. */
const leanLabel = (lean: number | null) =>
  lean === null ? "–" : Math.abs(lean) < 0.25 ? "Even" : `${lean > 0 ? "+" : "−"}${Math.abs(lean).toFixed(1)} ${lean > 0 ? "higher" : "lower"}`;

/** The calibration report: agreement between raters, the spread across tiers and industries, and saves and opens by tier. */
function Report() {
  const [report, setReport] = useState<DesignReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    designReviewApi.report().then(setReport, (e: Error) => setError(e.message));
  }, []);
  if (error) return <p className="rounded-xl border bg-card p-6 text-[13px] text-destructive">The report could not be loaded: {error}</p>;
  if (!report) return <div className="shimmer h-[40dvh] rounded-xl border bg-muted" aria-busy />;
  const c = report.calibration;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px]">
        <h3 className="font-heading text-[15px] font-semibold">Do two raters agree?</h3>
        <p className="text-pretty text-muted-foreground">
          The first {c.target} stores are rated by two people apart. Write this down before rating the top few hundred: without it the tiers drift within weeks.
        </p>
        <dl className="grid grid-cols-3 gap-2">
          <Stat label="Calibration stores rated twice" value={`${c.stores} / ${c.target}`} />
          <Stat label="Same tier" value={pct(c.exact, c.stores)} />
          <Stat label="Within one tier" value={pct(c.withinOne, c.stores)} />
        </dl>
        <p className="text-muted-foreground">
          All stores rated twice: {report.all.stores} · same tier {pct(report.all.exact, report.all.stores)} · within one {pct(report.all.withinOne, report.all.stores)} · two or more apart {report.all.apart}.
        </p>
        <p className="text-muted-foreground">{report.rated.toLocaleString("en-GB")} stores rated by {report.raters} {report.raters === 1 ? "person" : "people"}.</p>
      </section>

      <section className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px] lg:col-span-2">
        <h3 className="font-heading text-[15px] font-semibold">Each reviewer against the team</h3>
        <p className="text-pretty text-muted-foreground">
          Every person&rsquo;s latest rating of a store, compared with each colleague who rated the same store. &ldquo;Leans&rdquo; is how many
          tiers higher or lower than colleagues they rate on average: someone who always leans one way is worth a conversation and another look at the anchors.
          Under {FEW_COMPARISONS} comparisons it says little yet.
        </p>
        {report.reviewers.length === 0 ? (
          <p className="text-muted-foreground">Nothing rated yet.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-[11px] text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Reviewer</th><th className="font-medium">Stores rated</th><th className="font-medium">Comparisons</th>
                <th className="font-medium">Same tier</th><th className="font-medium">Within one</th><th className="font-medium">Leans</th>
              </tr>
            </thead>
            <tbody>
              {report.reviewers.map((r) => (
                <tr key={r.reviewer} className={cn("border-t", r.compared < FEW_COMPARISONS && "text-muted-foreground")}>
                  <td className="max-w-[16rem] truncate py-1" title={r.label}>{r.label}</td>
                  <td>{r.rated}</td><td>{r.compared}</td>
                  <td>{pct(r.exact, r.compared)}</td><td>{pct(r.withinOne, r.compared)}</td>
                  <td>{leanLabel(r.lean)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px]">
        <h3 className="font-heading text-[15px] font-semibold">Spread across tiers</h3>
        <table className="w-full text-left tabular-nums">
          <thead className="text-[11px] text-muted-foreground">
            <tr><th className="py-1 font-medium">Tier</th><th className="font-medium">Stores</th><th className="font-medium">Share</th><th className="font-medium">Aim</th></tr>
          </thead>
          <tbody>
            {report.tiers.map((t) => (
              <tr key={t.tier} className="border-t">
                <td className="py-1">{tierChip(t.tier)}</td><td>{t.stores}</td><td>{t.share}%</td><td className="text-muted-foreground">{t.aim}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px]">
        <h3 className="font-heading text-[15px] font-semibold">Strong and above, by industry</h3>
        <p className="text-pretty text-muted-foreground">If one kind of store always wins, the wall narrows for everyone else. Watch the spread in tiers 3 and 4.</p>
        {report.industries.length === 0 ? (
          <p className="text-muted-foreground">Nothing rated yet.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-[11px] text-muted-foreground">
              <tr><th className="py-1 font-medium">Industry</th><th className="font-medium">Rated</th><th className="font-medium">3 or 4</th><th className="font-medium">Share</th></tr>
            </thead>
            <tbody>
              {report.industries.map((r) => (
                <tr key={r.industry} className="border-t">
                  <td className="py-1">{industryLabel(r.industry)}</td><td>{r.rated}</td><td>{r.strong}</td><td>{pct(r.strong, r.rated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-[13px]">
        <h3 className="font-heading text-[15px] font-semibold">Does it help? Saves and opens per 100 blocks shown</h3>
        <p className="text-pretty text-muted-foreground">
          By the store&rsquo;s tier now: the 30 days before the first rating{report.usageSince ? ` (${new Date(report.usageSince).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })})` : ""}, and the last 30. If 4s are not saved more often than 2s, the tiers measure taste, not usefulness. Opens are the Free plan&rsquo;s counted opens: a sample.
        </p>
        {!report.usageSince ? (
          <p className="text-muted-foreground">Starts with the first rating.</p>
        ) : (
          <table className="w-full text-left tabular-nums">
            <thead className="text-[11px] text-muted-foreground">
              <tr><th className="py-1 font-medium">Tier</th><th className="font-medium">Shown</th><th className="font-medium">Saves before → after</th><th className="font-medium">Opens before → after</th></tr>
            </thead>
            <tbody>
              {report.usage.map((u) => (
                <tr key={String(u.tier)} className="border-t">
                  <td className="py-1">{u.tier ? tierChip(u.tier) : "Not rated"}</td><td>{u.shown}</td>
                  <td>{u.before.saves} → {u.after.saves}</td><td>{u.before.opens} → {u.after.opens}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted px-2.5 py-2">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="font-heading text-[18px] font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
