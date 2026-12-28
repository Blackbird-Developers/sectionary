// Competitor Watch (W04): one store's dated history, week by week, read from the shared checks. Pure, so node --test
// loads it (src/server/watch-history.test.ts). The shapes here are W04's proposal for the history response W18 serves;
// until that contract is agreed they live here, not in contracts/api.ts.
//
// A week is never left blank: a week with no check at all is a gap, the current week before its check reads as not
// checked yet, and every week says which check is the last one that worked. A gap says no check was run that week,
// never that a check did not work: with the weekly checks off, the job makes no check at all (Art, 28 Dec 2026).
//
// The starting point (agreed 22 Dec, Ben on BLIMP-63, Buna's rule from BLIMP-62): a week a person approved as
// can't-compare because the store itself changed (another address, another view, or too different to compare) is the
// new starting point. Later weeks are compared with it and the last good check moves to it. An empty page never is:
// that is our capture's problem, not the store's, so the last good check stays where it was.

import type { WatchFinding, WatchState, WatchView, WatchedStore } from "../contracts/api.ts";
import { nextWeek, problemNote, WATCH_UNAVAILABLE, watchDay, watchState, type CheckRow } from "./watch.ts";

export type WatchHistoryWeek = {
  /** The Monday the week starts on. */
  week: string;
  state: WatchState;
  /** One plain sentence saying what the week came to. */
  note: string;
  /** When the page was looked at, for a week that was checked. */
  checkedAt: string | null;
  /** The newest approved check before this week that could be compared: what the reader can still rely on. */
  lastGood: string | null;
  /** No check exists for this week at all, as opposed to one that ran and failed. */
  gap: boolean;
  /** A can't-compare week a person approved as the new starting point: later weeks are compared with it. */
  restart: boolean;
  /** Approved changes, only for a changed week. */
  findings: WatchFinding[];
  /** How many changes shown here before were withdrawn after review. Their words are not kept on the page. */
  withdrawn: number;
};

/** The history of one store the account watches, the newest week first. */
export type WatchHistory = {
  profileId: string;
  host: string;
  brand: string;
  view: WatchView;
  status: WatchedStore["status"];
  /** The newest approved check of all. */
  lastGood: string | null;
  weeks: WatchHistoryWeek[];
};

/** One weekly check as the database keeps it, with its approved findings and how many were withdrawn. */
export type HistoryCheck = Omit<CheckRow, "lastChecked" | "findings" | "withdrawn"> & {
  week: string;
  findings: WatchFinding[];
  withdrawn: number;
};

/** The most weeks one history shows. */
export const HISTORY_WEEKS = 26;

/** Why a can't-compare check may start afresh: the store changed. Anything else, an empty page above all, never does. */
export const NEW_START_PROBLEMS: readonly string[] = ["other-address", "other-view", "too-different"];

/** An approved check we couldn't compare that is the store's new starting point. */
export const isRestart = (c: Pick<HistoryCheck, "state" | "checkedAt" | "outcome" | "problem">) =>
  c.state === "approved" && Boolean(c.checkedAt) && c.outcome === "not-comparable" && NEW_START_PROBLEMS.includes(c.problem ?? "");

const prevWeek = (week: string) => new Date(new Date(`${week}T00:00:00Z`).getTime() - 7 * 86_400_000).toISOString().slice(0, 10);

export function historyNote(w: Pick<WatchHistoryWeek, "state" | "gap" | "lastGood" | "withdrawn" | "findings" | "restart">, problem: string | null): string {
  const last = w.lastGood ? ` The last check that worked was on ${watchDay(w.lastGood)}.` : " No earlier check has worked yet.";
  switch (w.state) {
    case "baseline": return "First check. Later weeks are compared with this one.";
    case "changed": return w.findings.length === 1 ? "One change a person checked." : `${w.findings.length} changes a person checked.`;
    case "quiet": return w.withdrawn > 0 ? "Checked. A change shown here before was withdrawn after review, and nothing else material changed." : "Checked. Nothing material changed.";
    case "pending": return `Checked, and waiting for a person to review it.${last}`;
    case "waiting": return `Not checked yet this week.${last}`;
    case "missed": return `${w.gap ? "No check was run this week." : `The check did not work. ${problemNote(problem)}`}${last}`;
    case "unsure": return w.restart
      ? `Checked, and a person approved it as the new starting point. ${problemNote(problem)} Later weeks are compared with this one.`
      : `Checked, but we can't compare it fairly with the week before. ${problemNote(problem)} ${w.lastGood ? `The last good check stays on ${watchDay(w.lastGood)}.` : "No earlier check has worked yet."}`;
    case "paused": return `The weekly check was paused.${last}`;
    case "unavailable": return WATCH_UNAVAILABLE;
  }
}

/**
 * The weeks from the store's first check to `current`, the newest first, at most HISTORY_WEEKS. `checks` may come in
 * any order. A week before `current` with no check is a gap; `current` itself with none is not checked yet.
 */
