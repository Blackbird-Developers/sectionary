-- Migration 64: Competitor Watch and store removal. Only an approved removal takes a store out of Watch, and a swap
-- that meets one keeps the store it had.
--
-- Until now watch_allowed() left a store out as soon as anyone had asked for its removal, whatever became of the
-- request. A request is now a question for an admin: the store stays as it is while the request waits, when the
-- owner has proved the address or the domain, and when the admin says no. Only an approved request removes it.
--
-- removal_approved()    Whether a store's removal was approved: a request for its host, or for a domain it belongs
--                       to, with status 'approved', or 'resolved' (already carried out). 'pending', 'verified' and
--                       'rejected' are not. This is the one place Watch reads a request's status: the migration
--                       that brings the admin's approval changes this function if it names the status otherwise.
--                       A request to leave A/B tracking alone (scope 'ab', where the column exists) never counts.
-- watch_allowed()       As in migration 60, asking removal_approved() in place of "any request not rejected".
-- watch_removal_turn    A trigger on takedown_requests. When a request becomes approved it takes the rows of the
--                       store's profiles, which set_watch() and the weekly job hold while they work. So an approval
--                       and a swap take turns: whichever comes second sees what the first one did.
-- set_watch()           As in migration 62, but it holds the store's row first and looks at the store after. A
--                       removal approved while the swap waited for the row is seen, the swap is refused, and the
--                       store it would have replaced is still watched. Before, the look and the hold were one
--                       statement, which read requests as they were when it began.
--
-- Nothing here writes a request or approves one.

-- A host as a removal request names it: lower case, without the scheme, www or a path. The same rule watch_allowed()
-- used in migration 60.
CREATE FUNCTION removal_host(p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(coalesce(p, ''))), '^https?://', ''), '^www\.', ''), '/.*$', '')
$$;

CREATE FUNCTION removal_approved(p_host text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM takedown_requests t CROSS JOIN LATERAL (SELECT removal_host(t.host) AS host) AS d
    WHERE t.status IN ('approved', 'resolved') AND d.host <> ''
      -- Read through the row, so this also runs where the column is not there yet.
      AND coalesce(to_jsonb(t) ->> 'scope', 'store') = 'store'
      AND (lower(p_host) = d.host OR right(lower(p_host), length(d.host) + 1) = '.' || d.host))
$$;

-- Whether a store may be checked and shown: users can see it (as STORE_SHOWN in web/src/server/sites.ts), and its
-- removal was not approved. Asked when a check is queued, run and read.
CREATE OR REPLACE FUNCTION watch_allowed(p_site uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM sites s WHERE s.id = p_site
    AND (EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM pages p JOIN captures c ON c.page_id = p.id WHERE p.site_id = s.id))
    AND NOT removal_approved(s.host))
$$;

CREATE FUNCTION watch_removal_turn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved', 'resolved') AND removal_host(NEW.host) <> '' THEN
    -- Whoever holds one of these rows is in the middle of a swap or a check: wait for it. Whoever comes after waits
    -- for this, and then reads the request as approved.
    PERFORM 1 FROM watch_profiles p JOIN sites s ON s.id = p.site_id
      WHERE lower(s.host) = removal_host(NEW.host) OR right(lower(s.host), length(removal_host(NEW.host)) + 1) = '.' || removal_host(NEW.host)
      ORDER BY p.id FOR UPDATE OF p;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER watch_removal_turn AFTER INSERT OR UPDATE OF status, host ON takedown_requests
  FOR EACH ROW EXECUTE FUNCTION watch_removal_turn();

CREATE OR REPLACE FUNCTION set_watch(p_user uuid, p_profile uuid, p_goal text, p_slots integer, p_replace uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE used integer;
BEGIN
  PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'no-account'; END IF;
  IF EXISTS (SELECT 1 FROM watch_selections WHERE user_id = p_user AND profile_id = p_profile AND active) THEN
    UPDATE watch_selections SET goal = p_goal WHERE user_id = p_user AND profile_id = p_profile;
    RETURN 'watching';
  END IF;
  -- The store's row is held until this ends: whoever pauses the store, stops paying for it or approves its removal
  -- waits, or was here first.
  PERFORM 1 FROM watch_profiles WHERE id = p_profile FOR SHARE;
  -- And only now the look, in a statement of its own, so it reads what was committed while this waited for the row.
  IF NOT EXISTS (SELECT 1 FROM watch_profiles WHERE id = p_profile AND status = 'active' AND funded AND watch_allowed(site_id)) THEN RETURN 'not-available'; END IF;
  IF p_replace IS NOT NULL AND NOT EXISTS (SELECT 1 FROM watch_selections WHERE user_id = p_user AND profile_id = p_replace AND active) THEN
    RETURN 'not-watched';
  END IF;
  SELECT count(*) INTO used FROM watch_selections WHERE user_id = p_user AND active;
  IF used - (p_replace IS NOT NULL)::int >= p_slots THEN RETURN 'full'; END IF;
  UPDATE watch_selections SET active = false, ended_at = now() WHERE user_id = p_user AND profile_id = p_replace;
  INSERT INTO watch_selections (user_id, profile_id, goal) VALUES (p_user, p_profile, p_goal)
    ON CONFLICT (user_id, profile_id) DO UPDATE SET active = true, goal = EXCLUDED.goal, started_at = now(), ended_at = NULL;
  RETURN 'watching';
END $$;

REVOKE ALL ON FUNCTION removal_host(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION removal_approved(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION watch_removal_turn() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION removal_host(text) TO sectionary_app;
GRANT EXECUTE ON FUNCTION removal_approved(text) TO sectionary_app;
