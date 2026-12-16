"use client";

// Retakes to start (migration 0047): the page retakes a reviewer left for later, at the top of Retakes on Review. Each says what it was asked for: one block, the full
// page or the whole site. Start all sends
// every one at once, so they go in one run; otherwise the dispatcher starts them by itself at 02:00 UTC
// (platform/src/retake-dispatch.ts). Hidden while none wait.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Clock, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AboutBadge } from "@/components/review-about";
import { useIsStaff } from "@/lib/account";
import { cn } from "@/lib/utils";
import { pokeRetakes } from "@/components/retake-watcher";
import { LATER_HOUR_UTC } from "@/lib/retake-progress";
import { labelFor } from "@/lib/blocks";
import { saidIssue } from "@/lib/review-rules";
import { reviewApi, type LaterRetake } from "@/lib/reviews";

const EVENT = "blimp:later-retakes";

/** A retake was left for later (or started): the box looks again at once instead of at its next look. */
export function pokeLaterRetakes() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

/** 02:00 UTC in the reader's own time, as "03:00". */
function nightlyLocal(): string {
  const at = new Date();
  at.setUTCHours(LATER_HOUR_UTC, 0, 0, 0);
  return at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** A page's address without its scheme, "www." or a trailing slash, so the same page matches however it was written. */
export function samePage(url: string): string {
  return url.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

/** How many pages these retakes ask for: two blocks of one page are one page to capture. */
export const waitingPages = (retakes: LaterRetake[]) => new Set(retakes.map((r) => `${r.host} ${samePage(r.url)}`)).size;

/** Where a waiting page opens: its store's page, with that page open (components/site-profile.tsx reads ?page=). */
export function waitingPageHref(host: string, url: string): string {
  return `/sites/${encodeURIComponent(host)}?page=${encodeURIComponent(url)}`;
}

/**
 * The pages of `host` whose retake waits in Retakes to start, as samePage keys. Staff only: everyone else gets an
 * empty set without asking. Looks again when a review leaves one for later or Start all runs.
 */
export function useWaitingRetakes(host: string | null): Set<string> {
  const staff = useIsStaff();
  const [retakes, setRetakes] = useState<LaterRetake[]>([]);
  useEffect(() => {
    if (!staff || !host) return;
    let alive = true;
    const look = () => reviewApi.later().then((all) => alive && setRetakes(all), () => {});
    const first = window.setTimeout(look, 0);
    window.addEventListener(EVENT, look);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.removeEventListener(EVENT, look);
    };
  }, [staff, host]);
  return useMemo(() => new Set(staff && host ? retakes.filter((r) => samePage(r.host) === samePage(host)).map((r) => samePage(r.url)) : []), [retakes, staff, host]);
}

/** The mark on a page whose retake waits to be started. */
export function WaitingRetakeBadge({ className }: { className?: string }) {
  return (
    <span
      title={`Its retake waits in Retakes on Review: Start all, or by itself at 02:00 UTC (${nightlyLocal()} your time).`}
      className={cn("inline-flex w-fit items-center gap-1 rounded-full bg-amber-400/25 px-2 py-0.5 text-[11px] font-medium text-foreground", className)}
    >
      <Clock className="size-3" aria-hidden /> Waiting to be retaken
    </span>
  );
}

const pathOf = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "home page" : u.pathname;
  } catch {
    return url;
  }
};

export function LaterRetakes() {
  const [retakes, setRetakes] = useState<LaterRetake[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const look = useCallback(async () => {
    try {
      setRetakes(await reviewApi.later());
    } catch {
      // Left as it was: the next look tries again.
    }
  }, []);

  useEffect(() => {
    // The first look right after mounting, then every 30 seconds and whenever a review pokes it.
    const first = window.setTimeout(() => void look(), 0);
    const timer = window.setInterval(() => void look(), 30_000);
    window.addEventListener(EVENT, look);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      window.removeEventListener(EVENT, look);
    };
  }, [look]);

  const n = waitingPages(retakes);

  const startAll = async () => {
    setBusy(true);
    setNote(null);
    try {
      const started = await reviewApi.startLater();
      setNote(started ? `Started: ${n} ${n === 1 ? "page is" : "pages are"} captured again in one run. Each page's card shows its progress.` : "Nothing was waiting any more.");
      pokeRetakes();
      await look();
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!retakes.length && !note) return null;
  const asks = (about: LaterRetake["about"]) => retakes.filter((r) => r.about === about).length;
  const sites = new Set(retakes.filter((r) => r.about === "site").map((r) => r.host)).size;
  const some = (count: number, one: string, many: string) => count > 0 && `${count} ${count === 1 ? one : many}`;
  const mix = `Asked for ${[some(asks("block"), "block", "blocks"), some(asks("page"), "full page", "full pages"), some(sites, "whole site", "whole sites")].filter(Boolean).join(", ")}`;
  return (
    <section aria-label="Retakes to start" className="flex flex-col gap-2 rounded-xl border bg-card p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="flex min-w-60 flex-1 flex-col">
          <span className="font-medium">{n ? `Retakes to start: ${n} ${n === 1 ? "page waits" : "pages wait"}` : "Retakes to start"}</span>
          {n > 0 && (
            <span className="text-[12px] text-pretty text-muted-foreground">
              {mix}. Left for later by reviewers. Start all sends them now, in one run. Otherwise they start by themselves at 02:00 UTC ({nightlyLocal()} your time).
            </span>
          )}
        </div>
        {n > 0 && (
          <>
            <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide the pages" : "See the pages"}
            </Button>
            <Button size="sm" onClick={startAll} disabled={busy}>
              <Play /> {busy ? "Starting…" : `Start all ${n}`}
            </Button>
          </>
        )}
      </div>
      {note && <p role="status" className="text-[12px] text-pretty text-muted-foreground">{note}</p>}
      {open && n > 0 && (
        <ul className="flex flex-col gap-0.5 border-t pt-2 text-[12px]">
          {retakes.map((r) => (
            <li key={r.reviewId}>
              <Link
                href={waitingPageHref(r.host, r.url)}
                className="group flex items-center gap-2 rounded-lg px-2 py-1.5 outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{r.host}</span>
                    <span className="min-w-0 truncate text-muted-foreground">{pathOf(r.url)}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground">
                    <AboutBadge about={r.about} />
                    {r.block && `${labelFor(r.block.type)}, ${r.block.viewport === "mobile" ? "mobile" : "web"} · `}
                    {r.about === "block" || saidIssue(r.issue) ? `${saidIssue(r.issue) ?? "No issue given"} · ` : ""}{r.by} · {new Date(r.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </span>
                <span className="shrink-0 text-link">Open the page</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
