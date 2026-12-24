-- Migration 68: only an admin's approval takes a store out of Competitor Watch. A request that was merely resolved
-- does not.
--
-- Migration 64 read a removal request as approved when its status was 'approved' or 'resolved'. 'resolved' says only
-- that a request was closed: in the removal flow as it stands it is set when a removal was carried out, by a command
-- or after a time limit, with no admin having decided anything. A resolution of that kind is not an approval
-- (BLIMP-29: only a Blimp admin can approve a store removal, and a time limit can never approve one). So from here
-- 'approved' alone counts. 'pending', 'verified', 'rejected' and 'resolved' leave a store as it is: checked, shown and
-- free to be asked for and chosen.
--
-- For the migration that brings the admin's decision (BLIMP-29): a request an admin approved must still read as
-- approved after the removal was carried out, or the store comes back into Watch. Either keep its status 'approved',
-- or record the approval in a column of its own and change removal_approved() below to read that. This function is
-- still the one place Watch reads a request, and watch_removal_turn() the one place it waits for one.
--
-- removal_approved()    As in migration 64, for status 'approved' only.
-- watch_removal_turn()  As in migration 67, taking its turn only when a request becomes approved.

CREATE OR REPLACE FUNCTION removal_approved(p_host text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM takedown_requests t CROSS JOIN LATERAL (SELECT removal_host(t.host) AS host) AS d
    WHERE t.status = 'approved' AND d.host <> ''
      -- Read through the row, so this also runs where the column is not there yet.
      AND coalesce(to_jsonb(t) ->> 'scope', 'store') = 'store'
      AND (lower(p_host) = d.host OR right(lower(p_host), length(d.host) + 1) = '.' || d.host))
$$;

CREATE OR REPLACE FUNCTION watch_removal_turn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'approved' AND removal_host(NEW.host) <> '' THEN
    -- Requests being saved hold this turn together (request_watch()): the approval waits for them, and a save that
    -- comes after waits for the approval and then reads the store as removed.
    PERFORM pg_advisory_xact_lock(hashtext('watch-removal'));
    -- Whoever holds one of these rows is in the middle of a swap or a check: wait for it. Whoever comes after waits
    -- for this, and then reads the request as approved.
    PERFORM 1 FROM watch_profiles p JOIN sites s ON s.id = p.site_id
      WHERE lower(s.host) = removal_host(NEW.host) OR right(lower(s.host), length(removal_host(NEW.host)) + 1) = '.' || removal_host(NEW.host)
      ORDER BY p.id FOR UPDATE OF p;
  END IF;
  RETURN NEW;
END $$;
