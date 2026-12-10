"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Check, ChevronDown, EyeOff, Flag, FlagOff, RotateCcw, Undo2 } from "lucide-react";
import { SiteBlockPicker } from "@/components/site-block-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useIsStaff } from "@/lib/account";
import { PAGE_TYPE_LABEL } from "@/lib/blocks";
import { RETAKE_REACH, SITE_ACTION_LABEL, SITE_ISSUES, SITE_VERDICTS, siteIssueLabel, siteVerdictLabel, STATUS_LABEL, type RetakeReach, type SiteAction, type SiteIssue, type SiteReviewRecord, type SiteVerdict } from "@/lib/review-rules";
import { RETAKE_BUTTON, RetakeReachPills } from "@/components/retake-reach";
import { flaggedSitesSnapshot, loadFlagged, setSiteFlagged, siteReviewApi, subscribeFlagged, type SiteReviewOutcome, type SiteState } from "@/lib/reviews";

/** Whether a site has a review waiting. One request per page load, made by staff only; everyone else gets false without asking. */
export function useSiteFlagged(host: string): boolean {
  const staff = useIsStaff();
  useEffect(() => {
    if (staff) loadFlagged();
  }, [staff]);
  const hosts = useSyncExternalStore(subscribeFlagged, flaggedSitesSnapshot, flaggedSitesSnapshot);
  return staff && hosts.has(host);
}

type Press = Promise<SiteReviewOutcome | Error>;
/** One page of a site, when the flag is about that page alone. */
export type FlaggedPage = { url: string; type: string };
const pathOf = (url: string) => url.replace(/^https?:\/\/[^/]+/, "") || "/";

/**
 * Flag a site: staff only, and drawn for nobody else (the server refuses them too). It works like
 * the flag on a block: one press puts the site in the Flagged pile of /review (Sites tab), and the
 * popup that opens is for whoever wants to deal with it on the spot: judge it (of value, has
 * problems, not of value), hide it from the wall, or ask for it to be captured again. A verdict is
 * only a record; a hide takes its blocks off the Blocks page and can be brought back.
 *
 * `variant`: "button" beside a site's other actions on its profile, "card" a round control over a
 * site's card on the Sites page. On a card the press only flags, and a second press takes the
 * flag back: browsing, the flag is a mark for later, and the review is done in /review. (`popup`
 * opens the review there too.)
 *
 * With `page` it is about that one page of the site, from the page's own view: its hide (that
 * page's blocks) and its retake (that page) are about the page alone. Where the page is being
 * browsed, pressing flags it for later, like a block or a site. With `act`, where a reviewer is
 * already going through the site, nothing is flagged: a flag would only send the page back to the
 * queue they are working from, so the popup opens on what can be done about the page now.
 */
