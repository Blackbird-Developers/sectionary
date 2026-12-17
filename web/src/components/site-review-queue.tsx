"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, ExternalLink, Eye, EyeOff, FlagOff, LayoutGrid, RectangleVertical, RotateCcw, ThumbsDown, ThumbsUp, TriangleAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SiteFlagControl, SiteFlagMarker } from "@/components/site-flag";
import { PageViewer } from "@/components/page-viewer";
import { PageImage } from "@/components/sharp-image";
import { loadPageBlocks, type PageBlocks } from "@/lib/load-blocks";
import type { ProfilePage } from "@/lib/site-profile";
import type { Viewport } from "@/contracts/block";
import { BlockTiles, ChooseAll, useSiteBlocks } from "@/components/site-block-picker";
import { StoreIcon } from "@/components/store-icon";
import { pokeRetakes, SiteRetakeProgress } from "@/components/retake-watcher";
import { nextReach, RETAKE_BUTTON, RetakeReachPills } from "@/components/retake-reach";
import { SiteReviewLine } from "@/components/site-flag";
import { cn } from "@/lib/utils";
import { DayTimer } from "@/components/review-day";
import { PileCards, type Pile } from "@/components/pile-cards";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { SingleBlockReview } from "@/components/review-queue";
import { pokeLaterRetakes } from "@/components/later-retakes";
import { ReviewingAbout } from "@/components/review-about";
import { retakeWhenStep } from "@/components/retake-when";
import { asPage, asPageInWords, pageLabel } from "@/lib/page-names";
import { industryLabel, platformLabel, rankLabel } from "@/lib/stores";
import { isSiteIssue, SITE_ISSUES, siteIssueLabel, siteVerdictLabel, type RetakeReach, type SiteAction, type SiteIssue, type SiteReviewRecord, type SiteVerdict } from "@/lib/review-rules";
import { setSiteFlagged, siteReviewApi, type SiteQueueCounts, type SiteQueueItem, type SiteQueueSource, type SiteReviewOutcome } from "@/lib/reviews";

/**
 * /review, Sites tab · the staff queue for whole stores. Like the blocks: a pile is a grid of
 * cards, and opening one shows that site with every page it was captured on side by side and how
 * its blocks stand, so a store that was captured wrongly or is not worth having shows at a glance.
 * The arrows go on to the next site of the pile. The verdict is a guide read from top to bottom
 * (components/review-step-guide.tsx): 1 what to do, 2 what is wrong, 3 a comment, then Submit, grey
 * until the needed steps are done. Tapping one of its blocks opens that block alone, reviewed the way a
 * block is in its queue (SingleBlockReview), then back to the site. In the open view, on the keyboard:
 *
 *   Step 1: V of value · P has problems · N not of value · D dismiss the flag
 *   H hide from the wall (B brings a hidden site back) · R retake every page · Enter submits
 *   E what the retake reaches: the pages it has, more pages, landing pages, or the whole site (RETAKE_REACH)
 *   1 to 8 what is wrong · C comment · arrows move · Z undo the last one
 *
 * Pressing a page's picture opens that page whole, in the window a site's own page opens it in.
 * Nothing is flagged from there (the reviewer is already on the site: a flag would only send the
 * page back to this queue): its bar has what can be done about that page now, hide its blocks or
 * ask for it again. A page flagged while browsing a site (its own page view has the flag) waits in
 * the Flagged pile beside the sites', and is dealt with the same way.
 *
 * A verdict is only written down. Hiding takes the site's blocks off the Blocks page (the site
 * keeps its page under Sites, and it can be brought back): all of them, or, when some are pressed
 * in the list under its pages, only those. A retake asks the crawler for every page again.
 */

const PILES: (Pile<SiteQueueSource> & { about: string; empty: string })[] = [
  {
    key: "open", label: "Flagged", sub: "Someone flagged the store",
    about: "Sites someone flagged from the Sites page or a site’s own page. Say whether each is of value, or what is wrong with it.",
    empty: "No flagged sites are waiting.",
  },
  {
    key: "unreviewed", label: "Not yet reviewed", sub: "Nobody has judged it yet",
    about: "Every captured site nobody has judged yet, best ranked first. Nothing is wrong with them: this is for working through the library.",
    empty: "Every captured site has been reviewed.",
  },
  {
    key: "hidden", label: "Hidden", sub: "Off the wall, kept under Sites",
    about: "Sites hidden from the wall: none of their blocks show on the Blocks page. Each still has its page under Sites. Open one to bring it back.",
    empty: "No site is hidden from the wall.",
  },
  {
    key: "retakes", label: "Retakes waiting", sub: "With the crawler, or failed",
    about: "Sites whose pages were sent to be captured again and are not done yet. A site whose retake failed says so: open it and press Try again.",
    empty: "No site is waiting for a retake.",
  },
  {
    key: "problem", label: "Has problems", sub: "Worth having, something wrong",
    about: "Sites judged worth having but with something wrong: a broken capture, a bot wall, wrong details. They stay in the library until the problem is fixed.",
    empty: "No site is marked as having a problem.",
  },
  {
    key: "not-valuable", label: "Not of value", sub: "Nothing to learn from",
    about: "Sites judged to have nothing a user would learn from. The verdict only records the judgement: to take one off the Blocks page, open it and hide it from the wall.",
    empty: "No site is marked as not of value.",
  },
  {
    key: "valuable", label: "Of value", sub: "Worth having, nothing wrong",
    about: "Sites judged worth having, with nothing wrong.",
    empty: "No site has been judged of value yet.",
  },
];
/** What waits for a decision, then the lists to browse. */
const TODO: readonly SiteQueueSource[] = ["open", "retakes"];
const BROWSE: readonly SiteQueueSource[] = ["unreviewed", "hidden", "problem", "not-valuable", "valuable"];
const pileOf = (key: SiteQueueSource) => PILES.find((p) => p.key === key)!;
const BATCH = 12;
const PAGE_ORDER = ["home", "collection", "product", "cart"];

