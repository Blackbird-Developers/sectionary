-- Migration 57: whoever settles disagreements may rate designs like everyone else (web/src/server/review-day-store.ts).
-- Migration 56 kept the two apart. The team wants one set of permissions for all, with settling on top for one person, who
-- settles a disagreement they are part of too. Only takes a rule away: no data changes, and the version before works with it.
ALTER TABLE review_people DROP CONSTRAINT IF EXISTS review_people_check;
