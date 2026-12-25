"use client";

// The Watch page (Competitor Watch, migration 60): the stores the account watches out of how many its plan allows, a
// box to add one by its address, and its weekly issues. Watching is not following: a store's Follow button and its A/B
// test alerts are untouched by anything here. The server counts the places; this only shows its answer.

import { useCallback, useState } from "react";
import Link from "next/link";
import { ChevronRight, Eye } from "lucide-react";
import type { WatchCoverage, WatchedStore, WatchIssueSummary, WatchList } from "@/contracts/api";
import { StoreIcon } from "@/components/store-icon";
import { Button, buttonVariants } from "@/components/ui/button";
import { WatchAddRequest } from "@/components/watch-add-request";
import { hostKey } from "@/lib/follows";
import { viewLabel, WATCH_UNAVAILABLE, watchDay } from "@/lib/watch";
import { requestKindFor } from "@/lib/watch-requests";
import { cn } from "@/lib/utils";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: init.body ? { "content-type": "application/json" } : undefined, cache: "no-store" });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(body?.error ?? "That did not work. Try again in a moment.");
  return body;
}

export function WatchSignIn({ next }: { next: string }) {
  return (
    <div className="mx-auto mt-10 max-w-md rounded-xl border bg-card p-8 text-center">
      <Eye aria-hidden className="mx-auto mb-2 size-5 text-muted-foreground" />
      <h1 className="font-heading text-[18px] font-bold">Log in to see the stores you watch</h1>
      <Link href={`/account?next=${encodeURIComponent(next)}`} className={cn(buttonVariants(), "mt-4")}>Log in</Link>
    </div>
  );
}

