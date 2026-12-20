"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, EyeOff, Flag, FlagOff, RotateCcw, Tag, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useIsStaff } from "@/lib/account";
import { labelFor, typeOf, type Block } from "@/lib/blocks";
import LayoutChoice from "@/components/layout-choice";
import { layoutToStartFrom } from "@/lib/layouts";

import { actionLabel, elementIssueLabel, elementLabel, ISSUES, issueLabel, PAGE_ISSUES, retakeOpened, saidIssue, STATUS_LABEL, type Issue, type ReviewCheck, type ReviewRecord } from "@/lib/review-rules";
import { flaggedSnapshot, loadFlagged, reviewApi, ReviewApiError, setFlagged, setKnownType, subscribeFlagged, type BlockState, type RetakeWhen, type ReviewOutcome } from "@/lib/reviews";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { autoRetakeReason, retakeWhenStep } from "@/components/retake-when";
import { pokeLaterRetakes, waitingPageHref } from "@/components/later-retakes";
import { AboutBadge, ReviewingAbout } from "@/components/review-about";
import { CurrentType, typeSetBy, type TypeNow } from "@/components/current-type";

/** The type picker, with the tagger's whole list of block types: fetched only when a reviewer corrects a type. */
export const RetagPicker = lazy(() => import("@/components/retag-picker"));

/**
 * Whether a block has a review waiting, for the marker staff see on the wall. One request per page
 * load, made by staff only (lib/reviews.ts); everyone else gets false without asking.
 */
export function useFlagged(blockId: string): boolean {
  const staff = useIsStaff();
  useEffect(() => {
    if (staff) loadFlagged();
  }, [staff]);
  const ids = useSyncExternalStore(subscribeFlagged, flaggedSnapshot, flaggedSnapshot);
  return staff && ids.has(blockId);
}

/** The press that flagged the block, still on its way or answered: the panel waits for it before it reads the block. */
type Press = Promise<ReviewOutcome | Error>;

/** Where the wall's panel is drawn: fixed to the window, beside the flag that opened it, and never off the screen. */
type Place = { host: HTMLElement; left: number; width: number; top?: number; bottom?: number; maxHeight: number };
const PANEL_WIDTH = 320;
/** Above the flag when there is room for the whole panel, otherwise on whichever side has more. */
function placeBy(button: HTMLElement): Place {
  const r = button.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight, gap = 8, edge = 12;
  const width = Math.min(PANEL_WIDTH, vw - edge * 2);
  const left = Math.min(Math.max(r.right - width, edge), vw - width - edge);
  const above = r.top - gap - edge, below = vh - r.bottom - gap - edge;
  // Drawn inside the dialog the card is in, when it is in one: a modal dialog covers everything outside it.
  const host = button.closest<HTMLElement>("dialog") ?? document.body;
  return above >= 460 || above >= below ? { host, left, width, bottom: vh - r.top + gap, maxHeight: above } : { host, left, width, top: r.bottom + gap, maxHeight: below };
}

/**
 * Flag a block: staff only, and drawn for nobody else (the server refuses them too, see
 * server/staff.ts).
 *
 * One press flags it: the block is in the Flagged pile of /review at once, with nothing more to
 * say.
 *
 * On a wall card that is all it does, and pressing the flag of a flagged block takes the flag
 * back: browsing, the flag is a mark for later, and the review is done in /review. (`panel` brings
 * back the small panel that used to open beside the flag, above it or below, wherever it fits in
 * the window.) In the block view the press also opens a popup over the block (ui/dialog.tsx) for
 * whoever wants to finish the review on the spot: say what is wrong, hide it, send its page for a
 * retake, correct its type, or take the flag back.
 *
 * Like Save on the card, the panel is only mounted when the flag is pressed: it asks the server for
 * the block's reviews, which on a wall of cards would be one request per card.
 */
