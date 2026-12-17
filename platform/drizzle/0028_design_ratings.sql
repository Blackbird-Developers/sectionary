-- Migration 28: how good each store's design is, in the team's judgement (design quality ranking brief).
--
-- Staff rate a store's design in four tiers from its captures (the "Rate design" pile under /review),
-- tick what it does best, and mark single blocks as staff picks. The best stores and their picks then
-- come first on the wall, under Sites, in Flows, in search and through the MCP. A tier is a judgement
-- of the design as captured: it says nothing about speed, accessibility or conversion.
--
-- design_ratings      One row per rating, suggestion or pick. Nothing is ever deleted: an undo marks
--                     the row 'undone', and the store's tier is worked out again from what stands.
--   subject           'site' for a tier, 'block' for a staff pick.
--   site_id, host     The store. host is kept beside the id so the row still reads when the site is gone.
--   block_id          The block a pick is about.
--   kind              'rating' (a person's tier: only these count), 'suggestion' (an agent's tier with
--                     its reasons, waiting for a person: never a rating), 'pick' (a block marked a standout).
--   reviewer_*        Who: a person or an agent, as on the review tables. A rating is always a person's.
--   tier              1 Weak, 2 Standard, 3 Strong, 4 Exceptional (web/src/lib/design-rating.ts).
--   strengths         What the store does best, from a fixed list (same file).
--   note              Optional, except for tier 4 and tier 1, which need one line saying why.
--   capture_ids       The live captures of the store's pages when it was rated: the design it judged.
--   settles           A rating made in the "Settle" pile, where two raters were two tiers or more apart:
--                     it decides the store's tier until someone rates it again.
--   status            'active', 'undone' (taken back), and for a suggestion 'confirmed' (a person rated
--                     the store after it) or 'dismissed'.
--
-- On sites, worked out from the ratings by the app (web/src/server/design-ratings.ts), never typed:
--   design_tier           The middle value of each rater's latest rating (the lower middle for an even
--                         count), or the settling rating. NULL until rated.
--   design_strengths      The strengths at least half its raters ticked.
--   design_rated_at       When the latest rating that counts was made.
--   design_raters         How many people's ratings count.
--   design_settle         Two raters are two tiers or more apart and nobody has settled it.
--   design_check_again_at Set by the database when a rated store's design changed substantially between
--                         captures (below). The old tier stands until someone rates it again.
--   design_anchor         One of the stores shown in the pile as "what a 3 looks like".
-- On blocks:
--   staff_pick, staff_pick_at  A block marked a standout, whatever its store's tier.
--
-- Showing praise, never blame: tiers 1 and 2 only change the order. The app reads them on staff screens
-- and in ORDER BY, and sends a store's tier to anyone else only when it is 3 or 4 (the MCP) or as the
-- "Exceptional" mark at 4 (web/src/lib/design-rating.ts publicTier).
--
-- The columns are added with constant defaults, which only changes the catalogue. Hand-written, mirrored
-- in platform/src/schema.ts.

CREATE TABLE design_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject text NOT NULL CHECK (subject IN ('site', 'block')),
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  block_id uuid REFERENCES blocks(id) ON DELETE SET NULL,
  host text NOT NULL,
  kind text NOT NULL DEFAULT 'rating' CHECK (kind IN ('rating', 'suggestion', 'pick')),
  reviewer_kind text NOT NULL CHECK (reviewer_kind IN ('person', 'agent')),
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewer_label text NOT NULL,
  tier smallint CHECK (tier BETWEEN 1 AND 4),
  strengths text[] NOT NULL DEFAULT '{}',
  note text,
  capture_ids uuid[] NOT NULL DEFAULT '{}',
  settles boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'undone', 'confirmed', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A pick is about a block and has no tier; a rating or a suggestion is about a store and has one.
  CONSTRAINT design_ratings_shape CHECK ((kind = 'pick') = (subject = 'block') AND (kind = 'pick' OR tier IS NOT NULL)),
  -- An agent may suggest; only a person rates (brief, open question 6).
  CONSTRAINT design_ratings_person_rates CHECK (kind = 'suggestion' OR reviewer_kind = 'person'),
  CONSTRAINT design_ratings_agent_suggests CHECK (kind <> 'suggestion' OR reviewer_kind = 'agent'),
  -- Tier 4 and tier 1 say why, in a line: that line teaches the next reviewer and the learner.
  CONSTRAINT design_ratings_why CHECK (kind <> 'rating' OR tier NOT IN (1, 4) OR length(btrim(coalesce(note, ''))) > 0)
);
CREATE INDEX design_ratings_site_idx ON design_ratings(site_id, created_at DESC);
CREATE INDEX design_ratings_block_idx ON design_ratings(block_id, created_at DESC) WHERE block_id IS NOT NULL;
CREATE INDEX design_ratings_reviewer_idx ON design_ratings(reviewer_id, created_at DESC);
CREATE INDEX design_ratings_waiting_idx ON design_ratings(created_at) WHERE kind = 'suggestion' AND status = 'active';

