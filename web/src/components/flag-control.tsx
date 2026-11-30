"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Check, EyeOff, Flag, RotateCcw, Tag, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useIsStaff } from "@/lib/account";
import { labelFor, typeOf, type Block } from "@/lib/blocks";
import { ACTION_LABEL, ISSUES, issueLabel, PAGE_ISSUES, STATUS_LABEL, type Issue, type ReviewCheck, type ReviewRecord } from "@/lib/review-rules";
import { flaggedSnapshot, loadFlagged, reviewApi, ReviewApiError, setFlagged, setKnownType, subscribeFlagged, type BlockState, type NewReview } from "@/lib/reviews";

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

/**
 * Flag a block: staff only, and drawn for nobody else (the server refuses them too, see
 * server/staff.ts). On a wall card it sits beside Save and opens upward; in the block view it sits
 * beside the Web / Mobile switch and opens downward.
 *
 * Like Save on the card, the panel is only mounted when the flag is pressed: it asks the server for
 * the block's reviews, which on a wall of cards would be one request per card.
 */
export function FlagControl({ block, variant, className }: { block: Block; variant: "card" | "bar"; className?: string }) {
  const staff = useIsStaff();
  const flagged = useFlagged(block.id);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click and on Escape, without closing the block view behind it.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  if (!staff) return null;
  const label = flagged ? "Flagged for review" : "Flag this block";
  return (
    <div ref={ref} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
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
      {open && <FlagPanel block={block} up={variant === "card"} />}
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

type Done = { text: string; reviewId: string };

function FlagPanel({ block, up }: { block: Block; up: boolean }) {
  const [state, setState] = useState<BlockState | null>(null);
  // Correcting the type: the picker takes the place of the form.
  const [retagging, setRetagging] = useState(false);
  const [issue, setIssue] = useState<Issue | null>(null);
  const [comment, setComment] = useState("");
  const [section, setSection] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ checks: ReviewCheck[]; body: NewReview } | null>(null);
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
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const send = async (body: NewReview) => {
    setBusy(true);
    setError(null);
    try {
      const out = await reviewApi.create(body);
      setConfirm(null);
      setRetagging(false);
      setDone({ text: summary(out.review, out.retake), reviewId: out.review.id });
      await refresh();
    } catch (e) {
      if (e instanceof ReviewApiError && e.code === "CONFIRM_REQUIRED") setConfirm({ checks: e.checks.filter((c) => c.confirm), body });
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const undo = async () => {
    if (!done) return;
    setBusy(true);
    setError(null);
    try {
      await reviewApi.decide(done.reviewId, { decision: "undo", to: "rejected" });
      setDone(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const review = (action: NewReview["action"], apply = true): NewReview => ({
    blockId: block.id, action, issue, comment: comment.trim() || undefined, apply,
    ...(action === "hide" && section && { scope: "section" as const }),
  });
  const retag = (type: string, tags: string[] | undefined, apply: boolean) =>
    send({ blockId: block.id, action: "retag", type, tags, issue: issue ?? undefined, comment: comment.trim() || undefined, apply });
  const pageFault = Boolean(issue && PAGE_ISSUES.includes(issue));
  const ready = Boolean(issue) && !(issue === "other" && !comment.trim()) && !busy;
  // The section a whole-store hide covers is the block's type as the server has it now.
  const kind = labelFor(state?.type ?? typeOf(block));

  return (
    <div
      role="dialog"
      aria-label="Flag this block"
      className={cn(
        "absolute right-0 z-30 w-80 max-w-[calc(100vw-1.5rem)] rounded-xl border bg-popover p-3 text-left text-[13px] text-popover-foreground shadow-xl",
        up ? "bottom-full mb-2" : "top-full mt-1.5",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-heading text-[14px] font-semibold">Review this block</p>
        <Link href="/review" className="rounded-sm text-[12px] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open the queue
        </Link>
      </div>

      {state?.hidden && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-muted px-2.5 py-2">
          <EyeOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 text-[12px] text-pretty">
            Hidden from the wall{state.reason ? `: ${state.reason.replace(/^review: /, "")}` : ""}. It stays on its page.
          </p>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => send({ blockId: block.id, action: "keep" })}>
            Bring back
          </Button>
        </div>
      )}

      {state && (
        <p className="mt-2 text-[12px] text-muted-foreground">
          Type: <span className="font-medium text-foreground">{labelFor(state.type)}</span>
          {state.tagSource === "manual" ? " · set by hand, kept from the tagger" : state.blockType ? " · from the tagger" : " · not tagged yet, named at capture"}
        </p>
      )}

      {done ? (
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
      ) : confirm ? (
        <div className="mt-3">
          {confirm.checks.map((c) => (
            <p key={c.code} className="text-pretty text-destructive">
              {c.message}
            </p>
          ))}
          <div className="mt-2.5 flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => send({ ...confirm.body, confirm: confirm.checks.map((c) => c.code) })}>
              Hide anyway
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : retagging ? (
        <div className="mt-3">
          <Suspense fallback={<p className="text-[12px] text-muted-foreground">Loading the block types…</p>}>
            <RetagPicker
              current={state?.blockType ?? null}
              tags={state?.tags ?? []}
              busy={busy}
              onPick={(type, tags) => retag(type, tags, true)}
              onSuggest={(type, tags) => retag(type, tags, false)}
              onCancel={() => setRetagging(false)}
            />
          </Suspense>
        </div>
      ) : (
        <>
          <fieldset className="mt-3">
            <legend className="mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">What is wrong</legend>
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
          </fieldset>
          <textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={issue === "other" ? "Say what is wrong (needed for Other)" : "Comment (optional)"}
            aria-label="Comment"
            className="mt-2.5 w-full resize-none rounded-lg border bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          />
          <label className="mt-1.5 flex items-start gap-2 text-[12px] text-muted-foreground">
            <input type="checkbox" checked={section} onChange={(e) => setSection(e.target.checked)} className="mt-0.5 accent-[var(--primary)]" />
            <span className="text-pretty">
              Hide every {kind.toLowerCase()} block of {block.host} ({block.viewport === "mobile" ? "mobile" : "web"}), not just this one
            </span>
          </label>
          {pageFault && (
            <p className="mt-2 rounded-lg bg-muted px-2.5 py-1.5 text-[12px] text-pretty">
              {issueLabel(issue)} usually means the whole page was captured wrongly, so a page retake is the fix. Hiding the block also opens one.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Button size="sm" variant={pageFault ? "outline" : "default"} disabled={!ready || state?.hidden === true} onClick={() => send(review("hide"))}>
              <EyeOff /> Hide from wall
            </Button>
            <Button size="sm" variant={pageFault ? "default" : "outline"} disabled={!ready} onClick={() => send(review("retake"))}>
              <RotateCcw /> Retake page
            </Button>
            <Button size="sm" variant="ghost" disabled={!ready || state?.hidden === true} onClick={() => send(review("hide", false))} title="Leave it on the wall and put it in the queue for someone to decide">
              <Flag /> Flag only
            </Button>
            <Button size="sm" variant="ghost" disabled={busy || !state} onClick={() => setRetagging(true)} title="The block is fine but its type is wrong: pick the right one">
              <Tag /> Correct type
            </Button>
          </div>
        </>
      )}

      {error && <p className="mt-2 text-[12px] text-destructive">{error}</p>}

      {state && state.items.length > 0 && (
        <ul className="mt-3 flex max-h-40 flex-col gap-1.5 overflow-auto border-t pt-2.5">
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
  const base = review.status === "open" ? (review.action === "retake" ? "Page retake requested." : "Flagged. It is in the queue.") : (review.resolutionNote ?? "Done.");
  return retake ? `${base} A page retake was opened.` : base;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** One review in a line or two: what, why, who, and what was done about it. */
export function ReviewLine({ review: r }: { review: ReviewRecord }) {
  return (
    <>
      <span className="font-medium">{ACTION_LABEL[r.action]}</span>
      {r.proposedType && <span> → {labelFor(r.proposedType)}</span>}
      {r.issue && !(r.action === "retag" && r.issue === "wrong-type") && <span> · {issueLabel(r.issue)}</span>}
      {r.score != null && <span className="font-mono text-[11px] tabular-nums"> ({r.score}/5)</span>}
      <span className="text-muted-foreground">
        {" "}
        · {r.reviewer.label} · {day(r.createdAt)} · {STATUS_LABEL[r.status]}
      </span>
      {r.comment && <span className="block text-muted-foreground">“{r.comment}”</span>}
      {r.resolutionNote && <span className="block text-muted-foreground">{r.resolutionNote}</span>}
    </>
  );
}
