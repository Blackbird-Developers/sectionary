-- Migration 43: A/B tests reviewed by hand (Ben, 10 Dec 2026).
--
-- Pinning a test's versions by itself (AB-09, docs/AB-PINNING.md) rarely finds where a change shows: a cart drawer,
-- a text filled in later, a style only. So staff go through the live tests at /review/ab instead: each test with a
-- short idea of what it changes and a link to see each version, and a person says whether it can be pictured, where,
-- or why not. What they say is kept, every answer with who and when, so the crawler can be sent to the right place
-- and the learner can learn from it later.
--
--   ab_test_reviews  One answer about one live test, by one person. The newest answer not taken back is the test's
--                    answer. verdict: 'can' (it can be pictured: page_url and note say where), 'cannot' (reason says
--                    why, note may add to it) or 'later' (skipped for now). Taking an answer back sets undone_at;
--                    nothing is deleted. The test is kept by our id and by the tool's ids, so an answer still says
--                    which test it was about if the test's row ever goes.
--
--   ab_tests_review  What the review shows, staff only: every live test of a store that has not asked to be taken
--                    down, price, shipping and offer tests included (shown as never pictured), with the test's name,
--                    the tool's ids (the review's links open each version with the tool's preview link), each
--                    version's description, and which versions already have a picture. Unlike ab_tests_shown it
--                    carries the tool's ids and names: only /review/ab and its route read it, and both check for staff
--                    first (web/src/server/ab-review.ts).
--
-- Hand-written, mirrored in platform/src/schema.ts (the table; the view, like ab_tests_shown, is not).

CREATE TABLE ab_test_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid REFERENCES ab_experiments(id) ON DELETE SET NULL,
  host text NOT NULL,
  tool text NOT NULL,
  experiment_tool_id text NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('can', 'cannot', 'later')),
  reason text CHECK (reason IN ('no-change', 'cart-or-checkout', 'login', 'other')),
  page_url text CHECK (length(page_url) <= 2000),
  note text CHECK (length(note) <= 1000),
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewer_label text NOT NULL,
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Only a 'cannot' says why.
  CONSTRAINT ab_test_reviews_reason CHECK ((verdict = 'cannot') = (reason IS NOT NULL))
);
CREATE INDEX ab_test_reviews_experiment_idx ON ab_test_reviews (experiment_id, created_at DESC);
CREATE INDEX ab_test_reviews_test_idx ON ab_test_reviews (host, tool, experiment_tool_id);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role reads
-- them (migration 12's default privileges) and adds and takes back answers; it never deletes one.
ALTER TABLE ab_test_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_test_reviews FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON ab_test_reviews TO sectionary_app;
CREATE POLICY "web app" ON ab_test_reviews TO sectionary_app USING (true) WITH CHECK (true);

CREATE VIEW ab_tests_review WITH (security_barrier = true) AS
SELECT e.id, e.host, s.origin, e.tool, e.tool_id, e.name, e.type, e.pages, e.audience, e.first_live_at, e.last_seen_at,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.tool_id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes,
      'summary', CASE WHEN jsonb_typeof(v.described) = 'object' THEN v.described -> 'summary' END) ORDER BY v.control DESC, v.name)
    FROM ab_variations v WHERE v.experiment_id = e.id AND v.last_seen_at = e.last_seen_at), '[]'::jsonb) AS variations,
  coalesce((SELECT jsonb_agg(DISTINCT x.variation_tool_id)
    FROM ab_version_shots x WHERE x.host = e.host AND x.tool = e.tool AND x.experiment_tool_id = e.tool_id), '[]'::jsonb) AS pictured
FROM ab_experiments e
LEFT JOIN sites s ON s.id = e.site_id
WHERE e.status = 'live'
  AND e.first_live_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM takedown_requests t
    CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
    WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host));
REVOKE ALL ON ab_tests_review FROM anon, authenticated;
GRANT SELECT ON ab_tests_review TO sectionary_app;
