-- Migration 67: a store that may not be checked is "unavailable", at the lookup and again when a request is saved,
-- and every request keeps its type.
--
-- Until now a request for a store on the block list, or one whose removal an admin approved, was saved and then never
-- admitted: the account read "requested" for ever. Such a store is now refused before anything is written, and the
-- lookup says the same, so the page never offers the form for it. Nobody is told why. A removal request that waits,
-- is verified or was rejected changes nothing, as before (migration 64).
--
-- watch_blocked_hosts     The block list as the database has it: config/blocklist.txt and config/own-sites.txt, which
--                         only the crawler's side can read. `npm run watch-requests` and `npm run watch-admit` copy
--                         the files in each time they write. A listed host covers its subdomains. The web app reads it
--                         and cannot write it.
-- watch_unavailable()     Whether a store may not be asked for or checked: its host is on the block list, its removal
--                         was approved (removal_approved(), migration 64), or the library has it and does not show
--                         it. The one rule the lookup, the save and the background run all ask.
-- watch_removal_turn()    As in migration 64, and it first takes the turn below.
-- request_watch()         As in migration 66, with two things more. It asks watch_unavailable() before it writes, and
--                         answers 'unavailable' with nothing saved. It takes that look after a shared turn the
--                         approval of a removal takes alone, so a save and an approval at the same instant go one
--                         after the other: the save sees the approval, or was there first. And it keeps the type of
--                         the request.
-- watch_requests.kind     'index': the library did not have the store when it was asked for. 'monitor': the library
--                         had it, without a weekly check. What the page says while the request is open depends on it,
--                         and has to survive a reload. One background run takes both through the same door.
-- watch_requests.state    Also 'unavailable': the request ended because the store may no longer be checked (the run
--                         found its removal approved, or the host on the block list). It is not a decline: no reason
--                         is kept and none is given.
-- watch_data()            As in migration 66, with the type of each request.

