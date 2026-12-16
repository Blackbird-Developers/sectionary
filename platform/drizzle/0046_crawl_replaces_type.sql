-- Migration 46: a store's newer crawl replaces its older pages of the same type, and one store shows one locale (Leke, 10 Dec 2026).
--
-- Migration 45 made an approval replace the same page under another address. Two things it left, seen live the same day:
--
--  1. thesill.com's 9 Dec crawl picked other products (Waxed Amaryllis Bulb) than its earlier ones (Plant of the Month
--     Club, Gift Card). Approving the new product page added it, and the old product pages stayed beside it. Leke: a
--     store's newer crawl replaces its older pages of that type. Now, for product and collection pages: once a capture
--     of a newer crawl of the store is approved for that type, the store's pages of that type whose newest approved
--     capture is from an older crawl stop showing. Pages count as one crawl when captured within 12 hours of the
--     newest one (a crawl of a store takes minutes; two crawls of one store are days apart).
--     Retakes and A/B captures are not crawls: a page retake (retake_jobs, or a block review's retake answer) or an
--     A/B capture ("Retakes <day>", "ab-capture <day>" runs) brings that page's capture up to date without hiding the
--     newer crawl's other pages. A retake of an older page shows that page again beside them.
--     Home and cart pages are left to migration 45's rule (one per address group), as before.
--
--  2. every-foods.com was crawled under both /collections/all-products and /de/collections/all-products minutes apart.
--     Migration 45 showed the later one, the English page, beside the store's German home and product pages. Now, among
--     addresses of one page captured in the same crawl, the one in the store's locale wins: the locale prefix most of the
--     store's newest crawl uses (store pages at the root, as /, say nothing about it). Across crawls the newest still wins.
--
-- Old block ids: live_block_for follows a block of a page that left this way to the same section of the store's newest
-- live page of that type, as it already did for the same page under another address. follow_board_items moves board
-- items store-wide. Nothing is deleted: a takedown of the newer crawl's capture brings the older pages back.

-- The locale prefix of an address ('' for none): the segment page_match_key (migration 45) leaves out.
CREATE FUNCTION page_locale(p_url text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(substring(lower(split_part(split_part(regexp_replace(coalesce(p_url, ''), '^[a-z][a-z0-9+.-]*://[^/]*', '', 'i'), '#', 1), '?', 1))
    from '^/((?:en|fr|de|es|it|nl|pt|sv|da|no|nb|fi|pl|cs|ja|ko|zh|ar|he|tr|ru|el|hu|ro|sk|sl|hr|bg|uk|et|lv|lt|is|th|id|ms|vi)(?:[-_][a-z]{2,4})?|(?:us|gb|eu|au|ca|ie|nz|ch|at|be|dk|se|mx|br|sg|hk|jp|kr|in|ae|za|intl|global|row|ww))(?:/|$)'), '')
$$;

CREATE INDEX retake_jobs_capture_idx ON retake_jobs (capture_id) WHERE capture_id IS NOT NULL;

-- A capture that is not a crawl of its store: a page retake's answer, or an A/B capture.
CREATE FUNCTION capture_not_crawl(p_capture uuid, p_run text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(p_run ILIKE 'retakes %' OR p_run ILIKE 'ab-capture %', false)
    OR EXISTS (SELECT 1 FROM retake_jobs j WHERE j.capture_id = p_capture)
    OR EXISTS (SELECT 1 FROM block_reviews r WHERE r.answer_capture_id = p_capture AND r.action = 'retake');
$$;

-- THE RULE: what each page's live capture should be, for one store (p_site) or all of them (NULL).
--   1. A page's candidate is its newest approved capture.
--   2. A product or collection page is current while that capture is no more than 12 hours older than the store's newest
--      approved crawl capture of that type (retakes and A/B captures do not count as crawls, but a page they captured
--      after it is current). Other types are always current.
--   3. Among the current pages of one address group (site_id, match_key), one is live: the newest crawl's (within 12
--      hours of the group's newest), in the store's locale first, then the newest, then the lowest id.
CREATE FUNCTION live_wanted(p_site uuid) RETURNS TABLE (page_id uuid, live uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH pg AS (
    SELECT p.id, p.site_id, p.type, p.match_key, page_locale(p.url) AS loc FROM pages p WHERE p_site IS NULL OR p.site_id = p_site
  ), appr AS (
    SELECT c.id, c.page_id, c.captured_at, capture_not_crawl(c.id, c.import_run) AS side
    FROM captures c JOIN pg ON pg.id = c.page_id WHERE c.review_status = 'approved'
  ), newest AS (
    SELECT DISTINCT ON (pg.id) pg.id, pg.site_id, pg.type, pg.match_key, pg.loc, a.id AS capture_id, a.captured_at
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
    SELECT n.*, sl.loc AS store_loc,
      (n.capture_id IS NOT NULL AND (k.n IS NULL OR n.captured_at >= k.n - interval '12 hours')) AS current
    FROM newest n LEFT JOIN crawl k ON k.site_id = n.site_id AND k.type = n.type LEFT JOIN store_loc sl ON sl.site_id = n.site_id
  ), grouped AS (
    SELECT cur.*, max(captured_at) FILTER (WHERE current) OVER (PARTITION BY site_id, match_key) AS gmax FROM cur
  ), ranked AS (
    SELECT grouped.*, row_number() OVER (PARTITION BY site_id, match_key ORDER BY current DESC,
      (captured_at >= gmax - interval '12 hours') DESC NULLS LAST, (loc IS NOT DISTINCT FROM store_loc) DESC,
      captured_at DESC NULLS LAST, id) AS r
    FROM grouped
  )
  SELECT id, CASE WHEN r = 1 AND current THEN capture_id END FROM ranked;
$$;

-- The rule, once, for the store p_page is in (one approval can move several of its pages now). As in migrations 0027,
-- 0028 and 0045, a page whose live capture moved lists its store for a design rebuild, and a rated store whose design
-- changed is checked again.
CREATE OR REPLACE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH want AS (
    SELECT w.page_id, w.live FROM pages me CROSS JOIN LATERAL live_wanted(me.site_id) w WHERE me.id = p_page
  ), moved AS (
    UPDATE pages p SET live_capture_id = w.live FROM want w WHERE p.id = w.page_id AND p.live_capture_id IS DISTINCT FROM w.live
    RETURNING p.site_id, p.live_capture_id AS live
  ), listed AS (
    INSERT INTO design_stale (site_id) SELECT DISTINCT site_id FROM moved ON CONFLICT (site_id) DO NOTHING
  )
  UPDATE sites s SET design_check_again_at = now()
  FROM (SELECT site_id, live FROM moved WHERE live IS NOT NULL) m
  WHERE s.id = m.site_id AND s.design_tier IS NOT NULL AND s.design_check_again_at IS NULL AND design_changed(m.live);
$$;

CREATE OR REPLACE FUNCTION live_capture_wanted() RETURNS TABLE (page_id uuid, live uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT page_id, live FROM live_wanted(NULL);
$$;

-- A page that moves to another address, store or type, or goes, changes what its store shows.
CREATE OR REPLACE FUNCTION pages_match_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  other uuid;
BEGIN
  SELECT o.id INTO other FROM pages o WHERE o.site_id = OLD.site_id AND o.id <> OLD.id LIMIT 1;
  IF other IS NOT NULL THEN PERFORM refresh_live_capture(other); END IF;
  IF TG_OP = 'UPDATE' THEN PERFORM refresh_live_capture(NEW.id); END IF;
  RETURN NULL;
END $$;

DROP TRIGGER pages_match ON pages;
CREATE TRIGGER pages_match AFTER UPDATE OF url, site_id, type OR DELETE ON pages FOR EACH ROW EXECUTE FUNCTION pages_match_changed();

-- The block users reach for a block id: the block itself while its capture is live; else the block in the same place of
-- the live capture of its page under any address; else, for a product or collection page a newer crawl replaced, of the
-- store's newest live page of that type. Same viewport and section (or type hint), nearest position. NULL when none.
CREATE OR REPLACE FUNCTION live_block_for(p_block uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN op.live_capture_id = ob.capture_id THEN ob.id ELSE (
    SELECT nb.id FROM pages np JOIN captures nc ON nc.id = np.live_capture_id JOIN blocks nb ON nb.capture_id = nc.id
    WHERE np.site_id = op.site_id AND nb.viewport = ob.viewport
      AND (np.match_key = op.match_key OR (np.type = op.type AND op.type IN ('product', 'collection')
        AND NOT EXISTS (SELECT 1 FROM pages g WHERE g.site_id = op.site_id AND g.match_key = op.match_key AND g.live_capture_id IS NOT NULL)))
      AND (regexp_replace(coalesce(nb.block_type, nb.type_hint), '-part$', '') = regexp_replace(coalesce(ob.block_type, ob.type_hint), '-part$', '')
        OR nb.type_hint = ob.type_hint)
    ORDER BY (np.match_key = op.match_key) DESC,
      (regexp_replace(coalesce(nb.block_type, nb.type_hint), '-part$', '') <> regexp_replace(coalesce(ob.block_type, ob.type_hint), '-part$', '')),
      nc.captured_at DESC, np.id, abs(nb.block_index - ob.block_index), abs(nb.top - ob.top), nb.id
    LIMIT 1) END
  FROM blocks ob JOIN captures oc ON oc.id = ob.capture_id JOIN pages op ON op.id = oc.page_id
  WHERE ob.id = p_block;
$$;

-- Board items of a store follow what it shows (migration 45, store-wide now). Returns how many items changed.
CREATE OR REPLACE FUNCTION follow_board_items(p_page uuid) RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (
    SELECT x.id AS item, x.target,
      -- One item per board and block: an item already on the target stays, else the first placed (one with a note first).
      row_number() OVER (PARTITION BY x.board_id, x.target ORDER BY x.on_target DESC, (x.note IS NULL), x.position, x.created_at, x.id) = 1 AS keep
    FROM (
      SELECT i.id, i.board_id, i.note, i.position, i.created_at, live_block_for(i.block_id) AS target, false AS on_target
      FROM pages me JOIN pages p ON p.site_id = me.site_id
        JOIN captures c ON c.page_id = p.id JOIN blocks b ON b.capture_id = c.id JOIN board_items i ON i.block_id = b.id
      WHERE me.id = p_page AND c.id IS DISTINCT FROM p.live_capture_id
      UNION ALL
      SELECT i.id, i.board_id, i.note, i.position, i.created_at, i.block_id, true
      FROM pages me JOIN pages p ON p.site_id = me.site_id
        JOIN blocks b ON b.capture_id = p.live_capture_id JOIN board_items i ON i.block_id = b.id
      WHERE me.id = p_page
    ) x WHERE x.target IS NOT NULL
  ), merged AS (
    DELETE FROM board_items i USING m WHERE i.id = m.item AND NOT m.keep RETURNING i.id
  ), moved AS (
    UPDATE board_items i SET block_id = m.target, updated_at = now() FROM m WHERE i.id = m.item AND m.keep AND i.block_id <> m.target RETURNING i.id
  )
  SELECT ((SELECT count(*) FROM merged) + (SELECT count(*) FROM moved))::int;
$$;

REVOKE ALL ON FUNCTION page_locale(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION capture_not_crawl(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_wanted(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_capture_wanted() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pages_match_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_block_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION follow_board_items(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION live_block_for(uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION follow_board_items(uuid) TO sectionary_app;

-- Release day: every store whose pages are not what the rule wants is brought in line (through the rule itself, so its
-- design is rebuilt too), then its boards follow.
SELECT refresh_live_capture(x.page_id) FROM (
  SELECT DISTINCT ON (p.site_id) p.id AS page_id FROM pages p JOIN live_capture_wanted() w ON w.page_id = p.id
  WHERE p.live_capture_id IS DISTINCT FROM w.live ORDER BY p.site_id, p.id
) x;

SELECT follow_board_items(g.page_id) FROM (
  SELECT DISTINCT ON (p.site_id) p.id AS page_id
  FROM board_items i JOIN blocks b ON b.id = i.block_id JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id
  WHERE c.id IS DISTINCT FROM p.live_capture_id
  ORDER BY p.site_id, p.id
) g;
