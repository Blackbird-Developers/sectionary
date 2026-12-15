"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Check, CircleAlert, LoaderCircle, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { aboutNewPages, fractionDone, isActive, newPagesOf, pageKey, progressLine, sameSite, shortPage, siteRetakes, waitingLine, type RetakeJob, type RetakeStatus } from "@/lib/retake-progress";

/**
 * Instant retakes (migration 0035), as the review screens show them. Pressing Retake opens a retake review; the
 * database queues a job for its page, the dispatcher in AWS starts a retake run within seconds, and the run moves
 * the job through its steps with an estimate (platform/src/retake-run.ts). This file asks how they stand
 * (GET /api/reviews/retakes), every few seconds while one is on its way and twice a minute otherwise, and only
 * while the tab is in front.
 *
 *   - <RetakeWatcher /> keeps the asking going while it is on the page, and draws the toasts: one when a retake
 *     this tab saw on its way is done (the new capture, and any new pages it found, wait in Incoming) or failed
 *     (with Try again).
 *   - <RetakeProgress host url /> is a page's line: the step, the time left and a bar while its retake is on its
 *     way, then done or failed. Compact for a card (nothing in it can be clicked: cards are buttons).
 *   - <SiteRetakeProgress host /> is the same for a whole site in the Sites pile: how many of its pages are on
 *     their way, how many are done or failed, and the time the last has left.
 *   - pokeRetakes() asks at once: after a decision that may have opened a retake.
 */

type Toast = { job: RetakeJob; error?: string; busy?: boolean };
type Snapshot = { status: RetakeStatus | null; byPage: ReadonlyMap<string, RetakeJob>; toasts: readonly Toast[]; skew: number };

const FAST_MS = 4_000;
const SLOW_MS = 30_000;
const DONE_TOAST_MS = 12_000;
/** A failed one, and one that says why it found few new pages, stays longer, and still goes: over the open review card a toast can be seen but maybe not clicked. */
const LONG_TOAST_MS = 45_000;
const MAX_TOASTS = 4;

let snapshot: Snapshot = { status: null, byPage: new Map(), toasts: [], skew: 0 };
const listeners = new Set<() => void>();
/** Jobs this tab saw on their way: only those get a toast when they end, never one that had ended before it looked. */
const seenActive = new Set<string>();
let timer = 0;
let inFlight = false;
let again = false;
let watchers = 0;

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

function schedule(ms: number) {
  window.clearTimeout(timer);
  if (watchers > 0) timer = window.setTimeout(() => void ask(), ms);
}

async function ask() {
  if (watchers === 0) return;
  if (document.visibilityState !== "visible") return; // picked up again when the tab comes back (onVisible)
  if (inFlight) {
    again = true;
    return;
  }
  inFlight = true;
  // If the answer does not come, keep the pace the last one set.
  let active = snapshot.status?.jobs.some((job) => isActive(job.state)) ?? false;
  try {
    const response = await fetch("/api/reviews/retakes", { cache: "no-store", headers: { accept: "application/json" } });
    if (response.ok) {
      const status = (await response.json()) as RetakeStatus;
      const byPage = new Map<string, RetakeJob>();
      // Newest first: a page's newest job is the one it shows.
      for (const job of status.jobs) if (!byPage.has(pageKey(job.host, job.url))) byPage.set(pageKey(job.host, job.url), job);
      const toasts = [...snapshot.toasts];
      active = false;
      for (const job of status.jobs) {
        if (isActive(job.state)) {
          seenActive.add(job.id);
          active = true;
        } else if (seenActive.delete(job.id)) {
          toasts.unshift({ job });
          window.setTimeout(() => dismiss(job.id), job.state === "done" && !aboutNewPages(job) ? DONE_TOAST_MS : LONG_TOAST_MS);
        }
      }
      publish({ status, byPage, toasts: toasts.slice(0, MAX_TOASTS), skew: Date.parse(status.now) - Date.now() });
    }
  } catch {
    // The network blinked: ask again on the next round.
  } finally {
    inFlight = false;
  }
  if (again) {
    again = false;
    return void ask();
  }
  schedule(active ? FAST_MS : SLOW_MS);
}

