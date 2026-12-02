-- Migration 26: nothing new goes live until staff approve it (block-review brief, section 8).
--
-- Until now the importer wrote straight to the live tables and every screen showed the latest
-- capture of each page, so a bad recapture replaced a good one the moment it was imported. From
-- here a capture (one page, one harvest) waits until a staff member approves it, and what users see
-- is the latest APPROVED capture of each page.
--
-- captures.review_status   'pending'   imported, waiting in /review/incoming; no user sees it
--                          'approved'  may be shown; the newest approved capture of a page is live
--                          'rejected'  never shown; the rows stay (nothing is deleted)
--                          'retake'    never shown; the page was sent back to the crawler
--   reviewed_by, reviewed_by_id, reviewed_at, review_note   who decided, when and why
--   review_checks          what the server warned about when a live page was taken down (it would leave
--                          the store without that page, or without any), each marked overridden when
--                          the reviewer went ahead: who and why are the columns above
--   import_run             the harvest run that brought it in (a label the importer gives every
--                          capture of one run), so the incoming screen groups by run
--   incoming               what the manifest said about the store and the page ({ site, page, tech }).
--                          The importer used to write these onto sites, pages and site_tech at once,
--                          which changed a live store's platform, theme and apps (the wall's filters)
--                          from a capture nobody had looked at. They are held here and written when
--                          the capture goes live (apply_capture_facts).
--
-- pages.live_capture_id    The capture of the page users see: its newest approved capture, or NULL
--                          when it has none (a new page still waiting, or one taken down). THE RULE
--                          LIVES IN ONE PLACE: refresh_live_capture() below, run by a trigger on every
--                          change to a capture that could move it. Every reader (the wall's view, the
--                          API, the MCP, the tagger, the design jobs) joins on this column and never
--                          works "latest" out for itself, so the rule cannot drift between them.
--
-- Release day: every capture that exists is marked approved and every page's live capture is its
-- latest one, which is exactly what was shown before. Nothing disappears.

ALTER TABLE captures
  ADD COLUMN review_status text NOT NULL DEFAULT 'approved' CHECK (review_status IN ('pending', 'approved', 'rejected', 'retake')),
  ADD COLUMN reviewed_by text,
  ADD COLUMN reviewed_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at timestamptz,
  ADD COLUMN review_note text,
  ADD COLUMN review_checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN import_run text,
  ADD COLUMN incoming jsonb;

UPDATE captures SET reviewed_by = 'migration 26', reviewed_at = now(), review_note = 'Live before incoming approval existed.';

-- From now on a capture written without a status waits: an importer running older code cannot publish.
ALTER TABLE captures ALTER COLUMN review_status SET DEFAULT 'pending';

-- The incoming pile and its age read the captures that are not approved; they are few.
CREATE INDEX captures_waiting_idx ON captures (review_status, created_at) WHERE review_status <> 'approved';
CREATE INDEX captures_run_idx ON captures (import_run) WHERE import_run IS NOT NULL;

ALTER TABLE pages ADD COLUMN live_capture_id uuid REFERENCES captures(id) ON DELETE SET NULL;

UPDATE pages p SET live_capture_id = (SELECT c.id FROM captures c WHERE c.page_id = p.id AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1);

-- The rule, once: a page's live capture is its newest approved one.
CREATE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE pages p SET live_capture_id = l.id
  FROM (SELECT (SELECT c.id FROM captures c WHERE c.page_id = p_page AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1) AS id) l
  WHERE p.id = p_page AND p.live_capture_id IS DISTINCT FROM l.id;
$$;

CREATE FUNCTION captures_live_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM refresh_live_capture(OLD.page_id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM refresh_live_capture(NEW.page_id); END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER captures_live AFTER INSERT OR DELETE OR UPDATE OF review_status, captured_at, page_id
  ON captures FOR EACH ROW EXECUTE FUNCTION captures_live_changed();

-- How many pages have a live capture that is not what the rule says: always 0. For tests and for a
-- check by hand after anything unusual (npm run approve -- --status prints it).
CREATE FUNCTION live_capture_drift() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM pages p
  WHERE p.live_capture_id IS DISTINCT FROM
    (SELECT c.id FROM captures c WHERE c.page_id = p.id AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1);
$$;

-- What a capture's manifest said about its store and page, written when the capture is the live
-- one. The same fields the importer wrote at import before this migration, by the same rules: apps
-- are added to the ones known, a store's title comes from its home page only.
CREATE FUNCTION apply_capture_facts(p_capture uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c captures;
  v_site uuid;
  s jsonb;
  g jsonb;
BEGIN
  SELECT * INTO c FROM captures WHERE id = p_capture;
  IF NOT FOUND OR c.incoming IS NULL THEN RETURN false; END IF;
  SELECT p.site_id INTO v_site FROM pages p WHERE p.id = c.page_id AND p.live_capture_id = c.id;
  IF v_site IS NULL THEN RETURN false; END IF;
  s := coalesce(c.incoming->'site', '{}'::jsonb);
  g := coalesce(c.incoming->'page', '{}'::jsonb);

  UPDATE sites SET
    origin = coalesce(s->>'origin', origin), platform = s->>'platform', builder = s->>'builder',
    theme = NULLIF(s->'theme', 'null'::jsonb), theme_name = s->>'themeName', theme_version = s->>'themeVersion',
    apps = (SELECT coalesce(array_agg(DISTINCT app), '{}') FROM unnest(apps || ARRAY(SELECT jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(s->'apps') = 'array' THEN s->'apps' ELSE '[]'::jsonb END))) app),
    title = CASE WHEN s ? 'title' THEN s->>'title' ELSE title END,
    currency = s->>'currency', locale = s->>'locale', updated_at = now()
  WHERE id = v_site;

  UPDATE pages SET
    type = coalesce(g->>'type', type), slug = coalesce(g->>'slug', slug), title = g->>'title', description = g->>'description',
    canonical = g->>'canonical', og_image = g->>'ogImage', lang = g->>'lang', h1 = g->>'h1', updated_at = now()
  WHERE id = c.page_id;

  INSERT INTO site_tech (site_id, kind, name, version)
  SELECT v_site, t->>'kind', t->>'name', t->>'version'
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.incoming->'tech') = 'array' THEN c.incoming->'tech' ELSE '[]'::jsonb END) t
  WHERE t->>'kind' IS NOT NULL AND t->>'name' IS NOT NULL
  ON CONFLICT (site_id, kind, name) DO UPDATE SET version = excluded.version, updated_at = now();
  RETURN true;
