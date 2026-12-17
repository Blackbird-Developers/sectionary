// My day's morning run, inside the app, like the review learner's (learner-daily.ts).
//
// Started by instrumentation.ts on every AWS server. Every half hour while the team is at work (atWork: weekdays from
// 06:00 to 20:00 in Belgrade, the days off listed there left out) it makes the day's list. The first run of the day does the
// work; the others only fill gaps, so a server that was down at six puts itself right. Servers
// take turns on a lock, and a second one finds nothing left to give out.
//
// It also deletes review times past their 12 months, on any day. Off unless REVIEW_DAY is "on".

import { database } from "@/server/db";
import { tellSettlers } from "@/server/review-day-notice";
import { atWork, dayOn, forgetTimes, planDay } from "@/server/review-day-store";

const TICK_MS = 30 * 60_000;
/** The first look, a while after a server starts, so a deploy's warm-up goes first. */
const FIRST_LOOK_MS = 3 * 60_000;

declare global {
  // On globalThis: one timer per server, however often Next.js loads this module.
  var blimpReviewDayTimer: ReturnType<typeof setInterval> | undefined;
}

export function startReviewDay(): void {
  if (!dayOn() || globalThis.blimpReviewDayTimer) return;
  globalThis.blimpReviewDayTimer = setInterval(() => void runReviewDay(), TICK_MS);
  setTimeout(() => void runReviewDay(), FIRST_LOOK_MS);
}

let busy = false;

/** One look. Each half stands alone: trouble with one is logged, tried again at the next look, and never stops the other. */
export async function runReviewDay(now = new Date()): Promise<void> {
  if (!dayOn() || busy) return;
  busy = true;
  try {
    const sql = database();
    try {
      const gone = await forgetTimes(sql);
      if (gone) console.log(`[review day] ${gone} review times past 12 months deleted`);
    } catch (error) {
      console.error("[review day] old times could not be deleted:", (error as Error).message);
    }
    if (!atWork(now)) return;
    const { date, given, carried, settle } = await sql.begin((tx) => planDay(tx));
    if (given || carried) console.log(`[review day] ${date}: ${given} given out, ${carried} carried over`);
    await tellSettlers(settle);
  } catch (error) {
    console.error("[review day] today's list could not be made:", (error as Error).message);
  } finally {
    busy = false;
  }
}
