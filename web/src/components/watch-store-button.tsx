"use client";

// "Add to Watch" on a store's page (W07, BLIMP-90): the same lookup, add, swap and stop as the Watch page's box
// (/api/watch/coverage, PUT and DELETE /api/watch/[profileId]), for the store on screen. Only for an account in the
// Watch pilot; it draws nothing for anyone else. A store checked weekly is added, or swapped in once the customer
// confirms which store it replaces. A store in the library without weekly checks gets a private request instead
// (watch-add-request.tsx, on BLIMP-79's routes, BLIMP-80). A blocked store, or one a Blimp admin removed, shows only
// "This store is currently unavailable." and no button. Watching is not following: nothing here touches Follow.
// The panel opens under the button from tablet width up; on phones under the whole row of actions (a positioned parent
// in site-profile), the width of the page, so it never runs off the screen.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, Eye, EyeOff } from "lucide-react";
import type { WatchCoverage, WatchedStore, WatchList } from "@/contracts/api";
import { Button } from "@/components/ui/button";
import { useWatchRequest, WatchUnavailable } from "@/components/watch-add-request";
import { WatchIndexingRequest } from "@/components/watch-indexing-request";
import { useAccount, useCanWatch } from "@/lib/account";
import { MONITORING_REQUESTED } from "@/lib/watch-requests";
import { hostKey } from "@/lib/follows";
import { viewLabel, watchDay } from "@/lib/watch";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: init.body ? { "content-type": "application/json" } : undefined, cache: "no-store" });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? "That did not work. Try again in a moment.");
  return body;
}

type Loaded = { coverage: WatchCoverage; list: WatchList };

