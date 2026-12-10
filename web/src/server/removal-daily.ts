// The removal queue's clock (docs/STORE-REMOVAL.md, RM-07), inside the app like the review learner
// (server/learner-daily.ts). Started by instrumentation.ts on every AWS server; every quarter hour each one:
//   * warns when a request has been open 24 hours (half the 48-hour promise): once per request, whichever server
//     gets there first (takedown_requests.warned_at), to REMOVAL_ALERTS_TO by email when that is set and email is
//     on, and always in the log;
//   * closes a request still unverified after 14 days: the store is shown again (migration 0043's trigger lifts
//     the block the request made) and the request is rejected with a note.
// Both are single UPDATEs, so two servers at once do each thing once. Off with REMOVAL_CLOCK=off.

import { database } from "@/server/db";
import { emailConfigured, sendEmail } from "@/server/email";
import { configuredOrigin } from "@/server/site-url";
import { removalWarningEmail, UNVERIFIED_DAYS, WARN_HOURS } from "@/lib/removal";
import { contentChanged } from "@/server/content-version";

const TICK_MS = 15 * 60_000;
const FIRST_LOOK_MS = 3 * 60_000;

declare global {
  var blimpRemovalClock: ReturnType<typeof setInterval> | undefined;
}

export function startRemovalClock(): void {
  if (process.env.REMOVAL_CLOCK === "off" || !process.env.DATABASE_URL) return;
  if (globalThis.blimpRemovalClock) return;
  globalThis.blimpRemovalClock = setInterval(() => void removalTick(), TICK_MS);
  globalThis.blimpRemovalClock.unref?.();
  setTimeout(() => void removalTick(), FIRST_LOOK_MS).unref?.();
}

export type TickOutcome = { warned: string[]; closed: string[] };

/** One look at the queue. Never throws. */
export async function removalTick(now = new Date()): Promise<TickOutcome> {
  const sql = database();
  const out: TickOutcome = { warned: [], closed: [] };
  try {
    const closed = await sql`UPDATE takedown_requests SET status = 'rejected', updated_at = now(),
        staff_note = concat_ws(E'\n', staff_note, ${`Closed automatically: not verified within ${UNVERIFIED_DAYS} days.`}::text)
      WHERE status = 'pending' AND created_at < ${now}::timestamptz - make_interval(days => ${UNVERIFIED_DAYS}::int)
      RETURNING host`;
    out.closed = closed.map((r) => String(r.host));
    if (out.closed.length) {
      console.info(`[removal] closed ${out.closed.length} request(s) not verified within ${UNVERIFIED_DAYS} days: ${out.closed.join(", ")}`);
      contentChanged(sql);
    }

    const due = await sql`UPDATE takedown_requests SET warned_at = now()
      WHERE status IN ('pending', 'verified') AND warned_at IS NULL AND created_at < ${now}::timestamptz - make_interval(hours => ${WARN_HOURS}::int)
      RETURNING host, status, created_at`;
    out.warned = due.map((r) => String(r.host));
    if (due.length) {
      const list = due.map((r) => ({ host: String(r.host), status: String(r.status), hours: Math.floor((now.getTime() - new Date(r.created_at).getTime()) / 3_600_000) }));
      console.error(`[removal] ${list.length} removal request(s) open for ${WARN_HOURS} hours or more: ${list.map((r) => `${r.host} (${r.status}, ${r.hours} h)`).join(", ")}`);
      const to = (process.env.REMOVAL_ALERTS_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (to.length && emailConfigured()) {
        const email = removalWarningEmail(list, `${configuredOrigin() ?? ""}/review/removals`);
        for (const address of to) await sendEmail({ to: address, ...email }).catch((e: unknown) => console.error("[removal] the warning email failed", e instanceof Error ? e.message : e));
      }
    }
  } catch (error) {
    console.error("[removal] the queue's clock failed", error);
  }
  return out;
}
