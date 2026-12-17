-- Migration 35: instant retakes (docs/CRAWLER-AWS.md, "Instant retakes"). Pressing Retake page in the review
-- queue starts a retake in AWS straight away, and the page shows how far it has got until its new capture is back.
--
-- retake_jobs   One row per page retake on its way: queued the moment a retake opens (or a person asks for one
--               more try), then starting, capturing, uploading and importing, and done (capture_id is the new
--               capture, waiting in Incoming) or failed (note says why). At most one unfinished job per page.
--               Written by the trigger below, the queue_retake() function and the retake run (platform:
--               npm run retake-run); the app only reads it.
-- retake_runs   One row per retake run in AWS (the sectionary-crawler task, command retake-run). At most one is
--               unfinished at a time; it writes heartbeat_at every 20 seconds, and the dispatcher (platform:
--               npm run retake-dispatch, the always-on sectionary-retake-dispatch service) closes one that stops
--               answering and starts a new one when jobs are queued.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE retake_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL DEFAULT 'starting' CHECK (status IN ('starting', 'running', 'done', 'failed')),
  task_arn text,
  note text,
  started_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
-- One unfinished run at a time: the dispatcher's insert fails while another is live.
CREATE UNIQUE INDEX retake_runs_live_uidx ON retake_runs ((finished_at IS NULL)) WHERE finished_at IS NULL;

CREATE TABLE retake_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host text NOT NULL,
  url text NOT NULL,
  review_id uuid REFERENCES block_reviews(id) ON DELETE SET NULL,
  requested_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued', 'starting', 'capturing', 'uploading', 'importing', 'done', 'failed')),
  run_id uuid REFERENCES retake_runs(id) ON DELETE SET NULL,
  -- The try and its recipe in words, as the plan gave them (web/src/lib/recipes.ts, recipeLine).
  attempt smallint,
  recipe text,
  note text,
  capture_id uuid REFERENCES captures(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  eta_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX retake_jobs_active_uidx ON retake_jobs (host, url) WHERE state NOT IN ('done', 'failed');
CREATE INDEX retake_jobs_queued_idx ON retake_jobs (requested_at) WHERE state = 'queued';
CREATE INDEX retake_jobs_updated_idx ON retake_jobs (updated_at DESC);

-- Queues a job for the page of a retake that opens: a new one, or one a person sent back for one more try.
-- SECURITY DEFINER, so the app's role needs no write on retake_jobs.
CREATE FUNCTION queue_retake_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.action = 'retake' AND NEW.status = 'open' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'open')
     AND coalesce(NEW.capture_key->>'host', '') <> '' AND coalesce(NEW.capture_key->>'url', '') <> '' THEN
    INSERT INTO retake_jobs (host, url, review_id, requested_by_id)
    VALUES (NEW.capture_key->>'host', NEW.capture_key->>'url', NEW.id, NEW.reviewer_id)
    ON CONFLICT (host, url) WHERE state NOT IN ('done', 'failed') DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER block_reviews_queue_retake AFTER INSERT OR UPDATE OF status ON block_reviews
  FOR EACH ROW EXECUTE FUNCTION queue_retake_job();

-- Try again: a job for a page whose retake is still open (one whose capture failed, say). Returns the job's id,
-- or null when no retake waits for the page. A page that has an unfinished job keeps it.
CREATE FUNCTION queue_retake(p_host text, p_url text, p_by uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  review uuid;
  job uuid;
BEGIN
  SELECT id INTO review FROM block_reviews
    WHERE action = 'retake' AND status = 'open' AND capture_key->>'host' = p_host AND capture_key->>'url' = p_url
    ORDER BY created_at DESC LIMIT 1;
  IF review IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO job FROM retake_jobs WHERE host = p_host AND url = p_url AND state NOT IN ('done', 'failed');
  IF job IS NOT NULL THEN RETURN job; END IF;
  INSERT INTO retake_jobs (host, url, review_id, requested_by_id) VALUES (p_host, p_url, review, p_by) RETURNING id INTO job;
  RETURN job;
END $$;

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role
-- (migration 12) reads both tables and asks for a try again through queue_retake().
ALTER TABLE retake_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE retake_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON retake_runs, retake_jobs FROM anon, authenticated;
REVOKE ALL ON FUNCTION queue_retake(text, text, uuid), queue_retake_job() FROM PUBLIC;
GRANT SELECT ON retake_runs, retake_jobs TO sectionary_app;
GRANT EXECUTE ON FUNCTION queue_retake(text, text, uuid) TO sectionary_app;
CREATE POLICY "web app" ON retake_runs TO sectionary_app USING (true);
CREATE POLICY "web app" ON retake_jobs TO sectionary_app USING (true);
