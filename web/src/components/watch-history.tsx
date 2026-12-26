"use client";

// One store's history (Competitor Watch, W04). It leads with what can be relied on, in one line, then a strip of weeks
// read left to right, the oldest first, and what the chosen week came to. It opens on the last check that worked, which
// is marked on the strip. A changed week lists its changes as numbered cards, each with its dated before and after.
// Where a check kept a picture (migration 72), the week shows it: the earlier page and this week's side by side, each
// change outlined and numbered as in the list, or each change's own section cut out of the two. A week with no
// picture, or one that would not load, reads in words alone, exactly as before.

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ExternalLink, RotateCcw, ScanSearch, ShieldCheck } from "lucide-react";
import type { WatchFindingKind } from "@/contracts/api";
import type { WatchHistory, WatchHistoryWeek } from "@/lib/watch-history";
import { historyStatus, lastGoodWeek, openingWeek } from "@/lib/watch-history";
import { viewLabel, WATCH_UNAVAILABLE, watchDay } from "@/lib/watch";
import { BackLink } from "@/components/back-link";
import { StoreIcon } from "@/components/store-icon";
import { WatchStateBadge, WatchStateDot, weekLabel } from "@/components/watch-state";
import { scrollToBox, ShotCrop, ShotPane, type ShotMark } from "@/components/watch-shots";
import { cn } from "@/lib/utils";

const STATUS: Record<WatchHistory["status"], string> = { "checked-weekly": "Checked weekly", paused: "Paused", unavailable: "No longer available" };
const KIND: Record<WatchFindingKind, string> = {
  headline: "Headline", button: "Button", offer: "Offer", "section-changed": "Section changed", "section-added": "New section", "section-removed": "Section removed",
};
const short = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const changes = (n: number) => (n === 1 ? "1 change" : `${n} changes`);
/** What a week's tile says under its date: how many changes for a changed week, the state's own words for the rest. */
const tileLabel = (w: WatchHistoryWeek) => (w.state === "changed" && w.findings.length ? changes(w.findings.length) : weekLabel(w.state, w.restart));

/** One mark for each week, the oldest first: how much of the history worked, at a glance. The words are in the strip. */
const MARK: Partial<Record<WatchHistoryWeek["state"], string>> = {
  changed: "bg-primary", missed: "bg-destructive/70", pending: "bg-amber-500/70", unsure: "bg-violet-500/70",
  waiting: "border border-dashed border-muted-foreground/60", paused: "border border-muted-foreground/40",
};