END $$;

-- The one way a capture's status changes: who decided, when and why are written with it, the
-- trigger above moves the page's live capture, and a capture that became live publishes its facts.
-- Returns the status it had, or NULL when there is no such capture. The app's role may run this and
-- nothing else on captures: it cannot write the table.
CREATE FUNCTION set_capture_status(p_capture uuid, p_status text, p_by text, p_by_id uuid, p_note text, p_checks jsonb DEFAULT '[]'::jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  was text;
BEGIN
  SELECT review_status INTO was FROM captures WHERE id = p_capture FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE captures SET review_status = p_status, reviewed_by = p_by, reviewed_by_id = p_by_id, reviewed_at = now(),
    review_note = NULLIF(btrim(coalesce(p_note, '')), ''), review_checks = coalesce(p_checks, '[]'::jsonb), updated_at = now()
  WHERE id = p_capture;
  IF p_status = 'approved' THEN PERFORM apply_capture_facts(p_capture); END IF;
  RETURN was;
END $$;

REVOKE ALL ON FUNCTION refresh_live_capture(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION captures_live_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION live_capture_drift() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION apply_capture_facts(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION set_capture_status(uuid, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION live_capture_drift() TO sectionary_app;
GRANT EXECUTE ON FUNCTION set_capture_status(uuid, text, text, uuid, text, jsonb) TO sectionary_app;

-- The wall's set, as in migration 0019, from each page's live capture instead of its latest one.
-- A materialized view's query cannot be altered: drop and create it again. refresh_wall_shown()
-- finds it by name.
DROP MATERIALIZED VIEW wall_shown;
CREATE MATERIALIZED VIEW wall_shown AS
SELECT d.*,
  row_number() OVER (PARTITION BY d.store_id ORDER BY md5(d.id::text))::int AS turn,
  row_number() OVER (PARTITION BY d.store_id, d.viewport ORDER BY md5(d.id::text))::int AS vp_turn,
  md5(d.store_id::text) AS store_order
FROM (
  SELECT DISTINCT ON (s.host, b.viewport, regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', ''))
    b.id, s.id AS store_id, s.host, b.viewport, coalesce(b.block_type, b.type_hint) AS block,
    p.type AS page_type, s.platform, s.theme_name, s.apps, s.industry, s.country,
    b.videos, b.background, b.capture_id, c.captured_at, b.block_index
  FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
  WHERE c.id = p.live_capture_id
    AND NOT b.wall_hidden
  ORDER BY s.host, b.viewport, regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', ''),
    array_position(ARRAY['home', 'collection', 'product']::text[], p.type) NULLS LAST,
    coalesce(b.block_type, b.type_hint) LIKE '%-part', p.url, b.block_index, b.id
) d;

-- Unique: REFRESH ... CONCURRENTLY needs it, and search joins by id.
CREATE UNIQUE INDEX wall_shown_id_idx ON wall_shown (id);
-- The mixed wall reads in this order and stops after a page.
CREATE INDEX wall_shown_order_idx ON wall_shown (turn, store_order, id);
CREATE INDEX wall_shown_vp_order_idx ON wall_shown (viewport, vp_turn, store_order, id);

GRANT SELECT ON wall_shown TO sectionary_app;
REVOKE ALL ON wall_shown FROM anon, authenticated;

-- An approval moves a page's live capture: that marks the wall's set stale like the other columns it reads.
DROP TRIGGER wall_changed_rows ON pages;
CREATE TRIGGER wall_changed_rows AFTER INSERT OR DELETE OR UPDATE OF id, site_id, type, url, live_capture_id
  ON pages FOR EACH STATEMENT EXECUTE FUNCTION wall_changed();
