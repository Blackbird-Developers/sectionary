// Telling whoever settles disagreements that one is waiting (My day). The task is on their list either way: this is so
// they need not look. Sent through the app's own email (email.ts), after the rating is saved, and it never holds one up
// or undoes it: trouble is logged, and the task stays on the list.

import { settleEmail } from "@/lib/review-day-email";
import { database } from "@/server/db";
import { configuredOrigin } from "@/server/site-url";

/** One email a person, however many of these tasks are theirs. `by`: whoever's rating led here, who needs no telling. Never throws. */
export async function tellSettlers(taskIds: readonly string[], by: string | null = null): Promise<void> {
  if (!taskIds.length) return;
  try {
    const sql = database();
    const rows = await sql`SELECT u.email, coalesce(s.brand, s.host) AS brand FROM review_tasks t JOIN users u ON u.id=t.user_id JOIN sites s ON s.id=t.site_id
      WHERE t.id IN ${sql(taskIds as string[])} AND t.kind='settle' AND t.status='open' AND u.id IS DISTINCT FROM ${by}::uuid ORDER BY u.email, t.created_at, t.id`;
    if (!rows.length) return;
    // Loaded only here: it brings Amazon's email client, which rating a store has no use for.
    const { emailConfigured, maskEmail, sendEmail } = await import("@/server/email");
    const people = new Map<string, string[]>();
    for (const r of rows) people.set(r.email as string, [...(people.get(r.email as string) ?? []), r.brand as string]);
    if (!emailConfigured()) return console.warn("[review day] a disagreement waits on My day, but no email went out: EMAIL_SENDING is not set");
    for (const [to, stores] of people) {
      await sendEmail({ to, ...settleEmail(stores, `${configuredOrigin() ?? "https://getblimp.ai"}/review/day`) })
        .catch((error: Error) => console.error(`[review day] ${maskEmail(to)} could not be told of a disagreement:`, error.message));
    }
  } catch (error) {
    console.error("[review day] nobody could be told of a disagreement:", (error as Error).message);
  }
}
