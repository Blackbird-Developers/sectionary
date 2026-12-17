// The email about the stores each account follows, for the job that sends it (scripts/follow-emails.mts): who is
// due one now (lib/follows.ts emailDue: weekly or daily, from the last one sent), and what it says
// (lib/follow-email.ts), from the account's alerts as the Following tab reads them (server/follows.ts), with what
// its plan shows. An account with nothing new gets nothing, and stays due until there is news. Nothing is sent from
// here: the job sends, then `markFollowEmailSent` records it, so the next one reaches back to then.

import type { FollowEmail } from "@/contracts/api";
import { database } from "@/server/db";
import { userById } from "@/server/accounts";
import { findAlerts } from "@/server/follows";
import { accessOf, can } from "@/server/plans";
import { unsubscribeEndpoint, unsubscribePage } from "@/server/unsubscribe";
import { composeFollowEmail, type FollowEmailMessage } from "@/lib/follow-email";
import { emailDue, followEmailOf } from "@/lib/follows";

export type DueFollowEmail = {
  userId: string;
  to: string;
  email: Exclude<FollowEmail, "off">;
  since: Date;
  /** How many tests it tells of. */
  count: number;
  message: FollowEmailMessage;
  /** For the List-Unsubscribe and List-Unsubscribe-Post headers (RFC 8058). */
  headers: Record<string, string>;
};

/** Accounts that follow a store and have not turned the email off: the ones that may be due one. */
async function candidates(): Promise<{ id: string; follow_email: string; follow_email_at: Date | null }[]> {
  const sql = database();
  return (await sql`SELECT u.id, u.follow_email, u.follow_email_at FROM users u
    WHERE u.follow_email <> 'off' AND EXISTS (SELECT 1 FROM store_follows f WHERE f.user_id = u.id)
    ORDER BY u.id`) as unknown as { id: string; follow_email: string; follow_email_at: Date | null }[];
}

/** Every email due at `now`, with something to say, ready to send. `origin` makes the links. */
export async function dueFollowEmails(now: Date, origin: string): Promise<DueFollowEmail[]> {
  const out: DueFollowEmail[] = [];
  for (const c of await candidates()) {
    const email = followEmailOf(c.follow_email);
    const due = emailDue(email, c.follow_email_at ? new Date(c.follow_email_at) : null, now);
    if (!due || email === "off") continue;
    const user = await userById(c.id);
    if (!user?.email) continue;
    const alerts = await findAlerts(user.id, { withTests: can(accessOf(user), "ab-tests"), since: due.since, now });
    const message = composeFollowEmail({
      email,
      alerts: alerts.items,
      total: alerts.total,
      since: due.since.toISOString(),
      origin,
      unsubscribeUrl: unsubscribePage(origin, user.id),
    });
    if (!message) continue;
    out.push({
      userId: user.id,
      to: user.email,
      email,
      since: due.since,
      count: alerts.total,
      message,
      headers: { "List-Unsubscribe": `<${unsubscribeEndpoint(origin, user.id)}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
  }
  return out;
}

/** The email went out at `at`: the next reaches back to then. */
export async function markFollowEmailSent(userId: string, at: Date): Promise<void> {
  const sql = database();
  await sql`UPDATE users SET follow_email_at = ${at} WHERE id = ${userId}`;
}
