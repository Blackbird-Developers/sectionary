-- Migration 43: store removal requests hide the store at once, and the block list lives in the database
-- (docs/STORE-REMOVAL.md, RM-03 and RM-05).
--
-- The bot page and the terms promise a store owner that, on request, the store is removed within 48 hours and never
-- crawled again. Until now a request reached nothing: takedown_requests had no writer, the block list was a file in
-- the repo (config/blocklist.txt), and only the A/B data read either. This migration adds:
--
--   host_key()         A host as the block list compares it: lower case, no scheme, path, port or www. The same
--                      rule as parseHostList in src/host-list.ts.
--   blocked_hosts      The block list. One row per host, covering its subdomains. A row with lifted_at set no
--                      longer blocks; it stays as the record. source says who put it there: 'request' (a removal
--                      request, by the trigger below), 'staff' (by hand) or 'file' (config/blocklist.txt, seeded
--                      below). The crawler reads it at the start of every run, alongside the file (RM-04), and the
--                      importer refuses manifests for any host on it (RM-05).
--   host_blocked()     Whether a host, or a domain it belongs to, is on the list.
--   sites.blocked_at   When the store was blocked, or null. Kept by apply_host_block() whenever blocked_hosts
--                      changes, and set on a new store row whose host is already blocked. Every public reader
--                      filters on it (web/src/server/blocks.ts, sites.ts), which is cheap where host_blocked()
--                      per row would not be.
--   refresh_live_capture()  A blocked store's pages have no live capture. Every screen, API answer and MCP answer
--                      shows a page through its live capture, so the whole store goes at once, and comes back when
--                      the block is lifted: nothing is deleted. Otherwise as migration 28 made it.
--   takedown_requests  New columns for the form and the staff queue: source ('form', 'email', 'staff'), scope
--                      ('store', or 'ab' for an opt-out from A/B tracking alone), submission_id (the rows of one form
--                      send, one per domain), verify_token (for proof through robots.txt, shown to the requester),
--                      email_token and email_confirmed_at (the link in the reply proves the address is the
--                      requester's: typing an address at the store's domain proves nothing), and who verified the
--                      request, how and when. Statuses: pending (in, store hidden), verified (accepted, removal due),
--                      resolved (removed), rejected (closed, store shown again).
--   Triggers           A new request of scope 'store' that is pending, verified or resolved blocks its host at once,
--                      before anyone has looked at it. When no such request is left for the host (it was
--                      rejected), the block it made is lifted. Blocks made by staff or from the file stay.
--   ab_tests_shown     Also leaves out every blocked host, not only hosts with a request. Otherwise as migration 37.
--
-- Hand-written, mirrored in platform/src/schema.ts.

-- A host as the block list compares it. IMMUTABLE so it can be indexed.
CREATE FUNCTION host_key(p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT rtrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(lower(btrim(coalesce(p, ''))),
    '^[a-z][a-z0-9+.-]*://', ''), '[/?#].*$', ''), ':[0-9]*$', ''), '^www\.', ''), '.');
$$;