export function WatchHistoryView({ history: h, back = true }: { history: WatchHistory; back?: boolean }) {
  const [chosen, setChosen] = useState(() => openingWeek(h));
  const week = h.weeks.find((w) => w.week === chosen) ?? null;
  const status = historyStatus(h);
  const good = lastGoodWeek(h);
  const missed = h.weeks.filter((w) => w.state === "missed").length;
  // Left to right, the oldest first. The history itself keeps the newest first.
  const oldestFirst = [...h.weeks].reverse();

  // The strip scrolls sideways once it has more weeks than fit: bring the chosen week into it, without moving the page.
  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const box = strip.current, tile = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && tile) box.scrollLeft = tile.offsetLeft - (box.clientWidth - tile.offsetWidth) / 2;
  }, [chosen]);

  return (
    <article className={cn("mx-auto flex w-full flex-col gap-5", h.weeks.some((w) => w.shot) ? "max-w-5xl" : "max-w-3xl")}>
      {back && <BackLink fallbackHref="/watch" fallbackLabel="Watch" />}
      <header className="flex items-start gap-3">
        <StoreIcon host={h.host} brand={h.brand} size={36} />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-muted-foreground">History</p>
          <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-balance">{h.brand}</h1>
          <p className="mt-0.5 text-[12px] text-muted-foreground">{h.brand !== h.host && `${h.host} · `}{viewLabel(h.view)} · {STATUS[h.status]}</p>
        </div>
      </header>

      {status && (
        <section aria-label="What you can rely on" className="flex items-start gap-3 rounded-xl border bg-card p-4 text-[13px]">
          <span aria-hidden className={cn("mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full", status.tone === "behind" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground")}>
            {status.tone === "behind" ? <RotateCcw className="size-3.5" /> : <ShieldCheck className="size-3.5" />}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="text-pretty"><span className="font-semibold">{status.lead}</span>{status.rest && ` ${status.rest}`}</p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-muted-foreground">
              <span className="tabular-nums">{h.weeks.length === 1 ? "1 week shown" : `${h.weeks.length} weeks shown`} · {missed === 0 ? "none missed" : `${missed} missed`}</span>
              <span aria-hidden className="flex items-center gap-0.5">
                {oldestFirst.map((w) => <span key={w.week} className={cn("h-2 w-2.5 rounded-[3px]", MARK[w.state] ?? "bg-foreground/45")} />)}
              </span>
            </div>
          </div>
        </section>
      )}

      {h.weeks.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">
          {h.status === "unavailable" ? WATCH_UNAVAILABLE : "No week has been checked yet. The first check starts its history."}
        </p>
      ) : (
        <>
          <nav aria-label="Weeks, the oldest first">
            <ol ref={strip} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pt-1 pb-2">
              {oldestFirst.map((w) => (
                <li key={w.week} className="shrink-0">
                  <button
                    type="button"
                    onClick={() => setChosen(w.week)}
                    aria-pressed={w.week === chosen}
                    aria-label={`Week of ${watchDay(w.week)}: ${tileLabel(w)}${w.week === good ? ", last good check" : ""}`}
                    className={cn(
                      "flex h-full w-[96px] flex-col items-center gap-1.5 rounded-xl border px-1.5 pt-2 pb-2.5 text-[11px] outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                      w.week === chosen ? "border-foreground bg-card" : "border-transparent",
                    )}
                  >
                    {/* A row of its own on every tile, so the mark never pushes one tile's date out of line with the next. */}
                    <span className="flex h-4 items-center">
                      {w.week === good && <span className="rounded-full bg-foreground px-1.5 text-[10px] leading-4 font-medium whitespace-nowrap text-background">Last good</span>}
                    </span>
                    <WatchStateDot state={w.state} restart={w.restart} />
                    <span className="text-[12px] font-semibold tabular-nums">{short(w.week)}</span>
                    <span className="text-center leading-tight text-muted-foreground">{tileLabel(w)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {/* Keyed by week, so what was picked on one week's pictures is not carried to the next. */}
          {week && <WeekDetail key={week.week} week={week} history={h} good={week.week === good} onOpen={setChosen} />}
        </>
      )}
      <p className="text-[12px] text-pretty text-muted-foreground">
        Each week the same page is looked at the same way. Only checks a person approved show what changed. We can&apos;t see a store&apos;s sales, so a change is an idea to test, not proof that it works.
      </p>
    </article>
  );
}

type Showing = "page" | "changes";

function WeekDetail({ week: w, history: h, good, onOpen }: { week: WatchHistoryWeek; history: WatchHistory; good: boolean; onOpen: (week: string) => void }) {
  // A week with nothing of its own to rely on points at the check that still holds, when the history goes back to it.
  const relyOn = w.state !== "changed" && w.state !== "quiet" && w.state !== "baseline" && !w.restart
    ? h.weeks.find((x) => x.checkedAt && x.checkedAt === w.lastGood) ?? null : null;

  // Pictures. One that does not load takes the week back to its words: never half a comparison.
  const [broken, setBroken] = useState(false);
  const [showing, setShowing] = useState<Showing>("page");
  const [active, setActive] = useState<number | null>(null);
  const shot = broken ? null : w.shot, beforeShot = broken ? null : w.beforeShot;
  const fail = () => setBroken(true);
  const beforeFrame = useRef<HTMLDivElement>(null), afterFrame = useRef<HTMLDivElement>(null), pictures = useRef<HTMLDivElement>(null);
  const cards = useRef<(HTMLLIElement | null)[]>([]);
  const marks = (side: "beforeBox" | "afterBox"): ShotMark[] =>
    w.findings.flatMap((f, i) => (f[side] ? [{ n: i + 1, label: KIND[f.kind], box: f[side]! }] : []));
  const placed = w.findings.some((f) => (shot && f.afterBox) || (beforeShot && f.beforeBox));
  const day = (v: string | null | undefined) => (v ? watchDay(v) : null);

  /** Bring a change into both pictures, each at its own place. */
  const show = (n: number, from: "card" | "picture") => {
    setActive(n);
    const f = w.findings[n - 1];
    // The page first, then the frames: moving the page afterwards would cut a frame's own scroll short.
    (from === "card" ? pictures.current : cards.current[n - 1])?.scrollIntoView({ block: "nearest", behavior: "auto" });
    if (beforeShot && f?.beforeBox) scrollToBox(beforeFrame.current, beforeShot, f.beforeBox);
    if (shot && f?.afterBox) scrollToBox(afterFrame.current, shot, f.afterBox);
  };

  return (
    <section aria-live="polite" aria-label={`Week of ${watchDay(w.week)}`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">Week of {watchDay(w.week)}</h2>
          <WatchStateBadge state={w.state} restart={w.restart} />
        </div>
        <p className="text-[12px] text-muted-foreground">
          {viewLabel(h.view)}{w.checkedAt && ` · Checked ${watchDay(w.checkedAt)}`}
        </p>
        <p className="text-[13px] text-pretty">{w.note}</p>
        {w.withdrawn > 0 && w.state === "changed" && <p className="text-[12px] text-muted-foreground">A change shown here before was withdrawn after review.</p>}
        {relyOn && relyOn.week !== w.week && (
          <button type="button" onClick={() => onOpen(relyOn.week)} className="mt-1 inline-flex w-fit items-center gap-1 rounded-md text-[13px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
            See the check from {watchDay(relyOn.checkedAt!)} <ArrowRight aria-hidden className="size-3.5" />
          </button>
        )}
      </div>

      {(shot || beforeShot) && (
        <div ref={pictures} className="flex scroll-mt-4 flex-col gap-3 rounded-xl border bg-card p-4">
          {placed && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] text-pretty text-muted-foreground">
                {showing === "page" ? "Each numbered outline is a change in the list below." : "Each change is shown below, cut from the two pages."}
              </p>
              <div role="group" aria-label="How to show the pictures" className="inline-flex rounded-lg border bg-muted p-0.5 text-[12px] font-medium">
                {([["page", "Whole page"], ["changes", "Changes only"]] as const).map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={showing === key} onClick={() => setShowing(key)}
                    className={cn("rounded-md px-2.5 py-1 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring touch:h-11", showing === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(showing === "page" || !placed) && (
            <div className={cn("grid gap-3", shot && beforeShot && "sm:grid-cols-2")}>
              {beforeShot && (
                <ShotPane shot={beforeShot} title="Before" when={day(w.findings[0]?.beforeAt ?? w.lastGood)} frameRef={beforeFrame} marks={marks("beforeBox")} active={active} onPick={(n) => show(n, "picture")} onError={fail}
                  alt={`${h.brand}'s page as it was${w.lastGood ? ` on ${watchDay(w.lastGood)}` : " at the check before"}`} />
              )}
              {shot && (
                <ShotPane shot={shot} title={beforeShot ? "After" : "The page this week"} when={day(w.checkedAt)} frameRef={afterFrame} marks={marks("afterBox")} active={active} onPick={(n) => show(n, "picture")} onError={fail}
                  chip={good ? "Last good" : null} alt={`${h.brand}'s page${w.checkedAt ? ` on ${watchDay(w.checkedAt)}` : " this week"}`} />
              )}
            </div>
          )}
        </div>
      )}

      {w.findings.length > 0 && (
        <ol className="flex flex-col gap-3">
          {w.findings.map((f, i) => {
            const cut = showing === "changes" && placed;
            const onBefore = beforeShot && f.beforeBox ? { shot: beforeShot, box: f.beforeBox } : null;
            const onAfter = shot && f.afterBox ? { shot, box: f.afterBox } : null;
            return (
              <li key={f.id} ref={(el) => { cards.current[i] = el; }} className={cn("scroll-mt-4 overflow-hidden rounded-xl border bg-card text-[13px] transition-colors duration-150", active === i + 1 && "border-foreground")}>
                <div className="flex items-start gap-3 p-4">
                  <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[12px] font-bold text-primary-foreground tabular-nums">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{KIND[f.kind]}</p>
                    <p className="text-[14px] font-medium text-pretty">
                      {f.fact}
                      {f.corrected && <span className="ml-2 text-[12px] font-normal text-muted-foreground">Corrected after review</span>}
                    </p>
                  </div>
                  {!cut && (onBefore || onAfter) && (
                    <button type="button" onClick={() => show(i + 1, "card")} aria-label={`Show change ${i + 1} on the page`}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[12px] font-medium outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                      <ScanSearch aria-hidden className="size-3.5" /> Show on the page
                    </button>
                  )}
                </div>
                {(f.before || f.after || (cut && (onBefore || onAfter))) && (
                  // Cut-outs stack, the earlier page over this week's, so each is wide enough to read.
                  <dl className={cn("grid gap-px border-y bg-border", !cut && "sm:grid-cols-2")}>
                    <div className="flex flex-col gap-2 bg-muted/40 p-4">
                      <dt className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Before{f.beforeAt && ` · ${watchDay(f.beforeAt)}`}</dt>
                      {cut && onBefore && <dd><ShotCrop {...onBefore} onError={fail} alt={`The section before the change${f.beforeAt ? `, on ${watchDay(f.beforeAt)}` : ""}`} /></dd>}
                      <dd className={cn("text-pretty", !f.before && "text-muted-foreground")}>{f.before ?? "Not on the page"}</dd>
                    </div>
                    <div className="flex flex-col gap-2 bg-card p-4">
                      <dt className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">After · {watchDay(f.afterAt)}</dt>
                      {cut && onAfter && <dd><ShotCrop {...onAfter} onError={fail} alt={`The section after the change, on ${watchDay(f.afterAt)}`} /></dd>}
                      <dd className={cn("text-pretty", f.after ? "font-medium" : "text-muted-foreground")}>{f.after ?? "No longer on the page"}</dd>
                    </div>
                  </dl>
                )}
                <div className="flex flex-col gap-2 p-4">
                  {f.interpretation && <p className="text-pretty text-muted-foreground"><span className="font-medium text-foreground">Why it may matter: </span>{f.interpretation}</p>}
                  <a href={f.source} target="_blank" rel="noreferrer noopener" className="inline-flex w-fit items-center gap-1 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
                    Open the page <ExternalLink aria-hidden className="size-3" />
                  </a>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
