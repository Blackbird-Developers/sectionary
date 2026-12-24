-- Migration 66: asking Competitor Watch for a store it does not check yet.
--
-- An account asks once ("Add to Watch"). The request is private to it. Behind it stands one shared candidate for the
-- storefront, however many accounts ask and however they write the address, so the store is looked at once, admitted
-- once, checked once a week and reviewed once. Nothing here visits a store: a request is text until staff's rules
-- (the block list, approved removals, the capacity) admit the storefront, and only the weekly job visits what was
-- admitted (web/src/server/watch-requests.ts, platform/src/watch-requests.ts).
--
-- watch_candidates   Shared and internal: one row a storefront, page, market, viewport and settings version that was
--                    asked for. It names no account. state:
--                      'waiting'    not admitted yet. `hold` says why it still waits (no place, excluded, paused), for staff.
--                      'admitted'   has a profile; its weekly checks run until two comparable ones are approved.
--                      'published'  can be watched: every account that asked is told, and anyone may choose the store.
--                      'declined'   staff said no, for good, with words written for the customer (customer_reason).
--                                   staff_note is staff's own and never leaves this table.
-- watch_requests     Private to the account, removed with it: what it typed, for which candidate, and how it stands.
--                      'requested'  all the account is ever told while the request is open, whatever happens behind it:
--                                   a hold, a failed check, a check staff rejected, a publication that did not go through.
--                      'declined'   only after staff's explicit decline, with the customer's reason copied in. The
--                                   account may ask again: that is a new row.
--                      'published'  the store can be watched.
--
-- request_watch()            Saves a request. Asked again by the same account for the same storefront it changes
--                            nothing. The app's role cannot write either table itself.
-- decline_watch_candidate()  Staff's final decline: every open request of the candidate is declined with the reason
--                            written for the customer, and a profile nobody can watch yet stops being paid for.
-- retry_watch_candidate()    Staff reopen a declined candidate, so the next run looks at it again.
-- watch_offered()            Whether a store can be chosen: active, paid for, allowed to be shown, and not still
--                            waiting for its request to be published. set_watch() and the lookup both ask it.
-- set_watch()                As in migration 64, asking watch_offered().
-- watch_data()               As in migration 63, with the account's requests.

CREATE TABLE watch_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The storefront as text: lower case, no www. Never visited to find it out.
  host text NOT NULL CHECK (host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND length(host) <= 253),
  path text NOT NULL DEFAULT '/' CHECK (path LIKE '/%' AND length(path) <= 300),
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  viewport text NOT NULL DEFAULT 'desktop' CHECK (viewport IN ('desktop', 'mobile')),
  settings_version integer NOT NULL DEFAULT 1 CHECK (settings_version > 0),
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'admitted', 'published', 'declined')),
  -- Why it still waits, or why it could not be published, in staff's words. Null when nothing holds it.
  hold text CHECK (length(hold) <= 300),
  looked_at timestamptz,
  profile_id uuid REFERENCES watch_profiles(id) ON DELETE SET NULL,
  -- A decline: the reason written for the customer, and staff's own note.
  customer_reason text CHECK (length(btrim(customer_reason)) BETWEEN 3 AND 500),
  staff_note text CHECK (length(staff_note) <= 1000),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (host, path, market, viewport, settings_version),
  CHECK (state <> 'declined' OR customer_reason IS NOT NULL)
);
CREATE INDEX watch_candidates_open_idx ON watch_candidates (created_at) WHERE state IN ('waiting', 'admitted');
CREATE INDEX watch_candidates_profile_idx ON watch_candidates (profile_id) WHERE profile_id IS NOT NULL;

CREATE TABLE watch_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  candidate_id uuid NOT NULL REFERENCES watch_candidates(id) ON DELETE CASCADE,
  -- What the account typed, as it typed it.
  typed text NOT NULL CHECK (length(typed) BETWEEN 1 AND 300),
  goal text NOT NULL CHECK (goal ~ '^[a-z][a-z-]{1,40}$'),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'declined', 'published')),
  -- The reason written for the customer, as it was when the request was declined.
  decline_reason text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'declined') = (decline_reason IS NOT NULL))
);
-- One open request an account and storefront: asking again finds it.
CREATE UNIQUE INDEX watch_requests_open_key ON watch_requests (user_id, candidate_id) WHERE state = 'requested';
CREATE INDEX watch_requests_user_idx ON watch_requests (user_id, created_at);
CREATE INDEX watch_requests_candidate_idx ON watch_requests (candidate_id) WHERE state = 'requested';