function onVisible() {
  if (document.visibilityState === "visible") void ask();
}

/** Ask how the retakes stand now: after a decision that may have opened one. */
export function pokeRetakes() {
  if (watchers > 0) void ask();
}

function dismiss(jobId: string) {
  if (snapshot.toasts.some((t) => t.job.id === jobId)) publish({ toasts: snapshot.toasts.filter((t) => t.job.id !== jobId) });
}

function patchToast(jobId: string, patch: Partial<Toast>) {
  publish({ toasts: snapshot.toasts.map((t) => (t.job.id === jobId ? { ...t, ...patch } : t)) });
}

/** Try a failed retake again: queues a new job while the page's retake is still open. */
export async function retryRetake(job: Pick<RetakeJob, "id" | "host" | "url">): Promise<string | null> {
  const response = await fetch("/api/reviews/retakes", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ host: job.host, url: job.url }),
  });
  const body = (await response.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!response.ok) return body.error ?? "The retake could not be started.";
  pokeRetakes();
  return null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = () => snapshot;
const SERVER: Snapshot = { status: null, byPage: new Map(), toasts: [], skew: 0 };
const readOnServer = () => SERVER;

function useRetakes() {
  return useSyncExternalStore(subscribe, read, readOnServer);
}

/**
 * The retakes as the watcher last heard them: the jobs on their way and those that ended in the last 20 minutes,
 * and the failed ones a person can try again (`again`), newest first (null before the first answer). Asked only while
 * a <RetakeWatcher /> is on the screen.
 */
export function useRetakeStatus(): RetakeStatus | null {
  return useRetakes().status;
}

/** Whether a page's retake failed and nothing tries it again by itself: it is still open, and waits for Try again. */
export function useRetakeFailed(host: string, url: string): boolean {
  const job = useRetakes().byPage.get(pageKey(host, url));
  return job?.state === "failed" && job.again === true;
}

/** The time on the database's clock (its estimates are written by it), ticking every second while `on`. */
function useNow(on: boolean, skew: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const first = window.setTimeout(() => setNow(Date.now()), 0);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(tick);
    };
  }, [on]);
  return now + skew;
}

/** Keeps the review screen asking how the retakes stand, and draws their toasts. Put it once on a screen. */
export function RetakeWatcher() {
  useEffect(() => {
    watchers += 1;
    if (watchers === 1) {
      document.addEventListener("visibilitychange", onVisible);
      void ask();
    }
    return () => {
      watchers -= 1;
      if (watchers === 0) {
        document.removeEventListener("visibilitychange", onVisible);
        window.clearTimeout(timer);
      }
    };
  }, []);
  return <RetakeToasts />;
}

/**
 * The toasts, bottom right, in the browser's top layer (a manual popover): the review card is a modal <dialog>,
 * and anything else on the page sits under it. Shown again when a toast arrives, so it lands on top of a card
 * opened since.
 */
function RetakeToasts() {
  const { toasts } = useRetakes();
  const ref = useRef<HTMLOListElement>(null);
  const newest = toasts[0]?.job.id;
  const any = toasts.length > 0;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.showPopover !== "function") return;
    if (el.matches(":popover-open")) el.hidePopover();
    if (any) el.showPopover();
  }, [newest, any]);
  return (
    <ol
      ref={ref}
      popover="manual"
      aria-label="Retakes"
      className="pointer-events-none fixed top-auto right-4 bottom-4 left-auto m-0 flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2 overflow-visible border-0 bg-transparent p-0"
    >
      {toasts.map((t) => (
        <li key={t.job.id} className="pointer-events-auto">
          <ToastCard toast={t} />
        </li>
      ))}
    </ol>
  );
}

