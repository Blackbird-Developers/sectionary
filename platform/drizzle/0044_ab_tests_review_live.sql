-- Migration 44: the A/B tests review lists only tests its store's newest read found live.
--
-- A test the tracker stops finding stays status 'live' until it is missed in 3
-- reads in a row (ENDED_AFTER in platform/src/ab-import.ts), so for a few days
-- the board in 0043 kept showing tests that had already stopped: 9 of 74 on
-- 10 December 2026. Their links open a page with nothing to see. `misses = 0`
-- keeps only the tests the newest read of the store found live; one that comes
-- back is found again and listed again. Nothing else changes.

CREATE OR REPLACE VIEW ab_tests_review WITH (security_barrier = true) AS
SELECT e.id, e.host, s.origin, e.tool, e.tool_id, e.name, e.type, e.pages, e.audience, e.first_live_at, e.last_seen_at,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.tool_id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes,
      'summary', CASE WHEN jsonb_typeof(v.described) = 'object' THEN v.described -> 'summary' END) ORDER BY v.control DESC, v.name)
    FROM ab_variations v WHERE v.experiment_id = e.id AND v.last_seen_at = e.last_seen_at), '[]'::jsonb) AS variations,
  coalesce((SELECT jsonb_agg(DISTINCT x.variation_tool_id)
    FROM ab_version_shots x WHERE x.host = e.host AND x.tool = e.tool AND x.experiment_tool_id = e.tool_id), '[]'::jsonb) AS pictured
FROM ab_experiments e
LEFT JOIN sites s ON s.id = e.site_id
WHERE e.status = 'live'
  AND e.misses = 0
  AND e.first_live_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM takedown_requests t
    CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
    WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host));
REVOKE ALL ON ab_tests_review FROM anon, authenticated;
GRANT SELECT ON ab_tests_review TO sectionary_app;