export function FlagControl({ block, variant, panel: withPanel = variant === "bar", inPageReview = false, className }: { block: Block; variant: "card" | "bar"; /** Open the review beside the flag when it is pressed. Off on a wall card, on in the block view. */ panel?: boolean; /** The full page is being reviewed behind this (Incoming): the way back to it is closing the popup. */ inPageReview?: boolean; className?: string }) {
  const staff = useIsStaff();
  const flagged = useFlagged(block.id);
  const [open, setOpen] = useState(false);
  // What the last press did, said once for a screen reader: the flag changing colour is all a sighted reviewer needs.
  const [said, setSaid] = useState("");
  const [press, setPress] = useState<Press | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // The wall's panel closes on an outside click, on Escape (without closing anything behind it) and
  // when the wall moves under it: it is fixed to the window, the card is not. The popup closes itself.
  useEffect(() => {
    if (!open || variant !== "card") return;
    const inside = (target: EventTarget | null) => target instanceof Node && Boolean(ref.current?.contains(target) || panelRef.current?.contains(target));
    const down = (e: PointerEvent) => !inside(e.target) && setOpen(false);
    const moved = (e: Event) => !inside(e.target) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc, true);
    window.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc, true);
      window.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
    };
  }, [open, variant]);

  if (!staff) return null;

  /** The flag alone, no panel: flag it, or take the flag back. */
  const toggle = () => {
    if (!flagged) {
      setFlagged(block.id, true);
      setSaid("Flagged for review");
      reviewApi.create({ blockId: block.id, action: "hide", apply: false }).catch(() => {
        setFlagged(block.id, false);
        setSaid("It could not be flagged");
      });
      return;
    }
    setFlagged(block.id, false);
    setSaid("Flag removed");
    // The flag that waits is found, then closed as not needed. A block marked only because its page waits for a retake has none: the mark stays.
    reviewApi
      .ofBlock(block.id)
      .then((state) => {
        const waiting = state.items.find((i) => (i.review.status === "open" || i.review.status === "needs_person") && i.review.action !== "retake")?.review;
        if (!waiting) throw new Error("no flag to remove");
        return reviewApi.decide(waiting.id, { decision: "keep", note: "Flag removed." });
      })
      .catch(() => {
        setFlagged(block.id, true);
        setSaid("The flag could not be removed here: open Review");
      });
  };

  const pressed = () => {
    if (!withPanel) return toggle();
    if (open) return setOpen(false);
    if (variant === "card" && button.current) setPlace(placeBy(button.current));
    if (flagged) setPress(null);
    else {
      // Flagged at once, for this browser too; an answer that says no takes the marker back.
      setFlagged(block.id, true);
      setPress(
        reviewApi.create({ blockId: block.id, action: "hide", apply: false }).then(
          (out) => out,
          (e: Error) => {
            setFlagged(block.id, false);
            return e;
          },
        ),
      );
    }
    setOpen(true);
  };

  const label = withPanel ? (flagged ? "Flagged for review: open its review" : "Flag this block for review") : flagged ? "Flagged for review. Press to remove the flag" : "Flag this block for review";
  const panel = open && <FlagPanel block={block} press={press} popup={variant === "bar"} inPageReview={inPageReview} />;
  return (
    <div ref={ref} className={cn("relative", className)}>
      <button
        ref={button}
        type="button"
        onClick={pressed}
        aria-label={label}
        title={label}
        aria-haspopup={withPanel ? "dialog" : undefined}
        aria-expanded={withPanel ? open : undefined}
        aria-pressed={withPanel ? undefined : flagged}
        className={cn(
          "inline-flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring",
          variant === "card"
            ? "size-8 rounded-full bg-white text-neutral-900 shadow-[0_1px_2px_rgb(0_0_0/0.12),0_4px_12px_rgb(0_0_0/0.12)] transition-[scale] duration-150 hover:scale-105 active:scale-95"
            : "size-9 rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground touch:size-11",
          variant === "bar" && open && "bg-muted text-foreground",
        )}
      >
        <Flag className={cn(variant === "card" ? "size-4" : "size-[18px]", flagged && "fill-amber-400 text-amber-600")} aria-hidden />
      </button>
      {!withPanel && (
        <span className="sr-only" aria-live="polite">
          {said}
        </span>
      )}
      {variant === "bar" ? (
        <Dialog open={open} onClose={() => setOpen(false)} label="Review this block" className="max-w-lg">
          {panel}
        </Dialog>
      ) : (
        panel &&
        place &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label="Review this block"
            style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
            className="fixed z-50 overflow-y-auto overscroll-contain rounded-xl border bg-popover p-3 text-left text-[13px] text-popover-foreground shadow-xl [scrollbar-width:thin]"
          >
            {panel}
          </div>,
          place.host,
        )
      )}
    </div>
  );
}