function ToastCard({ toast }: { toast: Toast }) {
  const { job } = toast;
  const done = job.state === "done";
  const retry = async () => {
    patchToast(job.id, { busy: true, error: undefined });
    const error = await retryRetake(job).catch((e: Error) => e.message);
    if (error) patchToast(job.id, { busy: false, error });
    else dismiss(job.id);
  };
  return (
    <div
      role={done ? "status" : "alert"}
      className="flex items-start gap-2.5 rounded-xl border bg-popover p-3 text-[13px] text-popover-foreground shadow-lg transition-[opacity,translate] duration-200 ease-out starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
    >
      <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full", done ? "bg-primary text-primary-foreground" : "bg-destructive text-white")}>
        {done ? <Check className="size-3.5" strokeWidth={3} aria-hidden /> : <CircleAlert className="size-3.5" strokeWidth={2.5} aria-hidden />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="font-medium">{done ? "Retake done" : "Retake failed"}</p>
        <p className="truncate font-mono text-[12px] text-muted-foreground" title={job.url}>
          {shortPage(job.host, job.url)}
        </p>
        <p className="text-pretty text-muted-foreground first-letter:uppercase">{done ? [waitingLine(1, newPagesOf(job)), aboutNewPages(job)].filter(Boolean).join(" ") : (job.note ?? "The crawler could not capture the page.")}</p>
        {toast.error && <p className="text-pretty text-destructive">{toast.error}</p>}
        <div className="mt-1 flex gap-1.5">
          {done ? (
            <Link href="/review/incoming" onClick={() => dismiss(job.id)} className="rounded-sm text-[12px] font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              Open Incoming
            </Link>
          ) : (
            job.again !== false && (
              <Button size="sm" variant="outline" disabled={toast.busy} onClick={() => void retry()}>
                <RotateCcw /> {toast.busy ? "Starting…" : "Try again"}
              </Button>
            )
          )}
        </div>
      </div>
      <Button size="icon-sm" variant="ghost" aria-label="Close" className="-mt-1 -mr-1" onClick={() => dismiss(job.id)}>
        <X />
      </Button>
    </div>
  );
}

/**
 * A page's retake in a line: the step and the time left with a bar while it is on its way, then done or failed.
 * Nothing when the page has no retake lately. `compact` for a card: one line, nothing to click.
 */
export function RetakeProgress({ host, url, compact = false, className }: { host: string; url: string; compact?: boolean; className?: string }) {
  const { byPage, status, skew } = useRetakes();
  const job = byPage.get(pageKey(host, url));
  const active = Boolean(job && isActive(job.state));
  const now = useNow(active, skew);
  const [retry, setRetry] = useState<{ busy: boolean; error?: string }>({ busy: false });
  if (!job) return null;
  const typical = status?.typicalSeconds ?? null;
  const line = progressLine(job, typical, now);
  const icon = active ? (
    <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
  ) : job.state === "done" ? (
    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={3} aria-hidden />
  ) : (
    <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
  );
  const bar = active && (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      <span className="block h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${Math.round(fractionDone(job, typical, now) * 100)}%` }} />
    </span>
  );

  if (compact) {
    return (
      <span className={cn("flex min-w-0 flex-col gap-1", className)}>
        <span className={cn("flex min-w-0 items-center gap-1 text-[12px]", job.state === "failed" ? "text-destructive" : "text-foreground")}>
          {icon}
          <span className="truncate" title={line}>{line}</span>
        </span>
        {bar}
      </span>
    );
  }

  const tryAgain = async () => {
    setRetry({ busy: true });
    const error = await retryRetake(job).catch((e: Error) => e.message);
    setRetry({ busy: false, error: error ?? undefined });
  };
  return (
    <div role="status" className={cn("flex flex-col gap-1.5 rounded-lg px-2.5 py-2 text-[12px]", job.state === "failed" ? "bg-destructive/10" : "bg-muted", className)}>
      <p className="flex items-start gap-1.5">
        <span className="mt-px">{icon}</span>
        <span className="min-w-0 flex-1 text-pretty">{line}</span>
      </p>
      {bar}
      {active && job.recipe && <p className="text-pretty text-muted-foreground">This try: {job.recipe}</p>}
      {job.state === "done" && (
        <Link href="/review/incoming" className="self-start rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open Incoming
        </Link>
      )}
      {job.state === "failed" && (
        <>
          {retry.error && <p className="text-pretty text-destructive">{retry.error}</p>}
          {/* Not for one whose tries ran out, or that was closed meanwhile: no retake is open to try again. */}
          {job.again !== false && (
            <Button size="sm" variant="outline" className="self-start" disabled={retry.busy} onClick={() => void tryAgain()}>
              <RotateCcw /> {retry.busy ? "Starting…" : "Try again"}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A whole site's retakes in the Sites pile: how many of its pages are on their way, how many are done or failed,
 * and the time the last has left, with a bar. Nothing when the site has no retake lately. `compact` for its card:
 * one line, nothing to click; in full, Open Incoming once they are done, and the pages that failed with Try again.
 */
export function SiteRetakeProgress({ host, compact = false, className }: { host: string; compact?: boolean; className?: string }) {
  const { byPage, status, skew } = useRetakes();
  const jobs = [...byPage.values()];
  const going = jobs.some((j) => isActive(j.state) && sameSite(j.host, host));
  const now = useNow(going, skew);
  const [retry, setRetry] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const site = siteRetakes(jobs, host, status?.typicalSeconds ?? null, now);
  if (!site) return null;
  const allFailed = !site.active && site.failed.length === site.total;
  const canRetry = site.failed.filter((job) => job.again !== false);
  const icon = site.active ? (
    <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
  ) : site.failed.length ? (
    <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
  ) : (
    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={3} aria-hidden />
  );
  const bar = site.active > 0 && (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      <span className="block h-full rounded-full bg-primary transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${Math.round(site.fraction * 100)}%` }} />
    </span>
  );

  if (compact) {
    return (
      <span className={cn("flex min-w-0 flex-col gap-1", className)}>
        <span className={cn("flex min-w-0 items-center gap-1 text-[12px]", allFailed ? "text-destructive" : "text-foreground")}>
          {icon}
          <span className="truncate" title={site.line}>{site.line}</span>
        </span>
        {bar}
      </span>
    );
  }

  const tryAgain = async () => {
    setRetry({ busy: true });
    const errors = (await Promise.all(canRetry.map((job) => retryRetake(job).catch((e: Error) => e.message)))).filter(Boolean);
    setRetry({ busy: false, error: errors[0] ?? undefined });
  };
  return (
    <div role="status" className={cn("flex flex-col gap-1.5 rounded-lg px-2.5 py-2 text-[12px]", allFailed ? "bg-destructive/10" : "bg-muted", className)}>
      <p className="flex items-start gap-1.5">
        <span className="mt-px">{icon}</span>
        <span className="min-w-0 flex-1 text-pretty">{site.line}</span>
      </p>
      {bar}
      {site.failed.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-muted-foreground">
          {site.failed.slice(0, 3).map((job) => (
            <li key={job.id} className="text-pretty">
              <span className="font-mono text-[11px] text-foreground">{shortPage(job.host, job.url)}</span>
              {job.note ? `: ${job.note}` : ""}
            </li>
          ))}
          {site.failed.length > 3 && <li>and {site.failed.length - 3} more</li>}
        </ul>
      )}
      {!site.active && site.done > 0 && (
        <Link href="/review/incoming" className="self-start rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          Open Incoming
        </Link>
      )}
      {canRetry.length > 0 && (
        <>
          {retry.error && <p className="text-pretty text-destructive">{retry.error}</p>}
          <Button size="sm" variant="outline" className="self-start" disabled={retry.busy} onClick={() => void tryAgain()}>
            <RotateCcw /> {retry.busy ? "Starting…" : canRetry.length === 1 ? "Try again" : `Try the ${canRetry.length} again`}
          </Button>
        </>
      )}
    </div>
  );
}
