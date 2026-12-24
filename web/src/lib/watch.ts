// Competitor Watch (migration 60): its weeks, limits, goals and the words for what a week's check came to. Pure, so
// node --test loads it (src/server/watch.test.ts) and the weekly job (platform/src/watch-run.ts) shares the week.

import type { WatchAnswer, WatchGoal, WatchIssueStore, WatchState } from "../contracts/api.ts";

/** How many stores a plan may watch at once. The trial counts as Pro. */
export const WATCH_SLOTS = { free: 1, paid: 5 } as const;

/** The goals an account can watch for. The first is what a new one gets. */
export const WATCH_GOALS: readonly { value: WatchGoal; label: string }[] = [{ value: "increase-paid-subscriptions", label: "Increase paid subscriptions" }];
export const DEFAULT_GOAL: WatchGoal = WATCH_GOALS[0].value;
/**
 * All a customer is told of a store that may not be asked for or watched: it is blocked, or a Blimp admin removed it.
 * The lookup and the save both say it, and neither says why.
 */
export const WATCH_UNAVAILABLE = "This store is currently unavailable.";
/**
 * In sites.sources: a store Blimp has only because Watch checks it (server/watch-admit.ts). It is on none of the
 * site's lists until a capture of it goes live, and the word is never sent out (server/sites.ts): either would tell
 * everyone that someone asked for the store.
 */
export const WATCH_SOURCE = "watch";
export const isWatchGoal = (v: unknown): v is WatchGoal => WATCH_GOALS.some((g) => g.value === v);

export const WATCH_ANSWERS: readonly { value: WatchAnswer; label: string }[] = [
  { value: "save", label: "Save idea" },
  { value: "tested", label: "Tested" },
  { value: "pass", label: "Pass" },
  { value: "report-error", label: "Report an error" },
];
export const isWatchAnswer = (v: unknown): v is WatchAnswer => WATCH_ANSWERS.some((a) => a.value === v);

const DAY = 86_400_000;
/** The Monday (UTC) of the week `at` falls in, as a date: "2026-12-14". */
export function weekOf(at: Date): string {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}
export const nextWeek = (week: string) => new Date(new Date(`${week}T00:00:00Z`).getTime() + 7 * DAY).toISOString().slice(0, 10);
/** Whether `v` is a Monday written as a date. */
export function isWeek(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const at = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v && at.getUTCDay() === 1;
}

export const watchDay = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const MARKETS: Record<string, string> = { IE: "Ireland", GB: "the United Kingdom", US: "the United States" };
/** How the page was looked at, always shown beside what was seen: "Desktop, from Ireland". */
export const viewLabel = (view: { market: string; viewport: string }) =>
  `${view.viewport === "mobile" ? "Phone" : "Desktop"}, from ${MARKETS[view.market] ?? view.market}`;

/** Why a check did not work, for the account. Anything else the job wrote down is ours to read, not theirs. */
const PROBLEM: Record<string, string> = {
  timeout: "The page did not finish loading.",
  blocked: "The store did not let us open the page.",
  "not-found": "The page was not there.",
  "other-address": "The address now leads to another page.",
  "other-view": "The page was looked at in another way than last time.",
  "empty-page": "We could not read enough of the page.",
  "too-different": "Too much of the page was different to compare it fairly.",
  paused: "The weekly check of this store was paused.",
  review: "It did not pass our review.",
};
export const problemNote = (problem: string | null) => (problem && PROBLEM[problem]) || "Something went wrong on our side.";

export type CheckRow = {
  /** Whether the store may be shown at all (watch_allowed), and how its weekly check stands. */
  allowed: boolean;
  profile: "new" | "active" | "paused" | "unavailable";
  state: "queued" | "running" | "in-review" | "approved" | "rejected" | "missed" | null;
  outcome: "baseline" | "changed" | "unchanged" | "not-comparable" | null;
  problem: string | null;
  checkedAt: string | null;
  lastChecked: string | null;
  /** Approved findings, and how many a reviewer withdrew after approving. */
  findings: number;
  withdrawn: number;
};