export function WatchStoreButton({ host, brand, className }: { host: string; brand: string; className?: string }) {
  const canWatch = useCanWatch();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);
  // A swap waits for a second press that names both stores: the store it replaces is never dropped by one tap.
  const [swap, setSwap] = useState<WatchedStore | null>(null);
  // Read again when a requested store has been published, so the normal add or swap takes over.
  const [round, setRound] = useState(0);
  const republished = useCallback(() => setRound((r) => r + 1), []);
  const ref = useRef<HTMLDivElement>(null);

  // Asked only for an account in the pilot: everyone else never calls a Watch route from a store's page.
  useEffect(() => {
    if (!canWatch) return;
    let alive = true;
    Promise.all([call<WatchCoverage>(`/api/watch/coverage?store=${encodeURIComponent(host)}`), call<WatchList>("/api/watch")])
      .then(([coverage, list]) => alive && setLoaded({ coverage, list }))
      .catch(() => alive && setLoaded(null));
    return () => {
      alive = false;
    };
  }, [canWatch, host, round]);

  useClosing(open, ref, () => {
    setOpen(false);
    setSwap(null);
  });

  if (!canWatch || !loaded) return null;
  const { coverage, list } = loaded;
  const key = hostKey(host);
  const mine: WatchedStore | undefined = list.stores.find((s) => (coverage.profileId && s.profileId === coverage.profileId) || hostKey(s.host) === key);
  // A library store without weekly checks: a private request (BLIMP-80). One already watched keeps its Stop; a paused
  // store has no action here; an unavailable one says so and offers nothing.
  if (!mine && coverage.status === "unavailable") return <Unavailable />;
  if (!mine && coverage.status === "library") return <LibraryRequest host={host} brand={brand} className={className} onPublished={republished} />;
  if (!mine && coverage.status !== "weekly") return null;
  const full = list.used >= list.limit;

  const change = async (run: () => Promise<WatchList>, after: (l: WatchList) => void, failed?: string) => {
    setBusy(true);
    setError(null);
    try {
      const next = await run();
      setLoaded({ coverage, list: next });
      after(next);
    } catch (e) {
      setError(failed ?? (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const watch = (replace?: WatchedStore) =>
    coverage.profileId &&
    change(
      () => call<WatchList>(`/api/watch/${coverage.profileId}`, { method: "PUT", body: JSON.stringify(replace ? { replace: replace.profileId } : {}) }),
      () => {
        setAdded(true);
        setOpen(true);
        setSwap(null);
      },
      // The server keeps the current store when a swap fails; say so, and which.
      replace ? `The swap didn\u2019t go through. You still watch ${replace.brand}.` : undefined,
    );
  const stop = () =>
    mine &&
    change(
      () => call<WatchList>(`/api/watch/${mine.profileId}`, { method: "DELETE" }),
      () => {
        setAdded(false);
        setOpen(false);
      },
    );
  const press = () => {
    setError(null);
    setSwap(null);
    if (!mine && !full) return void watch();
    setOpen((o) => !o);
  };

  return (
    <div ref={ref} className="sm:relative">
      <Button
        variant={mine ? "secondary" : "outline"}
        size="sm"
        className={className}
        aria-pressed={Boolean(mine)}
        aria-expanded={mine || full ? open : undefined}
        aria-controls={mine || full ? "watch-store-panel" : undefined}
        disabled={busy}
        title={mine ? `You watch ${brand}` : `Get a reviewed note when ${brand}'s home page changes, once a week`}
        onClick={press}
      >
        <Eye />
        {mine ? "Watching" : "Add to Watch"}
      </Button>
      {error && !open && (
        <p role="alert" className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl sm:left-auto sm:w-64 border bg-popover p-3 text-[12px] text-destructive shadow-xl">
          {error}
        </p>
      )}
      {open && (
        <div
          id="watch-store-panel"
          role="group"
          aria-label={mine ? `Watching ${brand}` : `Watch ${brand}`}
          className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl sm:left-auto sm:w-72 border bg-popover p-3 text-[12px] text-popover-foreground shadow-xl"
        >
          {mine ? (
            <>
              <p className="text-pretty">
                <span className="font-semibold">{added ? `Watching ${brand}.` : `You watch ${brand}.`}</span>{" "}
                {mine.status === "checked-weekly"
                  ? `Checked weekly · ${viewLabel(mine.view)}${mine.nextWeek ? ` · next check the week of ${watchDay(mine.nextWeek)}` : ""}.`
                  : mine.status === "paused"
                    ? "Its weekly check is paused."
                    : "It\u2019s no longer available, so there is nothing to show."}
              </p>
              {!mine.inIssue && <p className="mt-1 text-muted-foreground">It&apos;s past your plan&apos;s places, so it isn&apos;t in your weekly issue.</p>}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <Link
                  href="/watch"
                  className="inline-flex h-7 items-center rounded-full bg-muted px-3 text-[12px] font-medium outline-none transition-colors duration-150 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring touch:h-11"
                >
                  Open Watch
                </Link>
                <Button variant="outline" size="sm" className="h-7 rounded-full text-[12px] touch:h-11" disabled={busy} onClick={stop}>
                  <EyeOff /> Stop watching
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-pretty">
                {list.limit === 1 ? (
                  <><span className="font-semibold">Your one place is taken.</span> Swap it for {brand}:</>
                ) : (
                  <><span className="font-semibold">All {list.limit} places are taken.</span> Swap one for {brand}:</>
                )}
              </p>
              {coverage.view && (
                <p className="mt-1 text-muted-foreground">
                  Checked weekly · {viewLabel(coverage.view)}
                  {coverage.lastChecked && ` · Last checked ${watchDay(coverage.lastChecked)}`}
                </p>
              )}
              {swap ? (
                <div className="mt-2.5 flex flex-col gap-2">
                  <p className="text-pretty">
                    <span className="font-semibold">Swap {swap.brand} for {brand}?</span> {swap.brand} leaves your weekly issue. If the swap doesn&apos;t go through, you keep {swap.brand}.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" className="h-7 text-[12px] touch:h-11" disabled={busy} onClick={() => watch(swap)}>Add to Watch</Button>
                    <Button size="sm" variant="outline" className="h-7 text-[12px] touch:h-11" disabled={busy} onClick={() => setSwap(null)}>Keep {swap.brand}</Button>
                  </div>
                </div>
              ) : (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {list.stores.map((s) => (
                    <Button key={s.profileId} size="sm" variant="outline" className="h-7 text-[12px] touch:h-11" disabled={busy} onClick={() => setSwap(s)}>
                      {s.brand}
                    </Button>
                  ))}
                </div>
              )}
            </>
          )}
          {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
        </div>
      )}
    </div>
  );
}

/** Closes a panel on a press outside `ref` or on Escape, while `open`. */
function useClosing(open: boolean, ref: React.RefObject<HTMLDivElement | null>, close: () => void) {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && latest.current();
    const escape = (e: KeyboardEvent) => e.key === "Escape" && latest.current();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open, ref]);
}

/** The unavailable sentence in the place of the button: no form and no action. */
function Unavailable({ focus }: { focus?: boolean }) {
  return <WatchUnavailable focus={focus} className="inline-flex h-7 items-center rounded-lg border px-2.5 text-[12px] touch:h-11" />;
}

/**
 * "Add to Watch" for a store in the library that is not checked weekly (BLIMP-80): the button opens Art's form with
 * the store's own address and the short note; once saved, and after any reload, only "Weekly Monitoring Requested".
 * Staff's final decline opens the panel with their reason and the form again. Published since: `onPublished`.
 * Nothing is drawn when the request routes are off.
 */
function LibraryRequest({ host, brand, className, onPublished }: { host: string; brand: string; className?: string; onPublished: () => void }) {
  const account = useAccount();
  const { state, save } = useWatchRequest(host);
  // Null until the customer opens or closes it: a declined request opens it by itself, to show staff's reason.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLSpanElement>(null);
  const [saved, setSaved] = useState(false);
  const [tried, setTried] = useState(false);
  const declined = state !== "loading" && state !== "off" && state.status === "declined";
  const open = chosen ?? declined;
  useClosing(open, ref, () => setChosen(false));
  // Saved a moment ago: the keyboard and a screen reader move to the line that replaced the button.
  useEffect(() => {
    if (saved) said.current?.focus();
  }, [saved]);
  const published = state !== "loading" && state !== "off" && state.status === "published";
  useEffect(() => {
    if (published) onPublished();
  }, [published, onPublished]);

  if (state === "loading" || state === "off" || published) return null;
  if (state.status === "unavailable") return <Unavailable focus={tried} />;
  if (state.status === "requested") {
    return (
      <span ref={said} role="status" tabIndex={-1} className="inline-flex h-7 items-center gap-1.5 rounded-lg border bg-muted px-2.5 text-[12px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring touch:h-11">
        <Check aria-hidden className="size-3.5" />
        {MONITORING_REQUESTED}
      </span>
    );
  }
  return (
    <div ref={ref} className="sm:relative">
      <Button
        variant="outline"
        size="sm"
        className={className}
        aria-expanded={open}
        aria-controls="watch-request-panel"
        title={`Ask us to check ${brand}'s home page every week`}
        onClick={() => setChosen(!open)}
      >
        <Eye />
        Add to Watch
      </Button>
      {open && (
        <div
          id="watch-request-panel"
          role="group"
          aria-label={`Add ${brand} to Watch`}
          className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-xl sm:left-auto sm:w-72 border bg-popover p-3 text-[12px] text-popover-foreground shadow-xl"
        >
          <p className="mb-2 font-semibold">{brand}</p>
          <WatchIndexingRequest
            accountKey={account?.id ?? "signed-in"}
            address={host}
            kind="monitor"
            status={state.status}
            declineReason={state.declineReason ?? undefined}
            onSave={async (address) => {
              setTried(true);
              await save(address);
              setSaved(true);
            }}
          />
        </div>
      )}
    </div>
  );
}
