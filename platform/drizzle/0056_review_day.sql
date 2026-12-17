-- Migration 56: My day, the review team's daily list (web/src/server/review-day-store.ts). 54 and 55 are left for work
-- not merged yet. Nothing reads or writes these tables while REVIEW_DAY is not "on".
--
-- The decisions themselves stay where they are (site_reviews, design_ratings): a task only points at the one that closed it.
--   review_people       who takes part, what they may be given, and who may see the whole team's day.
--   review_leave        the days someone is away, or the whole team is off. No reason is kept.
--   review_tasks        one thing for one person to review. One open task per store and stage, whoever asks twice.
--                       user_id null: nobody can take it yet (a second opinion or a settlement waiting for a person).
--   review_task_events  what happened to a task, in order: given, carried over, started, done, reopened, replaced.
--   review_time         the time a person spent, one stretch at a time. One running stretch per person, across tabs and devices.
--                       Kept 12 months, then deleted with the started and paused events, which would tell it too.
--   review_day_sync     one row a person and day, for the team's task board: the summary is sent again whenever `version`
--                       moves past `sent_version`, and it states totals, so sending it twice changes nothing.

CREATE TABLE review_people (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  active boolean NOT NULL DEFAULT true,
  can_sites boolean NOT NULL DEFAULT false,
  can_design boolean NOT NULL DEFAULT false,
  can_settle boolean NOT NULL DEFAULT false,
  sees_team boolean NOT NULL DEFAULT false,
  stores_a_day smallint NOT NULL DEFAULT 2 CHECK (stores_a_day BETWEEN 0 AND 50),
  -- Who this is on the task board, set by a person. Without it the day waits as "needs attention": never guessed from a name.
  board_member text,
  -- Whoever settles gives no ratings of their own: a store they rated would have nobody left to settle it.
  CHECK (NOT (can_settle AND can_design))
);

CREATE TABLE review_leave (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Null: a day off for the whole team, such as a public holiday.
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  first_day date NOT NULL,
  last_day date NOT NULL,
  CHECK (last_day >= first_day)
);
CREATE INDEX review_leave_days_idx ON review_leave (last_day, first_day);

CREATE TABLE review_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('site', 'design', 'second', 'settle')),
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  -- The day it was first given. work_date moves when it is carried over; this does not.
  first_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'blocked', 'done', 'replaced')),
  note text CHECK (length(note) <= 300),
  -- The live captures it was started on: a decision on other pictures is refused.
  evidence text,
  -- The site_reviews or design_ratings row that closed it.
  decision_id uuid,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'done') = (done_at IS NOT NULL AND decision_id IS NOT NULL))
);
CREATE UNIQUE INDEX review_tasks_one_open_idx ON review_tasks (site_id, kind) WHERE status IN ('open', 'blocked');
CREATE UNIQUE INDEX review_tasks_decision_idx ON review_tasks (decision_id) WHERE status = 'done';
CREATE INDEX review_tasks_day_idx ON review_tasks (user_id, work_date);

CREATE TABLE review_task_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES review_tasks(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event IN ('given', 'carried', 'started', 'paused', 'blocked', 'done', 'reopened', 'replaced')),
  detail text,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX review_task_events_task_idx ON review_task_events (task_id, id);

CREATE TABLE review_time (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES review_tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  -- The last time the reviewer's page said it was still open in front of them.
  seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK (seen_at >= started_at AND ended_at >= started_at)
);
CREATE UNIQUE INDEX review_time_one_running_idx ON review_time (user_id) WHERE ended_at IS NULL;
CREATE INDEX review_time_task_idx ON review_time (task_id);
CREATE INDEX review_time_started_idx ON review_time (started_at);

CREATE TABLE review_day_sync (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  version integer NOT NULL DEFAULT 1,
  sent_version integer NOT NULL DEFAULT 0,
  board_ref text,
  attempts smallint NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  problem text CHECK (problem IN ('no-member', 'unreachable')),
  sent_at timestamptz,
  UNIQUE (user_id, work_date)
);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, the web app's role by grant and policy.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['review_people', 'review_leave', 'review_tasks', 'review_task_events', 'review_time', 'review_day_sync'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
    EXECUTE format('CREATE POLICY "web app" ON %I TO sectionary_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
-- Who takes part and who is away are set by hand for now, so the app only reads them. Events are added, never changed.
GRANT SELECT ON review_people, review_leave TO sectionary_app;
GRANT SELECT, INSERT ON review_task_events TO sectionary_app;
GRANT SELECT, INSERT, UPDATE ON review_tasks, review_time, review_day_sync TO sectionary_app;
-- The app deletes times past their 12 months (forgetTimes). These hold it to that: nothing newer, and no other event, can go.
GRANT DELETE ON review_time, review_task_events TO sectionary_app;
CREATE POLICY "only old times go" ON review_time AS RESTRICTIVE FOR DELETE TO sectionary_app USING (started_at < now() - interval '12 months');
CREATE POLICY "only old times go" ON review_task_events AS RESTRICTIVE FOR DELETE TO sectionary_app
  USING (event IN ('started', 'paused') AND at < now() - interval '12 months');
