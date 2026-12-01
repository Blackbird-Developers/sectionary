-- Migration 24: the review learner's runs, and its lessons.
--
-- The learner (web/src/lib/learner.ts, web/src/server/learner-run.ts) reads the decisions people make
-- in the review app (block_reviews, migration 22) and keeps what they teach: why blocks come out bad
-- and the harvester change that would stop it, notes for retaking a store, how the team decides, the
-- types people correct, and questions. It never reviews a block and never writes block_reviews.
--
-- learner_runs        One row per run. The app runs it once a day (server/learner-daily.ts); a
--                     person can run it any time (npm run learn in platform/).
--   day, trigger      The day a daily run is for (UTC). One daily row per day, which is also how
--                     the app's servers agree that only one of them runs it.
--   status            'running', 'done', 'skipped' (nothing new to learn from), 'failed'.
--   decisions_read,   What the run read and what the model cost.
--   model, usd
--   lessons           Everything learned so far, after this run. The newest 'done' row's lessons
--                     are the current ones; older rows are the history.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE learner_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  trigger text NOT NULL CHECK (trigger IN ('daily', 'manual')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'skipped', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  decisions_read integer NOT NULL DEFAULT 0,
  model text,
  usd numeric(10, 4) NOT NULL DEFAULT 0,
  message text,
  lessons jsonb
);
CREATE UNIQUE INDEX learner_runs_daily_uidx ON learner_runs(day) WHERE trigger = 'daily';
CREATE INDEX learner_runs_done_idx ON learner_runs(finished_at DESC) WHERE status = 'done';

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web
-- app's role (migration 12) runs the daily learner and shows the lessons to staff.
ALTER TABLE learner_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON learner_runs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON learner_runs TO sectionary_app;
CREATE POLICY "web app" ON learner_runs TO sectionary_app USING (true) WITH CHECK (true);