/** What was done to a site, kept so Z can take it back. `reviewId` is null when there is nothing to take back (a site brought back to the wall). */
type Result = { text: string; reviewId: string | null; to: "open" | "rejected" };
type Entry = SiteQueueItem & { result?: Result };
/**
 * A site's block counts after it was hidden from the wall or brought back, until the pile is loaded
 * again: what was on the wall is hidden, or the other way round. (A block hidden on its own before
 * the site was stays hidden on the server; the next load says exactly.)
 */
const onWallAfter = (e: SiteQueueItem, hidden: boolean): SiteQueueItem["blocks"] =>
  hidden === e.hidden ? e.blocks
  : hidden ? { ...e.blocks, onWall: 0, hidden: e.blocks.hidden + e.blocks.onWall }
  : { ...e.blocks, onWall: e.blocks.onWall + e.blocks.hidden, hidden: 0 };
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return url;
  }
};
const keyOfEntry = (e: SiteQueueItem) => `${e.store.host}:${e.reviewId ?? ""}`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** `task`: opened from My day on one store, with its timer (components/review-day.tsx). */
export function SiteQueue({ task }: { task?: { id: string; host: string; source: SiteQueueSource } }) {
  const [source, setSource] = useState<SiteQueueSource>(task?.source ?? "open");
  const [host, setHost] = useState(task?.host ?? "");
  const [draft, setDraft] = useState(task?.host ?? "");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<SiteQueueCounts | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [at, setAt] = useState(0);
  // The site that is open with its verdict; closed, the pile is a grid of cards.
  const [viewing, setViewing] = useState(false);
  // The blocks pressed to hide, of the site they were pressed on: another site starts with none.
  const [picked, setPicked] = useState<{ key: string; ids: string[] }>({ key: "", ids: [] });
  // How the open site is looked at: its blocks to press, or its pages large. Kept from one site to the next.
  const [look, setLook] = useState<Look>("blocks");
  // The page opened whole from the open site (its URL). While it is open the keyboard is the page's, not the verdict's.
  // Kept with the site it was opened on, so it is never still "open" when another site, or the same one later, is opened.
  const [pageOpen, setPageOpen] = useState<{ key: string; url: string } | null>(null);
  // A block of the open site opened on its own to review it (pressed in the Blocks view). Kept with its site, like the page.
  const [blockOpen, setBlockOpen] = useState<{ key: string; id: string } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);

  const queryKey = `${source}|${host}|${attempt}`;
  const countsTimer = useRef(0);
  const refreshCounts = useCallback((after = 0) => {
    window.clearTimeout(countsTimer.current);
    countsTimer.current = window.setTimeout(() => void siteReviewApi.counts().then(setCounts, () => {}), after);
  }, []);
  useEffect(() => {
    refreshCounts();
    return () => window.clearTimeout(countsTimer.current);
  }, [refreshCounts]);
  const query = useCallback(
    (offset: number, signal?: AbortSignal) => {
      const params = new URLSearchParams({ source, limit: String(BATCH), offset: String(offset) });
      if (host) params.set("host", host);
      return siteReviewApi.queue(params, signal);
    },
    [source, host],
  );
  const loading = loaded?.key !== queryKey;
  const error = loading ? null : (loaded?.error ?? null);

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
        setViewing(Boolean(task) && host === task?.host && r.items.length === 1);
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
  }, [query, queryKey, task, host]);

  // The next sites of the pile, after those still undecided here.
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
  useEffect(() => {
    if (viewing && at >= entries.length - 3) loadMore();
  }, [viewing, at, entries.length, loadMore]);

  const entry = loading ? undefined : entries[at];
  const entryKey = entry ? keyOfEntry(entry) : null;
  const openPage = viewing && pageOpen && pageOpen.key === entryKey ? pageOpen.url : null;
  const openBlock = viewing && blockOpen && blockOpen.key === entryKey ? blockOpen.id : null;
  const move = useCallback((by: number) => setAt((i) => Math.min(Math.max(i + by, 0), Math.max(entries.length - 1, 0))), [entries.length]);

  /** A site's reviews with the one a verdict just wrote, in place of its earlier self or first. */
  const withReview = (e: Entry, out: SiteReviewOutcome) => (e.reviews.some((r) => r.id === out.review.id) ? e.reviews.map((r) => (r.id === out.review.id ? out.review : r)) : [out.review, ...e.reviews]);
  const decided = (key: string, result: Result, out: SiteReviewOutcome) => {
    setEntries((all) => all.map((e) => (keyOfEntry(e) === key ? { ...e, result, verdict: out.review.verdict ?? e.verdict, hidden: out.hidden, blocks: onWallAfter(e, out.hidden), reviews: withReview(e, out) } : e)));
    setSiteFlagged(out.review.host, out.flagged);
    setLast(key);
    setNotice(null);
    refreshCounts(600);
    move(1);
  };
  const undo = useCallback(async () => {
    const target = entries.find((e) => keyOfEntry(e) === last);
    if (!target?.result || busy) return;
    if (!target.result.reviewId) return setNotice("Bringing a site back is not undone: open it and hide it again.");
    setBusy(true);
    try {
      const out = await siteReviewApi.decide(target.result.reviewId, { decision: "undo", to: target.result.to });
      // Back to the verdict it had before, if any: the newest one still standing.
      setEntries((all) => all.map((e) => {
        if (keyOfEntry(e) !== last) return e;
        const reviews = withReview(e, out);
        return { ...e, result: undefined, reviews, hidden: out.hidden, blocks: onWallAfter(e, out.hidden), verdict: reviews.find((r) => r.status === "applied" && r.verdict)?.verdict ?? null };
      }));
      setSiteFlagged(target.store.host, out.flagged);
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
  const commit = () => draft.trim().toLowerCase() !== host && setHost(draft.trim().toLowerCase());

  return (
    <>
      <PileCards todo={TODO.map(pileOf)} browse={BROWSE.map(pileOf)} value={source} counts={counts} onPick={setSource} label="Site piles" />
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
      ) : !entry || !entryKey ? (
        <p className="rounded-xl border bg-card p-10 text-center text-[14px] text-muted-foreground">{host ? "No site matches that host in this pile." : pile.empty}</p>
      ) : (
        <>
          <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {Math.max(total, entries.length).toLocaleString("en-GB")} {Math.max(total, entries.length) === 1 ? "site" : "sites"} · click one to review it
          </p>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-x-3 gap-y-4">
            {entries.map((e, i) => (
              <SiteTile
                key={keyOfEntry(e)}
                entry={e}
                onOpen={() => {
                  setAt(i);
                  setViewing(true);
                }}
              />
            ))}
          </ul>
          {hasMore && (
            <div className="flex justify-center py-2">
              <Button size="sm" variant="outline" disabled={fetchingMore} onClick={loadMore}>
                {fetchingMore ? "Loading…" : `Show more (${(total - entries.length).toLocaleString("en-GB")} left)`}
              </Button>
            </div>
          )}
          <Dialog
            open={viewing}
            onClose={() => {
              setViewing(false);
              setPageOpen(null);
              setBlockOpen(null);
            }}
            label="Review this site" className="h-[calc(100dvh-2rem)] max-w-[1500px] lg:overflow-hidden">
            {viewing && (
              <div className="grid lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_390px]">
                <Pages
                  key={`pages:${entryKey}`}
                  item={entry}
                  look={look}
                  onLook={setLook}
                  openPage={openPage}
                  onOpenPage={(url) => setPageOpen(url ? { key: entryKey, url } : null)}
                  openBlock={openBlock}
                  onOpenBlock={(id) => setBlockOpen(id ? { key: entryKey, id } : null)}
                  // What was done to one of its pages joins the site's history at once.
                  onReview={(review) => setEntries((all) => all.map((e) => (keyOfEntry(e) === entryKey ? { ...e, reviews: e.reviews.some((r) => r.id === review.id) ? e.reviews.map((r) => (r.id === review.id ? review : r)) : [review, ...e.reviews] } : e)))}
                  chosen={picked.key === entryKey ? picked.ids : []} onChosen={(ids) => setPicked({ key: entryKey, ids })} />
                <Verdict
                  key={entryKey}
                  taskId={entry.store.host === task?.host ? task.id : undefined}
                  entry={entry}
                  entryKey={entryKey}
                  chosen={picked.key === entryKey ? picked.ids : []}
                  paused={openPage !== null || openBlock !== null}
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
              </div>
            )}
          </Dialog>
        </>
      )}
    </>
  );
}

