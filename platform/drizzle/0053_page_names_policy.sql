-- Migration 53: the web app may read and write page names (the table of migration 52).
--
-- Migration 52 granted the app's role (sectionary_app, migration 12) its rights on page_names and turned row level
-- security on, but made no policy. Without one the role sees no row and may write none, whatever it is granted: on the
-- live site (15 Dec 2026) every page Claude had named still read "Other", and a name set in Incoming answered
-- "Not saved: Database request failed". The same policy as every other table the app uses.

CREATE POLICY "web app" ON page_names TO sectionary_app USING (true) WITH CHECK (true);

-- The names users could not see yet are seen now: every web server drops the answers it built without them (migration 41).
SELECT nextval('content_changes');