export function SiteFlagControl({
  host, brand, variant, popup: withPopup = variant === "button", page, act = false, onReview, className,
}: {
  host: string;
  brand: string;
  variant: "button" | "card";
  /** Open the review when the flag is pressed. Off on a site's card, on beside a site's or a page's own actions. */
  popup?: boolean;
  page?: FlaggedPage;
  /** With `page`: deal with the page on the spot (hide its blocks, retake it) and flag nothing. */
  act?: boolean;
  /** Told each review this control wrote or changed, so a list that shows the site's reviews can keep up. */
  onReview?: (review: SiteReviewRecord) => void;
  className?: string;
}) {
  const staff = useIsStaff();
  const siteFlagged = useSiteFlagged(host);
  // A page's flag is not in the list the Sites page reads: it is known once the page has been asked about.
  const [pageFlagged, setPageFlagged] = useState(false);
  const flagged = page ? pageFlagged : siteFlagged;
  const [open, setOpen] = useState(false);
  const [press, setPress] = useState<Press | null>(null);
  // What the last press did, said once for a screen reader.
  const [said, setSaid] = useState("");
  if (!staff) return null;

  const mark = (on: boolean) => (page ? setPageFlagged(on) : setSiteFlagged(host, on));
  /** The flag alone, no popup: flag it, or take the flag back. */
  const toggle = () => {
    if (!flagged) {
      mark(true);
      setSaid("Flagged for review");
      siteReviewApi.create({ host, page: page?.url }).catch(() => {
        mark(false);
        setSaid("It could not be flagged");
      });
      return;
    }
    mark(false);
    setSaid("Flag removed");
    // The flag that waits is found, then dismissed. A site marked only because one of its pages is flagged has none of its own: the mark stays.
    siteReviewApi
      .ofSite(host, page?.url)
      .then((state) => {
        const waiting = state.items.find((r) => r.status === "open" || r.status === "needs_person");
        if (!waiting) throw new Error("no flag to remove");
        return siteReviewApi.decide(waiting.id, { decision: "dismiss", note: "Flag removed." });
      })
      .catch(() => {
        mark(true);
        setSaid("The flag could not be removed here: open Review");
      });
  };
  const pressed = () => {
    if (!withPopup) return toggle();
    if (flagged || act) setPress(null);
    else {
      // Flagged at once; pressed for a page that already has a flag waiting, the server answers with that one.
      mark(true);
      setPress(
        siteReviewApi.create({ host, page: page?.url }).then(
          (out) => out,
          (e: Error) => {
            mark(false);
            return e;
          },
        ),
      );
    }
    setOpen(true);
  };
  const what = page ? "page" : "site";
  const label = act ? "Hide this page’s blocks from the wall, or ask for it to be captured again"
    : !withPopup ? (flagged ? "Flagged for review. Press to remove the flag" : `Flag this ${what} for review`)
    : flagged ? "Flagged for review: open its review" : `Flag this ${what} for review`;
  return (
    <>
      <button
        type="button"
        onClick={pressed}
        aria-label={label}
        title={label}
        aria-haspopup={withPopup ? "dialog" : undefined}
        aria-pressed={withPopup ? undefined : flagged}
        className={cn(
          "inline-flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring",
          variant === "card"
            ? "size-8 rounded-full bg-white text-neutral-900 shadow-[0_1px_2px_rgb(0_0_0/0.12),0_4px_12px_rgb(0_0_0/0.12)] transition-[scale,opacity] duration-150 hover:scale-105 active:scale-95"
            : "h-8 gap-1.5 rounded-lg border bg-background px-2.5 text-[13px] font-medium transition-colors duration-150 hover:bg-muted dark:border-input dark:bg-input/30 dark:hover:bg-input/50 touch:h-11 touch:px-3.5",
          className,
        )}
      >
        {act && !flagged ? <EyeOff className="size-3.5" aria-hidden /> : <Flag className={cn(variant === "card" ? "size-4" : "size-3.5", flagged && "fill-amber-400 text-amber-600")} aria-hidden />}
        {variant === "button" && (act ? "Hide or retake this page" : page ? (flagged ? "Page flagged" : "Flag this page") : flagged ? "Flagged" : "Flag")}
      </button>
      {!withPopup && (
        <span className="sr-only" aria-live="polite">
          {said}
        </span>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} label={`Review ${brand}`} className="max-w-lg">
        {open && <SiteFlagPanel host={host} brand={brand} press={press} page={page} act={act} onFlagged={page ? setPageFlagged : undefined} onReview={onReview} />}
      </Dialog>
    </>
  );
}

/** The small flag staff see on a site's card that has a review waiting, without hovering. */
export function SiteFlagMarker({ host, className }: { host: string; className?: string }) {
  if (!useSiteFlagged(host)) return null;
  return (
    <span title="Flagged for review" className={cn("pointer-events-none inline-flex size-6 items-center justify-center rounded-full bg-amber-400 text-neutral-900 shadow-md", className)}>
      <Flag className="size-3.5 fill-current" aria-hidden />
      <span className="sr-only">Flagged for review</span>
    </span>
  );
}

type Done = { text: string; reviewId: string; to: "open" | "rejected" };

/**
 * The review of one site, in the popup. While the site has a flag waiting, a verdict here decides
 * that flag. With `page` it is the review of that one page: no verdict (that is about the whole
 * site), and Hide and Retake are about the page.
 */
function SiteFlagPanel({
  host, brand, press, page, act = false, onFlagged, onReview,
}: {
  host: string;
  brand: string;
  press: Press | null;
  page?: FlaggedPage;
  /** Opened to deal with the page now: nothing here puts it in the queue. */
  act?: boolean;
  onFlagged?: (flagged: boolean) => void;
  onReview?: (review: SiteReviewRecord) => void;
}) {
  const [state, setState] = useState<SiteState | null>(null);
  const [issue, setIssue] = useState<SiteIssue | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  // Hiding only some of its blocks: the list is opened when asked for, and the pressed ones are what a hide takes.
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  /** How far a retake of the whole site reaches: the pages it has, or new ones from its home page's links. */
  const [reach, setReach] = useState<RetakeReach>("pages");

  const pageUrl = page?.url;
  /** The pills that look for new pages: for the whole site, or its home page (where the crawler starts). */
  const explorable = !page || page.type === "home";
  const refresh = useCallback(
    () =>
      siteReviewApi.ofSite(host, pageUrl).then(
        (s) => {
          setState(s);
          if (pageUrl) onFlagged?.(s.flagged);
          else setSiteFlagged(host, s.flagged);
        },
        (e: Error) => setError(e.message),
      ),
    // By the page's address, not the object it came in: that is made anew each time the opener draws.
    [host, pageUrl, onFlagged],
  );
  // Read after the press that flagged it has answered, so its flag is in what comes back.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const flag = press ? await press : null;
      if (!alive) return;
      if (flag instanceof Error) setError(`It could not be flagged: ${flag.message}`);
      await refresh();
    })();
    return () => {
      alive = false;
    };
  }, [press, refresh]);

  const waiting = state?.items.find((r) => r.status === "open" || r.status === "needs_person") ?? null;
  const note = comment.trim() || undefined;

  const job = async (work: () => Promise<Done | null>) => {
    setBusy(true);
    setError(null);
    try {
      setDone(await work());
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const judge = (verdict: SiteVerdict) =>
    job(async () => {
      const out = waiting
        ? await siteReviewApi.decide(waiting.id, { decision: verdict, issue: issue ?? undefined, note })
        : await siteReviewApi.create({ host, page: page?.url, verdict, issue, comment: note });
      onReview?.(out.review);
      return { text: out.review.resolutionNote ?? "Done.", reviewId: out.review.id, to: waiting ? "open" : "rejected" };
    });
  /** Do something about the site: take it off the wall, or send its pages to the crawler. */
  const doIt = (action: SiteAction) =>
    job(async () => {
      // A hide takes the chosen blocks when some are chosen; otherwise every block of the site.
      const blocks = action === "hide" && choosing && chosen.length > 0 ? chosen : undefined;
      const explore = action === "retake" && explorable && reach !== "pages" ? reach : undefined;
      const out = waiting
        ? await siteReviewApi.decide(waiting.id, { decision: action, issue: issue ?? undefined, note, blocks, explore })
        : await siteReviewApi.create({ host, page: page?.url, action, blocks, issue, comment: note, explore });
      onReview?.(out.review);
      setChosen([]);
      setChoosing(false);
      setReach("pages");
      return { text: out.review.resolutionNote ?? "Done.", reviewId: out.review.id, to: waiting ? "open" : "rejected" };
    });
  const bringBack = () => job(async () => (await siteReviewApi.create({ host, action: "show" }), null));
  const saveNote = () =>
    waiting &&
    job(async () => {
      await siteReviewApi.decide(waiting.id, { decision: "detail", issue: issue ?? undefined, comment: note });
      setIssue(null);
      setComment("");
      return null;
    });
  /** Decide, then tell the list. Not `onReview?.(await …)`: without an `onReview` (a site's own page) that skips the request too. */
  const decideQuietly = (id: string, body: Parameters<typeof siteReviewApi.decide>[1]) =>
    job(async () => {
      const out = await siteReviewApi.decide(id, body);
      onReview?.(out.review);
      return null;
    });
  const removeFlag = () => waiting && decideQuietly(waiting.id, { decision: "dismiss", note: "Flag removed." });
  const flagAgain = () => job(async () => (await siteReviewApi.create({ host, page: page?.url, issue, comment: note }), null));
  const undo = () => done && decideQuietly(done.reviewId, { decision: "undo", to: done.to });

  const said = issue ?? waiting?.issue ?? null;
  const needsComment = said === "other" && !note && !waiting?.comment;

  return (
    <div className="p-5 text-[13px]">
      <div className="flex items-center justify-between gap-2 pr-9">
        <div className="min-w-0">
          <p className="font-heading text-[17px] font-semibold tracking-[-0.01em]">{page ? (act ? "This page" : "Review this page") : "Review this site"}</p>
          <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
            {page ? `${PAGE_TYPE_LABEL[page.type] ?? page.type} page · ${host}${pathOf(page.url) === "/" ? "" : pathOf(page.url)}` : `${brand} · ${host}`}
          </p>
        </div>
        <Link href="/review/sites" className="shrink-0 rounded-sm text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open the queue
        </Link>
      </div>

      {!state && !error && <div className="shimmer mt-3 h-24 rounded-lg bg-muted" aria-busy />}

      {waiting && !done && (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-amber-400/15 px-2.5 py-2">
          <Flag className="size-4 shrink-0 fill-amber-400 text-amber-600" aria-hidden />
          <p role="status" className="min-w-0 flex-1 text-[12px] text-pretty">
            <span className="font-medium">Flagged. It is in the queue.</span>
            {(waiting.issue || waiting.comment) && (
              <span className="text-muted-foreground"> {[waiting.issue && siteIssueLabel(waiting.issue), waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ")}</span>
            )}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={removeFlag}>
            <FlagOff /> Remove flag
          </Button>
        </div>
      )}

      {state && state.hiddenBlocks > 0 && !done && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted px-2.5 py-2">
          <EyeOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 text-[12px] text-pretty">
            Hidden from the wall: {state.hiddenBlocks.toLocaleString("en-GB")} {state.hiddenBlocks === 1 ? "block" : "blocks"}. It keeps its page under Sites.
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={bringBack}>
            Bring back
          </Button>
        </div>
      )}
      {state && state.retakes > 0 && (
        <p className="mt-2 flex items-center gap-2 rounded-lg bg-muted px-2.5 py-2 text-[12px]">
          <RotateCcw className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {page ? "This page is waiting to be captured again." : `${state.retakes} ${state.retakes === 1 ? "page is" : "pages are"} waiting to be captured again.`}
        </p>
      )}

      {state?.verdict && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          Judged: <span className="font-medium text-foreground">{siteVerdictLabel(state.verdict.verdict)}</span>
          {state.verdict.issue ? ` · ${siteIssueLabel(state.verdict.issue)}` : ""} · {state.verdict.resolvedBy ?? state.verdict.reviewer.label}
        </p>
      )}

      {!state ? null : done ? (
        <div className="mt-3 flex items-start gap-2">
          <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
          <p role="status" className="min-w-0 flex-1 text-pretty">
            {done.text}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={undo}>
            <Undo2 /> Undo
          </Button>
        </div>
      ) : (
        <>
          <fieldset className="mt-3">
            <legend className="mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{waiting ? "Review it here: what is wrong, if anything" : "What is wrong, if anything"}</legend>
            <div className="flex flex-wrap gap-1">
              {SITE_ISSUES.map((i) => (
                <button
                  key={i.key}
                  type="button"
                  title={i.hint}
                  aria-pressed={issue === i.key}
                  onClick={() => setIssue(issue === i.key ? null : i.key)}
                  className={cn(
                    "h-7 rounded-full border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-9",
                    issue === i.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                  )}
                >
                  {i.label}
                </button>
              ))}
            </div>
          </fieldset>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder={issue === "other" ? "Say what is wrong (needed for Other)" : "Comment (optional)"}
            aria-label="Comment"
            className="mt-2.5 w-full resize-none rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          />
          {/* A verdict is about the whole site: a page is flagged, hidden or retaken. */}
          <p className={cn("mt-3 mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase", page && "hidden")}>Judge it</p>
          <div className="flex flex-wrap gap-1.5">
            {!page && SITE_VERDICTS.map((v) => (
              <Button
                key={v.key}
                size="sm"
                variant={v.key === "valuable" ? "default" : "outline"}
                title={v.hint}
                disabled={busy || needsComment || (v.key === "problem" && !said)}
                onClick={() => judge(v.key)}
              >
                {v.label}
              </Button>
            ))}
            {waiting ? (
              <Button size="sm" variant="ghost" disabled={busy || !(issue || note)} onClick={saveNote} title="Keep it in the queue, with what you said is wrong">
                <Check /> Save to the flag
              </Button>
            ) : act ? null : (
              // Not where the page is being dealt with now: there a flag would only send it back to the queue.
              <Button size="sm" variant="ghost" disabled={busy || needsComment} onClick={flagAgain} title="Put it in the queue for someone to judge">
                <Flag /> Flag for review
              </Button>
            )}
          </div>
          <p className="mt-3 mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">{page ? "Do something about this page" : "Or do something about it"}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant={choosing && chosen.length > 0 ? "default" : "outline"}
              disabled={busy || needsComment || state.hiddenBlocks > 0 || (choosing && chosen.length === 0)}
              onClick={() => doIt("hide")}
              title={choosing ? "Takes only the blocks you pressed off the Blocks page" : "Takes all its blocks off the Blocks page. The site keeps its page under Sites, and it can be brought back"}
            >
              <EyeOff /> {page ? "Hide this page’s blocks" : choosing ? `Hide the ${chosen.length} chosen` : "Hide all from wall"}
            </Button>
            {!page && (
              <Button size="sm" variant="ghost" disabled={busy || state.hiddenBlocks > 0} aria-expanded={choosing} onClick={() => setChoosing((on) => !on)} title="Hide only the blocks that are wrong, and keep the rest on the wall">
                {choosing ? "Hide all instead" : "Choose blocks"} <ChevronDown className={cn("transition-transform duration-150", choosing && "rotate-180")} />
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={busy || needsComment || (Boolean(page) && state.retakes > 0 && reach === "pages")} onClick={() => doIt("retake")} title={page && reach === "pages" ? "Asks the crawler to capture this page again" : RETAKE_REACH.find((r) => r.key === reach)!.hint}>
              <RotateCcw /> {reach !== "pages" ? RETAKE_BUTTON[reach] : page ? "Retake this page" : "Ask for a retake"}
            </Button>
          </div>
          {explorable && <RetakeReachPills value={reach} onChange={setReach} disabled={busy} className="mt-2.5" />}
          {choosing && (
            <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border bg-muted/40 p-2 [scrollbar-width:thin]">
              <SiteBlockPicker host={host} chosen={chosen} onChange={setChosen} />
            </div>
          )}
          <p className="mt-2 text-[12px] text-pretty text-muted-foreground">
            {page
              ? `This is about this page only. Hiding takes its blocks off the Blocks page and can be undone; a retake asks the crawler to capture it again${explorable ? ", or with More pages, Landing pages or Whole site to look for new pages from it" : ""}. The rest of the site is untouched.${act ? " What you do here is written in the site’s review history." : ""}`
              : "A verdict is only written down for the team. Hiding takes the site’s blocks off the Blocks page (all of them, or only the ones you choose) and can be undone; a retake asks for every page to be captured again, or with More pages, Landing pages or Whole site for the pages it is missing, found from its home page."}
          </p>
        </>
      )}

      {error && <p className="mt-2 text-[12px] text-destructive">{error}</p>}

      {state && state.items.length > 0 && (
        <ul className="mt-3 flex max-h-48 flex-col gap-1.5 overflow-auto border-t pt-2.5">
          {state.items.slice(0, 6).map((r) => (
            <li key={r.id} className="text-[12px] leading-snug">
              <SiteReviewLine review={r} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One site review in a line or two: the verdict (or that it is a flag), why, who, and what was said. */
export function SiteReviewLine({ review: r }: { review: SiteReviewRecord }) {
  return (
    <>
      <span className="font-medium">{r.action ? (r.pageUrl ? (r.action === "retake" ? "Retake page" : "Hide page’s blocks") : SITE_ACTION_LABEL[r.action]) : r.verdict ? siteVerdictLabel(r.verdict) : "Flag"}</span>
      {r.pageUrl && <span className="font-mono text-[11px]"> · page {pathOf(r.pageUrl)}</span>}
      {r.issue && <span> · {siteIssueLabel(r.issue)}</span>}
      <span className="text-muted-foreground">
        {" "}
        · {r.reviewer.label} · {day(r.createdAt)} · {STATUS_LABEL[r.status]}
      </span>
      {r.comment && <span className="block text-muted-foreground">“{r.comment}”</span>}
      {r.resolutionNote && <span className="block text-muted-foreground">{r.resolutionNote}</span>}
    </>
  );
}
