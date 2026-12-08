-- The model's database, migration 3: when each block's capture came in, kept with what a version said of the block,
-- so the daily check goes on from where it got to (docs/AI.md, The daily check).
--
-- ai_checks.capture_created_at   When the block's capture came into the app's database (captures.created_at). Each
--                                day's check starts a day before the newest of these for its version, and passes over
--                                the blocks it has looked at already by asking this database. So the app's database
--                                is never sent the list of every block a version has looked at, which grows every
--                                day. A row kept before this migration has none: its block still counts as looked
--                                at, and only rows that have one move the start on.

ALTER TABLE ai_checks ADD COLUMN capture_created_at timestamptz;
CREATE INDEX ai_checks_cursor_idx ON ai_checks (model_id, capture_created_at);
