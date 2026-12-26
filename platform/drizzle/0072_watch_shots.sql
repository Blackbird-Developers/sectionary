-- Competitor Watch keeps one picture of the page with each weekly check (decided 26 December 2026), so the history can
-- show before and after as pages and not only as words. The words are still what is compared: pictures never are.
--
-- watch_checks.shot_*       the picture of what the check saw: its key in Watch's private storage and its size in
--                           pixels. All three or none. Never an address: only the app hands a picture out. Only a
--                           check waiting for review or approved has one: a check that saw nothing (queued, running,
--                           missed) never does, so a missed week cannot show one, and a check a person rejects lets
--                           go of its picture in the same statement (watch_shot_drop).
-- watch_findings.*_section  which section of each page the change is about: its place in the check's observation
--                           (sections[n], counted from 0) on the earlier page and on this one. Null on the side that
--                           has no such section (a section added has no "before"), and on changes drafted before
--                           this migration. Where the section sits on the picture is in the observation (box).
-- watch_shot_removals       the pictures to delete from storage. The database cannot delete a file, so every way a
--                           check lets go of its picture (the check is deleted, with its profile or alone, or its
--                           shot_key is cleared or replaced) leaves the key here, and the weekly job removes the file
--                           and then the row (platform/src/watch-shots.ts). A key is written once and never used
--                           again: it has the check's id and attempt in it.
--
-- The web app reads shot_* with the rest of watch_checks and writes none of it; it has no rights on the queue.

ALTER TABLE watch_checks
  ADD COLUMN shot_key text CHECK (shot_key ~ '^[a-z0-9]([a-z0-9_-]|[./][a-z0-9_-])*\.jpg$' AND length(shot_key) <= 200),
  ADD COLUMN shot_width integer CHECK (shot_width > 0),
  ADD COLUMN shot_height integer CHECK (shot_height BETWEEN 1 AND 65000),
  ADD CONSTRAINT watch_checks_shot_whole CHECK ((shot_key IS NULL) = (shot_width IS NULL) AND (shot_key IS NULL) = (shot_height IS NULL)),
  ADD CONSTRAINT watch_checks_shot_seen CHECK (shot_key IS NULL OR (observation IS NOT NULL AND state IN ('in-review', 'approved')));
CREATE UNIQUE INDEX watch_checks_shot_key_idx ON watch_checks (shot_key) WHERE shot_key IS NOT NULL;

ALTER TABLE watch_findings
  ADD COLUMN before_section smallint CHECK (before_section >= 0),
  ADD COLUMN after_section smallint CHECK (after_section >= 0);
-- The web app drafts findings when a person approves a check; 0061 let it insert whole rows, so it needs nothing new.

CREATE TABLE watch_shot_removals (
  key text PRIMARY KEY,
  queued_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE watch_shot_removals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON watch_shot_removals FROM anon, authenticated;
REVOKE ALL ON watch_shot_removals FROM sectionary_app;

-- A check that is rejected, or stops being a page that was seen, lets go of its picture there and then, whoever
-- changes it and whatever else they set.
CREATE FUNCTION watch_shot_drop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shot_key IS NOT NULL AND (NEW.state NOT IN ('in-review', 'approved') OR NEW.observation IS NULL) THEN
    NEW.shot_key := NULL; NEW.shot_width := NULL; NEW.shot_height := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION watch_shot_drop() FROM PUBLIC;
CREATE TRIGGER watch_shot_drop BEFORE UPDATE ON watch_checks
  FOR EACH ROW EXECUTE FUNCTION watch_shot_drop();

-- As the owner: the web app may delete or reject a check without any right on the queue. On every update, not only
-- one that names shot_key: the trigger above changes it without the statement saying so.
CREATE FUNCTION watch_shot_gone() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.shot_key IS NOT NULL AND (TG_OP = 'DELETE' OR NEW.shot_key IS DISTINCT FROM OLD.shot_key) THEN
    INSERT INTO watch_shot_removals (key) VALUES (OLD.shot_key) ON CONFLICT (key) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION watch_shot_gone() FROM PUBLIC;
CREATE TRIGGER watch_shot_gone AFTER UPDATE OR DELETE ON watch_checks
  FOR EACH ROW EXECUTE FUNCTION watch_shot_gone();
