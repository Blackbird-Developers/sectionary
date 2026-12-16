-- Preview of migration 0046, read-only: run it in Supabase before the migration to see which pages change. Nothing is written.
-- Copy it with GitHub's "Copy raw file" button (copying from a chat can add invisible characters Postgres cannot read).
--
-- Each row is one page whose showing changes:
--   stops showing   a product or collection page of an older crawl, which the store's newer crawl replaces;
--                   or the other-language address of a page captured twice in one crawl.
--   shows again     the address in the store's locale (every-foods.com's /de/collections/all-products, say).
-- The rule is the migration's live_wanted(), written out here because the migration's functions do not exist yet.
WITH pg AS (
  SELECT p.id, p.site_id, p.url, p.type, p.match_key, p.live_capture_id,
    coalesce(substring(lower(split_part(split_part(regexp_replace(coalesce(p.url, ''), '^[a-z][a-z0-9+.-]*://[^/]*', '', 'i'), '#', 1), '?', 1))
      from '^/((?:en|fr|de|es|it|nl|pt|sv|da|no|nb|fi|pl|cs|ja|ko|zh|ar|he|tr|ru|el|hu|ro|sk|sl|hr|bg|uk|et|lv|lt|is|th|id|ms|vi)(?:[-_][a-z]{2,4})?|(?:us|gb|eu|au|ca|ie|nz|ch|at|be|dk|se|mx|br|sg|hk|jp|kr|in|ae|za|intl|global|row|ww))(?:/|$)'), '') AS loc
  FROM pages p
), appr AS (
  SELECT c.id, c.page_id, c.captured_at,
    (coalesce(c.import_run ILIKE 'retakes %' OR c.import_run ILIKE 'ab-capture %', false)
      OR EXISTS (SELECT 1 FROM retake_jobs j WHERE j.capture_id = c.id)
      OR EXISTS (SELECT 1 FROM block_reviews r WHERE r.answer_capture_id = c.id AND r.action = 'retake')) AS side
  FROM captures c WHERE c.review_status = 'approved'
), newest AS (
  SELECT DISTINCT ON (pg.id) pg.id, pg.site_id, pg.url, pg.type, pg.match_key, pg.loc, pg.live_capture_id, a.id AS capture_id, a.captured_at
  FROM pg LEFT JOIN appr a ON a.page_id = pg.id ORDER BY pg.id, a.captured_at DESC NULLS LAST
), crawl AS (
  SELECT pg.site_id, pg.type, max(a.captured_at) AS n FROM appr a JOIN pg ON pg.id = a.page_id
  WHERE NOT a.side AND pg.type IN ('product', 'collection') GROUP BY pg.site_id, pg.type
), last_crawl AS (
  SELECT pg.site_id, max(a.captured_at) AS n FROM appr a JOIN pg ON pg.id = a.page_id WHERE NOT a.side GROUP BY pg.site_id
), store_loc AS (
  SELECT DISTINCT ON (pg.site_id) pg.site_id, pg.loc
  FROM appr a JOIN pg ON pg.id = a.page_id JOIN last_crawl l ON l.site_id = pg.site_id
  WHERE NOT a.side AND pg.match_key <> '/' AND a.captured_at >= l.n - interval '12 hours'
  GROUP BY pg.site_id, pg.loc ORDER BY pg.site_id, count(*) DESC, max(a.captured_at) DESC
), cur AS (
  SELECT n.*, sl.loc AS store_loc, k.n AS crawl_at,
    (n.capture_id IS NOT NULL AND (k.n IS NULL OR n.captured_at >= k.n - interval '12 hours')) AS current
  FROM newest n LEFT JOIN crawl k ON k.site_id = n.site_id AND k.type = n.type LEFT JOIN store_loc sl ON sl.site_id = n.site_id
), grouped AS (
  SELECT cur.*, max(captured_at) FILTER (WHERE current) OVER (PARTITION BY site_id, match_key) AS gmax FROM cur
), ranked AS (
  SELECT grouped.*, row_number() OVER (PARTITION BY site_id, match_key ORDER BY current DESC,
    (captured_at >= gmax - interval '12 hours') DESC NULLS LAST, (loc IS NOT DISTINCT FROM store_loc) DESC,
    captured_at DESC NULLS LAST, id) AS r
  FROM grouped
), want AS (
  SELECT ranked.*, CASE WHEN r = 1 AND current THEN capture_id END AS live FROM ranked
)
SELECT s.host, w.type, w.url,
  CASE WHEN w.live IS NULL THEN 'stops showing' ELSE 'shows again' END AS change,
  w.captured_at::date AS its_capture,
  CASE WHEN w.live IS NULL AND NOT w.current THEN 'older crawl than ' || w.crawl_at::date
       WHEN w.live IS NULL THEN 'other locale (' || coalesce(nullif(w.store_loc, ''), 'none') || ' wins)'
       ELSE 'store locale ' || coalesce(nullif(w.store_loc, ''), 'none') END AS why,
  (SELECT count(*) FROM board_items i JOIN blocks b ON b.id = i.block_id WHERE b.capture_id = w.live_capture_id) AS board_items_on_it
FROM want w JOIN sites s ON s.id = w.site_id
WHERE w.live_capture_id IS DISTINCT FROM w.live
ORDER BY s.host, change DESC, w.type, w.url;
