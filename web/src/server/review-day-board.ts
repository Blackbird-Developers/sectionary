// Telling the team's task board about each person's day (migration 0056, review_day_sync): one task a person and day, with
// totals. No board is connected: the app holds no address or key for one, and only the demo and the tests pass one in.
//
// It states how the day stands, never what to add, so sending it again is harmless. The board is asked for the day's own
// key before a task is made: a first try that got through but was not heard back from is found, not made twice.

import type postgres from "postgres";
import { DAY_SECONDS } from "./review-day-store.ts";

/** What the board is told. No store, score, note, reviewer's email or account id. */
export type DaySummary = { key: string; member: string; date: string; done: number; total: number; blocked: number; carriedOver: number; seconds: number; finished: boolean };
export type DayBoard = { find(key: string): Promise<string | null>; create(day: DaySummary): Promise<string>; update(ref: string, day: DaySummary): Promise<void> };

/** Sends every day that changed since it was last sent. Answers how many got through and how many wait. */
export async function sendDays(sql: postgres.Sql, board: DayBoard, retrySeconds = 60): Promise<{ sent: number; waiting: number }> {
  let sent = 0, waiting = 0;
  for (;;) {
    // Taken for a minute, so a second sender leaves it alone and one that dies gives it back.
    const [d] = await sql`UPDATE review_day_sync y SET next_try_at=now() + interval '60 seconds', attempts=least(y.attempts + 1, 1000)
      WHERE y.id=(SELECT id FROM review_day_sync WHERE sent_version < version AND next_try_at <= now() ORDER BY next_try_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING y.id, y.user_id, y.work_date::text AS day, y.version, y.board_ref, y.attempts`;
    if (!d) return { sent, waiting };
    const [who] = await sql`SELECT board_member FROM review_people WHERE user_id=${d.user_id}`;
    if (!who?.board_member) {
      await sql`UPDATE review_day_sync SET problem='no-member', next_try_at=now() + interval '1 hour' WHERE id=${d.id}`;
      waiting++;
      continue;
    }
    const [n] = await sql`SELECT count(*) FILTER (WHERE t.status='done')::int AS done, count(*) FILTER (WHERE t.status<>'replaced')::int AS total, count(*) FILTER (WHERE t.status='blocked')::int AS blocked,
        (SELECT count(DISTINCT e.task_id)::int FROM review_task_events e JOIN review_tasks c ON c.id=e.task_id WHERE c.user_id=${d.user_id} AND e.event='carried' AND e.detail=${`From ${d.day}`}) AS carried,
        ${DAY_SECONDS(sql, d.user_id as string, d.day as string)} AS seconds
      FROM review_tasks t WHERE t.user_id=${d.user_id} AND t.work_date=${d.day}`;
    const day: DaySummary = { key: d.id as string, member: who.board_member as string, date: d.day as string, done: n.done as number, total: n.total as number, blocked: n.blocked as number,
      carriedOver: n.carried as number, seconds: n.seconds as number, finished: n.total > 0 && n.done === n.total && n.carried === 0 };
    try {
      const ref = (d.board_ref as string | null) ?? (await board.find(day.key));
      if (ref) await board.update(ref, day);
      const kept = ref ?? (await board.create(day));
      // A change that came in meanwhile has moved version on: the day stays waiting and is sent again.
      await sql`UPDATE review_day_sync SET board_ref=${kept}, sent_version=${d.version}, sent_at=now(), attempts=0, problem=NULL, next_try_at=now() WHERE id=${d.id}`;
      sent++;
    } catch {
      const wait = Math.min(retrySeconds * 2 ** Math.min((d.attempts as number) - 1, 6), 3600);
      await sql`UPDATE review_day_sync SET problem='unreachable', next_try_at=now() + make_interval(secs => ${wait}) WHERE id=${d.id}`;
      waiting++;
    }
  }
}
