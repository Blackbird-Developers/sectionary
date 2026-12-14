-- Migration 49: the part, the pictures and the outcome of an A/B review answer (Ben, 14 Dec 2026).
--
-- None of the six "Can picture" answers of 13 Dec came to a picture: three named the wrong page, the crawler had only
-- the reviewer's words to find the part by, and nobody could see how a run went. So an answer now says which part of
-- the page holds the change, may bring the reviewer's own pictures of each version, and shows how each run went.
--
--   ab_test_reviews.part      The part the reviewer clicked on Blimp's picture of the page, with a "Can picture"
--                             answer only: Blimp's parts have no id that lasts from one capture to the next, so it is
--                             kept by its place: { blockId, pageUrl, viewport, elementId, type, index, top, height,
--                             text } (web/src/lib/ab-review.ts AbPart). The crawler finds it again on its fresh visit.
--   ab_test_reviews.pictures  The reviewer's pictures for the answer, by id (ab_review_pictures), at most twelve.
--
--   ab_review_pictures        A picture a reviewer gave of one version of a test: where it is kept (a key in the private
--                             bucket of review pictures, never the public one of block pictures), its type and size.
--                             Kept for the test, not for one answer, so a changed answer may keep its pictures. It
--                             goes with its test: removing a store (migration 48, docs/STORE-REMOVAL.md) deletes the
--                             store's tests, and with them these rows. The pictures themselves are under
--                             ab-review/<host>/ in the bucket, for the removal to delete.
--
--   ab_answer_runs            How each run of the crawler went for an answer: the ledger's line for it
--                             (src/ab-capture-plan.ts CaptureTry), kept by platform's `npm run ab-outcomes`, as
--                             ab-broken keeps its findings. One row a try; the newest is the one the card shows.
--
-- Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE ab_test_reviews
  ADD COLUMN part jsonb CHECK (part IS NULL OR (jsonb_typeof(part) = 'object' AND length(part::text) <= 2000)),
  ADD COLUMN pictures uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(pictures) <= 12),
  -- A part, and pictures, only with "Can picture".
  ADD CONSTRAINT ab_test_reviews_part CHECK (verdict = 'can' OR (part IS NULL AND cardinality(pictures) = 0));

CREATE TABLE ab_review_pictures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid REFERENCES ab_experiments(id) ON DELETE CASCADE,
  host text NOT NULL,
  experiment_tool_id text NOT NULL,
  variation_tool_id text NOT NULL CHECK (length(variation_tool_id) <= 200),
  s3_key text NOT NULL UNIQUE CHECK (length(s3_key) <= 300),
  content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  bytes integer NOT NULL CHECK (bytes > 0 AND bytes <= 5242880),
  width integer CHECK (width > 0),
  height integer CHECK (height > 0),
  uploader_id uuid REFERENCES users(id) ON DELETE SET NULL,
  uploader_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ab_review_pictures_experiment_idx ON ab_review_pictures (experiment_id, created_at);

CREATE TABLE ab_answer_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES ab_test_reviews(id) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  day date NOT NULL,
  url text CHECK (length(url) <= 2000),
  outcome text NOT NULL CHECK (outcome IN ('pictured', 'partly', 'not-pictured', 'skipped')),
  pictures integer NOT NULL DEFAULT 0 CHECK (pictures >= 0),
  reason text CHECK (length(reason) <= 2000),
  -- Claude's look at the crawler's pictures beside the reviewer's, when it looked.
  checked text CHECK (checked IN ('match', 'no-match')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_id, at)
);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role adds
-- pictures and reads them back; it reads the runs, which only ab-outcomes (the postgres login) writes.
ALTER TABLE ab_review_pictures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_review_pictures FROM anon, authenticated;
GRANT SELECT, INSERT ON ab_review_pictures TO sectionary_app;
CREATE POLICY "web app" ON ab_review_pictures TO sectionary_app USING (true) WITH CHECK (true);

ALTER TABLE ab_answer_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_answer_runs FROM anon, authenticated;
GRANT SELECT ON ab_answer_runs TO sectionary_app;
CREATE POLICY "web app reads" ON ab_answer_runs FOR SELECT TO sectionary_app USING (true);
