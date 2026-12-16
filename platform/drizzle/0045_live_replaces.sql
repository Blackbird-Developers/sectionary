-- Migration 45: an approved capture replaces the page it recaptures, everywhere (Leke, 9 Dec 2026).
--
-- After the blurred recapture of a Moon Juice product page was approved, the old capture's review block, with
-- shoppers' names readable, still opened by its link (?open=<id>, /api/blocks/<id>), from boards and through the
-- MCP. Two reasons:
--
--  1. Readers gated on "approved", not on "live": every older approved capture of a page stayed reachable by id.
--     That is fixed in the app (server/blocks.ts blockJoins now reaches live captures only). An old block id
--     follows to the block in the same place of the live capture (live_block_for below), or is gone.
--
--  2. A recapture under a slightly different address became a separate page, live beside the old one: a locale
--     prefix (skims.com/en-ie/products/x for skims.com/products/x), a query string (?variant=1, ?from=store_footer),
--     a trailing slash, a capital letter. That is fixed here:
--
-- pages.match_key        The page's address as one page: page_match_key(url) below. Pages of a store with the same
--                        key are the same page under different addresses.
--
-- THE RULE (refresh_live_capture, which migration 26 made the one place it lives): among the pages of a store with
-- the same match_key, the one whose newest approved capture is the newest has that capture live; the others have
-- none. With one page per key, as nearly every page is, that is migration 26's rule unchanged. A page that loses
-- its live capture this way keeps every row: taking down the capture that replaced it (reject, retake) brings it
-- back, exactly as an older capture of the same address comes back today.
--
-- live_block_for(block)  The block users reach for an old block id: the block itself while its capture is live;
--                        otherwise the block in the same place of the live capture of its page (same viewport and
--                        section, nearest position), or NULL when that capture has no such section. Used by
--                        /api/blocks/<id> (a redirect, or 410 Gone), boards and the MCP.
--
-- follow_board_items(page) Board items saved on blocks of a page group's captures that are no longer live move to
--                        the matching live block (two items that land on the same block become one, keeping the
--                        first place and any note). Run by the app's approval after a capture replaces another, and
--                        once below for what was replaced before today. An item whose block has no match stays as
--                        it is: the board keeps its place and says the block left the library.
--
-- Nothing is deleted from captures or blocks: old captures stay in their folders for Incoming's compare.