/** A site's pages in the order a shopper meets them, the home page first. */
const inOrder = (pages: SiteQueueItem["pages"]) => {
  const at = (type: string) => PAGE_ORDER.indexOf(type) + 1 || PAGE_ORDER.length + 1;
  return [...pages].sort((a, b) => at(a.type) - at(b.type) || a.url.localeCompare(b.url));
};

/** Why a site is in the pile, in a line: its flag, how it stands on the wall, or its verdict. */
function whyOfSite(e: Entry): string {
  const waiting = e.reviews.find((r) => r.id === e.reviewId);
  if (waiting?.pageUrl) return [`Full page flagged: ${pathOf(waiting.pageUrl)}`, waiting.issue ? siteIssueLabel(waiting.issue) : "no reason given", waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ");
  if (waiting) return ["Whole site flagged", waiting.issue ? siteIssueLabel(waiting.issue) : "no reason given", waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ");
  const stands = [e.hidden && "Hidden from the wall", e.retakes > 0 && `${e.retakes} ${e.retakes === 1 ? "page waits" : "pages wait"} for a retake`, e.verdict && siteVerdictLabel(e.verdict)].filter(Boolean);
  return stands.length ? stands.join(" · ") : `${e.pages.length} ${e.pages.length === 1 ? "page" : "pages"} · ${e.blocks.onWall.toLocaleString("en-GB")} blocks on the wall`;
}

/** One site of the pile as a card: the top of its home page, its name, and why it is here. Decided a moment ago, it stays in place, dimmed, with what was done. */
function SiteTile({ entry, onOpen }: { entry: Entry; onOpen: () => void }) {
  const s = entry.store;
  // A page's flag shows that page; a site's, its home page.
  const about = entry.reviews.find((r) => r.id === entry.reviewId)?.pageUrl ?? null;
  const coverPage = inOrder(entry.pages).filter((p) => !about || p.url === about).find((p) => p.desktop ?? p.mobile) ?? null;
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
          <SiteFlagMarker host={s.host} className="absolute top-2 left-2" />
          {entry.hidden && (
            <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium backdrop-blur">
              <EyeOff className="size-3" aria-hidden /> Hidden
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
              <span className="block truncate text-[12px] text-muted-foreground">{whyOfSite(entry)}</span>
            )}
          </span>
        </span>
        <SiteRetakeProgress host={s.host} compact className="px-0.5" />
      </button>
    </li>
  );
}

/** What can be chosen in step 1 of a site's review. */
type SiteKind = SiteVerdict | SiteAction | "dismiss" | "show";

/** The side of the queue where one site is judged, step by step, and the keyboard for all of it. */
function Verdict({
  taskId, entry, entryKey, chosen, paused, position, ends, busy, setBusy, notice, canUndo, onMove, onDecided, onUndo,
}: {
  taskId?: string;
  entry: Entry;
  entryKey: string;
  /** The blocks ticked in the list under the site's pages: a hide takes only these, when there are any. */
  chosen: string[];
  /** Something is open over the verdict (a page, whole, or one block): its keys are not the verdict's. */
  paused: boolean;
  position: string;
  ends: { first: boolean; last: boolean };
  busy: boolean;
  setBusy: (busy: boolean) => void;
  notice: string | null;
  canUndo: boolean;
  onMove: (by: number) => void;
  onDecided: (key: string, result: Result, out: SiteReviewOutcome) => void;
  onUndo: () => void;
}) {
  /** The flag this site is in the queue for, while it still waits. */
  const waiting = useMemo(() => entry.reviews.find((r) => r.id === entry.reviewId && (r.status === "open" || r.status === "needs_person")) ?? null, [entry]);
  const [issue, setIssue] = useState<SiteIssue | null>(waiting && isSiteIssue(waiting.issue) ? waiting.issue : null);
  const [comment, setComment] = useState("");
  /** Step 1: what is to be done. Nothing goes until Submit. */
  const [kind, setKind] = useState<SiteKind | null>(null);
  // With a retake: start it now, or leave it in Retakes to start (migration 0047).
  const [when, setWhen] = useState<"now" | "later" | null>(null);
  /** With Hide and some blocks ticked: every block of the site instead of only the ticked ones. */
  const [hideAll, setHideAll] = useState(false);
  /** How far Retake site reaches: the pages it has, or new ones from its home page's links. Not for a flag about one page. */
  const [reach, setReach] = useState<RetakeReach>("pages");
  const [hint, setHint] = useState<string | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  /** The page this flag is about, when it is about one page and not the whole site. */
  const flaggedPage = waiting?.pageUrl ? (entry.pages.find((p) => p.url === waiting.pageUrl) ?? { url: waiting.pageUrl, type: "page" }) : null;
  /** The pills that look for new pages: for the whole site, or a flag about its home page (where the crawler starts). */
  const explorable = !flaggedPage || flaggedPage.type === "home";

  const pageFlag = Boolean(waiting?.pageUrl);
  const choose = useCallback((next: SiteKind) => {
    setHint(null);
    if (next === "dismiss" && !waiting) return setHint("This site has no flag to dismiss.");
    if (next === "show" && !entry.hidden) return setHint("This site is not hidden from the wall.");
    if (next === "hide" && entry.hidden) return setHint("It is already hidden from the wall. B brings it back.");
    if (pageFlag && (next === "valuable" || next === "problem" || next === "not-valuable")) return setHint("This flag is about one page: hide its blocks, retake it, or dismiss the flag.");
    setKind(next);
    setWhen(null);
  }, [waiting, entry.hidden, pageFlag]);

  // What the chosen action asks for.
  const issueStep = !kind ? "waiting" : kind === "valuable" || kind === "dismiss" || kind === "show" ? "skipped" : issue ? "done" : kind === "problem" ? "needed" : "optional";
  const commentNeeded = issue === "other" && !comment.trim() && !waiting?.comment && kind !== null && kind !== "dismiss" && kind !== "show";
  const missing: string | null =
    !kind ? "choose what to do with this site (step 1)."
    : kind === "problem" && !issue ? "say what the problem is (step 2)."
    : commentNeeded ? "\"Other\" needs a comment saying what is wrong (step 3)."
    : kind === "retake" && !when ? "choose when to retake (step 4)."
    : null;

  const act = useCallback(
    async (kind: SiteKind, everything = false) => {
      if (busy) return;
      // A hide takes the chosen blocks when some are chosen, unless it was asked for the whole site.
      const blocks = kind === "hide" && chosen.length > 0 && !everything ? chosen : undefined;
      if (entry.result) return setHint("Already done. Z takes it back.");
      const note = comment.trim() || undefined;
      const doing = kind === "hide" || kind === "retake";
      const explore = kind === "retake" && explorable && reach !== "pages" ? reach : undefined;
      const retakeWhen = kind === "retake" && when ? when : undefined;
      setBusy(true);
      setHint(null);
      try {
        if (kind === "show") {
          // Bringing a site back closes the hide; taking that back would be hiding it again, which H does.
          const out = await siteReviewApi.create({ host: entry.store.host, action: "show" });
          onDecided(entryKey, { text: "Brought back to the wall.", reviewId: null, to: "rejected" }, out);
        } else if (waiting) {
          const out = await siteReviewApi.decide(waiting.id, kind === "dismiss" ? { decision: "dismiss", note } : { decision: kind, issue: issue ?? undefined, note, blocks, explore, retake: retakeWhen });
          onDecided(entryKey, { text: out.review.resolutionNote ?? "Done.", reviewId: waiting.id, to: "open" }, out);
        } else if (kind !== "dismiss") {
          const out = await siteReviewApi.create(doing ? { host: entry.store.host, action: kind, blocks, issue, comment: note, explore, retake: retakeWhen } : { host: entry.store.host, verdict: kind, issue, comment: note });
          onDecided(entryKey, { text: out.review.resolutionNote ?? "Done.", reviewId: out.review.id, to: "rejected" }, out);
        }
        if (kind === "retake") (when === "later" ? pokeLaterRetakes : pokeRetakes)();
      } catch (e) {
        setHint((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [entry, entryKey, busy, setBusy, issue, waiting, comment, onDecided, chosen, reach, explorable, when],
  );

  /** The last step: only when every needed step is done. */
  const submit = useCallback(() => {
    if (busy || entry.result) return;
    if (missing) return setHint(`To submit: ${missing}`);
    if (kind) void act(kind, kind === "hide" && hideAll);
  }, [busy, entry.result, missing, kind, hideAll, act]);

  // The keyboard, but not while typing a comment or a filter. The letters choose step 1; Enter submits.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (paused || event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      // An Escape that leaves a field is used up: it must not also close the open site.
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        if (event.key === "Escape") {
          event.preventDefault();
          target.blur();
        }
        return;
      }
      const key = event.key.toLowerCase();
      const run = (job: () => void) => {
        event.preventDefault();
        job();
      };
      const pick = (next: SiteKind) => run(() => !entry.result && choose(next));
      if (key === "enter") run(submit);
      else if (key === "v") pick("valuable");
      else if (key === "p") pick("problem");
      else if (key === "n") pick("not-valuable");
      else if (key === "d") pick("dismiss");
      else if (key === "h") pick("hide");
      else if (key === "b") pick("show");
      else if (key === "r") pick("retake");
      else if (key === "e" && explorable) run(() => setReach(nextReach));
      else if (key === "z") run(onUndo);
      else if (key === "c") run(() => commentRef.current?.focus());
      else if (key === "arrowright" || key === "arrowdown") run(() => onMove(1));
      else if (key === "arrowleft" || key === "arrowup") run(() => onMove(-1));
      else if (/^[1-8]$/.test(key)) run(() => setIssue(SITE_ISSUES[Number(key) - 1].key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [submit, choose, onUndo, onMove, paused, explorable, entry.result]);

  const hideLabel = flaggedPage ? "Hide the full page from the wall" : chosen.length > 0 && !hideAll ? `Hide the ${chosen.length} ticked ${chosen.length === 1 ? "block" : "blocks"}` : "Hide the whole site from the wall";
  const retakeLabel = flaggedPage && reach === "pages" ? "Retake the full page" : reach === "pages" ? "Retake the whole site" : RETAKE_BUTTON[reach];
  const submitLabel =
    kind === "valuable" ? "Mark it of value"
    : kind === "problem" ? "Mark it as having problems"
    : kind === "not-valuable" ? "Mark it of no value"
    : kind === "hide" ? hideLabel
    : kind === "show" ? "Bring it back to the wall"
    : kind === "retake" ? (when === "later" ? `${retakeLabel}, later` : retakeLabel)
    : kind === "dismiss" ? "Dismiss the flag"
    : "Submit";

  const s = entry.store;
  const facts = [platformLabel(s.platform), s.theme, industryLabel(s.industry), s.rank != null ? `rank ${rankLabel(s.rank)}` : null].filter(Boolean).join(" · ");

  const steps: GuideStep[] = [
    {
      key: "do",
      title: flaggedPage ? "What do you want to do with the full page?" : "What do you want to do with the whole site?",
      state: kind ? "done" : "needed",
      hint: kind ? null : "Pick one. Nothing is saved until you press Submit at the bottom.",
      body: (
        <div className="flex flex-col gap-2">
          {!flaggedPage && (
            <div role="radiogroup" aria-label="Judge the site" className="flex flex-col gap-1.5">
              <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Judge the whole site</span>
              <ChoiceCard on={kind === "valuable"} onClick={() => choose("valuable")} icon={<ThumbsUp />} kbd="V" title="Of value" about="Worth having, and captured right." />
              <ChoiceCard on={kind === "problem"} onClick={() => choose("problem")} icon={<TriangleAlert />} kbd="P" title="Has problems" about="Worth having, but something is wrong: a broken capture, a bot wall, wrong details." />
              <ChoiceCard on={kind === "not-valuable"} onClick={() => choose("not-valuable")} icon={<ThumbsDown />} kbd="N" title="No value" about="Nothing a user would learn from." />
            </div>
          )}
          <div role="radiogroup" aria-label="Act on it" className="flex flex-col gap-1.5">
            <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{flaggedPage ? "Act on the full page" : "Or act on the whole site"}</span>
            {entry.hidden ? (
              <ChoiceCard on={kind === "show"} onClick={() => choose("show")} icon={<Eye />} kbd="B" title="Bring it back to the wall" about="Its blocks go back on the Blocks page." />
            ) : (
              <ChoiceCard
                on={kind === "hide"} onClick={() => choose("hide")} icon={<EyeOff />} kbd="H"
                title={flaggedPage ? "Hide the full page" : "Hide the whole site"}
                about={flaggedPage ? "Takes every block of this page off the wall." : "Takes its blocks off the Blocks page: all of them, or only the ones you tick on the left. It can be brought back."}
              />
            )}
            <ChoiceCard
              on={kind === "retake"} onClick={() => choose("retake")} icon={<RotateCcw />} kbd="R"
              title={flaggedPage ? "Retake the full page" : "Retake the whole site"}
              about={flaggedPage ? "Asks the crawler to capture the full page again, not one block." : "Asks the crawler to capture its pages again, or to look for new ones."}
            />
            {waiting && <ChoiceCard on={kind === "dismiss"} onClick={() => choose("dismiss")} icon={<FlagOff />} kbd="D" title="Dismiss the flag" about="Nothing needs doing: the flag is closed." />}
          </div>
          {kind === "hide" && !flaggedPage && chosen.length > 0 && (
            <div role="radiogroup" aria-label="Which blocks" className="flex flex-col gap-1 rounded-lg bg-muted px-2.5 py-2 text-[12px]">
              <span className="font-medium">Which blocks?</span>
              {[
                { all: false, label: `Only the ${chosen.length} ticked on the left` },
                { all: true, label: "Every block of the site" },
              ].map((o) => (
                <label key={String(o.all)} className="flex items-center gap-2">
                  <input type="radio" name="hide-scope" checked={hideAll === o.all} onChange={() => setHideAll(o.all)} className="accent-[var(--primary)]" />
                  {o.label}
                </label>
              ))}
            </div>
          )}
          {kind === "hide" && !flaggedPage && chosen.length === 0 && (
            <p className="rounded-lg bg-muted px-2.5 py-2 text-[12px] text-pretty text-muted-foreground">
              To hide only some blocks, tick them on the left (the box in each block’s corner). With none ticked, every block of the site is hidden.
            </p>
          )}
          {kind === "retake" && explorable && <RetakeReachPills value={reach} onChange={setReach} disabled={busy} hint={<Kbd>E</Kbd>} />}
        </div>
      ),
    },
    {
      key: "what",
      title: "What is wrong with it?",
      state: issueStep,
      hint: !kind ? "Do step 1 first." : issueStep === "skipped" ? (kind === "valuable" ? "Not needed: nothing is wrong." : "Not needed for this.") : kind === "problem" ? "Pick the problem (or press 1 to 8)." : "Optional, but it helps the next person (or press 1 to 8).",
      body: (
        <div className="grid grid-cols-2 gap-1">
          {SITE_ISSUES.map((i, n) => (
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
      ),
    },
    {
      key: "comment",
      title: "Add a comment",
      state: !kind ? "waiting" : commentNeeded ? "needed" : comment.trim() ? "done" : "optional",
      hint: !kind ? "Do step 1 first." : commentNeeded ? "Needed: you picked \"Other\", so say what is wrong." : "Optional. Anything the next person should know.",
      body: (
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
      ),
    },
    ...(kind === "retake" ? [retakeWhenStep({ about: flaggedPage && reach === "pages" ? "page" : "site", value: when, onChange: (w) => w !== "none" && setWhen(w), pages: flaggedPage ? 1 : 2 })] : []),
  ];

  return (
    <aside aria-label="Verdict" className="flex flex-col border-t bg-card text-[13px] lg:h-full lg:min-h-0 lg:border-t-0 lg:border-l">
      {taskId && <DayTimer id={taskId} decided={Boolean(entry.result)} />}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-4 pr-14">
        <Button size="icon-sm" variant="outline" aria-label="Previous site" disabled={ends.first} onClick={() => onMove(-1)}>
          <ArrowLeft />
        </Button>
        <Button size="icon-sm" variant="outline" aria-label="Next site" disabled={ends.last} onClick={() => onMove(1)}>
          <ArrowRight />
        </Button>
        <span className="font-mono text-[12px] tabular-nums text-muted-foreground">{position}</span>
      </div>

      <div className="flex flex-col gap-4 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">

      <div className="flex flex-col gap-1.5">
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
        <p className="text-muted-foreground">
          {entry.pages.length} {entry.pages.length === 1 ? "page" : "pages"} ·{" "}
          <span className="tabular-nums">{entry.blocks.captured.toLocaleString("en-GB")}</span> blocks captured ·{" "}
          <span className="tabular-nums">{entry.blocks.onWall.toLocaleString("en-GB")}</span> on the wall
        </p>
        {(entry.blocks.hidden > 0 || entry.blocks.flagged > 0) && (
          <p className="font-medium text-amber-700 dark:text-amber-400">
            {[entry.blocks.hidden > 0 && `${entry.blocks.hidden} of its blocks hidden by review`, entry.blocks.flagged > 0 && `${entry.blocks.flagged} flagged and waiting`].filter(Boolean).join(" · ")}
          </p>
        )}
        {waiting && (
          <p className="rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">
            <span className="font-medium">Why it is here:</span> {whyOfSite(entry)}
          </p>
        )}
        {flaggedPage && (
          <p className="rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">
            <span className="font-medium">This flag is about one page:</span> {pageLabel(flaggedPage)}{" "}
            <span className="font-mono text-[11px]">{pathOf(flaggedPage.url)}</span>. Hide and Retake act on that page only{explorable ? "; More pages, Landing pages and Whole site look for new pages from it" : ""}.
          </p>
        )}
        {(entry.verdict || entry.hidden || entry.retakes > 0) && (
          <p className="flex flex-wrap gap-1">
            {entry.hidden && <span className="rounded-full bg-amber-400/25 px-2 py-0.5 text-[11px] font-medium">Hidden from the wall</span>}
            {entry.retakes > 0 && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                {entry.retakes} {entry.retakes === 1 ? "page waits" : "pages wait"} for a retake
              </span>
            )}
            {entry.verdict && (
              <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", entry.verdict === "valuable" ? "bg-muted text-muted-foreground" : "bg-amber-400/25 text-foreground")}>
                Judged: {siteVerdictLabel(entry.verdict)}
              </span>
            )}
          </p>
        )}
        <SiteRetakeProgress host={entry.store.host} />
      </div>

      {entry.result ? (
        <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-2.5 py-2">
          <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
          <span className="min-w-0 flex-1 text-pretty">{entry.result.text}</span>
        </p>
      ) : (
        <>
          <ReviewingAbout about={flaggedPage ? "page" : "site"}>{flaggedPage ? "Someone flagged this page. The rest of the site is untouched." : null}</ReviewingAbout>
          {!entry.hidden && (
            <p className="rounded-lg border border-dashed px-2.5 py-2 text-[12px] text-pretty text-muted-foreground">
              <span className="font-medium text-foreground">One block looks wrong?</span> Tap it on the left to review that block on its own, the way blocks are reviewed. You come back here after.
            </p>
          )}
          <StepGuide steps={steps} label={`Review the ${flaggedPage ? "full page" : "whole site"}, step by step`} />
        </>
      )}

      {entry.reviews.length > 0 && (
        <div className="flex flex-col gap-2 border-t pt-3">
          <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Earlier reviews</span>
          <ul className="flex flex-col gap-2">
            {entry.reviews.map((r) => (
              <li key={r.id} className="text-[12px] leading-snug">
                <SiteReviewLine review={r} />
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>

      {/* Pinned under the panel: the last step, grey until the steps above are done. */}
      <div className="flex shrink-0 flex-col gap-2 border-t p-3">
        {(hint ?? notice) && (
          <p role="status" className="text-[12px] text-pretty text-muted-foreground">
            {hint ?? notice}
          </p>
        )}
        {!entry.result && <SubmitStep step={steps.length + 1} label={submitLabel} missing={missing} busy={busy} onSubmit={submit} />}
        <Button size="sm" variant="ghost" className="self-start" disabled={busy || !canUndo} onClick={onUndo}>
          <Undo2 /> Undo last <Kbd>Z</Kbd>
        </Button>
      </div>
    </aside>
  );
}

function Kbd({ children, on }: { children: React.ReactNode; on?: boolean }) {
  return (
    <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none", on ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>
      {children}
    </kbd>
  );
}

/** Every page of the site at its latest capture, the top of each: enough to see a bot wall, a blank capture or a store that is not one. */
/** The two ways to look at an open site. */
type Look = "blocks" | "pages";
const LOOKS: { key: Look; label: string; icon: typeof LayoutGrid; hint: string }[] = [
  { key: "blocks", label: "Blocks", icon: LayoutGrid, hint: "Each page with its blocks beside it: tap one to review it, tick the ones to hide" },
  { key: "pages", label: "Pages", icon: RectangleVertical, hint: "Every captured page, large, side by side" },
];

/**
 * The open site, two ways. "Blocks": each page with its blocks beside it, to press the ones that
 * are wrong (resting on one opens it larger). "Pages": every page it was captured on, large and
 * side by side, to see a bot wall, a blank capture or a store that is not one at a glance.
 */
function Pages({
  item, look, onLook, openPage, onOpenPage, openBlock, onOpenBlock, onReview, chosen, onChosen,
}: {
  item: Entry;
  look: Look;
  onLook: (look: Look) => void;
  /** The page opened whole (its URL), and the way to open one or close it. */
  openPage: string | null;
  onOpenPage: (url: string | null) => void;
  /** The block opened on its own to review it (its id), and the way to open one or close it. */
  openBlock: string | null;
  onOpenBlock: (id: string | null) => void;
  /** Something was done to one of its pages from the page's own view. */
  onReview: (review: SiteReviewRecord) => void;
  chosen: string[];
  onChosen: (ids: string[]) => void;
}) {
  const host = item.store.host;
  const pages = useMemo(() => inOrder(item.pages), [item.pages]);
  // The page opened whole, as the page window takes it, and its blocks once they have come.
  const opened = useMemo<ProfilePage | null>(() => {
    const p = openPage ? item.pages.find((x) => x.url === openPage) : null;
    return p ? { key: p.url, url: p.url, type: p.type, title: p.title, capturedAt: p.capturedAt, desktop: p.desktop, mobile: p.mobile, blockCount: p.blocks, desktopBlocks: [], mobileBlocks: [] } : null;
  }, [openPage, item.pages]);
  const [pageBlocks, setPageBlocks] = useState<{ url: string; blocks: PageBlocks } | null>(null);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  useEffect(() => {
    if (!openPage) return;
    let alive = true;
    const none: PageBlocks = { desktop: [], mobile: [], partial: false };
    loadPageBlocks(host, openPage).then(
      (blocks) => alive && setPageBlocks({ url: openPage, blocks }),
      () => alive && setPageBlocks({ url: openPage, blocks: none }),
    );
    return () => {
      alive = false;
    };
  }, [host, openPage]);
  /** A page's picture, as a button that opens the page whole. */
  const picture = (p: SiteQueueItem["pages"][number]) => {
    const shot = p.desktop ?? p.mobile;
    const name = asPage(p);
    return (
      <button
        type="button"
        onClick={() => onOpenPage(p.url)}
        aria-label={`Open the ${asPageInWords(p)} whole`}
        title="Open this page whole. You can hide or retake just this page there"
        className="group/page relative block w-full cursor-zoom-in overflow-hidden rounded-lg border bg-card outline-none transition-colors duration-150 hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring"
        style={{ aspectRatio: "4 / 5" }}
      >
        {shot ? (
          // From the real capture, at the size it is drawn here: never the small thumbnail stretched.
          <PageImage thumb={shot} mobile={!p.desktop} />
        ) : (
          <span className="grid h-full place-items-center p-4 text-center text-[12px] text-muted-foreground">No full-page shot stored</span>
        )}
        <span className="absolute inset-x-0 bottom-0 bg-background/90 px-2 py-1 text-left text-[11px] font-medium opacity-0 backdrop-blur-sm transition-opacity duration-150 group-hover/page:opacity-100 group-focus-visible/page:opacity-100">
          Open the page · hide or retake only this page
        </span>
      </button>
    );
  };
  // Blocks can be chosen while the site is on the wall and not yet dealt with.
  const choosing = !item.hidden && !item.result;
  // Raised when a page's blocks were hidden or brought back from its own view: the list of blocks to choose from is read again.
  const [version, setVersion] = useState(0);
  const { blocks, error } = useSiteBlocks(host, version);
  return (
    <div className="max-h-[55dvh] overflow-auto bg-muted/40 [scrollbar-width:thin] lg:h-full lg:max-h-none lg:min-h-0">
      {item.pages.length === 0 ? (
        <p className="p-10 text-center text-[13px] text-muted-foreground">No page of this site has been captured.</p>
      ) : (
        <>
          {/* Always in view: what pressing a block does, and how many are pressed. */}
          <div className="sticky top-0 z-10 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-card/95 px-4 py-2 text-[12px] backdrop-blur">
            <div role="radiogroup" aria-label="View" className="flex shrink-0 rounded-lg border bg-background p-0.5">
              {LOOKS.map((v) => (
                <button
                  key={v.key}
                  type="button"
                  role="radio"
                  aria-checked={look === v.key}
                  title={v.hint}
                  onClick={() => onLook(v.key)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                    look === v.key ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <v.icon className="size-3.5" aria-hidden /> {v.label}
                </button>
              ))}
            </div>
            {look === "pages" ? (
              <p className="min-w-0 flex-1 text-pretty text-muted-foreground">
                Every page it was captured on. Press one to open it whole, and hide or retake only that page.{chosen.length > 0 ? ` ${chosen.length} ${chosen.length === 1 ? "block is" : "blocks are"} still ticked in Blocks.` : " To review one block, or hide only some, switch to Blocks."}
              </p>
            ) : item.hidden ? (
              <p className="text-muted-foreground">The whole site is hidden from the wall. Bring it back to review or choose its blocks.</p>
            ) : item.result ? (
              <p className="text-muted-foreground">Done. Undo takes it back.</p>
            ) : (
              <>
                <p className="min-w-0 flex-1 text-pretty text-muted-foreground">
                  <span className="font-medium text-foreground">Tap a block to review it</span> on its own. To hide several at once, tick the box in their corner, then choose Hide on the right.
                </p>
                {chosen.length > 0 && (
                  <>
                    <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">{chosen.length} ticked</span>
                    <button type="button" onClick={() => onChosen([])} className="rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                      Clear
                    </button>
                  </>
                )}
              </>
            )}
          </div>
          {look === "pages" ? (
            // The pages large, three to a row: what was captured, at a size it can be judged at.
            <ul className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
              {pages.map((p) => {
                return (
                  <li key={p.url} className="flex flex-col gap-1.5">
                    {/* Opens the page whole, over the review: nothing here leaves it. */}
                    {picture(p)}
                    <p className="flex items-baseline justify-between gap-2 px-0.5 text-[12px]">
                      <span className="font-medium">{pageLabel(p)}</span>
                      <span className="truncate text-muted-foreground">
                        {p.blocks} blocks{p.capturedAt ? ` · ${day(p.capturedAt)}` : ""}
                      </span>
                    </p>
                    <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 self-start rounded-sm px-0.5 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="truncate">Source page</span> <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : (
          // Each page: the top of it on the left, to see what was captured, and its blocks beside it, to press.
          <ul className="flex flex-col divide-y">
            {pages.map((p) => {
              const mine = (blocks ?? []).filter((b) => b.pageUrl === p.url);
              return (
                <li key={p.url} className="grid gap-4 p-4 sm:grid-cols-[180px_minmax(0,1fr)]">
                  <div className="flex flex-col gap-1.5">
                    {/* Opens the page whole, over the review. (It used to be a link that left the review for the site's page.) */}
                    {picture(p)}
                    <p className="px-0.5 text-[12px]">
                      <span className="font-medium">{pageLabel(p)}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        · {p.blocks} blocks{p.capturedAt ? ` · ${day(p.capturedAt)}` : ""}
                      </span>
                    </p>
                    <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 self-start rounded-sm px-0.5 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="truncate">Source page</span> <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <div className="flex items-baseline justify-between gap-2 text-[12px]">
                      <p className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{pathOf(p.url)}</p>
                      {choosing && mine.length > 0 && <ChooseAll blocks={mine} chosen={chosen} onChange={onChosen} />}
                    </div>
                    {error ? (
                      <p className="text-[12px] text-destructive">Its blocks could not be loaded: {error}</p>
                    ) : !blocks ? (
                      <div className="shimmer h-20 rounded-lg bg-muted" aria-busy />
                    ) : mine.length === 0 ? (
                      <p className="text-[12px] text-muted-foreground">{item.hidden ? "Its blocks are hidden from the wall." : "None of this page's blocks are on the wall."}</p>
                    ) : choosing ? (
                      <BlockTiles blocks={mine} chosen={chosen} onChange={onChosen} min={130} onOpen={(b) => onOpenBlock(b.id)} />
                    ) : (
                      // Dealt with: the blocks are shown, and no longer pressed.
                      <div className="pointer-events-none opacity-60">
                        <BlockTiles blocks={mine} chosen={chosen} onChange={onChosen} min={130} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          )}
        </>
      )}
      {/* One block, opened from the list above: reviewed the way a block is in its queue, then back to the site. Its decision reads the site's blocks again. */}
      <SingleBlockReview blockId={openBlock} onClose={() => onOpenBlock(null)} onDecided={() => setVersion((v) => v + 1)} />
      {/* The page whole, in the window a site's own page opens it in. Its bar has what can be done about this page now; nothing is flagged from a review. Only looked at here: no block-by-block view. */}
      <PageViewer
        page={opened}
        blocks={opened && pageBlocks?.url === opened.url ? pageBlocks.blocks : null}
        viewport={viewport}
        onViewport={setViewport}
        onBlock={() => {}}
        focus={0}
        onClose={() => onOpenPage(null)}
        siteHost={host}
        pageHost={host}
        actions={
          opened && (
            <SiteFlagControl
              key={opened.url}
              host={host}
              brand={item.store.brand}
              variant="button"
              page={{ url: opened.url, type: opened.type }}
              act
              onReview={(review) => {
                onReview(review);
                setVersion((v) => v + 1);
              }}
              className="mr-1"
            />
          )
        }
      />
    </div>
  );
}
