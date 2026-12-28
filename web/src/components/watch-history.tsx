"use client";

// One store's history (Competitor Watch, W04). It leads with what can be relied on, in one line, then a strip of weeks
// read left to right, the oldest first, and what the chosen week came to. It opens on the last check that worked, which
// is marked on the strip. A changed week lists its changes as numbered cards, each with its dated before and after.
// Words only: a check keeps no picture yet. The pictures come with the visual history.

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ExternalLink, RotateCcw, ShieldCheck } from "lucide-react";
import type { WatchFindingKind } from "@/contracts/api";
import type { WatchHistory, WatchHistoryWeek } from "@/lib/watch-history";
import { historyStatus, lastGoodWeek, openingWeek } from "@/lib/watch-history";
import { viewLabel, WATCH_UNAVAILABLE, watchDay } from "@/lib/watch";
import { BackLink } from "@/components/back-link";
import { StoreIcon } from "@/components/store-icon";
import { WatchStateBadge, WatchStateDot, weekLabel } from "@/components/watch-state";
import { cn } from "@/lib/utils";

const STATUS: Record<WatchHistory["status"], string> = { "checked-weekly": "Checked weekly", paused: "Paused", unavailable: "No longer available" };
const KIND: Record<WatchFindingKind, string> = {
  headline: "Headline", button: "Button", offer: "Offer", "section-changed": "Section changed", "section-added": "New section", "section-removed": "Section removed",
};
const short = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const changes = (n: number) => (n === 1 ? "1 change" : `${n} changes`);
/** What a week's tile says under its date: how many changes for a changed week, the state's own words for the rest. */
const tileLabel = (w: WatchHistoryWeek) => (w.state === "changed" && w.findings.length ? changes(w.findings.length) : weekLabel(w.state, w.restart, w.gap));

/** One mark for each week, the oldest first: how much of the history worked, at a glance. The words are in the strip. */
const MARK: Partial<Record<WatchHistoryWeek["state"], string>> = {
  changed: "bg-primary", missed: "bg-destructive/70", pending: "bg-amber-500/70", unsure: "bg-violet-500/70",
  waiting: "border border-dashed border-muted-foreground/60", paused: "border border-muted-foreground/40",
};
/** A week no check was run in: grey, never the colour of a check that did not work. */
const markOf = (w: WatchHistoryWeek) => (w.gap && w.state === "missed" ? "bg-muted-foreground/25" : MARK[w.state] ?? "bg-foreground/45");

export function WatchHistoryView({ history: h, back = true }: { history: WatchHistory; back?: boolean }) {
  const [chosen, setChosen] = useState(() => openingWeek(h));
  const week = h.weeks.find((w) => w.week === chosen) ?? null;
  const status = historyStatus(h);
  const good = lastGoodWeek(h);
  const failed = h.weeks.filter((w) => w.state === "missed" && !w.gap).length;
  const notRun = h.weeks.filter((w) => w.state === "missed" && w.gap).length;
  const missedLine = failed + notRun === 0 ? "none missed" : [failed && `${failed} missed`, notRun && `${notRun} with no check run`].filter(Boolean).join(", ");
  // Left to right, the oldest first. The history itself keeps the newest first.
  const oldestFirst = [...h.weeks].reverse();

  // The strip scrolls sideways once it has more weeks than fit: bring the chosen week into it, without moving the page.
  // The strip is `relative`, so a tile's offsetLeft is measured from the strip and not from the page.
  const strip = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const box = strip.current, tile = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (box && tile) box.scrollLeft = tile.offsetLeft - (box.clientWidth - tile.offsetWidth) / 2;
  }, [chosen]);

  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-5">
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
              <span className="tabular-nums">{h.weeks.length === 1 ? "1 week shown" : `${h.weeks.length} weeks shown`} · {missedLine}</span>
              <span aria-hidden className="flex items-center gap-0.5">
                {oldestFirst.map((w) => <span key={w.week} className={cn("h-2 w-2.5 rounded-[3px]", markOf(w))} />)}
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
            <ol ref={strip} className="relative -mx-1 flex gap-1.5 overflow-x-auto px-1 pt-1 pb-2">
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
                    <WatchStateDot state={w.state} restart={w.restart} gap={w.gap} />
                    <span className="text-[12px] font-semibold tabular-nums">{short(w.week)}</span>
                    <span className="text-center leading-tight text-muted-foreground">{tileLabel(w)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {week && <WeekDetail week={week} history={h} onOpen={setChosen} />}
        </>
      )}
      <p className="text-[12px] text-pretty text-muted-foreground">
        Each week the same page is looked at the same way. Only checks a person approved show what changed. We can&apos;t see a store&apos;s sales, so a change is an idea to test, not proof that it works.
      </p>
    </article>
  );
}

function WeekDetail({ week: w, history: h, onOpen }: { week: WatchHistoryWeek; history: WatchHistory; onOpen: (week: string) => void }) {
  // A week with nothing of its own to rely on points at the check that still holds, when the history goes back to it.
  const relyOn = w.state !== "changed" && w.state !== "quiet" && w.state !== "baseline" && !w.restart
    ? h.weeks.find((x) => x.checkedAt && x.checkedAt === w.lastGood) ?? null : null;
  return (
    <section aria-live="polite" aria-label={`Week of ${watchDay(w.week)}`} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[15px] font-semibold">Week of {watchDay(w.week)}</h2>
          <WatchStateBadge state={w.state} restart={w.restart} gap={w.gap} />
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
      {w.findings.length > 0 && (
        <ol className="flex flex-col gap-3">
          {w.findings.map((f, i) => (
            <li key={f.id} className="overflow-hidden rounded-xl border bg-card text-[13px]">
              <div className="flex items-start gap-3 p-4">
                <span aria-hidden className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[12px] font-bold text-primary-foreground tabular-nums">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{KIND[f.kind]}</p>
                  <p className="text-[14px] font-medium text-pretty">
                    {f.fact}
                    {f.corrected && <span className="ml-2 text-[12px] font-normal text-muted-foreground">Corrected after review</span>}
                  </p>
                </div>
              </div>
              {(f.before || f.after) && (
                <dl className="grid gap-px border-y bg-border sm:grid-cols-2">
                  <div className="flex flex-col gap-1 bg-muted/40 p-4">
                    <dt className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Before{f.beforeAt && ` · ${watchDay(f.beforeAt)}`}</dt>
                    <dd className={cn("text-pretty", !f.before && "text-muted-foreground")}>{f.before ?? "Not on the page"}</dd>
                  </div>
                  <div className="flex flex-col gap-1 bg-card p-4">
                    <dt className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">After · {watchDay(f.afterAt)}</dt>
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
          ))}
        </ol>
      )}
    </section>
  );
}