-- 'requested' (saved now, or it was open already), 'published' (the store can be watched: there is nothing to ask
-- for), 'too-many' (the account has p_max open requests) or 'no-account'.
CREATE FUNCTION request_watch(p_user uuid, p_typed text, p_host text, p_path text, p_market text, p_viewport text, p_settings integer, p_goal text, p_max integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_candidate uuid; v_state text;
BEGIN
  -- The account's row first: its requests at the same instant are counted one after the other.
  PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'no-account'; END IF;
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
  INSERT INTO watch_requests (user_id, candidate_id, typed, goal) VALUES (p_user, v_candidate, left(p_typed, 300), p_goal);
  RETURN 'requested';
END $$;

-- 'declined', or why not: 'not-staff', 'not-found', 'published' (a store that can be watched is paused or removed,
-- not declined), 'no-reason' (the customer's reason is 3 to 500 characters).
CREATE FUNCTION decline_watch_candidate(p_candidate uuid, p_staff uuid, p_customer_reason text, p_note text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_state text; v_profile uuid; v_reason text := btrim(coalesce(p_customer_reason, ''));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_staff AND is_staff) THEN RETURN 'not-staff'; END IF;
  SELECT state, profile_id INTO v_state, v_profile FROM watch_candidates WHERE id = p_candidate FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not-found'; END IF;
  IF v_state = 'published' THEN RETURN 'published'; END IF;
  IF length(v_reason) NOT BETWEEN 3 AND 500 THEN RETURN 'no-reason'; END IF;
  UPDATE watch_candidates SET state = 'declined', hold = NULL, customer_reason = v_reason, staff_note = nullif(btrim(coalesce(p_note, '')), ''),
    decided_by = p_staff, decided_at = now(), updated_at = now() WHERE id = p_candidate;
  UPDATE watch_requests SET state = 'declined', decline_reason = v_reason, decided_at = now(), updated_at = now()
    WHERE candidate_id = p_candidate AND state = 'requested';
  -- A store nobody watches, and now nobody waits for, is not checked any longer: its place is free.
  UPDATE watch_profiles p SET status = 'paused', funded = false, updated_at = now()
    WHERE p.id = v_profile AND p.status IN ('new', 'active') AND NOT EXISTS (SELECT 1 FROM watch_selections w WHERE w.profile_id = p.id AND w.active);
  IF FOUND THEN
    INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, reason, source, by_user)
      SELECT p.id, c.host, p.page_url, p.market, p.viewport, p.settings_version, 'pause', 'paused', 'The request for it was declined', 'request', p_staff
      FROM watch_profiles p JOIN watch_candidates c ON c.id = p_candidate WHERE p.id = v_profile;
  END IF;
  RETURN 'declined';
END $$;

-- 'waiting' (reopened: the next run looks at it again), or 'not-staff', 'not-found', 'not-declined'.
CREATE FUNCTION retry_watch_candidate(p_candidate uuid, p_staff uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_state text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_staff AND is_staff) THEN RETURN 'not-staff'; END IF;
  SELECT state INTO v_state FROM watch_candidates WHERE id = p_candidate FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not-found'; END IF;
  IF v_state <> 'declined' THEN RETURN 'not-declined'; END IF;
  -- The reason and who declined stay, as the record of what was decided before.
  UPDATE watch_candidates SET state = 'waiting', hold = NULL, looked_at = NULL, updated_at = now() WHERE id = p_candidate;
  RETURN 'waiting';
END $$;

-- Whether a store can be chosen. A store that came from a request is not offered before the request is published,
-- even with two comparable approved checks: publishing is a step of its own, and it may not go through.
CREATE FUNCTION watch_offered(p_profile uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM watch_profiles p WHERE p.id = p_profile AND p.status = 'active' AND p.funded AND watch_allowed(p.site_id)
    AND NOT EXISTS (SELECT 1 FROM watch_candidates c WHERE c.profile_id = p.id AND c.state <> 'published'))
$$;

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
  IF NOT watch_offered(p_profile) THEN RETURN 'not-available'; END IF;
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

-- An account's Watch data, for the export beside user_data() (migration 40): now with the stores it asked for. The
-- reason is the one written for the customer; nothing of staff's notes, holds or other accounts is in it.
CREATE OR REPLACE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watch_pilot', coalesce((SELECT watch_pilot FROM users WHERE id = p_user), false),
    'watched_stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'page', p.page_url, 'market', p.market, 'viewport', p.viewport,
        'goal', w.goal, 'active', w.active, 'since', w.started_at, 'ended_at', w.ended_at) ORDER BY w.started_at)
      FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id WHERE w.user_id = p_user), '[]'),
    'watch_periods', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', h.goal, 'from', h.started_at, 'to', h.ended_at) ORDER BY h.started_at, s.host)
      FROM watch_selection_spans h JOIN watch_profiles p ON p.id = h.profile_id JOIN sites s ON s.id = p.site_id WHERE h.user_id = p_user), '[]'),
    'watch_requests', coalesce((SELECT jsonb_agg(jsonb_build_object('typed', r.typed, 'store', c.host, 'market', c.market, 'viewport', c.viewport, 'goal', r.goal,
        'status', r.state, 'reason', r.decline_reason, 'asked_at', r.created_at, 'decided_at', r.decided_at) ORDER BY r.created_at, r.id)
      FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE r.user_id = p_user), '[]'),
    'watch_issues', coalesce((SELECT jsonb_agg(jsonb_build_object('week', i.week, 'created_at', i.created_at,
        'stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', x.goal) ORDER BY x.position)
          FROM watch_issue_stores x JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id WHERE x.issue_id = i.id), '[]'),
        'answers', coalesce((SELECT jsonb_agg(jsonb_build_object('finding', f.fact, 'answer', b.answer, 'note', b.note, 'at', b.updated_at) ORDER BY b.created_at)
          FROM watch_feedback b JOIN watch_findings f ON f.id = b.finding_id WHERE b.issue_id = i.id), '[]')) ORDER BY i.week)
      FROM watch_issues i WHERE i.user_id = p_user), '[]'))
$$;

REVOKE ALL ON FUNCTION request_watch(uuid, text, text, text, text, text, integer, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION decline_watch_candidate(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION retry_watch_candidate(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION watch_offered(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION request_watch(uuid, text, text, text, text, text, integer, text, integer) TO sectionary_app;
GRANT EXECUTE ON FUNCTION decline_watch_candidate(uuid, uuid, text, text) TO sectionary_app;
GRANT EXECUTE ON FUNCTION retry_watch_candidate(uuid, uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION watch_offered(uuid) TO sectionary_app;

-- The app reads both (its own code keeps a request to its account, and the queue to staff) and writes neither.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['watch_candidates', 'watch_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
    EXECUTE format('REVOKE ALL ON %I FROM sectionary_app', t);
    EXECUTE format('GRANT SELECT ON %I TO sectionary_app', t);
    EXECUTE format('CREATE POLICY "web app" ON %I TO sectionary_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