/** `asked`: the stores the account asked Watch to check and still waits for; `ready`: it can be watched already. */
export function WatchHome({ first, issues, asked = [] }: { first: WatchList; issues: WatchIssueSummary[]; asked?: Asked[] }) {
  const [list, setList] = useState(first);
  const [requests, setRequests] = useState(asked);
  const onRequest = useCallback((host: string, open: boolean) => setRequests((r) => [...r.filter((a) => a.host !== host), ...(open ? [{ host, ready: false }] : [])]), []);
  const waiting = requests.filter((a) => !list.stores.some((s) => hostKey(s.host) === a.host)); // a request's host has no www, a store's may
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // `failed`: what to say when it did not work, in place of the server's words (a swap says which store is kept).
  const change = async (key: string, run: () => Promise<WatchList>, failed?: string) => {
    setBusy(key);
    setError(null);
    try {
      setList(await run());
      return true;
    } catch (e) {
      setError(failed ?? (e as Error).message);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const stop = (s: WatchedStore) => change(s.profileId, () => call<WatchList>(`/api/watch/${s.profileId}`, { method: "DELETE" }));
  const add = (profileId: string, replace?: WatchedStore) =>
    change(
      "add",
      () => call<WatchList>(`/api/watch/${profileId}`, { method: "PUT", body: JSON.stringify(replace ? { replace: replace.profileId } : {}) }),
      replace ? `The swap didn\u2019t go through. You still watch ${replace.brand}.` : undefined,
    );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="font-heading text-[22px] leading-tight font-extrabold tracking-[-0.03em]">Watch</h1>
        <p className="max-w-2xl text-[13px] text-pretty text-muted-foreground">
          We check each store&apos;s home page once a week. A person reviews what changed before it reaches you.
        </p>
      </header>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section aria-labelledby="watched" className="flex min-w-0 flex-col gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="watched" className="font-heading text-[15px] font-semibold">Stores you watch</h2>
            <p className="text-[12px] text-muted-foreground tabular-nums" role="status">{list.used} of {list.limit} watched</p>
          </div>
          <AddStore list={list} busy={busy === "add"} add={add} onRequest={onRequest} />
          {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
          {list.stores.length === 0 && waiting.length === 0 ? (
            <p className="rounded-lg border border-dashed p-8 text-center text-[13px] text-muted-foreground">You don&apos;t watch any stores yet. Type a store&apos;s address above to add one.</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {list.stores.map((s) => <StoreRow key={s.profileId} store={s} busy={busy !== null} stop={() => stop(s)} />)}
              {waiting.map((a) => <RequestRow key={a.host} {...a} />)}
            </ul>
          )}
          <p className="text-[12px] text-muted-foreground">Watching is separate from following. Following a store tells you about its A/B tests, and stays as it is.</p>
        </section>

        <section aria-labelledby="issues" className="flex flex-col gap-3">
          <h2 id="issues" className="font-heading text-[15px] font-semibold">Weekly issues</h2>
          {issues.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-[13px] text-pretty text-muted-foreground">
              {list.stores.some((s) => s.status === "checked-weekly") ? "No issue yet. Your first check is pending, and your first issue comes after it." : "No issues yet. They start once you watch a store that is checked weekly."}
            </p>
          ) : (
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {issues.map((i) => (
                <li key={i.id}>
                  <Link href={`/watch/${i.id}`} className="flex items-center gap-3 px-4 py-3 outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium">{i.title}</span>
                      <span className="block text-[12px] text-muted-foreground">Week of {watchDay(i.week)} · {i.checked} of {i.stores} checked</span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

const STATUS = { "checked-weekly": "Checked weekly", paused: "Paused" } satisfies Partial<Record<WatchedStore["status"], string>>;

function StoreRow({ store: s, busy, stop }: { store: WatchedStore; busy: boolean; stop: () => void }) {
  return (
    <li className="flex items-start gap-3 p-4">
      <StoreIcon host={s.host} brand={s.brand} size={28} />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
          {s.status === "unavailable" ? (
            <span className="font-semibold">{s.brand}</span>
          ) : (
            <Link href={`/watch/stores/${s.profileId}`} className="font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              {s.brand}<span className="sr-only">: history</span>
            </Link>
          )}
          {s.brand !== s.host && <span className="truncate text-muted-foreground">{s.host}</span>}
        </p>
        <p className="mt-0.5 text-[12px] text-muted-foreground">
          {s.status === "unavailable" ? WATCH_UNAVAILABLE : <>
            {STATUS[s.status]} · {viewLabel(s.view)}
            {s.lastChecked && ` · Last checked ${watchDay(s.lastChecked)}`}
            {s.nextWeek && ` · Next: week of ${watchDay(s.nextWeek)}`}
          </>}
        </p>
        {s.firstPending && <p className="mt-1 text-[12px] font-medium text-pretty">Your first check is pending. This store joins your weekly issue after it.</p>}
        {!s.inIssue && <p className="mt-1 text-[12px] font-medium">More stores than your plan allows, so this one is left out of your weekly issue.</p>}
        {s.latest && <p className="mt-2 text-[13px] text-pretty"><span className="text-muted-foreground">Last change, {watchDay(s.latest.afterAt)}: </span>{s.latest.fact}</p>}
      </div>
      {/* A store that may no longer be shown keeps its sentence and nothing to press: its place is given to another store by swapping it. */}
      {s.status !== "unavailable" && (
        <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center">
          <Link href={`/watch/stores/${s.profileId}`} aria-label={`${s.brand}: history`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>History</Link>
          <Button variant="outline" size="sm" disabled={busy} onClick={stop} aria-label={`Stop watching ${s.brand}`}>Stop</Button>
        </div>
      )}
    </li>
  );
}

type Asked = { host: string; ready: boolean };
/**
 * A store that was asked for and is not watched: it takes no place, and there is nothing to open or stop. Requests are
 * private, so its icon is its initial and its address goes to no other service.
 */
function RequestRow({ host, ready }: Asked) {
  return (
    <li className="flex items-start gap-3 p-4">
      <StoreIcon host={host} brand={host} size={28} initialOnly />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-semibold">{host}</p>
        <p className="mt-0.5 text-[12px] text-pretty text-muted-foreground">
          {ready ? "You asked for this store, and it is checked weekly now. Find it above to add it." : "Requested · The first check is pending, so there is nothing to show yet."}
        </p>
      </div>
    </li>
  );
}

function AddStore({ list, busy, add, onRequest }: {
  list: WatchList; busy: boolean; add: (profileId: string, replace?: WatchedStore) => Promise<boolean>; onRequest: (host: string, open: boolean) => void;
}) {
  const [typed, setTyped] = useState("");
  const [found, setFound] = useState<WatchCoverage | null>(null);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A swap waits for a second press that names both stores: the store it replaces is never dropped by one tap.
  const [swap, setSwap] = useState<WatchedStore | null>(null);

  const look = async (e: React.FormEvent) => {
    e.preventDefault();
    setLooking(true);
    setError(null);
    setFound(null);
    setSwap(null);
    try {
      setFound(await call<WatchCoverage>(`/api/watch/coverage?store=${encodeURIComponent(typed)}`));
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setLooking(false);
    }
  };
  const take = async (replace?: WatchedStore) => {
    if (found?.profileId && (await add(found.profileId, replace))) {
      setFound(null);
      setTyped("");
      setSwap(null);
    }
  };
  // Published since it was looked up: the store is checked weekly now, so it is read again and the normal add, or a
  // confirmed swap, takes over. Should that reading fail, what the request said is enough to add it.
  const published = useCallback(async (profileId: string) => {
    const host = found?.host;
    if (!host) return;
    onRequest(host, false);
    const now = await call<WatchCoverage>(`/api/watch/coverage?store=${encodeURIComponent(host)}`).catch(() => null);
    setFound((f) => (f?.host !== host ? f : now?.status === "weekly" ? now : { ...f, status: "weekly", profileId }));
  }, [found?.host, onRequest]);
  const already = found && list.stores.some((s) => s.profileId === found.profileId);
  const full = list.used >= list.limit;
  const kind = found && !already ? requestKindFor(found.status) : null;
  const before = found?.status === "library" ? "This store is in the library, but we don't check it weekly yet." : found?.status === "paused" ? "The weekly check of this store is paused."
    : found?.status === "unavailable" ? WATCH_UNAVAILABLE : "We don't have this store.";

  return (
    <div className="flex flex-col gap-2">
      <form onSubmit={look} className="flex gap-1.5">
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="e.g. store.com"
          aria-label="Store address"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="url"
          maxLength={300}
          className="h-8 min-w-0 flex-1 rounded-lg border bg-background px-2.5 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 touch:h-11 touch:text-[16px]"
        />
        <Button type="submit" variant="outline" disabled={!typed.trim() || looking}>Find store</Button>
      </form>
      {error && <p role="alert" className="text-[12px] text-destructive">{error}</p>}
      {found && (
        <div role="status" className="rounded-xl border bg-card p-4 text-[13px]">
          <p className="font-semibold">{found.status === "unknown" ? found.host : found.brand}</p>
          {already ? (
            <p className="mt-1 text-muted-foreground">You already watch this store.</p>
          ) : kind ? (
            // Not in the library ("index") or in it without weekly checks ("monitor"): one private request (BLIMP-80).
            <WatchAddRequest
              key={`${kind}:${found.host}`}
              store={found.host}
              kind={kind}
              address={kind === "index" ? typed.trim() || found.host : found.host}
              onSaved={(saved) => onRequest(saved.host, saved.status === "requested")}
              onPublished={published}
              className="mt-3"
              fallback={<p className="mt-1 text-muted-foreground">{before}</p>}
            />
          ) : found.status !== "weekly" ? (
            // Paused, or unavailable (blocked or removed by an admin): the sentence alone, no form and no Add to Watch.
            <p className="mt-1 text-muted-foreground">{before}</p>
          ) : (
            <>
              <p className="mt-1 text-muted-foreground">
                Checked weekly{found.view && ` · ${viewLabel(found.view)}`}{found.lastChecked && ` · Last checked ${watchDay(found.lastChecked)}`}
              </p>
              {!full ? (
                <Button className="mt-3" disabled={busy} onClick={() => take()}>Add to Watch</Button>
              ) : swap ? (
                <div className="mt-3 flex flex-col gap-2">
                  <p className="text-pretty">
                    <span className="font-semibold">Swap {swap.brand} for {found.brand}?</span> {swap.brand} leaves your weekly issue. If the swap doesn&apos;t go through, you keep {swap.brand}.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" disabled={busy} onClick={() => take(swap)}>Add to Watch</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setSwap(null)}>Keep {swap.brand}</Button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex flex-col gap-2">
                  <p>{list.limit === 1 ? "Your one place is taken." : `All ${list.limit} places are taken.`} Swap it for:</p>
                  <div className="flex flex-wrap gap-1.5">
                    {list.stores.map((s) => <Button key={s.profileId} size="sm" variant="outline" disabled={busy} onClick={() => setSwap(s)}>{s.brand}</Button>)}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