ALTER TABLE sites
  ADD COLUMN design_tier smallint CHECK (design_tier BETWEEN 1 AND 4),
  ADD COLUMN design_strengths text[] NOT NULL DEFAULT '{}',
  ADD COLUMN design_rated_at timestamptz,
  ADD COLUMN design_raters integer NOT NULL DEFAULT 0,
  ADD COLUMN design_settle boolean NOT NULL DEFAULT false,
  ADD COLUMN design_check_again_at timestamptz,
  ADD COLUMN design_anchor boolean NOT NULL DEFAULT false;
CREATE INDEX sites_design_tier_idx ON sites(design_tier);

ALTER TABLE blocks
  ADD COLUMN staff_pick boolean NOT NULL DEFAULT false,
  ADD COLUMN staff_pick_at timestamptz;
CREATE INDEX blocks_staff_pick_idx ON blocks(staff_pick_at DESC) WHERE staff_pick;

-- Same posture as site_reviews (migration 25): RLS on, nothing for the Data API roles, and the web app's
-- role reads and writes it, through the staff routes only.
ALTER TABLE design_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON design_ratings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON design_ratings TO sectionary_app;
CREATE POLICY "web app" ON design_ratings TO sectionary_app USING (true) WITH CHECK (true);
-- What a rating changes about a store or a block, and nothing else.
GRANT UPDATE (design_tier, design_strengths, design_rated_at, design_raters, design_settle, design_check_again_at, design_anchor, updated_at) ON sites TO sectionary_app;
GRANT UPDATE (staff_pick, staff_pick_at, updated_at) ON blocks TO sectionary_app;

-- ---------------------------------------------------------------- the wall
-- The set of migration 0026, in a new order (brief section 4):
--   * A store's staff picks come before its other blocks: they win DISTINCT ON within their section and
--     are dealt first in the store's turns.
--   * Stores are still dealt one block a round, so no store stacks. Within a round, higher tiers come
--     earlier: 4, then 3, then stores not rated yet (so new stores are not buried), then 2, then 1.
--   * Within a tier, industries are dealt in turn (one store of each before a second of any), so the
--     first screen is not one kind of store. Then the store hash, as before.
-- store_order carries all of that as one text key, so the wall's index and query are unchanged.
-- A materialized view's query cannot be altered: drop and create it again. refresh_wall_shown() finds it
-- by name.
DROP MATERIALIZED VIEW wall_shown;
CREATE MATERIALIZED VIEW wall_shown AS
SELECT d.*,
  row_number() OVER (PARTITION BY d.store_id ORDER BY d.staff_pick DESC, md5(d.id::text))::int AS turn,
  row_number() OVER (PARTITION BY d.store_id, d.viewport ORDER BY d.staff_pick DESC, md5(d.id::text))::int AS vp_turn,
  o.store_order