/** The small flag staff see on a wall card that has a review waiting, without hovering. */
export function FlagMarker({ blockId, className }: { blockId: string; className?: string }) {
  if (!useFlagged(blockId)) return null;
  return (
    <span title="Flagged for review" className={cn("pointer-events-none inline-flex size-6 items-center justify-center rounded-full bg-amber-400 text-neutral-900 shadow-md", className)}>
      <Flag className="size-3.5 fill-current" aria-hidden />
      <span className="sr-only">Flagged for review</span>
    </span>
  );
}

/** What the last action did, and how Undo takes it back: a decided flag goes back to waiting ("open"), a review made here is withdrawn ("rejected"). */
type Done = { text: string; reviewId: string; to: "open" | "rejected" };

/** What can be done from the popup: the same choices as the review queue, plus leaving it for the queue. */
type FlagKind = "hide" | "retake" | "retag" | "flag";

/**
 * The review of one block, in the wall's small panel or the block view's popup, as the same step-by-step guide as
 * the review queue: what to do, what is wrong, a comment, when to retake (if what was chosen retakes the page), and
 * a Submit that stays grey until the needed steps are done. While the block has a flag waiting, every action here
 * decides that flag, so finishing the review on the spot takes it out of the queue instead of leaving a second
 * review beside it.
 */
