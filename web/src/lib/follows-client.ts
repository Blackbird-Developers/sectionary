"use client";

// Following stores, in the browser: the account's follows (GET /api/follows), following a store or stopping
// (PUT/DELETE /api/follows/[host]), what it gets by email about them (PATCH /api/follows), its alerts
// (GET /api/alerts) and how many of those are new, for the nav's dot (?count=1). Each is asked once per page load
// until something changes it; a change tells every part of the page that shows it (the store page's Follow
// button, the A/B tests page's Following tab, the nav).

import { useEffect, useState, useSyncExternalStore } from "react";
import type { Alerts, FollowEmail, Follows, FollowState } from "@/contracts/api";
import { useAccount } from "@/lib/account";
import { API_MODE } from "@/lib/data-source";
import { MAX_FOLLOWS } from "@/lib/follows";

const FOLLOWS_CHANGED = "sectionary:follows";
const NONE: Follows = { items: [], max: MAX_FOLLOWS, email: "weekly" };

type Failure = Error & { status?: number; code?: string };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("content-type", "application/json");
  const res = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw Object.assign(new Error(err?.error ?? `HTTP ${res.status}`), { status: res.status, code: err?.code });
  }
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------- follows

let follows: Promise<Follows> | null = null;

/** The account's follows. Signed out (or the sample, with no database), none. */
export function loadFollows(): Promise<Follows> {
  if (!API_MODE) return Promise.resolve(NONE);
  follows ??= call<Follows>("/api/follows").catch((e: Failure) => {
    if (e.status === 401) return NONE;
    follows = null;
    throw e;
  });
  return follows;
}

const followsChanged = () => {
  follows = null;
  window.dispatchEvent(new Event(FOLLOWS_CHANGED));
};

/** Follows the store at `host` (`on`), or stops. Its alerts come and go with it. */
export async function setFollowing(host: string, on: boolean): Promise<FollowState> {
  const state = await call<FollowState>(`/api/follows/${encodeURIComponent(host)}`, { method: on ? "PUT" : "DELETE" });
  followsChanged();
  refreshUnread();
  return state;
}

/** What the account gets by email about the stores it follows. */
export async function chooseFollowEmail(email: FollowEmail): Promise<FollowEmail> {
  const answer = await call<{ email: FollowEmail }>("/api/follows", { method: "PATCH", body: JSON.stringify({ email }) });
  followsChanged();
  return answer.email;
}

/** The account's follows, kept current: null until they are known. `on` false (signed out) asks nothing. */
export function useFollows(on: boolean): { follows: Follows | null; error: string | null } {
  const [state, setState] = useState<{ follows: Follows | null; error: string | null }>({ follows: null, error: null });
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const load = () =>
      loadFollows().then(
        (f) => alive && setState({ follows: f, error: null }),
        (e: Error) => alive && setState((s) => ({ ...s, error: e.message })),
      );
    load();
    window.addEventListener(FOLLOWS_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(FOLLOWS_CHANGED, load);
    };
  }, [on]);
  return state;
}

// ---------------------------------------------------------------------------- alerts

/** The alerts with the status they came with: 401 signed out, 0 when the request failed. */
export const loadAlerts = (): Promise<{ status: number; data: Alerts | null }> =>
  fetch("/api/alerts", { cache: "no-store" }).then(
    async (r) => ({ status: r.status, data: r.ok ? ((await r.json()) as Alerts) : null }),
    () => ({ status: 0, data: null }),
  );

let unread = 0;
let asking: Promise<void> | null = null;
/** Bumped when the account looks at its alerts, so an answer asked for before that is not shown after it. */
let round = 0;
const listeners = new Set<() => void>();
const setUnread = (n: number) => {
  unread = n;
  for (const l of listeners) l();
};

/** Asks again how many alerts are new; one question at a time, however many parts of the page show the answer. */
function refreshUnread() {
  if (!API_MODE || asking) return;
  const asked = round;
  asking = call<{ unread: number }>("/api/alerts?count=1")
    .then((r) => void (asked === round && setUnread(Math.max(0, Number(r.unread) || 0))), () => undefined)
    .finally(() => (asking = null));
}

const subscribeUnread = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The account has looked at its alerts: the nav's dot goes. */
export async function markAlertsSeen(): Promise<void> {
  await call<{ seenAt: string | null }>("/api/alerts/seen", { method: "POST" });
  round += 1;
  setUnread(0);
}

/** How many of the account's alerts came since it last looked: the nav's dot. 0 signed out. */
export function useUnreadAlerts(): number {
  const signedIn = Boolean(useAccount());
  const count = useSyncExternalStore(subscribeUnread, () => unread, () => 0);
  useEffect(() => {
    if (signedIn) refreshUnread();
  }, [signedIn]);
  return signedIn ? count : 0;
}
