-- Migration 47: a page retake can wait to be started (Leke, 14 Dec 2026).
--
-- Since migration 35 a page retake starts in AWS the moment it opens: the trigger on block_reviews queues a job and
-- the dispatcher starts it within seconds. Hiding a badly captured block opens one by itself (lib/review-rules.ts,
-- hideChecks), and reviewers were surprised to find a page being captured again straight away. The review panel now
-- asks when: now, later, or (for the retake a hide would open by itself) not at all.
--
-- A retake for later is an open retake with retake_later set: it is in every list of retakes waiting, as before, and
-- the trigger leaves it alone. It starts when
--   - someone presses Start all on the Sites review (the app clears retake_later on every one waiting), or
--   - the night comes: the dispatcher clears it on those opened before the last 02:00 UTC (platform/src/retake-dispatch.ts),
--   - or someone asks for that page's retake now (openRetake clears it on the one already waiting).
-- Clearing it fires the trigger, which queues the job as for a new retake.

ALTER TABLE block_reviews ADD COLUMN retake_later boolean NOT NULL DEFAULT false;

CREATE INDEX block_reviews_retake_later_idx ON block_reviews (created_at)
  WHERE retake_later AND action = 'retake' AND status = 'open';

-- As in migration 35, but a retake for later queues nothing, and one whose wait ends (retake_later cleared) queues its job.
CREATE OR REPLACE FUNCTION queue_retake_job() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.action = 'retake' AND NEW.status = 'open' AND NOT NEW.retake_later
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'open' OR OLD.retake_later)
     AND coalesce(NEW.capture_key->>'host', '') <> '' AND coalesce(NEW.capture_key->>'url', '') <> '' THEN
    INSERT INTO retake_jobs (host, url, review_id, requested_by_id)
    VALUES (NEW.capture_key->>'host', NEW.capture_key->>'url', NEW.id, NEW.reviewer_id)
    ON CONFLICT (host, url) WHERE state NOT IN ('done', 'failed') DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER block_reviews_queue_retake ON block_reviews;
CREATE TRIGGER block_reviews_queue_retake AFTER INSERT OR UPDATE OF status, retake_later ON block_reviews
  FOR EACH ROW EXECUTE FUNCTION queue_retake_job();
