"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, ExternalLink, RotateCcw, ThumbsDown, ThumbsUp, TriangleAlert, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DayTimer } from "@/components/review-day";
import { BlockWalk } from "@/components/review-queue";
import { ChoiceCard, StepGuide, SubmitStep, type GuideStep } from "@/components/review-step-guide";
import { retakeWhenStep } from "@/components/retake-when";
import { pokeRetakes, RetakeWatcher } from "@/components/retake-watcher";
import { pokeLaterRetakes } from "@/components/later-retakes";
import { PageImage } from "@/components/sharp-image";
import { StoreIcon } from "@/components/store-icon";
import { cn } from "@/lib/utils";
import { pageLabel } from "@/lib/page-names";
import { dayApi } from "@/lib/review-day";
import { SITE_ISSUES, type SiteIssue, type SiteVerdict } from "@/lib/review-rules";
import { ReviewApiError, siteReviewApi } from "@/lib/reviews";
import { loadWizard, progressOf, resumeAt, stepsOf, withDone, type WizardPage, type WizardPlan } from "@/lib/review-wizard";

/**
 * A store's review, opened from My day, as a guided walk: every page of the store in the order a shopper meets them, and
 * under each page its blocks, one on screen at a time, then a last step about the store as a whole. The timer starts on
 * arrival. A bar says how far through the store the reviewer is.
 *
 * Nothing here is a second way to review. A block is decided in the panel its pile opens it in (BlockWalk in
 * components/review-queue.tsx: Hide, Keep, Retake, Correct the type, with the same keys), a page is sent for a retake by
 * the page retake a site's review already has, and the store's verdict is the one that has always finished the task and
 * stopped its clock (server/review-day-store.ts, afterVerdict). Which blocks are done is read from the reviews themselves
 * (server/review-wizard.ts), so leaving and coming back picks it up at the first block not yet reviewed.
 *
 *   Arrows move between blocks · Z takes the last block decision back · the block panel's own keys do the rest
 */

