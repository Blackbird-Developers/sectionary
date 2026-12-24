-- Migration 61: staff decide on Competitor Watch's weekly checks in the app (web/src/server/watch-review.ts), so the
-- app's role may write what a decision changes, and no more: not what a check saw, not whether a store's weekly check
-- is paid for, and no decision already made can be changed or removed.

GRANT UPDATE (state, outcome, problem, previous_id, updated_at) ON watch_checks TO sectionary_app;
GRANT UPDATE (status, last_check_id, updated_at) ON watch_profiles TO sectionary_app;
-- A later week that waits is compared again when an earlier one is approved, and its drafts are written anew.
GRANT INSERT, DELETE, UPDATE (state, fact, interpretation, corrected_at, updated_at) ON watch_findings TO sectionary_app;
GRANT INSERT ON watch_reviews TO sectionary_app;