CREATE TABLE watch_blocked_hosts (
  -- Lower case, without www: a host of two labels or more, so a list entry can never cover a whole top-level domain.
  host text PRIMARY KEY CHECK (host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(host) <= 253),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE watch_blocked_hosts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON watch_blocked_hosts FROM anon, authenticated;
REVOKE ALL ON watch_blocked_hosts FROM sectionary_app;
GRANT SELECT ON watch_blocked_hosts TO sectionary_app;
CREATE POLICY "web app" ON watch_blocked_hosts TO sectionary_app USING (true) WITH CHECK (true);

-- p_host is a host as Watch keys it: lower case, without www.
CREATE FUNCTION watch_unavailable(p_host text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM watch_blocked_hosts b WHERE lower(p_host) = b.host OR right(lower(p_host), length(b.host) + 1) = '.' || b.host)
    OR removal_approved(p_host)
    -- The store as the library knows it, picked as admission picks it (admitOne, web/src/server/watch-admit.ts).
    OR coalesce((SELECT NOT watch_allowed(s.id) FROM sites s WHERE regexp_replace(lower(s.host), '^www\.', '') = lower(p_host)
      ORDER BY EXISTS (SELECT 1 FROM watch_profiles p WHERE p.site_id = s.id) DESC, lower(s.host) = lower(p_host) DESC, s.created_at LIMIT 1), false)
$$;

CREATE OR REPLACE FUNCTION watch_removal_turn() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved', 'resolved') AND removal_host(NEW.host) <> '' THEN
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

ALTER TABLE watch_requests ADD COLUMN kind text NOT NULL DEFAULT 'index' CHECK (kind IN ('index', 'monitor'));
ALTER TABLE watch_requests DROP CONSTRAINT watch_requests_state_check;
ALTER TABLE watch_requests ADD CONSTRAINT watch_requests_state_check CHECK (state IN ('requested', 'declined', 'published', 'unavailable'));

-- 'requested' (saved now, or it was open already), 'published' (the store can be watched: there is nothing to ask
-- for), 'unavailable' (the store may not be asked for: nothing was written), 'too-many' (the account has p_max open
-- requests) or 'no-account'.
CREATE OR REPLACE FUNCTION request_watch(p_user uuid, p_typed text, p_host text, p_path text, p_market text, p_viewport text, p_settings integer, p_goal text, p_max integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_candidate uuid; v_state text; v_kind text;
BEGIN
  -- The account's row first: its requests at the same instant are counted one after the other.
  PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'no-account'; END IF;
  -- The turn an approval of a removal takes alone (watch_removal_turn()), and only then the look, in a statement of
  -- its own, so it reads what was committed while this waited.
  PERFORM pg_advisory_xact_lock_shared(hashtext('watch-removal'));
  IF watch_unavailable(p_host) THEN RETURN 'unavailable'; END IF;
  SELECT id, state INTO v_candidate, v_state FROM watch_candidates
    WHERE host = p_host AND path = p_path AND market = p_market AND viewport = p_viewport AND settings_version = p_settings;
  IF v_state = 'published' THEN RETURN 'published'; END IF;
  IF v_candidate IS NOT NULL AND EXISTS (SELECT 1 FROM watch_requests WHERE user_id = p_user AND candidate_id = v_candidate AND state = 'requested') THEN RETURN 'requested'; END IF;
  IF (SELECT count(*) FROM watch_requests WHERE user_id = p_user AND state = 'requested') >= p_max THEN RETURN 'too-many'; END IF;
  -- Two accounts asking for one storefront at the same instant: the second waits here, and finds the first one's row.
  INSERT INTO watch_candidates (host, path, market, viewport, settings_version) VALUES (p_host, p_path, p_market, p_viewport, p_settings)
    ON CONFLICT (host, path, market, viewport, settings_version) DO UPDATE SET updated_at = now()
    RETURNING id, state INTO v_candidate, v_state;
  IF v_state = 'published' THEN RETURN 'published'; END IF;
  -- The library has the store, as the lookup reads it (coverageOf, web/src/server/watch.ts): a store that is only
  -- there because someone asked for it is not in the library yet.
  v_kind := CASE WHEN EXISTS (SELECT 1 FROM sites s WHERE regexp_replace(lower(s.host), '^www\.', '') = p_host AND watch_allowed(s.id)
      AND (EXISTS (SELECT 1 FROM pages g WHERE g.site_id = s.id)
        OR NOT EXISTS (SELECT 1 FROM watch_candidates c JOIN watch_profiles q ON q.id = c.profile_id WHERE q.site_id = s.id AND c.state <> 'published')))
    THEN 'monitor' ELSE 'index' END;
  INSERT INTO watch_requests (user_id, candidate_id, typed, goal, kind) VALUES (p_user, v_candidate, left(p_typed, 300), p_goal, v_kind);
  RETURN 'requested';
END $$;

-- An account's Watch data, for the export beside user_data() (migration 40): as in migration 66, with the type of
-- each request. 'unavailable' as a status is all the export says of a request that ended that way.
CREATE OR REPLACE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watch_pilot', coalesce((SELECT watch_pilot FROM users WHERE id = p_user), false),
    'watched_stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'page', p.page_url, 'market', p.market, 'viewport', p.viewport,
        'goal', w.goal, 'active', w.active, 'since', w.started_at, 'ended_at', w.ended_at) ORDER BY w.started_at)
      FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id WHERE w.user_id = p_user), '[]'),
    'watch_periods', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', h.goal, 'from', h.started_at, 'to', h.ended_at) ORDER BY h.started_at, s.host)
      FROM watch_selection_spans h JOIN watch_profiles p ON p.id = h.profile_id JOIN sites s ON s.id = p.site_id WHERE h.user_id = p_user), '[]'),
    'watch_requests', coalesce((SELECT jsonb_agg(jsonb_build_object('typed', r.typed, 'store', c.host, 'market', c.market, 'viewport', c.viewport, 'goal', r.goal,
        'kind', r.kind, 'status', r.state, 'reason', r.decline_reason, 'asked_at', r.created_at, 'decided_at', r.decided_at) ORDER BY r.created_at, r.id)
      FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE r.user_id = p_user), '[]'),
    'watch_issues', coalesce((SELECT jsonb_agg(jsonb_build_object('week', i.week, 'created_at', i.created_at,
        'stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', x.goal) ORDER BY x.position)
          FROM watch_issue_stores x JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id WHERE x.issue_id = i.id), '[]'),
        'answers', coalesce((SELECT jsonb_agg(jsonb_build_object('finding', f.fact, 'answer', b.answer, 'note', b.note, 'at', b.updated_at) ORDER BY b.created_at)
          FROM watch_feedback b JOIN watch_findings f ON f.id = b.finding_id WHERE b.issue_id = i.id), '[]')) ORDER BY i.week)
      FROM watch_issues i WHERE i.user_id = p_user), '[]'))
$$;

REVOKE ALL ON FUNCTION watch_unavailable(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION watch_unavailable(text) TO sectionary_app;
