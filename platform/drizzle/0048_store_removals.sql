-- Migration 48: removing a store (docs/STORE-REMOVAL.md, RM-06, RM-07 and RM-09).
--
-- Migration 47 hides a store the moment a removal request arrives. This one deletes it, when staff run
-- remove-store from the staff queue (/review/removals) or the command line (web/src/server/store-removal.ts):
--
--   store_rows()          What remove_store_rows() would delete for a host, counted per table: the queue's preview.
--   remove_store_rows()   Every row about the store and its subdomains, in one transaction: the store, its pages,
--                         captures, blocks (with their text, AI description and search vectors), change records,
--                         technology, A/B records and people's answers about them (migration 43), reviews and
--                         ratings, retakes and recipes, saved copies on boards, follows. Returns the counts. Running it again finds nothing and returns zeros. Before it, the
--                         app deletes the store's files from storage; after it, it tells the CDN to forget them.
--                         Two things stay, both needed to keep the promise: the host on the block list, and the
--                         requests (takedown_requests) with the removal record below.
--   store_object_urls()   The addresses of the store's files that rows point at (pictures, slices, thumbnails, clips,
--                         A/B version pictures), less any another store's rows point at too: keys written before
--                         3 Dec 2026 could lack the host and be shared (src/capture-root.ts).
--   store_removals        One row per run of remove-store: host, who, when, how many files were found, deleted and
--                         kept, rows per table, the CDN invalidation, and the outcome. The record staff check counts
--                         against.
--   boards.removed_items  Saves taken off the board because their store was removed: the board says so
--                         ("removed at the store's request") instead of losing them without a word.
--   takedown_requests.warned_at  When the 24-hour warning went out for the request, so it goes once, whichever
--                         server sends it (web/src/server/removal-daily.ts).
--
-- remove_store_rows runs as its owner (the role running migrations), as delete_user does (migration 40): the app's
-- role may not delete most of these rows. Only sectionary_app may call the functions.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE store_removals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host text NOT NULL,
  request_id uuid REFERENCES takedown_requests(id) ON DELETE SET NULL,
  by_kind text NOT NULL CHECK (by_kind IN ('staff', 'cli')),
  by_user uuid REFERENCES users(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  objects_found integer NOT NULL DEFAULT 0,
  objects_deleted integer NOT NULL DEFAULT 0,
  objects_kept integer NOT NULL DEFAULT 0,
  object_errors integer NOT NULL DEFAULT 0,
  rows jsonb NOT NULL DEFAULT '{}',
  cdn text,
  outcome text NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'done', 'failed')),
  note text
);
CREATE INDEX store_removals_host_idx ON store_removals (host, started_at DESC);

ALTER TABLE boards ADD COLUMN removed_items integer NOT NULL DEFAULT 0;
ALTER TABLE takedown_requests ADD COLUMN warned_at timestamptz;

-- The stores a removal of p_host covers: the host and its subdomains, as the block list does.
CREATE FUNCTION store_sites(p_host text) RETURNS TABLE (id uuid, host text)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT s.id, s.host FROM sites s, (SELECT host_key(p_host) AS k) h
  WHERE h.k <> '' AND (host_key(s.host) = h.k OR right(host_key(s.host), length(h.k) + 1) = '.' || h.k);
$$;

