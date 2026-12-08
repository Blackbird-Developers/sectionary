-- Migration 37: what each A/B test version does, in plain words (docs/CONTRACTS.md, "What each version does").
--
-- ab_variations.described   Claude's account of what the version changes, written by the platform's ab-describe
--                           after each ab-import from the version's own part of the tool's configuration (AbDescribed
--                           in web/src/contracts/ab-tests.ts): { summary, items: [{ part, change, colors }], pricing,
--                           hash, model, at }. Null until described. The importer leaves it alone; ab-describe writes
--                           it again when the version's part of the configuration changes (hash).
--
-- ab_tests_shown            Each variation also carries described, cut down to { summary, items }, and null unless
--                           pricing is false: a description that touches a price, a discount, shipping or an offer is
--                           held back like those tests themselves. The rest of the view is as migration 33 made it.
--
-- Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE ab_variations ADD COLUMN described jsonb;

CREATE OR REPLACE VIEW ab_tests_shown WITH (security_barrier = true) AS
SELECT e.id, e.site_id, e.host, e.tool, e.type, e.pages, e.audience, e.status, e.first_live_at, e.last_seen_at, e.ended_at,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes,
      'described', CASE WHEN jsonb_typeof(v.described) = 'object' AND v.described ->> 'pricing' = 'false'
        THEN jsonb_build_object('summary', v.described -> 'summary', 'items', v.described -> 'items') END) ORDER BY v.control DESC, v.name)
    FROM ab_variations v WHERE v.experiment_id = e.id AND v.last_seen_at = e.last_seen_at), '[]'::jsonb) AS variations
FROM ab_experiments e
WHERE e.type IN ('content', 'redirect', 'theme')
  AND e.status IN ('live', 'ended')
  AND e.first_live_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM ab_variations v
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.changes) = 'array' THEN v.changes ELSE '[]'::jsonb END) AS c(change)
    WHERE v.experiment_id = e.id AND c.change ->> 'kind' IN ('price', 'shipping', 'offer'))
  AND NOT EXISTS (
    SELECT 1 FROM takedown_requests t
    CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
    WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host));