type Finished = { text: string; reviewId: string | null; retakes: number };
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname || "/";
  } catch {
    return url;
  }
};
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : more}`;

export function ReviewWizard({ taskId }: { taskId: string }) {
  const [plan, setPlan] = useState<WizardPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [finished, setFinished] = useState<Finished | null>(null);

  /** Reads the store again. `keep`: stay on the step that is open (after a retake came back), instead of where the review is picked up. */
  const load = useCallback((keep = false) => loadWizard(taskId).then(
    (p) => {
      setPlan(p);
      setError(null);
      setAt((now) => (keep ? Math.min(now, stepsOf(p).length) : resumeAt(p)));
      return p;
    },
    (e: Error) => {
      setError(e.message);
      return null;
    },
  ), [taskId]);
  useEffect(() => void load(), [load]);

  const steps = useMemo(() => (plan ? stepsOf(plan) : []), [plan]);
  const move = useCallback((by: number) => setAt((i) => Math.min(Math.max(i + by, 0), steps.length)), [steps.length]);
  const closed = Boolean(finished) || plan?.task.status === "done";
  const last = at >= steps.length;

  // On the last step there is no block panel to hear the arrows.
  useEffect(() => {
    if (!last || closed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey || (event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        move(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last, closed, move]);

  if (error && !plan) {
    return (
      <Shell>
        <p role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 text-[13px] text-destructive">
          {error} <Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </p>
      </Shell>
    );
  }
  if (!plan) return <Shell><div className="shimmer h-[60dvh] rounded-xl border bg-muted" aria-busy /></Shell>;

  const progress = progressOf(plan);
  const step = last ? null : steps[at];
  const page = step ? plan.pages[step.page] : null;
  const block = step && page ? page.blocks[step.block] : null;
  const firstOf = (pageIndex: number) => steps.findIndex((s) => s.page === pageIndex);

  return (
    <Shell>
      <section aria-label="Guided review" className="flex flex-col overflow-hidden rounded-xl border bg-card lg:h-[calc(100dvh-7.5rem)] lg:min-h-[560px]">
        <header className="flex shrink-0 flex-col gap-2.5 border-b px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <StoreIcon host={plan.host} brand={plan.brand} size={32} className="shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1">
              <h1 className="truncate font-heading text-[16px] font-extrabold tracking-[-0.02em]">Review {plan.brand}</h1>
              <p className="truncate text-[12px] text-muted-foreground" aria-live="polite">
                {closed ? "Finished"
                  : page && block && step ? (
                    <>
                      <span className="font-medium text-foreground">Page {step.page + 1} of {plan.pages.length}: {pageLabel(page)}</span>
                      {" · "}Block {step.block + 1} of {page.blocks.length} on this page ({block.viewport === "mobile" ? "mobile" : "web"})
                    </>
                  ) : <span className="font-medium text-foreground">Last step: the whole store</span>}
              </p>
            </div>
            {!closed && (
              <div className="flex shrink-0 items-center gap-1.5">
                <Button size="sm" variant="outline" disabled={at === 0} onClick={() => move(-1)}><ArrowLeft /> Back</Button>
                <Button size="sm" disabled={last} onClick={() => move(1)}>Next <ArrowRight /></Button>
              </div>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <div
              role="progressbar" aria-label="How far through the store" aria-valuemin={0} aria-valuemax={progress.blocks} aria-valuenow={progress.blocksDone}
              aria-valuetext={`${progress.blocksDone} of ${many(progress.blocks, "block")} reviewed, ${progress.pagesDone} of ${many(progress.pages, "page")} done`}
              className="h-2 overflow-hidden rounded-full bg-muted"
            >
              <div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${progress.percent}%` }} />
            </div>
            <p className="flex flex-wrap justify-between gap-x-3 font-mono text-[11px] tabular-nums text-muted-foreground">
              <span>{progress.blocksDone.toLocaleString("en-GB")} of {many(progress.blocks, "block")} reviewed · {progress.pagesDone} of {many(progress.pages, "page")} done</span>
              <span>{progress.percent}%</span>
            </p>
          </div>
          {!closed && (
            <nav aria-label="Pages of this store" className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]">
              {plan.pages.map((p, i) => {
                const done = p.blocks.filter((b) => b.done).length;
                const here = step?.page === i;
                const to = firstOf(i);
                return (
                  <button
                    key={p.url} type="button" aria-current={here ? "step" : undefined} disabled={to < 0} title={to < 0 ? "None of this page's blocks are on the wall" : pathOf(p.url)}
                    onClick={() => setAt(Math.max(steps.findIndex((s) => s.page === i && !p.blocks[s.block].done), to))}
                    className={cn(
                      "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
                      here ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                    )}
                  >
                    {p.blocks.length > 0 && done === p.blocks.length && <Check className="size-3" strokeWidth={3} aria-label="Done" />}
                    {pageLabel(p)} <span className={cn("font-mono text-[11px] tabular-nums", here ? "text-primary-foreground/80" : "text-muted-foreground")}>{done}/{p.blocks.length}</span>
                  </button>
                );
              })}
              <button
                type="button" aria-current={last ? "step" : undefined} onClick={() => setAt(steps.length)}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center rounded-full border px-2.5 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                  last ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                )}
              >
                Whole store
              </button>
            </nav>
          )}
        </header>
        <DayTimer id={taskId} decided={closed} auto />
        <div className="lg:min-h-0 lg:flex-1">
          {closed ? (
            <Done
              finished={finished}
              onUndone={() => {
                setFinished(null);
                void load();
              }}
            />
          ) : step ? (
            <BlockWalk
              blockId={step.id}
              position={`Block ${at + 1} of ${steps.length} in this store`}
              ends={{ first: at === 0, last: false }}
              onMove={move}
              onDecided={(id, copies) => {
                // Kept with the blocks like it: they are done too, and the walk goes on past them.
                setPlan((p) => p && [id, ...copies].reduce((q, b) => withDone(q, b, true), p));
                setAt((i) => {
                  if (steps[i]?.id !== id) return i;
                  let to = i + 1;
                  while (to < steps.length && copies.includes(steps[to].id)) to++;
                  return to;
                });
              }}
              onUndone={(id, copies) => {
                setPlan((p) => p && [id, ...copies].reduce((q, b) => withDone(q, b, false), p));
                setAt((i) => {
                  const to = steps.findIndex((s) => s.id === id);
                  return to < 0 ? i : to;
                });
              }}
            />
          ) : (
            <Whole taskId={taskId} plan={plan} left={progress.blocks - progress.blocksDone} onPlan={setPlan} onReload={() => load(true)} onFinished={setFinished} onFirstLeft={() => setAt(resumeAt(plan))} />
          )}
        </div>
      </section>
      {/* How each page's retake is getting on, and a toast when one is done, as on every Review screen. */}
      <RetakeWatcher />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 py-2">
      <Link href="/review/day" className="inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <ArrowLeft className="size-3.5" aria-hidden /> Back to My day
      </Link>
      {children}
    </div>
  );
}

