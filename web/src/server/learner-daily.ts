// The review learner, once a day, inside the app (lib/learner.ts says what it learns).
//
// Started by instrumentation.ts on every AWS server. Every half hour each server asks for today's
// run (UTC), from LEARNER_HOUR_UTC on (default 5, before the team's day). The database hands the
// day to one server only (claimDailyRun), so however many servers run, the learner runs once a day.
// A day with nothing new to learn from costs nothing: the model is only asked about new decisions.
//
// Off with LEARNER_DAILY=off, and without ANTHROPIC_API_KEY. LEARN_MODEL, LEARN_MAX_COST_USD and
// LEARN_MAX_DECISIONS as for npm run learn.

import { database } from "@/server/db";
import { claimDailyRun, runLearner } from "@/server/learner-run";

const TICK_MS = 30 * 60_000;
/** The first look, a while after a server starts, so a deploy's warm-up goes first. */
const FIRST_LOOK_MS = 5 * 60_000;

declare global {
  // On globalThis: one timer per server, however often Next.js loads this module.
  var blimpLearnerTimer: ReturnType<typeof setInterval> | undefined;
}

export function startDailyLearner(): void {
  if (process.env.LEARNER_DAILY === "off" || !process.env.ANTHROPIC_API_KEY || !process.env.DATABASE_URL) return;
  if (globalThis.blimpLearnerTimer) return;
  globalThis.blimpLearnerTimer = setInterval(() => void learnToday(), TICK_MS);
  setTimeout(() => void learnToday(), FIRST_LOOK_MS);
}

let busy = false;

/** Today's run, if it is time, this server gets the day, and no run is going here already. */
export async function learnToday(now = new Date()): Promise<void> {
  const hour = Number(process.env.LEARNER_HOUR_UTC ?? 5);
  if (busy || now.getUTCHours() < hour) return;
  busy = true;
  try {
    const sql = database();
    const runId = await claimDailyRun(sql);
    if (!runId) return;
    const result = await runLearner(sql, { trigger: "daily", runId, log: (line) => console.log(`[learner] ${line}`) });
    console.log(`[learner] daily run ${result.status}: ${result.read} decisions, $${result.usd.toFixed(2)}`);
  } catch (error) {
    // A database fault before the run started: tried again at the next tick.
    console.error("[learner] daily run could not start:", (error as Error).message);
  } finally {
    busy = false;
  }
}
