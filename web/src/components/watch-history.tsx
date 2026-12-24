"use client";

// One store's history (Competitor Watch, W04): a strip of weeks to click through, the newest first, and what the
// chosen week came to: dated before and after, the page, the market and screen it was seen on, and why it may matter.
// The last check that worked is marked on the strip. When the newest weeks did not work, the page leads with that.

import { useState } from "react";
import { ExternalLink, RotateCcw } from "lucide-react";
import type { WatchHistory, WatchHistoryWeek } from "@/lib/watch-history";
import { missedRun, retryWeek } from "@/lib/watch-history";
import { viewLabel, WATCH_UNAVAILABLE, watchDay } from "@/lib/watch";
import { BackLink } from "@/components/back-link";
import { StoreIcon } from "@/components/store-icon";
import { WatchStateBadge, WatchStateDot, weekLabel } from "@/components/watch-state";
import { cn } from "@/lib/utils";

const STATUS: Record<WatchHistory["status"], string> = { "checked-weekly": "Checked weekly", paused: "Paused", unavailable: "No longer available" };
const short = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function WatchHistoryView({ history: h, back = true }: { history: WatchHistory; back?: boolean }) {
  const [chosen, setChosen] = useState(h.weeks[0]?.week ?? null);
  const week = h.weeks.find((w) => w.week === chosen) ?? null;
  const missed = missedRun(h.weeks);
  const retry = retryWeek(h.weeks);
  // The newest week whose check worked: where the "last good" mark goes.
  const lastGoodWeek = h.weeks.find((w) => w.checkedAt && w.checkedAt === h.lastGood)?.week ?? null;

  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      {back && <BackLink fallbackHref="/watch" fallbackLabel="Watch" />}
      <header className="flex items-start gap-3">
        <StoreIcon host={h.host} brand={h.brand} size={36} />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] text-muted-foreground">History</p>
          <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-balance">{h.brand}</h1>
          <p className="mt-0.5 text-[12px] text-muted-foreground">{h.brand !== h.host && `${h.host} · `}{viewLabel(h.view)} · {STATUS[h.status]}</p>
        </div>
      </header>

      {missed > 0 && (
        <section aria-label="Recovery" className="flex gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-[13px]">
          <RotateCcw aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="flex flex-col gap-1">
            <p className="font-semibold">{missed === 1 ? "The newest check did not work." : `The last ${missed} checks did not work.`}</p>
            <p className="text-pretty">
              {h.lastGood ? `What you can rely on is the check from ${watchDay(h.lastGood)}.` : "No check of this store has worked yet, so there is nothing to rely on."}
              {retry && h.status === "checked-weekly" && ` We try again in the week of ${watchDay(retry)}.`} A missed week is never a quiet one: we don&apos;t know what changed.
            </p>
          </div>
        </section>
      )}

      <dl className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-3">
        <div className="rounded-lg border bg-card p-3">
          <dt className="text-[12px] text-muted-foreground">Last good check</dt>
          <dd className="font-semibold">{h.lastGood ? watchDay(h.lastGood) : "None yet"}</dd>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <dt className="text-[12px] text-muted-foreground">Weeks shown</dt>
          <dd className="font-semibold tabular-nums">{h.weeks.length}</dd>
        </div>
        <div className="col-span-2 rounded-lg border bg-card p-3 sm:col-span-1">
          <dt className="text-[12px] text-muted-foreground">Missed weeks</dt>
          <dd className="font-semibold tabular-nums">{h.weeks.filter((w) => w.state === "missed").length}</dd>
        </div>
      </dl>

      {h.weeks.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">
          {h.status === "unavailable" ? WATCH_UNAVAILABLE : "No week has been checked yet. The first check starts its history."}
        </p>
      ) : (
        <>
          <nav aria-label="Weeks">
            <ol className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pt-1 pb-2">
              {h.weeks.map((w) => (
                <li key={w.week} className="shrink-0">
                  <button
                    type="button"
                    onClick={() => setChosen(w.week)}
                    aria-pressed={w.week === chosen}
                    aria-label={`Week of ${watchDay(w.week)}: ${weekLabel(w.state, w.restart)}${w.week === lastGoodWeek ? ", last good check" : ""}`}
                    className={cn(
                      "flex h-full w-[84px] flex-col items-center justify-start gap-1 rounded-lg border px-1.5 py-2 text-[11px] outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                      w.week === chosen ? "border-foreground bg-muted" : "border-transparent",
                    )}
                  >
                    <WatchStateDot state={w.state} restart={w.restart} />
                    <span className="font-medium tabular-nums">{short(w.week)}</span>
                    <span className="text-center leading-tight text-muted-foreground">{weekLabel(w.state, w.restart)}</span>
                    {w.week === lastGoodWeek && <span className="rounded-full bg-foreground px-1.5 text-[10px] leading-4 font-medium text-background">Last good</span>}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {week && <WeekDetail week={week} history={h} />}
        </>
      )}
      <p className="text-[12px] text-pretty text-muted-foreground">
        Each week the same page is looked at the same way. Only checks a person approved show what changed. We can&apos;t see a store&apos;s sales, so a change is an idea to test, not proof that it works.
      </p>
    </article>
  );
}

function WeekDetail({ week: w, history: h }: { week: WatchHistoryWeek; history: WatchHistory }) {
  return (
    <section aria-live="polite" aria-label={`Week of ${watchDay(w.week)}`} className="rounded-xl border bg-card">
      <div className="flex flex-col gap-1.5 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[14px] font-semibold">Week of {watchDay(w.week)}</h2>
          <WatchStateBadge state={w.state} restart={w.restart} />
        </div>
        <p className="text-[12px] text-muted-foreground">
          {viewLabel(h.view)}{w.checkedAt && ` · Checked ${watchDay(w.checkedAt)}`}
        </p>
        <p className="text-[13px] text-pretty">{w.note}</p>
        {w.withdrawn > 0 && w.state === "changed" && <p className="text-[12px] text-muted-foreground">A change shown here before was withdrawn after review.</p>}
      </div>
      {w.findings.map((f) => (
        <div key={f.id} className="flex flex-col gap-2 border-t p-4 text-[13px]">
          <p className="text-[14px] font-medium text-pretty">
            {f.fact}
            {f.corrected && <span className="ml-2 text-[12px] font-normal text-muted-foreground">Corrected after review</span>}
          </p>
          {(f.before || f.after) && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
              {f.before && <><dt className="text-muted-foreground">Before{f.beforeAt && `, ${watchDay(f.beforeAt)}`}</dt><dd>{f.before}</dd></>}
              {f.after && <><dt className="text-muted-foreground">After, {watchDay(f.afterAt)}</dt><dd className="font-medium">{f.after}</dd></>}
            </dl>
          )}
          {f.interpretation && <p className="text-pretty text-muted-foreground"><span className="font-medium text-foreground">Why it may matter: </span>{f.interpretation}</p>}
          <a href={f.source} target="_blank" rel="noreferrer noopener" className="inline-flex w-fit items-center gap-1 text-[12px] text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
            Open the page <ExternalLink aria-hidden className="size-3" />
          </a>
        </div>
      ))}
    </section>
  );
}