-- A host matches p_host, or is a subdomain of it.
CREATE FUNCTION host_under(p_value text, p_host text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT host_key(p_host) <> '' AND (host_key(p_value) = host_key(p_host) OR right(host_key(p_value), length(host_key(p_host)) + 1) = '.' || host_key(p_host));
$$;

-- Every file address a set of blocks, captures and A/B pictures points at.
CREATE FUNCTION object_urls_of(p_sites uuid[]) RETURNS TABLE (url text)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH b AS (
    SELECT b.* FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(p_sites)
  ), c AS (
    SELECT c.* FROM captures c JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(p_sites)
  ), vp AS (
    SELECT v FROM c, LATERAL (VALUES (c.desktop), (c.mobile)) AS x(v) WHERE jsonb_typeof(v) = 'object'
  )
  SELECT DISTINCT u FROM (
    SELECT image_key FROM b UNION ALL SELECT thumbnail_key FROM b
    UNION ALL SELECT s ->> 'src' FROM b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.image_slices) = 'array' THEN b.image_slices ELSE '[]' END) s
    UNION ALL SELECT b.clip ->> 'url' FROM b UNION ALL SELECT b.clip ->> 'poster' FROM b
    UNION ALL SELECT v -> 'image' ->> 'src' FROM vp UNION ALL SELECT v -> 'image' ->> 'thumbnail' FROM vp
    UNION ALL SELECT s ->> 'src' FROM vp, jsonb_array_elements(CASE WHEN jsonb_typeof(v -> 'image' -> 'slices') = 'array' THEN v -> 'image' -> 'slices' ELSE '[]' END) s
    UNION ALL SELECT x.image_key FROM ab_version_shots x JOIN b ON b.id = x.block_id
    UNION ALL SELECT x.thumbnail_key FROM ab_version_shots x JOIN b ON b.id = x.block_id
  ) AS all_urls(u)
  WHERE u IS NOT NULL AND u <> '';
$$;

