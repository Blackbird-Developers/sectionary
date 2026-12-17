-- Migration 51: A/B tests are pictured now or later, from the review itself (Ben, 15 Dec 2026).
--
-- A "Can picture" answer on /review/ab waited until someone typed the crawler's command in AWS. Page retakes have
-- started by themselves since migration 35, and may wait for the night since migration 47. A/B pictures now work the
-- same way: the reviewer says when, the database queues a job, and the same dispatcher starts the crawler for it.
--
--   ab_test_reviews.later_at   Set on a "Can picture" answer that waits: since when. Null: not waiting. It starts when
--                              someone presses Start all on the review's Waiting pile, or at the first 02:00 UTC after
--                              later_at (platform/src/retake-dispatch.ts). A time and not a yes or no, as a run may put
--                              an answer back for the next night (its store's visits for the day are used up).
--
--   ab_picture_jobs            One row per answer on its way: queued, then starting, capturing, uploading and importing,
--                              and done (how it went is the answer's newest ab_answer_runs row) or failed (note says
--                              why: the run itself broke). At most one unfinished job an answer. Written by the trigger
--                              below, queue_ab_picture() and the run (platform: npm run ab-run); the app only reads it.
--
--   ab_picture_runs            One row per run in AWS (the sectionary-crawler task, command ab-run), as retake_runs: one
--                              unfinished at a time, a heartbeat every 20 seconds, closed by the dispatcher when it stops.
--
-- Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE ab_test_reviews
  ADD COLUMN later_at timestamptz,
  ADD CONSTRAINT ab_test_reviews_later CHECK (later_at IS NULL OR verdict = 'can');
CREATE INDEX ab_test_reviews_later_idx ON ab_test_reviews (later_at) WHERE later_at IS NOT NULL;

-- The answers waiting today count as left for later: they start in the next night, or with Start all.
UPDATE ab_test_reviews a SET later_at = now()
  WHERE a.verdict = 'can' AND a.undone_at IS NULL AND a.page_url IS NOT NULL
    AND a.id = (SELECT n.id FROM ab_test_reviews n WHERE n.experiment_id = a.experiment_id AND n.undone_at IS NULL ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM ab_answer_runs r WHERE r.review_id = a.id)
    AND EXISTS (SELECT 1 FROM ab_tests_review t WHERE t.id = a.experiment_id AND t.live
      -- Not one whose versions all have their picture already.
      AND NOT (jsonb_array_length(t.variations) > 0 AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(t.variations) v WHERE NOT t.pictured ? (v ->> 'id'))));

CREATE TABLE ab_picture_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'running', 'done', 'failed')),
  task_arn text,
  note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
-- One unfinished run at a time: the dispatcher's insert fails while another is live.
CREATE UNIQUE INDEX ab_picture_runs_live_uidx ON ab_picture_runs ((finished_at IS NULL)) WHERE finished_at IS NULL;

CREATE TABLE ab_picture_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES ab_test_reviews(id) ON DELETE CASCADE,
  run_id uuid REFERENCES ab_picture_runs(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'starting', 'capturing', 'uploading', 'importing', 'done', 'failed')),
  note text,
  requested_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  eta_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ab_picture_jobs_active_uidx ON ab_picture_jobs (review_id) WHERE state NOT IN ('done', 'failed');
CREATE INDEX ab_picture_jobs_queued_idx ON ab_picture_jobs (requested_at) WHERE state = 'queued';
CREATE INDEX ab_picture_jobs_review_idx ON ab_picture_jobs (review_id, requested_at DESC);

-- Queues a job for an answer that is to be pictured now: a new one, or one whose wait ends (later_at cleared). A newer
-- answer of the test, and an answer taken back, close the job still queued for the old one.
-- SECURITY DEFINER, so the app's role needs no write on ab_picture_jobs.
CREATE FUNCTION queue_ab_picture_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE ab_picture_jobs j SET state = 'failed', note = 'A newer answer took its place.', finished_at = now(), updated_at = now()
      FROM ab_test_reviews o
      WHERE j.review_id = o.id AND j.state = 'queued' AND o.experiment_id = NEW.experiment_id AND o.id <> NEW.id;
  ELSIF NEW.undone_at IS NOT NULL AND OLD.undone_at IS NULL THEN
    UPDATE ab_picture_jobs SET state = 'failed', note = 'The answer was taken back.', finished_at = now(), updated_at = now()
      WHERE review_id = NEW.id AND state = 'queued';
  END IF;
  IF NEW.verdict = 'can' AND NEW.undone_at IS NULL AND NEW.later_at IS NULL AND NEW.page_url IS NOT NULL AND NEW.experiment_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.later_at IS NOT NULL) THEN
    INSERT INTO ab_picture_jobs (review_id, requested_by_id) VALUES (NEW.id, NEW.reviewer_id)
    ON CONFLICT (review_id) WHERE state NOT IN ('done', 'failed') DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ab_test_reviews_queue_picture AFTER INSERT OR UPDATE OF later_at, undone_at ON ab_test_reviews
  FOR EACH ROW EXECUTE FUNCTION queue_ab_picture_job();

-- Try again, now: a job for an answer that is still its live test's newest. Returns the job's id, or null when the
-- answer is not (taken back, answered anew, the test finished). An answer that has an unfinished job keeps it.
CREATE FUNCTION queue_ab_picture(p_review uuid, p_by uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  job uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ab_test_reviews a JOIN ab_tests_review t ON t.id = a.experiment_id AND t.live
      WHERE a.id = p_review AND a.verdict = 'can' AND a.undone_at IS NULL AND a.page_url IS NOT NULL
        AND a.id = (SELECT n.id FROM ab_test_reviews n WHERE n.experiment_id = a.experiment_id AND n.undone_at IS NULL ORDER BY n.created_at DESC, n.id DESC LIMIT 1)
  ) THEN RETURN NULL; END IF;
  -- One left for later stops waiting: the trigger queues its job.
  UPDATE ab_test_reviews SET later_at = NULL WHERE id = p_review AND later_at IS NOT NULL;
  INSERT INTO ab_picture_jobs (review_id, requested_by_id) VALUES (p_review, p_by)
    ON CONFLICT (review_id) WHERE state NOT IN ('done', 'failed') DO NOTHING;
  SELECT id INTO job FROM ab_picture_jobs WHERE review_id = p_review AND state NOT IN ('done', 'failed');
  RETURN job;
END $$;

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role reads
-- both tables and asks for a try again through queue_ab_picture().
ALTER TABLE ab_picture_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ab_picture_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_picture_runs, ab_picture_jobs FROM anon, authenticated;
REVOKE ALL ON FUNCTION queue_ab_picture(uuid, uuid), queue_ab_picture_job() FROM PUBLIC;
GRANT SELECT ON ab_picture_runs, ab_picture_jobs TO sectionary_app;
GRANT EXECUTE ON FUNCTION queue_ab_picture(uuid, uuid) TO sectionary_app;
CREATE POLICY "web app reads" ON ab_picture_runs FOR SELECT TO sectionary_app USING (true);
CREATE POLICY "web app reads" ON ab_picture_jobs FOR SELECT TO sectionary_app USING (true);
