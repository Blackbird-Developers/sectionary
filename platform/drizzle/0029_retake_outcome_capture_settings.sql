-- Migration 29: whether a page retake worked, and how each capture was made. Both are for the review
-- learner (web/src/server/learner-run.ts), so it learns which retakes fix a page and which do not.
--
-- block_reviews.outcome            A page retake (action 'retake') closes when the importer brings in a
--                                  newer capture of its page (platform/src/import.ts): status 'applied',
--                                  resolved_by 'import'. That capture then waits in Incoming (migration 26),
--                                  and the decision made there is the retake's outcome:
--                                    'worked'  the capture was approved;
--                                    'failed'  it was rejected or sent for another retake (why is the
--                                              capture's review_note).
--                                  NULL while the capture waits, again if it is put back in Incoming, and
--                                  for retakes answered before this migration (the decisions on their
--                                  captures were not tied to them).
-- block_reviews.answer_capture_id  The capture whose decision is the outcome. Set when that capture is
--                                  decided, not at import: an older waiting capture of the page can give
--                                  way to a newer one before anyone looks (web/src/server/recapture.ts,
--                                  settleRetakes, used by the app and by npm run approve).
--
-- captures.settings                How the crawler made the capture: which crawler, its commit and the options
--                                  that change what a capture looks like (the manifest's `capture`,
--                                  docs/CONTRACTS.md).
--                                  NULL for captures made before the crawler wrote it. Written by the
--                                  importer, which owns the table; the app's role reads it like every table
--                                  (migration 12).
--
-- The app's role already writes block_reviews (migration 22). New columns, nullable, no default: only the
-- catalogue changes. Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE block_reviews
  ADD COLUMN outcome text CHECK (outcome IN ('worked', 'failed')),
  ADD COLUMN answer_capture_id uuid REFERENCES captures(id) ON DELETE SET NULL;
CREATE INDEX block_reviews_answer_idx ON block_reviews(answer_capture_id) WHERE answer_capture_id IS NOT NULL;

ALTER TABLE captures ADD COLUMN settings jsonb;
