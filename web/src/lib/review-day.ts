// My day, the review team's daily list (migration 0056): the shapes its screen and its server share, and the page's calls.

export type DayTaskKind = "site" | "design" | "second" | "settle";
export type DayTaskStatus = "open" | "blocked" | "done" | "replaced";
export type DaySync = "off" | "none" | "waiting" | "sent" | "attention";

export type DayTask = {
  id: string;
  /** What to do, in words. A first and a second rating say the same: which one it is would hint at the other person's. */
  label: string;
  host: string;
  brand: string;
  status: DayTaskStatus;
  note: string | null;
  href: string;
  /** Seconds spent on it, up to now. */
  seconds: number;
  running: boolean;
  /** The day it was first given, when it was carried over from an earlier one. */
  since: string | null;
};

export type MyDay = {
  date: string;
  tasks: DayTask[];
  done: number;
  total: number;
  seconds: number;
  sync: DaySync;
  seesTeam: boolean;
};

export type TeamDay = {
  date: string;
  people: { name: string; done: number; total: number; blocked: number; carried: number; seconds: number; untimed: number; sync: DaySync }[];
  /** Different stores someone decided on, and what was decided. Never added together: one store can have all four. */
  stores: number;
  verdicts: number;
  firstRatings: number;
  secondRatings: number;
  settled: number;
  /** Second opinions and settlements nobody can take yet. */
  unassigned: number;
};

/** How far back My day's earlier days go. */
export const HISTORY_DAYS = 14;

export type DayHistory = {
  /** Newest first, without the days on which nothing happened. Only the reader's own row unless they may see the team's day. */
  days: { date: string; people: { name: string; done: number; /** Open at the end of that day, and carried over. */ unfinished: number; seconds: number }[] }[];
};

/** A page that has not been heard from for this long is no longer being read: its time stops where it was last heard from. */
export const LEASE_SECONDS = 45;
export const BEAT_SECONDS = 15;
/** With no key, pointer or scroll for this long, the page pauses itself and asks. */
export const IDLE_SECONDS = 120;

export const minutes = (seconds: number) => {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return m ? `${m} min${s ? ` ${s} s` : ""}` : `${s} s`;
};

async function call<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, { cache: "no-store", ...(body && { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error ?? `The server answered ${res.status}.`);
  return answer as T;
}

export const dayApi = {
  mine: () => call<MyDay>("/api/reviews/day"),
  team: () => call<TeamDay>("/api/reviews/day?team=1"),
  history: () => call<DayHistory>("/api/reviews/day?history=1"),
  act: (id: string, action: "start" | "beat" | "pause" | "block", note?: string) => call<MyDay>("/api/reviews/day", { id, action, note }),
};
