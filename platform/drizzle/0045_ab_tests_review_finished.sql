-- Migration 45: the A/B tests review keeps finished tests, under Finished (Ben, 10 Dec 2026).
--
-- 0044 left out of ab_tests_review every test its store's newest read did not find live, so a test that stopped
-- dropped off the board with its answer and its pictures. Ben: finished tests stay, in an archive. The view now has
-- every test that was ever live for shoppers, and says which are still live:
--
--   live      Found live by the store's newest read (status 'live', misses 0, as 0044's filter). Only these are
--             asked about and opened with the tool's preview link; the others are listed under Finished.
--   ended_at  When the tracker marked it ended, if it has (3 reads in a row without it, ENDED_AFTER).
--
-- The new columns come last, as CREATE OR REPLACE VIEW requires. Nothing is deleted; the grants stay.

CREATE OR REPLACE VIEW ab_tests_review WITH (security_barrier = true) AS
SELECT e.id, e.host, s.origin, e.tool, e.tool_id, e.name, e.type, e.pages, e.audience, e.first_live_at, e.last_seen_at,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.tool_id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes,
      'summary', CASE WHEN jsonb_typeof(v.described) = 'object' THEN v.described -> 'summary' END) ORDER BY v.control DESC, v.name)
    FROM ab_variations v WHERE v.experiment_id = e.id AND v.last_seen_at = e.last_seen_at), '[]'::jsonb) AS variations,
  coalesce((SELECT jsonb_agg(DISTINCT x.variation_tool_id)
    FROM ab_version_shots x WHERE x.host = e.host AND x.tool = e.tool AND x.experiment_tool_id = e.tool_id), '[]'::jsonb) AS pictured,
  (e.status = 'live' AND e.misses = 0) AS live,
  e.ended_at
FROM ab_experiments e
LEFT JOIN sites s ON s.id = e.site_id
WHERE e.first_live_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM takedown_requests t
    CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
    WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host));
REVOKE ALL ON ab_tests_review FROM anon, authenticated;
GRANT SELECT ON ab_tests_review TO sectionary_app;