CREATE TABLE blocked_hosts (
  host text PRIMARY KEY CHECK (host = host_key(host) AND host LIKE '%_.%_'),
  source text NOT NULL CHECK (source IN ('request', 'staff', 'file')),
  request_id uuid,
  note text,
  added_by uuid REFERENCES users(id) ON DELETE SET NULL,
  lifted_at timestamptz,
  lifted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  lift_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE takedown_requests
  ADD COLUMN source text NOT NULL DEFAULT 'email' CHECK (source IN ('form', 'email', 'staff')),
  ADD COLUMN scope text NOT NULL DEFAULT 'store' CHECK (scope IN ('store', 'ab')),
  ADD COLUMN submission_id uuid,
  ADD COLUMN verify_token text,
  ADD COLUMN email_token text,
  ADD COLUMN email_confirmed_at timestamptz,
  ADD COLUMN verified_via text CHECK (verified_via IN ('email-domain', 'robots', 'staff')),
  ADD COLUMN verified_at timestamptz,
  ADD COLUMN verified_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN staff_note text;
-- NOT VALID: any row written by hand before this keeps whatever status it has; every new or changed row is checked.
ALTER TABLE takedown_requests ADD CONSTRAINT takedown_requests_status_check
  CHECK (status IN ('pending', 'verified', 'resolved', 'rejected')) NOT VALID;
ALTER TABLE blocked_hosts ADD CONSTRAINT blocked_hosts_request_id_fkey
  FOREIGN KEY (request_id) REFERENCES takedown_requests(id) ON DELETE SET NULL;
CREATE INDEX takedown_host_key_idx ON takedown_requests (host_key(host));
CREATE INDEX takedown_submission_idx ON takedown_requests (submission_id) WHERE submission_id IS NOT NULL;

ALTER TABLE sites ADD COLUMN blocked_at timestamptz;

-- Whether a host, or a domain it belongs to, is blocked.
CREATE FUNCTION host_blocked(p_host text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM blocked_hosts b, (SELECT host_key(p_host) AS k) h
    WHERE b.lifted_at IS NULL AND h.k <> '' AND (h.k = b.host OR right(h.k, length(b.host) + 1) = '.' || b.host));
$$;

-- The rule, as in migration 28, but a blocked store's pages have none.
CREATE OR REPLACE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH moved AS (
    UPDATE pages p SET live_capture_id = l.id
    FROM (SELECT CASE WHEN EXISTS (SELECT 1 FROM pages bp JOIN sites bs ON bs.id = bp.site_id WHERE bp.id = p_page AND bs.blocked_at IS NOT NULL)
      THEN NULL
      ELSE (SELECT c.id FROM captures c WHERE c.page_id = p_page AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1)
    END AS id) l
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

CREATE OR REPLACE FUNCTION live_capture_drift() RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*)::int FROM pages p JOIN sites s ON s.id = p.site_id
  WHERE p.live_capture_id IS DISTINCT FROM CASE WHEN s.blocked_at IS NOT NULL THEN NULL ELSE
    (SELECT c.id FROM captures c WHERE c.page_id = p.id AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1) END;
$$;

-- Bring the stores under a host (subdomains included) in line with the block list: set or clear blocked_at, and move
-- their pages' live captures. Counts a change to what visitors see (migration 41) when a store moved, so every web
-- server drops its cached answers within seconds, whoever changed the list. Returns how many stores moved.
CREATE FUNCTION apply_host_block(p_host text) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k text := host_key(p_host);
  r record;
  n int := 0;
BEGIN
  IF k = '' THEN RETURN 0; END IF;
  FOR r IN
    UPDATE sites s SET blocked_at = CASE WHEN host_blocked(s.host) THEN now() END, updated_at = now()
    WHERE (host_key(s.host) = k OR right(host_key(s.host), length(k) + 1) = '.' || k)
      AND (s.blocked_at IS NULL) = host_blocked(s.host)
    RETURNING s.id
  LOOP
    PERFORM refresh_live_capture(p.id) FROM pages p WHERE p.site_id = r.id;
    n := n + 1;
  END LOOP;
  IF n > 0 THEN PERFORM nextval('content_changes'); END IF;
  RETURN n;
END $$;

CREATE FUNCTION blocked_hosts_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM apply_host_block(OLD.host); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM apply_host_block(NEW.host); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER blocked_hosts_apply AFTER INSERT OR DELETE OR UPDATE OF host, lifted_at
  ON blocked_hosts FOR EACH ROW EXECUTE FUNCTION blocked_hosts_changed();

-- A store row made for a host that is already blocked starts blocked (the importer refuses such manifests, but a
-- capture in flight or a hand-made row must not slip through).
CREATE FUNCTION sites_blocked_on_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.blocked_at := CASE WHEN host_blocked(NEW.host) THEN coalesce(NEW.blocked_at, now()) END;
  RETURN NEW;
END $$;
CREATE TRIGGER sites_blocked BEFORE INSERT OR UPDATE OF host ON sites FOR EACH ROW EXECUTE FUNCTION sites_blocked_on_write();

-- A host's requests decide its 'request' block: on while any request of scope 'store' is pending, verified or
-- resolved; lifted when none is. A block that was lifted comes back with a new request.
CREATE FUNCTION sync_request_block(p_host text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k text := host_key(p_host);
  open_id uuid;
BEGIN
  IF k = '' OR k NOT LIKE '%_.%_' THEN RETURN; END IF;
  SELECT t.id INTO open_id FROM takedown_requests t
  WHERE host_key(t.host) = k AND t.scope = 'store' AND t.status IN ('pending', 'verified', 'resolved')
  ORDER BY t.created_at LIMIT 1;
  IF open_id IS NOT NULL THEN
    INSERT INTO blocked_hosts (host, source, request_id) VALUES (k, 'request', open_id)
    ON CONFLICT (host) DO UPDATE SET source = 'request', request_id = EXCLUDED.request_id,
      lifted_at = NULL, lifted_by = NULL, lift_note = NULL, updated_at = now()
    WHERE blocked_hosts.lifted_at IS NOT NULL;
  ELSE
    UPDATE blocked_hosts SET lifted_at = now(), lift_note = 'request closed', updated_at = now()
    WHERE host = k AND source = 'request' AND lifted_at IS NULL;
  END IF;
END $$;

CREATE FUNCTION takedown_requests_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND host_key(OLD.host) <> host_key(NEW.host) THEN PERFORM sync_request_block(OLD.host); END IF;
  PERFORM sync_request_block(NEW.host);
  RETURN NULL;
END $$;
CREATE TRIGGER takedown_requests_block AFTER INSERT OR UPDATE OF status, scope, host
  ON takedown_requests FOR EACH ROW EXECUTE FUNCTION takedown_requests_changed();

-- The file's one host so far. The crawler keeps reading the file too, so a fault reading this table never unblocks it.
INSERT INTO blocked_hosts (host, source, note) VALUES
  ('beautyrout.com', 'file', '20 Nov 2026: hijacked, the store''s pages now carry gambling spam. Removed from the library the same day.');
-- Any request written by hand before this migration blocks its host now, as a new one would.
SELECT sync_request_block(host) FROM (SELECT DISTINCT host FROM takedown_requests) t;

-- As migration 37, and every blocked host is left out too.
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
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host))
  AND NOT host_blocked(e.host);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role
-- (migration 12) reads the block list and writes requests from the form; the triggers write the block list.
ALTER TABLE blocked_hosts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON blocked_hosts FROM anon, authenticated;
CREATE POLICY "web app" ON blocked_hosts TO sectionary_app USING (true) WITH CHECK (true);
GRANT SELECT ON blocked_hosts TO sectionary_app;
GRANT INSERT, UPDATE ON takedown_requests TO sectionary_app;

REVOKE ALL ON FUNCTION apply_host_block(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sync_request_block(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION blocked_hosts_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sites_blocked_on_write() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION takedown_requests_changed() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION host_key(text) FROM anon, authenticated;
REVOKE ALL ON FUNCTION host_blocked(text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION host_key(text), host_blocked(text) TO sectionary_app;