export function historyWeeks(checks: HistoryCheck[], current: string, profile: CheckRow["profile"] = "active"): WatchHistoryWeek[] {
  if (!checks.length) return [];
  const byWeek = new Map(checks.map((c) => [c.week, c]));
  const first = [...byWeek.keys()].sort()[0];
  const weeks: string[] = [];
  for (let w = current; w >= first && weeks.length < HISTORY_WEEKS; w = prevWeek(w)) weeks.push(w);
  // The last good check before each week, from the oldest checks this history goes back to.
  const approved = checks.filter(isGood).sort((a, b) => a.week.localeCompare(b.week));
  const goodBefore = (week: string) => approved.filter((c) => c.week < week).at(-1)?.checkedAt ?? null;

  return weeks.map((week) => {
    const c = byWeek.get(week);
    const lastGood = goodBefore(week);
    if (!c) {
      const state: WatchState = week === current ? (profile === "paused" ? "paused" : "waiting") : profile === "paused" ? "paused" : "missed";
      const w = { week, state, lastGood, gap: state === "missed", restart: false, findings: [], withdrawn: 0, checkedAt: null };
      return { ...w, note: historyNote(w, null) };
    }
    const state = watchState({ ...c, lastChecked: lastGood, findings: c.findings.length, withdrawn: c.withdrawn });
    const checked = state === "baseline" || state === "changed" || state === "quiet" || state === "unsure" || state === "pending";
    const w = { week, state, lastGood, gap: false, restart: state === "unsure" && isRestart(c), findings: state === "changed" ? c.findings : [], withdrawn: c.withdrawn, checkedAt: checked ? c.checkedAt : null };
    return { ...w, note: historyNote(w, c.problem) };
  });
}

/** A check the reader can rely on: approved, and either compared with the week before or a new starting point. */
const isGood = (c: Pick<HistoryCheck, "state" | "checkedAt" | "outcome" | "problem">) =>
  c.state === "approved" && Boolean(c.checkedAt) && (c.outcome !== "not-comparable" || isRestart(c));

/** The newest check in a history the reader can rely on, or null. */
export const lastGoodOf = (checks: Pick<HistoryCheck, "state" | "checkedAt" | "week" | "outcome" | "problem">[]) =>
  checks.filter(isGood).sort((a, b) => b.week.localeCompare(a.week))[0]?.checkedAt ?? null;

/** How many of the newest weeks in a row did not work: what a history leads with when it is more than none. */
export function missedRun(weeks: Pick<WatchHistoryWeek, "state">[]): number {
  let n = 0;
  for (const w of weeks) {
    if (w.state === "waiting") continue;
    if (w.state !== "missed") break;
    n++;
  }
  return n;
}

/** The newest weeks in a row with no result, told apart: weeks no check was run in (gaps) and checks that did not work. */
export function missedSplit(weeks: Pick<WatchHistoryWeek, "state" | "gap">[]): { notRun: number; failed: number } {
  let notRun = 0, failed = 0;
  for (const w of weeks) {
    if (w.state === "waiting") continue;
    if (w.state !== "missed") break;
    if (w.gap) notRun++;
    else failed++;
  }
  return { notRun, failed };
}

/** The week the next check falls in, after the newest week of a history. */
export const retryWeek = (weeks: Pick<WatchHistoryWeek, "week" | "state">[]) =>
  weeks[0] ? (weeks[0].state === "waiting" ? weeks[0].week : nextWeek(weeks[0].week)) : null;

/** The week whose check is the last one the reader can rely on, when the history still goes back to it. */
export const lastGoodWeek = (h: Pick<WatchHistory, "lastGood" | "weeks">) =>
  (h.lastGood && h.weeks.find((w) => w.checkedAt === h.lastGood)?.week) || null;

/** The week a history opens on: the last check that worked, since that is what can be relied on; failing that, the newest. */
export const openingWeek = (h: Pick<WatchHistory, "lastGood" | "weeks">) => lastGoodWeek(h) ?? h.weeks[0]?.week ?? null;

export type HistoryStatus = {
  /** "behind": a newest check did not work. "current": the newest week is the last good check. "plain": neither. */
  tone: "behind" | "current" | "plain";
  /** What can be relied on, in one sentence. */
  lead: string;
  /** What is not known, or what happens next. Empty when there is nothing to add. */
  rest: string;
};

/** What a history leads with, in two sentences: what can be relied on, then what is not known. Null for one with no weeks. */
export function historyStatus(h: Pick<WatchHistory, "lastGood" | "weeks" | "status">): HistoryStatus | null {
  const newest = h.weeks[0];
  if (!newest) return null;
  const { notRun, failed } = missedSplit(h.weeks);
  const missed = notRun + failed;
  const retry = retryWeek(h.weeks);
  const rely = h.lastGood ? `You can rely on the check from ${watchDay(h.lastGood)}.` : "No check of this store has worked yet, so there is nothing to rely on.";
  // Weeks no check was run in say so, and promise no next try: when the checks start again is not the history's to say.
  if (missed > 0 && !failed) {
    return { tone: "plain", lead: rely, rest: `No check was run ${notRun === 1 ? "in the newest week" : `in the last ${notRun} weeks`}, so we don't know what changed since. A week without a check is never a quiet one.` };
  }
  if (missed > 0 && notRun) {
    return {
      tone: "behind", lead: rely,
      rest: `The last ${missed} weeks have no result: no check was run in ${notRun === 1 ? "one" : notRun} and ${failed === 1 ? "one check" : `${failed} checks`} did not work, so we don't know what changed since. A week without a result is never a quiet one.`,
    };
  }
  if (missed > 0) {
    return {
      tone: "behind", lead: rely,
      rest: `${missed === 1 ? "The newest check did not work" : `The last ${missed} checks did not work`}, so we don't know what changed since.${
        retry && h.status === "checked-weekly" ? ` We try again in the week of ${watchDay(retry)}.` : ""} A missed week is never a quiet one.`,
    };
  }
  const NEXT: Partial<Record<WatchState, string>> = {
    waiting: "This week has not been checked yet.",
    pending: "A newer check is waiting for a person to review it.",
    unsure: "The newest check could not be compared fairly with the one before.",
    paused: "The weekly check is paused.",
  };
  if (h.lastGood && newest.checkedAt === h.lastGood) return { tone: "current", lead: `Up to date. The newest check is from ${watchDay(h.lastGood)}.`, rest: "" };
  return { tone: "plain", lead: rely, rest: NEXT[newest.state] ?? "" };
}