FROM (
  SELECT DISTINCT ON (s.host, b.viewport, regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', ''))
    b.id, s.id AS store_id, s.host, b.viewport, coalesce(b.block_type, b.type_hint) AS block,
    p.type AS page_type, s.platform, s.theme_name, s.apps, s.industry, s.country,
    b.videos, b.background, b.capture_id, c.captured_at, b.block_index, b.staff_pick, s.design_tier
  FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
  WHERE c.id = p.live_capture_id
    AND NOT b.wall_hidden
  ORDER BY s.host, b.viewport, regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', ''),
    b.staff_pick DESC,
    array_position(ARRAY['home', 'collection', 'product']::text[], p.type) NULLS LAST,
    coalesce(b.block_type, b.type_hint) LIKE '%-part', p.url, b.block_index, b.id
) d
JOIN (
  SELECT t.store_id,
    t.tier_key::text || lpad(row_number() OVER (PARTITION BY t.tier_key, t.industry ORDER BY md5(t.store_id::text))::text, 6, '0') || md5(t.store_id::text) AS store_order
  FROM (
    SELECT DISTINCT s.id AS store_id, s.industry,
      CASE s.design_tier WHEN 4 THEN 1 WHEN 3 THEN 2 WHEN 2 THEN 4 WHEN 1 THEN 5 ELSE 3 END AS tier_key
    FROM sites s JOIN pages p ON p.site_id = s.id WHERE p.live_capture_id IS NOT NULL
  ) t
) o ON o.store_id = d.store_id;

-- Unique: REFRESH ... CONCURRENTLY needs it, and search joins by id.
CREATE UNIQUE INDEX wall_shown_id_idx ON wall_shown (id);
-- The mixed wall reads in this order and stops after a page.
CREATE INDEX wall_shown_order_idx ON wall_shown (turn, store_order, id);
CREATE INDEX wall_shown_vp_order_idx ON wall_shown (viewport, vp_turn, store_order, id);

GRANT SELECT ON wall_shown TO sectionary_app;
REVOKE ALL ON wall_shown FROM anon, authenticated;

-- A tier or a pick moves the order: both mark the set stale, like the other columns it reads.
DROP TRIGGER wall_changed_rows ON blocks;
CREATE TRIGGER wall_changed_rows AFTER INSERT OR DELETE OR UPDATE OF id, capture_id, viewport, block_type, type_hint, block_index, videos, background, wall_hidden, staff_pick
  ON blocks FOR EACH STATEMENT EXECUTE FUNCTION wall_changed();
DROP TRIGGER wall_changed_rows ON sites;
CREATE TRIGGER wall_changed_rows AFTER INSERT OR DELETE OR UPDATE OF id, host, platform, theme_name, apps, industry, country, design_tier
  ON sites FOR EACH STATEMENT EXECUTE FUNCTION wall_changed();

-- ---------------------------------------------------------------- check again
-- Ratings go stale. A capture's changes against the one before it are in capture_diffs (migration 0002,
-- written by the importer). When a page of a rated store goes live with a capture that changed a good part
-- of the page, the store is marked to be rated again: back in the pile, keeping its tier until then.
-- "A good part": at least 3 blocks added, removed or changed, and at least 30% of the new capture's blocks.
CREATE FUNCTION design_changed(p_capture uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce((
    SELECT (d.added_block_count + d.removed_block_count + d.changed_block_count) >= greatest(3, ceil(0.3 * greatest(1, (SELECT count(*) FROM blocks b WHERE b.capture_id = p_capture))))
    FROM capture_diffs d WHERE d.to_capture_id = p_capture ORDER BY d.created_at DESC LIMIT 1
  ), false);
$$;

-- The rule of migration 0027, unchanged (a page's live capture is its newest approved one, and a page whose
-- live capture moved lists its store as stale), and now a rated store whose design changed is checked again.
CREATE OR REPLACE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH moved AS (
    UPDATE pages p SET live_capture_id = l.id
    FROM (SELECT (SELECT c.id FROM captures c WHERE c.page_id = p_page AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1) AS id) l
    WHERE p.id = p_page AND p.live_capture_id IS DISTINCT FROM l.id
    RETURNING p.site_id, p.live_capture_id AS live
  ), listed AS (
    INSERT INTO design_stale (site_id) SELECT site_id FROM moved ON CONFLICT (site_id) DO NOTHING
  )
  UPDATE sites s SET design_check_again_at = now()
  FROM moved m
  WHERE s.id = m.site_id AND s.design_tier IS NOT NULL AND s.design_check_again_at IS NULL
    AND m.live IS NOT NULL AND design_changed(m.live);
$$;
