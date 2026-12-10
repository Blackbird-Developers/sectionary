-- Migration 41: a counter of changes to what visitors see, so every web server drops its cached answers at once.
--
-- Each web server keeps public API answers in memory for ten minutes, and serves an old one for up to a day while
-- it builds the next (web/src/server/response-cache.ts). Approving a capture in Incoming, taking one down, or hiding a
-- block told none of them, so the Blocks and Sites pages kept showing the old capture: on 9 Dec 2026 Moon Juice's
-- old review block, with readable shopper names, stayed on its store's Blocks page after the new capture was approved,
-- until a redeploy restarted the servers.
--
-- content_changes goes up whenever what visitors see changes:
--   refresh_wall_shown()   when it rebuilt the wall's set (after an import, a tagger run, an approval, a takedown).
--   the web app            when a decision changes a page's live capture or hides a block (web/src/server/content-version.ts),
--                          since site pages read pages.live_capture_id directly, before the wall's set is rebuilt.
-- Every web server reads it every few seconds and drops the answers it built before the change.
--
-- refresh_wall_shown() is migration 18's, unchanged but for the nextval. CREATE OR REPLACE keeps its grants.

CREATE SEQUENCE content_changes;
-- Default privileges (migration 12) grant sequences to the web app's role; say it, as migration 18 did for its view.
GRANT USAGE, SELECT ON SEQUENCE content_changes TO sectionary_app;
REVOKE ALL ON SEQUENCE content_changes FROM anon, authenticated;

CREATE OR REPLACE FUNCTION refresh_wall_shown(min_age interval DEFAULT interval '0') RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  latest bigint;
  state wall_refresh;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('wall_shown')) THEN RETURN false; END IF;
  SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO latest FROM wall_changes;
  SELECT * INTO state FROM wall_refresh WHERE id = 1;
  IF latest <= state.seen OR state.refreshed_at > now() - min_age THEN RETURN false; END IF;
  REFRESH MATERIALIZED VIEW CONCURRENTLY wall_shown;
  UPDATE wall_refresh SET seen = latest, refreshed_at = now() WHERE id = 1;
  PERFORM nextval('content_changes');
  RETURN true;
END $$;