CREATE FUNCTION page_match_key(p_url text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(NULLIF(rtrim(regexp_replace(regexp_replace(regexp_replace(
    -- the path alone: no scheme or host, no query string or fragment, lower case
    lower(split_part(split_part(regexp_replace(coalesce(p_url, ''), '^[a-z][a-z0-9+.-]*://[^/]*', '', 'i'), '#', 1), '?', 1)),
    -- a leading language segment, with or without a region: /en, /en-ie, /fr_ca, /de-de/...
    '^/(en|fr|de|es|it|nl|pt|sv|da|no|nb|fi|pl|cs|ja|ko|zh|ar|he|tr|ru|el|hu|ro|sk|sl|hr|bg|uk|et|lv|lt|is|th|id|ms|vi)([-_][a-z]{2,4})?(/|$)', '/'),
    -- or a market segment on its own: /us, /eu, /intl/...
    '^/(us|gb|eu|au|ca|ie|nz|ch|at|be|dk|se|mx|br|sg|hk|jp|kr|in|ae|za|intl|global|row|ww)(/|$)', '/'),
    '/{2,}', '/', 'g'), '/'), ''), '/')
$$;

ALTER TABLE pages ADD COLUMN match_key text GENERATED ALWAYS AS (page_match_key(url)) STORED;
CREATE INDEX pages_match_idx ON pages (site_id, match_key);

-- The rule, once, for every page of the group p_page is in. As in migrations 0027 and 0028, a page whose live capture
-- moved lists its store for a design rebuild (design_stale), and a rated store whose design changed is checked again.
CREATE OR REPLACE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH grp AS (
    SELECT o.id FROM pages me JOIN pages o ON o.site_id = me.site_id AND o.match_key = me.match_key WHERE me.id = p_page
  ), newest AS (
    SELECT g.id AS page_id, n.id AS capture_id, n.captured_at
    FROM grp g LEFT JOIN LATERAL (SELECT c.id, c.captured_at FROM captures c WHERE c.page_id = g.id AND c.review_status = 'approved'
      ORDER BY c.captured_at DESC LIMIT 1) n ON true
  ), winner AS (
    SELECT page_id FROM newest WHERE capture_id IS NOT NULL ORDER BY captured_at DESC, page_id LIMIT 1
  ), want AS (
    SELECT n.page_id, CASE WHEN n.page_id = (SELECT page_id FROM winner) THEN n.capture_id END AS live FROM newest n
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

-- What every page's live capture should be, by the rule above: for the drift check and the release-day update.
CREATE FUNCTION live_capture_wanted() RETURNS TABLE (page_id uuid, live uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH newest AS (
    SELECT p.id AS page_id, p.site_id, p.match_key, n.id AS capture_id, n.captured_at
    FROM pages p LEFT JOIN LATERAL (SELECT c.id, c.captured_at FROM captures c WHERE c.page_id = p.id AND c.review_status = 'approved'
      ORDER BY c.captured_at DESC LIMIT 1) n ON true
  ), ranked AS (
    SELECT *, row_number() OVER (PARTITION BY site_id, match_key ORDER BY (capture_id IS NULL), captured_at DESC, page_id) AS r FROM newest
  )
  SELECT page_id, CASE WHEN r = 1 THEN capture_id END FROM ranked;
$$;

CREATE OR REPLACE FUNCTION live_capture_drift() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM pages p JOIN live_capture_wanted() w ON w.page_id = p.id WHERE p.live_capture_id IS DISTINCT FROM w.live;
$$;

-- A page that moves to another address (or store), or goes, changes the group it was in.
CREATE FUNCTION pages_match_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  other uuid;
BEGIN
  SELECT o.id INTO other FROM pages o WHERE o.site_id = OLD.site_id AND o.match_key = OLD.match_key AND o.id <> OLD.id LIMIT 1;
  IF other IS NOT NULL THEN PERFORM refresh_live_capture(other); END IF;
  IF TG_OP = 'UPDATE' THEN PERFORM refresh_live_capture(NEW.id); END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER pages_match AFTER UPDATE OF url, site_id OR DELETE ON pages FOR EACH ROW EXECUTE FUNCTION pages_match_changed();

-- The block users reach for a block id (see the top of this file).
CREATE FUNCTION live_block_for(p_block uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN op.live_capture_id = ob.capture_id THEN ob.id ELSE (
    SELECT nb.id FROM pages np JOIN blocks nb ON nb.capture_id = np.live_capture_id
    WHERE np.site_id = op.site_id AND np.match_key = op.match_key AND nb.viewport = ob.viewport
      AND (regexp_replace(coalesce(nb.block_type, nb.type_hint), '-part$', '') = regexp_replace(coalesce(ob.block_type, ob.type_hint), '-part$', '')
        OR nb.type_hint = ob.type_hint)
    ORDER BY (regexp_replace(coalesce(nb.block_type, nb.type_hint), '-part$', '') <> regexp_replace(coalesce(ob.block_type, ob.type_hint), '-part$', '')),
      abs(nb.block_index - ob.block_index), abs(nb.top - ob.top), nb.id
    LIMIT 1) END
  FROM blocks ob JOIN captures oc ON oc.id = ob.capture_id JOIN pages op ON op.id = oc.page_id
  WHERE ob.id = p_block;
$$;

-- Board items of a page group follow its live capture (see the top of this file). Returns how many items changed.
CREATE FUNCTION follow_board_items(p_page uuid) RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH m AS (
    SELECT x.id AS item, x.target,
      -- One item per board and block: an item already on the target stays, else the first placed (one with a note first).
      row_number() OVER (PARTITION BY x.board_id, x.target ORDER BY x.on_target DESC, (x.note IS NULL), x.position, x.created_at, x.id) = 1 AS keep
    FROM (
      SELECT i.id, i.board_id, i.note, i.position, i.created_at, live_block_for(i.block_id) AS target, false AS on_target
      FROM pages me JOIN pages p ON p.site_id = me.site_id AND p.match_key = me.match_key
        JOIN captures c ON c.page_id = p.id JOIN blocks b ON b.capture_id = c.id JOIN board_items i ON i.block_id = b.id
      WHERE me.id = p_page AND c.id IS DISTINCT FROM p.live_capture_id
      UNION ALL
      SELECT i.id, i.board_id, i.note, i.position, i.created_at, i.block_id, true
      FROM pages me JOIN pages p ON p.site_id = me.site_id AND p.match_key = me.match_key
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

REVOKE ALL ON FUNCTION page_match_key(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_capture_wanted() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION pages_match_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_block_for(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION follow_board_items(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION page_match_key(text) TO sectionary_app;
GRANT EXECUTE ON FUNCTION live_block_for(uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION follow_board_items(uuid) TO sectionary_app;

-- Release day: pages that are the same page under another address keep only the newest approved capture live (through
-- the rule itself, so their stores are listed for a design rebuild too). Nothing changes for a page alone at its key.
SELECT refresh_live_capture(w.page_id) FROM pages p JOIN live_capture_wanted() w ON w.page_id = p.id WHERE p.live_capture_id IS DISTINCT FROM w.live;

-- And boards saved on blocks that were replaced before today follow them, one page group at a time.
SELECT follow_board_items(g.page_id) FROM (
  SELECT DISTINCT ON (p.site_id, p.match_key) p.id AS page_id
  FROM board_items i JOIN blocks b ON b.id = i.block_id JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id
  WHERE c.id IS DISTINCT FROM p.live_capture_id
  ORDER BY p.site_id, p.match_key
) g;