/** The review is finished: what was saved, and a way to take the verdict back while this screen is open. */
function Done({ finished, onUndone }: { finished: Finished | null; onUndone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const undo = async () => {
    if (!finished?.reviewId || busy) return;
    setBusy(true);
    try {
      await siteReviewApi.decide(finished.reviewId, { decision: "undo", to: "rejected" });
      onUndone();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-start gap-3 p-6 text-[13px]">
      <p role="status" className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2.5">
        <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
          <Check className="size-3" strokeWidth={3} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 text-pretty">
          <span className="font-semibold">This review is finished.</span>{" "}
          {finished ? `${finished.text}${finished.retakes ? ` ${many(finished.retakes, "page")} sent for a retake.` : " No page was sent for a retake."}` : "It is marked done on My day."}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Link href="/review/day" className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
          <ArrowLeft className="size-3.5" aria-hidden /> Back to My day
        </Link>
        {finished?.reviewId && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void undo()}>
            <Undo2 /> Take the verdict back
          </Button>
        )}
      </div>
      {finished?.reviewId && finished.retakes > 0 && <p className="text-[12px] text-muted-foreground">Taking the verdict back leaves the page retakes as they are: they are withdrawn in Retakes.</p>}
      {note && <p role="alert" className="text-[12px] text-destructive">{note}</p>}
    </div>
  );
}

/**
 * The last step, about the store as a whole: which of its pages still need a retake, if any, and whether the store is
 * worth having. Finish sends a page retake for each page ticked, then saves the verdict, which closes the task.
 */