function FlagPanel({ block, press, popup, inPageReview }: { block: Block; press: Press | null; popup: boolean; inPageReview: boolean }) {
  const [state, setState] = useState<BlockState | null>(null);
  // The page's height, for the rule that a block over half its page retakes the page (null until known).
  const [pageHeight, setPageHeight] = useState<number | null>(null);
  const [kind, setKind] = useState<FlagKind | null>(null);
  const [newType, setNewType] = useState<{ type: string; tags: string[] | undefined; layout?: string | null; also: string[] | undefined; apply: boolean } | null>(null);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [comment, setComment] = useState("");
  const [section, setSection] = useState(false);
  const [when, setWhen] = useState<RetakeWhen | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ checks: ReviewCheck[]; codes: string[] } | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const refresh = useCallback(
    () =>
      reviewApi.ofBlock(block.id).then(
        (s) => {
          setState(s);
          setKnownType(block.id, s.type);
          setFlagged(block.id, s.items.some((i) => i.review.status === "open" || i.review.status === "needs_person"));
        },
        (e: Error) => setError(e.message),
      ),
    [block.id],
  );
  // The block is read after the press that flagged it has answered, so its flag is in what comes back.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const flag = press ? await press : null;
      if (!alive) return;
      if (flag instanceof Error) setError(`It could not be flagged: ${flag.message}`);
      await refresh();
    })();
    reviewApi.queueItem(block.id).then((item) => alive && setPageHeight(item?.page.height ?? null), () => {});
    return () => {
      alive = false;
    };
  }, [press, refresh, block.id]);

  /** The flag this block has waiting, which the actions below decide. */
  const waiting = state?.items.find((i) => (i.review.status === "open" || i.review.status === "needs_person") && i.review.action !== "retake")?.review ?? null;
  /** The page is already waiting for a retake: another cannot be asked for. */
  const retakeWaiting = Boolean(state?.items.some((i) => i.review.action === "retake" && (i.review.status === "open" || i.review.status === "needs_person")));

  const choose = (next: FlagKind) => {
    setKind(next);
    setNewType(null);
    setWhen(null);
    setConfirm(null);
    setError(null);
  };

  const run = async (job: () => Promise<ReviewOutcome>, to: Done["to"]) => {
    setBusy(true);
    setError(null);
    try {
      const out = await job();
      setConfirm(null);
      setDone({ text: summary(out.review, out.retake), reviewId: out.review.id, to });
      setKind(null);
      setNewType(null);
      setWhen(null);
      setIssue(null);
      setComment("");
      if (out.retake?.later || out.review.later) pokeLaterRetakes();
      await refresh();
    } catch (e) {
      if (e instanceof ReviewApiError && e.code === "CONFIRM_REQUIRED") {
        const checks = e.checks.filter((c) => c.confirm);
        setConfirm({ checks, codes: checks.map((c) => c.code) });
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** One job without a result line of its own: the panel just shows the block as it is afterwards. */
  const quietly = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
      setDone(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const note = comment.trim() || undefined;
  const to: Done["to"] = waiting ? "open" : "rejected";
  const bringBack = () => run(() => reviewApi.create({ blockId: block.id, action: "keep" }), "rejected");
  const removeFlag = () => waiting && quietly(() => reviewApi.decide(waiting.id, { decision: "keep", note: "Flag removed." }));
  const undo = () => done && quietly(() => reviewApi.decide(done.reviewId, { decision: "undo", to: done.to }).then(() => pokeLaterRetakes()));

  // What the flag already says counts: a hide of a flag that names its issue needs none picked here.
  const said = issue ?? waiting?.issue ?? null;
  const issueNeeded = kind === "hide" || kind === "retake";
  const commentNeeded = said === "other" && !note && !waiting?.comment && kind !== null && kind !== "retag";
  const autoRetake = kind === "hide" ? autoRetakeReason({ host: block.host, issue: said, blockHeight: block.h, pageHeight, pageType: block.pageType }) : null;
  const askWhen = (kind === "hide" && autoRetake !== null) || kind === "retake";
  // The section a whole-store hide covers is the block's type as the server has it now.
  const typeLabel = labelFor(state?.type ?? typeOf(block));
  // What the type is now, said in the panel and again in the picker: the crawler's name for the block is a hint, not a type.
  const typeNow: TypeNow | null = state && { blockType: state.blockType, typeHint: block.typeHint, tagSource: state.tagSource, setBy: typeSetBy(state.items.map((i) => i.review), state.blockType) };

  const missing: string | null =
    !kind ? "choose what to do with the block (step 1)."
    : kind === "retag" ? (newType ? null : "pick the right type (step 2).")
    : issueNeeded && !said ? "say what is wrong (step 2)."
    : kind === "flag" && waiting && !(issue || note) ? "say what is wrong (step 2) or add a comment (step 3) to save to the flag."
    : commentNeeded ? "\"Other\" needs a comment saying what is wrong (step 3)."
    : askWhen && !when ? "choose when this block is retaken (step 4)."
    : null;

  const submit = () => {
    if (busy || missing || !kind) return;
    const retake = askWhen && when ? when : undefined;
    const confirmed = confirm?.codes;
    if (kind === "hide")
      return run(
        () =>
          waiting
            ? reviewApi.decide(waiting.id, { decision: "hide", issue: issue ?? undefined, note, scope: section ? "section" : undefined, confirm: confirmed, retake })
            : reviewApi.create({ blockId: block.id, action: "hide", issue, comment: note, scope: section ? "section" : undefined, confirm: confirmed, retake }),
        to,
      );
    if (kind === "retake")
      return run(() => (waiting ? reviewApi.decide(waiting.id, { decision: "retake", issue: issue ?? undefined, note, retake }) : reviewApi.create({ blockId: block.id, action: "retake", issue, comment: note, retake })), to);
    if (kind === "retag" && newType) {
      const { type, tags, layout, also, apply } = newType;
      return run(
        () =>
          waiting && apply
            ? reviewApi.decide(waiting.id, { decision: "retag", type, tags, layout, also, note })
            : reviewApi.create({ blockId: block.id, action: "retag", type, tags, layout, also, issue: issue ?? undefined, comment: note, apply }),
        waiting && apply ? "open" : "rejected",
      );
    }
    // Leave it for the queue: say what is wrong on the flag that waits, or flag it.
    return waiting
      ? quietly(() => reviewApi.decide(waiting.id, { decision: "detail", issue: issue ?? undefined, comment: note }).then(() => (setIssue(null), setComment(""), setKind(null))))
      : quietly(() => reviewApi.create({ blockId: block.id, action: "hide", issue, comment: note, apply: false }).then(() => setKind(null)));
  };

  const submitLabel =
    kind === "hide" ? (confirm ? "Hide it anyway" : section ? `Hide every ${typeLabel.toLowerCase()} block`
      : !autoRetake || when === "none" ? "Hide this block" : when === "later" ? "Hide this block, retake it later" : "Hide and retake this block")
    : kind === "retake" ? (when === "later" ? "Retake this block later" : "Retake this block now")
    : kind === "retag" ? (newType ? (newType.apply ? `${newType.type === state?.blockType ? "Keep the type as" : "Set the type to"} ${labelFor(newType.type)}` : `Suggest ${labelFor(newType.type)}`) : "Correct the type")
    : kind === "flag" ? (waiting ? "Save to the flag" : "Flag it for the queue")
    : "Submit";

  const steps: GuideStep[] = state
    ? [
        {
          key: "do",
          title: "What do you want to do with this block?",
          state: kind ? "done" : "needed",
          hint: kind ? null : "Pick one. Nothing is saved until you press Submit.",
          body: (
            <div role="radiogroup" aria-label="What to do" className={cn("grid gap-1.5", popup && "sm:grid-cols-2")}>
              <ChoiceCard on={kind === "hide"} onClick={() => choose("hide")} icon={<EyeOff />} title="Hide this block" about="Something is wrong with it: take it off the wall. It stays on its page." disabled={state.hidden} />
              <ChoiceCard on={kind === "retake"} onClick={() => choose("retake")} icon={<RotateCcw />} title="Retake this block" about={retakeWaiting ? "Its page already has a retake open (Review, Retakes), which captures this block again too." : "This block was captured wrongly. The crawler captures its page again to fix it."} disabled={retakeWaiting} />
              <ChoiceCard on={kind === "retag"} onClick={() => choose("retag")} icon={<Tag />} title="Correct the type" about="The block is fine, but it is called the wrong kind of section." />
              <ChoiceCard
                on={kind === "flag"} onClick={() => choose("flag")} icon={<Flag />}
                title={waiting ? "Add to the flag" : "Leave it for the queue"}
                about={waiting ? "Keep it in the queue, with what you say is wrong." : "Leave it on the wall for someone in Review to decide."}
                disabled={!waiting && state.hidden}
              />
            </div>
          ),
        },
        kind === "retag"
          ? {
              key: "what",
              title: "Pick the right type",
              state: newType ? "done" : "needed",
              hint: newType ? null : "Type to search, then press the type (or Enter).",
              body: newType ? (
                <div className="flex flex-col gap-3">
                <p className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-[12px]">
                  <span>
                    {newType.apply ? "New type" : "Suggested type"}: <span className="font-semibold">{labelFor(newType.type)}</span>{" "}
                    <span className="text-muted-foreground">{state.blockType === newType.type ? "(the same as now)" : state.blockType ? `(was ${labelFor(state.blockType)})` : "(no type before)"}</span>
                    {(newType.also ?? (state.alsoTypes ?? []).filter((t) => t !== newType.type)).length > 0 && <span className="text-muted-foreground"> · also {(newType.also ?? (state.alsoTypes ?? []).filter((t) => t !== newType.type)).map(labelFor).join(", ")}</span>}
                  </span>
                  <button type="button" onClick={() => setNewType(null)} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                    Change
                  </button>
                </p>
                {state.layout !== undefined && (
                  <LayoutChoice
                    value={newType.layout !== undefined ? newType.layout : layoutToStartFrom(waiting?.proposedLayout, state.layout) ?? null}
                    onChange={(layout) => setNewType({ ...newType, layout })}
                    disabled={busy}
                  />
                )}
                </div>
              ) : (
                <Suspense fallback={<p className="text-[12px] text-muted-foreground">Loading the block types…</p>}>
                  <RetagPicker
                    now={typeNow!}
                    suggested={waiting?.proposedType ?? null}
                    pageType={block.pageType}
                    tags={waiting?.proposedTags ?? state.tags}
                    layout={layoutToStartFrom(waiting?.proposedLayout, state.layout)}
                    also={state.alsoTypes && (waiting?.proposedAlso ?? state.alsoTypes)}
                    busy={busy}
                    onPick={(type, tags, layout, also) => setNewType({ type, tags, layout, also, apply: true })}
                    onSuggest={waiting ? undefined : (type, tags, layout, also) => setNewType({ type, tags, layout, also, apply: false })}
                    onCancel={() => setKind(null)}
                  />
                </Suspense>
              ),
            }
          : {
              key: "what",
              title: "What is wrong with it?",
              state: !kind ? "waiting" : said ? "done" : issueNeeded ? "needed" : "optional",
              hint: !kind ? "Do step 1 first." : issueNeeded && !said ? "Pick the one that fits best." : waiting?.issue && !issue ? "Optional: the flag already says why." : !issueNeeded ? "Optional." : null,
              body: (
                <>
                  <div className="flex flex-wrap gap-1">
                    {ISSUES.map((i) => (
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
                  {said && PAGE_ISSUES.includes(said) && kind !== "hide" && kind !== "retake" && (
                    <p className="rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
                      {issueLabel(said)} is usually a capture fault, so a retake of this block is the fix.
                    </p>
                  )}
                </>
              ),
            },
        {
          key: "comment",
          title: "Add a comment",
          state: !kind ? "waiting" : commentNeeded ? "needed" : note ? "done" : "optional",
          hint: !kind ? "Do step 1 first." : commentNeeded ? "Needed: you picked \"Other\", so say what is wrong." : "Optional. Anything the next person should know.",
          body: (
            <>
              <textarea
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                rows={popup ? 3 : 2}
                maxLength={2000}
                placeholder={commentNeeded ? "Say what is wrong (needed with Other)" : "Comment (optional)"}
                aria-label="Comment"
                className={cn(
                  "w-full resize-none rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30",
                  commentNeeded && "border-primary",
                )}
              />
              {kind === "hide" && (
                <label className="flex items-start gap-2 text-[12px] text-muted-foreground">
                  <input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
                  <span className="text-pretty">
                    Hide every {typeLabel.toLowerCase()} block of {block.host} ({block.viewport === "mobile" ? "mobile" : "web"}), not just this one
                  </span>
                </label>
              )}
            </>
          ),
        },
        ...(askWhen ? [retakeWhenStep({ about: "block", value: when, onChange: setWhen, none: kind === "hide", hint: kind === "hide" ? "This hide also asks for a retake. Pick when." : undefined })] : []),
      ]
    : [];

  return (
    <div className={cn(popup && "p-5 text-[13px]")}>
      <div className={cn("flex items-center justify-between gap-2", popup && "pr-9")}>
        <div className="min-w-0">
          <p className={cn("font-heading font-semibold", popup ? "text-[17px] tracking-[-0.01em]" : "text-[14px]")}>Review this block</p>
          {popup && (
            <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
              {block.host} · {block.viewport === "mobile" ? "Mobile" : "Web"}
            </p>
          )}
        </div>
        <Link href="/review/sites" className="shrink-0 rounded-sm text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open Review
        </Link>
      </div>

      {!state && !error && <div className="shimmer mt-3 h-24 rounded-lg bg-muted" aria-busy />}

      {waiting && !done && (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-amber-400/15 px-2.5 py-2">
          <Flag className="size-4 shrink-0 fill-amber-400 text-amber-600" aria-hidden />
          <p role="status" className="min-w-0 flex-1 text-[12px] text-pretty">
            <span className="font-medium">Flagged. It is in the queue.</span>
            {(waiting.issue || waiting.comment) && (
              <span className="text-muted-foreground">
                {" "}
                {[waiting.issue && issueLabel(waiting.issue), waiting.comment && `“${waiting.comment}”`].filter(Boolean).join(" · ")}
              </span>
            )}
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={removeFlag}>
            <FlagOff /> Remove flag
          </Button>
        </div>
      )}

      {state?.hidden && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted px-2.5 py-2">
          <EyeOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 text-[12px] text-pretty">
            Hidden from the wall{state.reason ? `: ${state.reason.replace(/^review: /, "")}` : ""}. It stays on its page.
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={bringBack}>
            Bring back
          </Button>
        </div>
      )}

      {typeNow && <CurrentType now={typeNow} className="mt-2 text-[12px]" />}

      {done && (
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
      )}

      {state && !done && (
        <div className="mt-3 flex flex-col gap-3">
          <ReviewingAbout about="block">
            Is the full page wrong?{" "}
            {inPageReview ? "Close this and choose Retake the full page." : (
            <Link href={waitingPageHref(block.host, block.pageUrl)} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              Review the page instead
            </Link>)}
          </ReviewingAbout>
          <StepGuide steps={steps} label="Review this block, step by step" />
          {autoRetake && when !== "none" && (
            <p role="note" className="flex items-start gap-2 rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">
              <RotateCcw className="mt-0.5 size-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
              <span>
                <span className="font-medium">This also retakes this block.</span> {autoRetake}
              </span>
            </p>
          )}
          {confirm && (
            <div className="text-[12px] text-pretty text-destructive">
              {confirm.checks.map((c) => (
                <p key={c.code}>{c.message}</p>
              ))}
              <p>Submit again to hide it anyway.</p>
            </div>
          )}
          <SubmitStep step={steps.length + 1} label={submitLabel} missing={missing} busy={busy} onSubmit={submit} enter={false} />
        </div>
      )}

      {error && <p className="mt-2 text-[12px] text-destructive">{error}</p>}

      {state && state.items.length > 0 && (
        <ul className={cn("mt-3 flex flex-col gap-1.5 overflow-auto border-t pt-2.5", popup ? "max-h-48" : "max-h-40")}>
          {state.items.slice(0, 6).map(({ review: r }) => (
            <li key={r.id} className="text-[12px] leading-snug">
              <ReviewLine review={r} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What an action did, in a sentence. */
function summary(review: ReviewRecord, retake: ReviewRecord | null): string {
  const base = review.status === "open" ? (review.action === "retake" ? retakeOpened(review) : "Flagged. It is in the queue.") : (review.resolutionNote ?? "Done.");
  // A hide on a flow page says so: the block is off the wall and still in the store's flow.
  const flow = review.checks.find((c) => c.code === "flow-step")?.message;
  return [base, retake ? retakeOpened(retake) : null, flow].filter(Boolean).join(" ");
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One review in a line or two: what, why, who, and what was done about it. */
export function ReviewLine({ review: r }: { review: ReviewRecord }) {
  // A hide that is still waiting is a flag: nothing was hidden.
  const flag = r.action === "hide" && (r.status === "open" || r.status === "needs_person");
  return (
    <>
      <AboutBadge about={r.about} className="mr-1 align-middle" />
      <span className="font-medium">{flag ? "Flag" : actionLabel(r)}</span>
      {r.proposedType && <span> → {labelFor(r.proposedType)}</span>}
      {saidIssue(r.issue) && !(r.action === "retag" && r.issue === "wrong-type") && <span> · {saidIssue(r.issue)}</span>}
      {r.score != null && <span className="font-mono text-[11px] tabular-nums"> ({r.score}/5)</span>}
      <span className="text-muted-foreground">
        {" "}
        · {r.reviewer.label} · {day(r.createdAt)} · {STATUS_LABEL[r.status]}
      </span>
      {r.comment && <span className="block text-muted-foreground">“{r.comment}”</span>}
      {r.action === "retake" && r.attempt != null && <span className="block text-muted-foreground">Try {r.attempt}: {r.recipe ?? "nothing different"}.</span>}
      {r.regions.length > 0 && (
        <span className="block text-muted-foreground">
          {r.regions.length === 1 ? "1 part marked" : `${r.regions.length} parts marked`}{r.regions.some((p) => p.earlier) ? " (on an earlier capture)" : ""}:{" "}
          {r.regions.map((p) => [p.element ? elementLabel(p.element) : "Part", p.issue && `(${elementIssueLabel(p.issue).toLowerCase()})`, p.note && `“${p.note}”`].filter(Boolean).join(" ")).join(", ")}
        </span>
      )}
      {r.resolutionNote && <span className="block text-muted-foreground">{r.resolutionNote}</span>}
    </>
  );
}
