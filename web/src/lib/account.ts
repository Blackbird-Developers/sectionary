"use client";

import { useEffect, useState } from "react";
import type { AccountResponse, Feature, Plan } from "@/contracts/api";
import { API_MODE } from "@/lib/data-source";

let cached: Promise<AccountResponse> | null = null;

/** Pauses before each retry of /api/account, in ms. */
const RETRIES_MS = [500, 1_500, 3_000];

/**
 * When /api/account cannot answer (the database is down or its pool was
 * dropped, 23 Nov 2026), the viewer is unknown: shown as signed out with the
 * gates on, so nothing paid opens. Before, a failed answer read as
 * { account: null } with no `gates`, which every check took as "gates off":
 * Free and signed-out viewers saw Pro until they reloaded, and signed-in ones
 * looked signed out.
 */
const UNKNOWN: AccountResponse = { account: null, gates: true, features: [] };

async function fetchAccount(): Promise<AccountResponse> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const r = await fetch("/api/account", { cache: "no-store" });
      if (r.ok) return (await r.json()) as AccountResponse;
      if (r.status < 500) return UNKNOWN; // not something a retry fixes
    } catch {
      // Offline or the connection dropped: retry.
    }
    if (attempt >= RETRIES_MS.length) return UNKNOWN;
    await new Promise((resolve) => setTimeout(resolve, RETRIES_MS[attempt]));
  }
}

function load(): Promise<AccountResponse> {
  const as = devAs();
  if (as) return (cached ??= Promise.resolve(devAccount(as)));
  if (!cached) {
    const pending = fetchAccount();
    cached = pending;
    // Only a real answer is kept for the page: after a failure the next screen asks again.
    void pending.then((res) => { if (res === UNKNOWN && cached === pending) cached = null; });
  }
  return cached;
}

/**
 * Development only: the plan switch (DevPlanSwitch, bottom right) stands in
 * for the account, so the signed-out, trial and Free screens can be seen
 * without a database or a sign-in, with the gates on. The UI only: the API
 * still answers as it is configured. Never set in a production build.
 */
export type DevAs = "out" | "trial" | "free";
export const DEV_AS_KEY = "sx-dev-as";
/** The Free count under the switch: { day, ids } for today (UTC). */
export const DEV_VIEWS_KEY = "sx-dev-views";

export function devAs(): DevAs | null {
  if (process.env.NODE_ENV !== "development" || typeof window === "undefined") return null;
  try {
    const v = localStorage.getItem(DEV_AS_KEY);
    return v === "out" || v === "trial" || v === "free" ? v : null;
  } catch {
    return null;
  }
}

/** Mirrors can() in server/plans.ts with the gates on: Free and signed out get only "open" (signed out not even that). */
const DEV_PRO: Feature[] = ["open", "brief", "history", "boards", "filters", "copy-image", "source-link", "full-images", "ab-tests"];
export const DEV_DAILY_VIEWS = 3;

function devAccount(as: DevAs): AccountResponse {
  if (as === "out") return { account: null, gates: true, features: [] };
  const trial = as === "trial";
  return {
    account: {
      id: "dev",
      email: `${as}@localhost`,
      plan: "free",
      planStatus: null,
      seats: 1,
      renewsAt: null,
      cancelAt: null,
      trialEndsAt: new Date(Date.now() + (trial ? 5 : -2) * 86_400_000).toISOString(),
      access: trial ? "pro" : "free",
      twoStep: false,
      onboarded: true,
      name: null,
      avatarUrl: null,
    },
    views: { used: 0, limit: trial ? null : DEV_DAILY_VIEWS },
    gates: true,
    features: trial ? DEV_PRO : ["open"],
  };
}

function useAccountResponse(): AccountResponse | undefined {
  const [res, setRes] = useState<AccountResponse | undefined>(API_MODE ? undefined : { account: null, gates: false });
  useEffect(() => {
    if (!API_MODE && !devAs()) return;
    let alive = true;
    load().then((r) => alive && setRes(r));
    return () => {
      alive = false;
    };
  }, []);
  return res;
}

/** The signed-in account (or null), fetched once per page load. Undefined while loading; null in sample mode. */
export function useAccount(): AccountResponse["account"] | undefined {
  const res = useAccountResponse();
  return res === undefined ? undefined : (res.account ?? null);
}

/** Staff see the review controls (users.is_staff). Only what to show: every review route checks again on the server. */
export const useIsStaff = (): boolean => useAccount()?.staff === true;

/** The account is in the Watch pilot and Watch is on: show the Watch menu entry and a store's Watch action. Only what to show: every Watch page and route checks again on the server. */
export const useCanWatch = (): boolean => useAccount()?.watch === true;

export type Access = {
  /** False until /api/account answers. Until then everything reads as allowed, so Pro never sees a lock flash. */
  ready: boolean;
  signedIn: boolean;
  /** PLAN_GATES is on: locks apply. */
  gates: boolean;
  can: (feature: Feature) => boolean;
  /** Set while the seven-day Pro trial runs (and after, for "trial ended"). */
  trialEndsAt: string | null;
  onTrial: boolean;
  plan: Plan;
  /** Blocks this account may open in full today (Free after the trial); null without a cap or signed out. */
  dailyViews: number | null;
};

/** What this viewer may use (plan, trial, signed out), from the same one request as useAccount. */
export function useAccess(): Access {
  const res = useAccountResponse();
  const account = res?.account ?? null;
  const gates = Boolean(res?.gates);
  const features = new Set(res?.features ?? []);
  const onTrial = Boolean(account && account.plan === "free" && account.access === "pro");
  return {
    ready: res !== undefined,
    signedIn: Boolean(account),
    gates,
    can: (feature) => res === undefined || !gates || features.has(feature),
    trialEndsAt: account?.trialEndsAt ?? null,
    onTrial,
    plan: account?.plan ?? "free",
    dailyViews: res?.views?.limit ?? null,
  };
}

/**
 * Signed out, or Free once the trial ends (gates on): the wall, Sites and Flows
 * show blurred previews. A block opened in the detail view is shown in full,
 * and that is what the daily cap counts.
 */
export const usePreviewOnly = () => !useAccess().can("full-images");

/** The blur a preview gets, on the image itself (its frame clips the scale). */
export const PREVIEW_BLUR = "scale-105 blur-[6px]";

/** Board and view errors that mean "sign in" or "upgrade", from the API's error code. */
export type Gate = "SIGN_IN_REQUIRED" | "PLAN_REQUIRED";
export const gateOf = (error: unknown): Gate | null => {
  const code = (error as { code?: string } | null)?.code;
  return code === "SIGN_IN_REQUIRED" || code === "PLAN_REQUIRED" ? code : null;
};