function Whole({ taskId, plan, left, onPlan, onReload, onFinished, onFirstLeft }: {
  taskId: string;
  plan: WizardPlan;
  /** Blocks not reviewed yet. */
  left: number;
  onPlan: (plan: WizardPlan) => void;
  onReload: () => Promise<WizardPlan | null>;
  onFinished: (finished: Finished) => void;
  onFirstLeft: () => void;
}) {
  const [answer, setAnswer] = useState<"none" | "some" | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [when, setWhen] = useState<"now" | "later" | null>(null);
  const [verdict, setVerdict] = useState<SiteVerdict | null>(null);
  const [issue, setIssue] = useState<SiteIssue | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  // Only pages that can still be asked for: one already waiting is left as it is.
  const toAsk = ticked.filter((url) => plan.pages.some((p) => p.url === url && !p.retake));
  const waiting = plan.pages.filter((p) => p.retake).length;
  const tick = (url: string, on: boolean) => {
    setHint(null);
    setTicked((all) => (on ? [...new Set([...all, url])] : all.filter((u) => u !== url)));
    if (on) setAnswer("some");
  };
  const commentNeeded = issue === "other" && verdict !== null && verdict !== "valuable" && !comment.trim();
  const missing: string | null =
    !answer ? "say whether any page still needs a retake (step 1)."
    : answer === "some" && toAsk.length === 0 ? "tick the pages to retake on the left, or choose that none need one (step 1)."
    : answer === "some" && !when ? "choose when the retakes start (step 2)."
    : !verdict ? "say whether the store is worth having."
    : verdict === "problem" && !issue ? "say what the problem is."
    : commentNeeded ? "\"Other\" needs a comment saying what is wrong."
    : null;

  const finish = useCallback(async () => {
    if (busy) return;
    if (missing || !verdict) return setHint(`To finish: ${missing}`);
    setBusy(true);
    setHint(null);
    let now = plan;
    let asked = 0;
    try {
      if (answer === "some" && when) {
        for (const url of toAsk) {
          await siteReviewApi.create({ host: plan.host, page: url, action: "retake", retake: when });
          asked++;
          now = { ...now, pages: now.pages.map((p) => (p.url === url ? { ...p, retake: true } : p)) };
          onPlan(now);
        }
        if (asked) (when === "later" ? pokeLaterRetakes : pokeRetakes)();
      }
      const wrong = verdict === "valuable" ? null : issue;
      const out = await siteReviewApi.create({ host: plan.host, verdict, issue: wrong, comment: comment.trim() || undefined });
      onFinished({ text: out.review.resolutionNote ?? "Saved.", reviewId: out.review.id, retakes: asked });
    } catch (e) {
      if (e instanceof ReviewApiError && e.code === "PICTURES_CHANGED") {
        // A retake came back while the store was open: the task is told the pictures it is now judged on, and the walk is read again.
        await dayApi.act(taskId, "pause").then(() => dayApi.act(taskId, "start")).catch(() => {});
        await onReload();
        setHint("This store's pictures changed while you were reviewing: a retake came back. Its pages have been read again. Look at the blocks that are new, then finish.");
      } else setHint(`${asked ? `${many(asked, "page")} sent for a retake. ` : ""}${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [busy, missing, verdict, plan, answer, when, toAsk, issue, comment, onPlan, onFinished, onReload, taskId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) {
        if (event.key === "Escape") target.blur();
        return;
      }
      const key = event.key.toLowerCase();
      const run = (job: () => void) => {
        event.preventDefault();
        job();
      };
      if (key === "enter" && !target?.closest("button, a")) run(() => void finish());
      else if (key === "v") run(() => setVerdict("valuable"));
      else if (key === "p") run(() => setVerdict("problem"));
      else if (key === "n") run(() => setVerdict("not-valuable"));
      else if (key === "c") run(() => commentRef.current?.focus());
      else if (/^[1-8]$/.test(key) && verdict && verdict !== "valuable") run(() => setIssue(SITE_ISSUES[Number(key) - 1].key));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finish, verdict]);

  const issueState = !verdict ? "waiting" : verdict === "valuable" ? "skipped" : issue ? "done" : verdict === "problem" ? "needed" : "optional";
  const guide: GuideStep[] = [
    {
      key: "retakes",
      title: "Do any pages still need a retake?",
      state: !answer || (answer === "some" && toAsk.length === 0) ? "needed" : "done",
      hint: answer === "some" ? (toAsk.length ? `${many(toAsk.length, "page")} ticked on the left.` : "Tick the pages on the left.") : "A page that was captured wrongly: blank, cut off, a popup over it, or not the page it says.",
      body: (
        <div role="radiogroup" aria-label="Pages to retake" className="flex flex-col gap-1.5">
          <ChoiceCard on={answer === "none"} onClick={() => { setAnswer("none"); setTicked([]); setWhen(null); setHint(null); }} icon={<Check />} title="No, none" about={waiting ? `Nothing more to ask for. ${many(waiting, "page")} already ${waiting === 1 ? "waits" : "wait"} for a retake.` : "Every page was captured right."} />
          <ChoiceCard on={answer === "some"} onClick={() => { setAnswer("some"); setHint(null); }} icon={<RotateCcw />} title="Yes, some pages" about="Tick them on the left. The crawler captures each of them again." />
        </div>
      ),
    },
    ...(answer === "some" ? [retakeWhenStep({ about: "page", value: when, onChange: (w) => w !== "none" && setWhen(w), pages: Math.max(toAsk.length, 1), hint: toAsk.length > 1 ? `For the ${toAsk.length} pages ticked.` : undefined })] : []),
    {
      key: "verdict",
      title: "Is this store worth having?",
      state: verdict ? "done" : "needed",
      hint: verdict ? null : "This is what finishes the review.",
      body: (
        <div role="radiogroup" aria-label="Judge the store" className="flex flex-col gap-1.5">
          <ChoiceCard on={verdict === "valuable"} onClick={() => setVerdict("valuable")} icon={<ThumbsUp />} kbd="V" title="Of value" about="Worth having, and captured right." />
          <ChoiceCard on={verdict === "problem"} onClick={() => setVerdict("problem")} icon={<TriangleAlert />} kbd="P" title="Has problems" about="Worth having, but something is wrong: a broken capture, a bot wall, wrong details." />
          <ChoiceCard on={verdict === "not-valuable"} onClick={() => setVerdict("not-valuable")} icon={<ThumbsDown />} kbd="N" title="No value" about="Nothing a user would learn from." />
        </div>
      ),
    },
    {
      key: "what",
      title: "What is wrong with it?",
      state: issueState,
      hint: !verdict ? "Say whether it is worth having first." : verdict === "valuable" ? "Not needed: nothing is wrong." : verdict === "problem" ? "Pick the problem (or press 1 to 8)." : "Optional, but it helps the next person (or press 1 to 8).",
      body: (
        <div className="grid grid-cols-2 gap-1">
          {SITE_ISSUES.map((i, n) => (
            <button
              key={i.key} type="button" title={i.hint} aria-pressed={issue === i.key} onClick={() => setIssue(issue === i.key ? null : i.key)}
              className={cn(
                "flex h-8 items-center gap-2 rounded-lg border px-2 text-left text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-10",
                issue === i.key ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
              )}
            >
              <kbd className={cn("inline-grid h-4 min-w-4 place-items-center rounded px-1 font-mono text-[10px] leading-none", issue === i.key ? "bg-primary-foreground/20" : "bg-muted text-muted-foreground")}>{n + 1}</kbd>
              <span className="truncate">{i.label}</span>
            </button>
          ))}
        </div>
      ),
    },
    {
      key: "comment",
      title: "Add a comment",
      state: !verdict ? "waiting" : commentNeeded ? "needed" : comment.trim() ? "done" : "optional",
      hint: !verdict ? "Say whether it is worth having first." : commentNeeded ? "Needed: you picked \"Other\", so say what is wrong." : "Optional. Anything the next person should know.",
      body: (
        <textarea
          ref={commentRef} value={comment} onChange={(e) => setComment(e.target.value)} rows={2} maxLength={2000} aria-label="Comment"
          placeholder={commentNeeded ? "Say what is wrong (needed with Other)" : "Optional · C to jump here"}
          className={cn("min-h-14 w-full shrink-0 resize-none rounded-lg border bg-background px-2.5 py-1.5 leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30", commentNeeded && "border-primary")}
        />
      ),
    },
  ];

  return (
    <div className="grid text-[13px] lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_390px]">
      <div className="max-h-[55dvh] overflow-auto bg-muted/40 p-4 [scrollbar-width:thin] lg:h-full lg:max-h-none lg:min-h-0">
        {plan.pages.length === 0 ? (
          <p className="p-10 text-center text-muted-foreground">No page of this store has been captured.</p>
        ) : (
          <ul aria-label="Pages of this store" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {plan.pages.map((p) => <PageCard key={p.url} page={p} ticked={ticked.includes(p.url)} onTick={(on) => tick(p.url, on)} disabled={busy} />)}
          </ul>
        )}
      </div>
      <aside aria-label="The whole store" className="flex flex-col border-t bg-card lg:h-full lg:min-h-0 lg:border-t-0 lg:border-l">
        <div className="flex flex-col gap-4 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
          {left > 0 && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-amber-400/15 px-2.5 py-2 text-[12px] text-pretty">
              <span><span className="font-medium">{many(left, "block")} not reviewed yet.</span> You can finish without {left === 1 ? "it" : "them"}.</span>
              <button type="button" onClick={onFirstLeft} className="rounded-sm text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">Go to the first one</button>
            </p>
          )}
          <StepGuide steps={guide} label="Finish the store's review, step by step" />
        </div>
        <div className="flex shrink-0 flex-col gap-2 border-t p-3">
          {hint && <p role="status" className="text-[12px] text-pretty text-muted-foreground">{hint}</p>}
          <SubmitStep step={guide.length + 1} label={toAsk.length && answer === "some" ? `Ask for ${many(toAsk.length, "retake")} and finish` : "Finish the review"} missing={missing} busy={busy} onSubmit={() => void finish()} />
        </div>
      </aside>
    </div>
  );
}

/** One page of the store on the last step: the top of it, how many of its blocks were reviewed, and the box that asks for it again. */
function PageCard({ page: p, ticked, onTick, disabled }: { page: WizardPage; ticked: boolean; onTick: (on: boolean) => void; disabled: boolean }) {
  const shot = p.desktop ?? p.mobile;
  const done = p.blocks.filter((b) => b.done).length;
  return (
    <li className={cn("flex flex-col gap-1.5 rounded-lg border bg-card p-2 transition-colors duration-150", ticked && !p.retake && "border-primary ring-1 ring-primary")}>
      <div className="relative overflow-hidden rounded-md border bg-background" style={{ aspectRatio: "4 / 3" }}>
        {shot ? <PageImage thumb={shot} mobile={!p.desktop} /> : <span className="grid h-full place-items-center p-4 text-center text-[12px] text-muted-foreground">No full-page shot stored</span>}
      </div>
      <p className="flex items-baseline justify-between gap-2 px-0.5 text-[12px]">
        <span className="font-medium">{pageLabel(p)}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{done}/{p.blocks.length} blocks</span>
      </p>
      <a href={p.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 self-start rounded-sm px-0.5 font-mono text-[11px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        <span className="truncate">{pathOf(p.url)}</span> <ExternalLink className="size-3 shrink-0" aria-hidden />
      </a>
      {p.retake ? (
        <p className="rounded-md bg-muted px-2 py-1.5 text-[12px] text-muted-foreground">Already waiting for a retake</p>
      ) : (
        <label className="flex cursor-pointer items-center gap-2 rounded-md bg-muted px-2 py-1.5 text-[12px] font-medium">
          <input type="checkbox" checked={ticked} disabled={disabled} onChange={(e) => onTick(e.target.checked)} className="accent-[var(--primary)]" />
          Needs a retake
        </label>
      )}
    </li>
  );
}
