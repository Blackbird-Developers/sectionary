-- Going back from Competitor Watch: undoes migrations 0060_watch, 0061_watch_review, 0062_watch_pilot,
-- 0063_watch_cutoff, 0064_watch_removal, 0065_watch_admission, 0066_watch_requests, 0067_watch_unavailable,
-- 0068_watch_removal_approved, 0069_watch_goal_history,
-- 0070_watch_export_and_overlap, 0071_watch_examples and 0072_watch_shots.
--
-- When: only after the code that uses them is rolled back. The web app refuses to serve when a migration of its build
-- is missing, and the account export calls watch_data(): run this under code that still has Watch and the app stops.
-- What it loses: every Watch row (profiles, checks, findings, reviews, selections and their history, frozen weekly
-- lists, issues, answers, the record of admissions, what was asked for, the database's copy of the block list, the
-- reviewed examples, the stores' categories and the list of pictures still to delete) and who
-- was invited to the pilot. The block list itself is two files (config/) and is not touched. The pictures themselves are files in
-- Watch's private storage, which this script cannot reach: empty the watch/ prefix by hand. Nothing else: the thirteen
-- migrations changed no other table
-- but for users.watch_pilot and a trigger on takedown_requests, which holds no data.
-- It is one transaction, and it fails as a whole if anything outside Watch has come to depend on these (no CASCADE).
-- Proven by npm run test:pg (migrations.pg.test.ts): the schema afterwards is the one from before 0060.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f platform/rollback/watch-0060-0072.sql

BEGIN;

-- 0072 (the columns it put on watch_checks and watch_findings go with those tables, below)
DROP TRIGGER watch_shot_gone ON watch_checks;
DROP TRIGGER watch_shot_drop ON watch_checks;
DROP FUNCTION watch_shot_gone();
DROP FUNCTION watch_shot_drop();
DROP TABLE watch_shot_removals;

-- 0071
DROP TABLE watch_examples, watch_store_categories;

-- 0070 changed three functions and added nothing: they go with 0060 and 0063, below.

-- 0069 added a column to watch_selection_spans and changed two functions: they go with 0063 and 0060, below.

-- 0068 changed two functions of 0064 and added nothing: they go with 0064, below.

-- 0067 (its request_watch goes with 0066, its watch_removal_turn with 0064 and its watch_data with 0060, below; the
-- column and the constraint it put on watch_requests go with that table)
DROP FUNCTION watch_unavailable(text);
DROP TABLE watch_blocked_hosts;

-- 0066 (its set_watch and watch_data go with 0060, below)
DROP FUNCTION request_watch(uuid, text, text, text, text, text, integer, text, integer);
DROP FUNCTION decline_watch_candidate(uuid, uuid, text, text);
DROP FUNCTION retry_watch_candidate(uuid, uuid);
DROP FUNCTION watch_offered(uuid);
DROP TABLE watch_requests, watch_candidates;

-- 0065
DROP TABLE watch_admissions;

-- 0064 (its set_watch and watch_allowed go with 0060, below)
DROP TRIGGER watch_removal_turn ON takedown_requests;
DROP FUNCTION watch_removal_turn();
DROP FUNCTION removal_approved(text);
DROP FUNCTION removal_host(text);

-- 0063
DROP TRIGGER watch_selection_span ON watch_selections;
DROP FUNCTION watch_selection_span();
DROP TABLE watch_week_selections, watch_weeks, watch_selection_spans;

-- 0062
ALTER TABLE users DROP COLUMN watch_pilot;

-- 0060 (0061 only granted rights on these tables; they go with them)
DROP FUNCTION set_watch(uuid, uuid, text, integer, uuid);
DROP FUNCTION stop_watch(uuid, uuid);
DROP FUNCTION watch_data(uuid);
DROP TABLE watch_feedback, watch_issue_stores, watch_issues, watch_selections, watch_reviews, watch_findings, watch_checks, watch_profiles;
DROP FUNCTION watch_allowed(uuid);

-- So a later release runs the thirteen files again.
DELETE FROM sectionary_migrations WHERE name IN ('0060_watch.sql', '0061_watch_review.sql', '0062_watch_pilot.sql', '0063_watch_cutoff.sql', '0064_watch_removal.sql', '0065_watch_admission.sql', '0066_watch_requests.sql', '0067_watch_unavailable.sql', '0068_watch_removal_approved.sql', '0069_watch_goal_history.sql', '0070_watch_export_and_overlap.sql', '0071_watch_examples.sql', '0072_watch_shots.sql');

COMMIT;
