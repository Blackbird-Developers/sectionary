"use client";

// "Add to Watch" for a store Blimp does not check weekly (BLIMP-80): Art's form (watch-indexing-request.tsx, draft #198)
// wired to the account's request for that store on Buna's routes (BLIMP-79):
//   GET  /api/watch/requests?store=   how this account's request stands: { host, status, kind, declineReason, profileId }
//   POST /api/watch/requests {store}  saves it, and answers the same; the server decides the kind and checks the store again
// The request lives on the server, so a reload shows the same screen and a second press never asks twice. With
// WATCH_REQUESTS off the routes answer 404: then the page keeps what it said before (`fallback`).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { WatchIndexingRequest, type IndexingStatus } from "@/components/watch-indexing-request";
import { useAccount } from "@/lib/account";
import { WATCH_UNAVAILABLE } from "@/lib/watch";
import type { WatchRequest, WatchRequestKind } from "@/lib/watch-requests";
import { cn } from "@/lib/utils";

/**
 * Why a save did not go through. Only "unavailable" changes what the customer sees (the sentence, and no form); the
 * rest leave Art's form to say "We couldn't save your request. Please try again." and never confirm anything.
 * "full" is the server's 409 WATCH_REQUESTS_FULL (20 open requests): its customer wording is still Art's call.
 */
export type NotSavedReason = "unavailable" | "full" | "address" | "failed";
export class WatchRequestNotSaved extends Error {
  constructor(readonly reason: NotSavedReason) {
    super(`not saved: ${reason}`);
  }
}

/** Saves the account's request for `store`: the server's answer, or WatchRequestNotSaved when nothing was saved. */
export async function saveWatchRequest(store: string): Promise<WatchRequest> {
  const res = await fetch("/api/watch/requests", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ store }), cache: "no-store" }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as (WatchRequest & { code?: string }) | null;
  if (res?.ok && body?.status) return body;
  if (res?.status === 409 && body?.code === "WATCH_UNAVAILABLE") throw new WatchRequestNotSaved("unavailable");
  if (res?.status === 409 && body?.code === "WATCH_REQUESTS_FULL") throw new WatchRequestNotSaved("full");
  if (res?.status === 400) throw new WatchRequestNotSaved("address");
  throw new WatchRequestNotSaved("failed");
}

type Got = WatchRequest | "off";

/**
 * The account's request for `store` ("loading" until the server answers, "off" when the request routes are off or
 * did not answer), and the save that updates it. Kept with the account and store it answers: an answer that comes
 * back after either changed, a late save included, is dropped.
 */
export function useWatchRequest(store: string | null) {
  const account = useAccount();
  const key = `${account?.id ?? "signed-in"}\n${store ?? ""}`;
  const [got, setGot] = useState<{ key: string; value: Got } | null>(null);
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
  });
  useEffect(() => {
    if (!store) return;
    let alive = true;
    fetch(`/api/watch/requests?store=${encodeURIComponent(store)}`, { cache: "no-store" })
      .then(async (res): Promise<Got> => (res.ok ? ((await res.json()) as WatchRequest) : "off"))
      .catch((): Got => "off")
      .then((value) => alive && setGot({ key, value }));
    return () => {
      alive = false;
    };
  }, [key, store]);
  const save = useCallback(async (address: string) => {
    const asked = key;
    try {
      const saved = await saveWatchRequest(address);
      // The field can name another store than the one looked up: that one's answer is not this screen's.
      if (current.current === asked && saved.host === store) setGot({ key: asked, value: saved });
      return saved;
    } catch (e) {
      // Blocked or removed since the lookup: nothing was saved, and from now on there is only the sentence.
      if (e instanceof WatchRequestNotSaved && e.reason === "unavailable" && current.current === asked && store) {
        setGot({ key: asked, value: { host: store, status: "unavailable", kind: null, declineReason: null, profileId: null } });
      }
      throw e;
    }
  }, [key, store]);
  const state: Got | "loading" = got && got.key === key ? got.value : "loading";
  return { state, save };
}

/** "This store is currently unavailable." and nothing else. Moved to when a save just found it so. */
export function WatchUnavailable({ focus, className }: { focus?: boolean; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  return (
    <p ref={ref} role="status" tabIndex={-1} className={cn("text-muted-foreground outline-none", className)}>
      {WATCH_UNAVAILABLE}
    </p>
  );
}

/**
 * Art's form for one store and case. `address`: what the customer typed (a store that is not in the library; the field
 * can correct it) or the store's own address (a library store; no field). `fallback` is drawn when the request routes
 * are off. `onPublished` hands a published store to the page's own add or swap; a store paused since says so.
 */
export function WatchAddRequest({ store, kind, address, onSaved, onPublished, fallback, className }: {
  store: string; kind: WatchRequestKind; address: string; onSaved?: (saved: WatchRequest) => void; onPublished?: (profileId: string) => void; fallback?: ReactNode; className?: string;
}) {
  const account = useAccount();
  const { state, save } = useWatchRequest(store);
  const [tried, setTried] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  // Saved a moment ago: once "… Requested" is on screen, the keyboard and a screen reader move to it. Checked after every
  // render, as the server's answer and the form's own "saved" land in the same one and the form never gets to move it.
  const focusSaved = useRef(false);
  useEffect(() => {
    const line = focusSaved.current ? wrap.current?.querySelector<HTMLElement>("[role=status]") : null;
    if (!line) return;
    focusSaved.current = false;
    line.focus();
  });
  const published = state !== "loading" && state !== "off" && state.status === "published" ? state.profileId : undefined;
  useEffect(() => {
    if (published) onPublished?.(published);
  }, [published, onPublished]);
  if (state === "loading") return null;
  if (state === "off") return <>{fallback}</>;
  if (state.status === "unavailable") return <WatchUnavailable focus={tried} className={cn("mt-1", className)} />;
  if (state.status === "published") {
    return published ? null : <p className={cn("mt-1 text-muted-foreground", className)}>The weekly check of this store is paused.</p>;
  }
  return (
    // `contents`: no box of its own, only somewhere to find "… Requested" in.
    <div ref={wrap} className="contents">
      <WatchIndexingRequest
        accountKey={account?.id ?? "signed-in"}
        address={address}
        kind={state.kind ?? kind}
        status={state.status as IndexingStatus}
        declineReason={state.declineReason ?? undefined}
        onSave={async (typed) => {
          setTried(true);
          // Saved first, then told: `onSaved?.(await save(typed))` would skip the save itself when there is no onSaved.
          const saved = await save(typed);
          focusSaved.current = true;
          onSaved?.(saved);
        }}
        className={className}
      />
    </div>
  );
}