CREATE FUNCTION store_object_urls(p_host text) RETURNS TABLE (url text, shared boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH mine AS (SELECT url FROM object_urls_of(ARRAY(SELECT id FROM store_sites(p_host)))),
  theirs AS (SELECT url FROM object_urls_of(ARRAY(SELECT s.id FROM sites s WHERE s.id NOT IN (SELECT id FROM store_sites(p_host)))) WHERE url IN (SELECT url FROM mine))
  SELECT m.url, m.url IN (SELECT url FROM theirs) FROM mine m;
$$;

-- What a removal of p_host would delete, per table. The same conditions as remove_store_rows below.
CREATE FUNCTION store_rows(p_host text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sites uuid[] := ARRAY(SELECT id FROM store_sites(p_host));
  v_hosts text[] := ARRAY(SELECT host FROM store_sites(p_host));
  v_blocks uuid[] := ARRAY(SELECT b.id FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(v_sites));
BEGIN
  RETURN jsonb_build_object(
    'sites', cardinality(v_sites),
    'pages', (SELECT count(*) FROM pages WHERE site_id = ANY(v_sites)),
    'captures', (SELECT count(*) FROM captures c JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(v_sites)),
    'blocks', cardinality(v_blocks),
    'board_items', (SELECT count(*) FROM board_items WHERE block_id = ANY(v_blocks) OR site_host = ANY(v_hosts)),
    'store_follows', (SELECT count(*) FROM store_follows WHERE site_id = ANY(v_sites)),
    'ab_experiments', (SELECT count(*) FROM ab_experiments WHERE site_id = ANY(v_sites) OR host_under(host, p_host)),
    'ab_observations', (SELECT count(*) FROM ab_observations WHERE host_under(host, p_host)),
    'ab_test_reviews', (SELECT count(*) FROM ab_test_reviews r WHERE host_under(r.host, p_host)
      OR r.experiment_id IN (SELECT e.id FROM ab_experiments e WHERE e.site_id = ANY(v_sites) OR host_under(e.host, p_host))),
    'block_reviews', (SELECT count(*) FROM block_reviews WHERE block_id = ANY(v_blocks) OR host_under(capture_key ->> 'host', p_host)),
    'site_reviews', (SELECT count(*) FROM site_reviews WHERE site_id = ANY(v_sites) OR host_under(host, p_host)),
    'design_ratings', (SELECT count(*) FROM design_ratings WHERE site_id = ANY(v_sites) OR block_id = ANY(v_blocks) OR host_under(host, p_host)),
    'capture_recipes', (SELECT count(*) FROM capture_recipes WHERE host_under(host, p_host)),
    'retake_jobs', (SELECT count(*) FROM retake_jobs WHERE host_under(host, p_host))
  );
END $$;

CREATE FUNCTION remove_store_rows(p_host text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sites uuid[] := ARRAY(SELECT id FROM store_sites(p_host));
  v_hosts text[] := ARRAY(SELECT host FROM store_sites(p_host));
  v_blocks uuid[] := ARRAY(SELECT b.id FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(v_sites));
  v_counts jsonb := '{}';
  n bigint;
BEGIN
  IF host_key(p_host) = '' THEN RAISE EXCEPTION 'no host'; END IF;
  IF NOT host_blocked(p_host) THEN RAISE EXCEPTION 'block % first: a store is removed only once it is on the block list', host_key(p_host); END IF;

  -- Boards say how many saves went, before the saves go.
  UPDATE boards b SET removed_items = b.removed_items + x.n, updated_at = now()
  FROM (SELECT board_id, count(*)::int AS n FROM board_items WHERE block_id = ANY(v_blocks) OR site_host = ANY(v_hosts) GROUP BY board_id) x
  WHERE b.id = x.board_id;
  DELETE FROM board_items WHERE block_id = ANY(v_blocks) OR site_host = ANY(v_hosts);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('board_items', n);

  DELETE FROM block_views WHERE block_id = ANY(v_blocks);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('block_views', n);
  DELETE FROM block_reviews WHERE block_id = ANY(v_blocks) OR host_under(capture_key ->> 'host', p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('block_reviews', n);
  DELETE FROM site_reviews WHERE site_id = ANY(v_sites) OR host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('site_reviews', n);
  DELETE FROM design_ratings WHERE site_id = ANY(v_sites) OR block_id = ANY(v_blocks) OR host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('design_ratings', n);
  DELETE FROM capture_recipes WHERE host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('capture_recipes', n);
  DELETE FROM retake_jobs WHERE host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('retake_jobs', n);
  -- People's answers about the store's A/B tests (migration 43, /review/ab). Before the tests: the link to a test is
  -- ON DELETE SET NULL, so they would outlive it, with the store's host and page address.
  DELETE FROM ab_test_reviews r WHERE host_under(r.host, p_host)
    OR r.experiment_id IN (SELECT e.id FROM ab_experiments e WHERE e.site_id = ANY(v_sites) OR host_under(e.host, p_host));
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('ab_test_reviews', n);
  DELETE FROM ab_experiments WHERE site_id = ANY(v_sites) OR host_under(host, p_host); -- variations go with them
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('ab_experiments', n);
  DELETE FROM ab_observations WHERE host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('ab_observations', n);
  DELETE FROM ab_version_shots WHERE block_id = ANY(v_blocks) OR host_under(host, p_host);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('ab_version_shots', n);
  DELETE FROM store_follows WHERE site_id = ANY(v_sites);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('store_follows', n);

  SELECT count(*) INTO n FROM pages WHERE site_id = ANY(v_sites); v_counts := v_counts || jsonb_build_object('pages', n);
  SELECT count(*) INTO n FROM captures c JOIN pages p ON p.id = c.page_id WHERE p.site_id = ANY(v_sites); v_counts := v_counts || jsonb_build_object('captures', n);
  v_counts := v_counts || jsonb_build_object('blocks', cardinality(v_blocks));
  -- The store goes, and with it (CASCADE) its pages, captures, blocks, change records, technology, the tagger's
  -- requests and the design rebuild's list.
  DELETE FROM sites WHERE id = ANY(v_sites);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('sites', n);

  IF cardinality(v_sites) > 0 THEN PERFORM nextval('content_changes'); END IF;
  RETURN v_counts;
END $$;

ALTER TABLE store_removals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON store_removals FROM anon, authenticated;
CREATE POLICY "web app" ON store_removals TO sectionary_app USING (true) WITH CHECK (true);
GRANT INSERT, UPDATE ON store_removals TO sectionary_app;
-- Staff block and lift hosts by hand in the queue.
GRANT INSERT, UPDATE ON blocked_hosts TO sectionary_app;

REVOKE ALL ON FUNCTION store_sites(text), host_under(text, text), object_urls_of(uuid[]), store_object_urls(text), store_rows(text), remove_store_rows(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION store_sites(text), host_under(text, text), object_urls_of(uuid[]), store_object_urls(text), store_rows(text), remove_store_rows(text)
  TO sectionary_app;
