// Following stores (A/B test tracking brief, "Later": an alert when a followed store starts or ends a test, and a
// section in the weekly digest). What happened to the tests of the stores an account follows, for its alerts (the
// "A/B tests" page's Following tab and the nav's dot) and its emails (lib/follow-email.ts). Pure, so node --test
// loads it (src/server/follows.test.ts): the server (server/follows.ts) reads the tests through the same view and
// display rules as every other A/B test screen, so nothing here can show a price test or a tool's settings.

import type { AbAlert, AbEvent, FollowEmail } from "@/contracts/api";
import type { LibraryRow } from "./ab-tests.ts";

/** The most stores one account follows. */
export const MAX_FOLLOWS = 200;
/** How far back the alerts reach. */
export const ALERT_DAYS = 30;
/** The most alerts listed at once, each with its test. */
export const MAX_ALERTS = 50;
export const FOLLOW_EMAILS: readonly FollowEmail[] = ["weekly", "daily", "off"];

const DAY = 86_400_000;

/** A store's host as the tests are keyed: lower case, less www. */
export const hostKey = (host: string) => host.trim().toLowerCase().replace(/^www\./, "");

/** What happened to a test: it went live, and, once over, it ended. */
export function eventsOf(test: { firstLiveAt: Date; status: "live" | "ended"; endedAt: Date | null }): { kind: AbEvent["kind"]; at: Date }[] {
  const events: { kind: AbEvent["kind"]; at: Date }[] = [{ kind: "started", at: test.firstLiveAt }];
  if (test.status === "ended" && test.endedAt) events.push({ kind: "ended", at: test.endedAt });
  return events;
}

const iso = (e: { kind: AbEvent["kind"]; at: Date }): AbEvent => ({ kind: e.kind, at: e.at.toISOString() });

/**
 * The alerts in the followed stores' tests (library rows of those stores): each test that went live or ended after
 * `since`, by the latest of those, the latest first. Fresh when that came after `seenAt` (all are, before the account
 * first looks). `test` is left null: the server fills it in for a plan with A/B tests.
 */
export function alertsFrom(rows: LibraryRow[], since: Date, seenAt: Date | null): AbAlert[] {
  const found: { at: number; alert: AbAlert }[] = [];
  for (const r of rows) {
    const events = eventsOf(r.test).filter((e) => e.at > since);
    const last = events.at(-1);
    if (!last) continue;
    found.push({
      at: last.at.getTime(),
      alert: {
        testId: r.test.id,
        store: { host: r.store.host, brand: r.store.brand, industry: r.store.industry },
        event: iso(last),
        events: events.map(iso),
        fresh: !seenAt || last.at > seenAt,
        test: null,
      },
    });
  }
  return found
    .sort((a, b) => b.at - a.at || a.alert.store.brand.localeCompare(b.alert.store.brand) || a.alert.testId.localeCompare(b.alert.testId))
    .map((f) => f.alert);
}

/** The window the alerts cover, ending at `now`. */
export const alertsSince = (now: Date) => new Date(now.getTime() - ALERT_DAYS * DAY);

/** How long each email waits for the next. */
const PERIOD: Record<Exclude<FollowEmail, "off">, number> = { weekly: 7 * DAY, daily: DAY };
/** The job runs about once a day: a run this much early still sends. */
const EARLY = 2 * 3_600_000;

/**
 * Whether an account is due its email about the stores it follows, and from when it reaches: from the last one sent
 * (or, for the first, one period back) to now, never further back than the alerts reach (an account that turned the
 * emails back on after months). Due once a period has passed since the last; null when it is not, or the account
 * turned the emails off.
 */
export function emailDue(email: FollowEmail, lastSent: Date | null, now: Date): { since: Date } | null {
  if (email === "off") return null;
  const period = PERIOD[email];
  if (lastSent && now.getTime() - lastSent.getTime() < period - EARLY) return null;
  const from = lastSent ? lastSent.getTime() : now.getTime() - period;
  return { since: new Date(Math.max(from, alertsSince(now).getTime())) };
}

/** The account's choice as stored, anything unknown read as the default. */
export const followEmailOf = (value: unknown): FollowEmail => (FOLLOW_EMAILS.includes(value as FollowEmail) ? (value as FollowEmail) : "weekly");