/** What a store's week came to. A check nobody has approved never shows what it saw. */
export function watchState(r: CheckRow): WatchState {
  if (!r.allowed || r.profile === "unavailable") return "unavailable";
  if (r.state === "approved") {
    if (r.outcome === "changed") return r.findings > 0 ? "changed" : "quiet";
    return r.outcome === "baseline" ? "baseline" : r.outcome === "not-comparable" ? "unsure" : "quiet";
  }
  if (r.state === "in-review") return "pending";
  if (r.state === "missed" || r.state === "rejected") return "missed";
  return r.profile === "paused" ? "paused" : "waiting";
}

export function watchNote(state: WatchState, r: CheckRow, week: string): string {
  const last = r.lastChecked ? ` The last check that worked was on ${watchDay(r.lastChecked)}.` : " No earlier check has worked yet.";
  const next = `The next check is in the week of ${watchDay(nextWeek(week))}.`;
  switch (state) {
    case "baseline": return `First check. There is nothing to compare with yet. ${next}`;
    case "changed": return r.findings === 1 ? "One change a person checked." : `${r.findings} changes a person checked.`;
    case "quiet": return r.withdrawn > 0 ? "Checked. An earlier change here was withdrawn after review, and nothing else material changed." : "Checked. Nothing material changed.";
    case "pending": return `Checked, and waiting for a person to review it. It will appear here once approved.${last}`;
    case "waiting": return `Not checked yet this week.${last}`;
    case "missed": return `This week's check did not work. ${problemNote(r.state === "rejected" ? "review" : r.problem)}${last} ${next}`;
    case "unsure": return `Checked, but we can't say what changed. ${problemNote(r.problem)} Hold off on acting on this store. ${next}`;
    case "paused": return `The weekly check of this store is paused.${last}`;
    case "unavailable": return WATCH_UNAVAILABLE;
  }
}

const CHECKED: readonly WatchState[] = ["baseline", "changed", "quiet", "unsure"];
export const wasChecked = (s: WatchState) => CHECKED.includes(s);

/**
 * The issue's headline. A quiet week, a missed one and one still in review never read the same. `withdrawn`: a change was
 * in it and was taken back after review, which is no quiet week either: that comes only from checks that found nothing.
 * A store that was missed, paused or is unavailable is named before anything that reads as unchanged. "Unavailable" is
 * how the store stands now, so the headline does not say whether it was checked that week.
 */
export function issueTitle(items: Pick<WatchIssueStore, "state" | "findings">[], withdrawn = false): string {
  const of = (s: WatchState) => items.filter((i) => i.state === s).length;
  const stores = (n: number) => (n === 1 ? "1 store" : `${n} stores`);
  const changes = items.reduce((n, i) => n + (i.state === "changed" ? i.findings.length : 0), 0);
  if (!items.length) return "No stores were watched this week";
  if (changes) return `${changes === 1 ? "1 change" : `${changes} changes`} at ${stores(of("changed"))}`;
  if (of("missed") === items.length) return "We could not check your stores this week";
  const your = items.length === 1 ? "Your store" : "Your stores", are = (n: number, was = false) => (n === 1 ? (was ? "was" : "is") : was ? "were" : "are");
  if (of("paused") === items.length) return `${your} ${are(items.length, true)} not checked this week`;
  if (of("unavailable") === items.length) return `${your} ${are(items.length)} currently unavailable`;
  if (of("missed") + of("paused") + of("unavailable") === items.length) return "No results for your stores this week";
  if (of("pending")) return `${stores(of("pending"))} waiting for review`;
  if (of("waiting")) return "This week's checks are not finished";
  if (of("missed")) return `${stores(of("missed"))} could not be checked`;
  if (of("paused")) return `${stores(of("paused"))} ${are(of("paused"), true)} not checked`;
  if (of("unavailable")) return `${stores(of("unavailable"))} ${are(of("unavailable"))} currently unavailable`;
  if (of("baseline") === items.length) return "First check done";
  if (of("unsure")) return "Not enough to go on this week";
  if (!withdrawn && of("quiet") + of("baseline") === items.length) return "A quiet week";
  return "No changes to report";
}
