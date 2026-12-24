-- Migration 60: Competitor Watch. An account picks a few stores, each store's home page is checked once a week, and the
-- account gets one private weekly issue. Separate from following (migration 34), which is about A/B tests and stays as it is.
--
-- Shared, one set for everyone, holding nothing about who watches:
--   watch_profiles   one public page seen one way (market, viewport, settings version). Another market, viewport or
--                    settings version is another profile, so two ways of seeing a page are never compared.
--   watch_checks     one check a profile a week (UNIQUE), however many accounts watch and however often the job runs.
--                    What was seen is kept here as text (observation). No capture is made or approved by it, so a check
--                    never changes what the library shows.
--   watch_findings   what changed between two approved checks. Corrected once, for everyone.
--   watch_reviews    every decision a person made about a check or a finding, with the reason, and the words before and
--                    after: what the review learner can be taught from later. It names no customer, goal or watchlist.
-- Private to one account, removed with it:
--   watch_selections, watch_issues, watch_issue_stores, watch_feedback. Never read by the learner (feedback_log).
--
-- The app's role reads these and writes only what it must. A selection is changed by set_watch() and stop_watch() alone:
-- they take the account's row first, so two requests at once are counted one after the other.

CREATE TABLE watch_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  page_url text NOT NULL,
  market text NOT NULL CHECK (market ~ '^[A-Z]{2}$'),
  viewport text NOT NULL DEFAULT 'desktop' CHECK (viewport IN ('desktop', 'mobile')),
  settings_version integer NOT NULL DEFAULT 1 CHECK (settings_version > 0),
  -- 'new' until two comparable checks are approved; only 'active' ones can be watched.
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'active', 'paused', 'unavailable')),
  -- Whether the weekly check is paid for. Off until a person turns it on: being watched never starts a check by itself.
  funded boolean NOT NULL DEFAULT false,
  last_attempt_at timestamptz,
  -- The last approved check: what the next one is compared with. A failed or rejected check leaves it alone.
  last_check_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, page_url, market, viewport, settings_version)
);

CREATE TABLE watch_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL REFERENCES watch_profiles(id) ON DELETE CASCADE,
  -- The Monday (UTC) the week starts on.
  week date NOT NULL CHECK (extract(isodow FROM week) = 1),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'in-review', 'approved', 'rejected', 'missed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  not_before timestamptz NOT NULL DEFAULT now(),
  -- A run holds a check until then; a run that died gives it back.
  lease_until timestamptz,
  -- Which attempt holds it: an answer from an earlier one is not written.
  lease_id uuid,
  problem text CHECK (problem ~ '^[a-z][a-z-]{1,30}$'),
  outcome text CHECK (outcome IN ('baseline', 'changed', 'unchanged', 'not-comparable')),
  observation jsonb,
  observed_at timestamptz,
  previous_id uuid REFERENCES watch_checks(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, week),
  CHECK (state NOT IN ('in-review', 'approved') OR (outcome IS NOT NULL AND observation IS NOT NULL AND observed_at IS NOT NULL))
);
CREATE INDEX watch_checks_open_idx ON watch_checks (not_before) WHERE state IN ('queued', 'running');
CREATE INDEX watch_checks_review_idx ON watch_checks (created_at) WHERE state = 'in-review';
ALTER TABLE watch_profiles ADD CONSTRAINT watch_profiles_last_check_fkey FOREIGN KEY (last_check_id) REFERENCES watch_checks(id) ON DELETE SET NULL;

CREATE TABLE watch_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid NOT NULL REFERENCES watch_checks(id) ON DELETE CASCADE,
  -- What makes it one event: its kind and its words. The same one is never kept twice for a check.
  event_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('headline', 'button', 'offer', 'section-changed', 'section-added', 'section-removed')),
  before_text text,
  after_text text,
  -- The fact (what was seen) and the reading of it are kept apart.
  fact text NOT NULL,
  interpretation text,
  drafted_by text NOT NULL DEFAULT 'rules' CHECK (drafted_by IN ('rules', 'ai', 'person')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'approved', 'dismissed', 'withdrawn')),
  corrected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (check_id, event_key)
);

CREATE TABLE watch_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid NOT NULL REFERENCES watch_checks(id) ON DELETE CASCADE,
  -- Null: about the check as a whole.
  finding_id uuid REFERENCES watch_findings(id) ON DELETE CASCADE,
  decision text NOT NULL CHECK (decision IN ('approve', 'correct', 'dismiss', 'withdraw', 'reject')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
  -- { fact, interpretation } as they were and as the person left them.
  was jsonb,
  became jsonb,
  -- The reviewer by id alone, so deleting their account leaves nothing that names them.
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX watch_reviews_check_idx ON watch_reviews (check_id);

CREATE TABLE watch_selections (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES watch_profiles(id) ON DELETE CASCADE,
  goal text NOT NULL CHECK (goal ~ '^[a-z][a-z-]{1,40}$'),
  active boolean NOT NULL DEFAULT true,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (user_id, profile_id)
);
CREATE INDEX watch_selections_profile_idx ON watch_selections (profile_id) WHERE active;

CREATE TABLE watch_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week date NOT NULL CHECK (extract(isodow FROM week) = 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, week)
);
-- The stores the account watched that week. Their findings are read through the check, so a correction reaches every issue.
CREATE TABLE watch_issue_stores (
  issue_id uuid NOT NULL REFERENCES watch_issues(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES watch_profiles(id) ON DELETE CASCADE,
  goal text NOT NULL,
  position smallint NOT NULL,
  PRIMARY KEY (issue_id, profile_id)
);
CREATE INDEX watch_issue_stores_profile_idx ON watch_issue_stores (profile_id);

CREATE TABLE watch_feedback (
  issue_id uuid NOT NULL REFERENCES watch_issues(id) ON DELETE CASCADE,
  finding_id uuid NOT NULL REFERENCES watch_findings(id) ON DELETE CASCADE,
  answer text NOT NULL CHECK (answer IN ('save', 'tested', 'pass', 'report-error')),
  note text CHECK (length(note) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issue_id, finding_id)
);

-- Whether a store may be checked and shown: users can see it (as STORE_SHOWN in web/src/server/sites.ts), and nobody's
-- removal request stands against it (as ab_tests_shown, migration 33). Asked when a check is queued, run and read.
CREATE FUNCTION watch_allowed(p_site uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM sites s WHERE s.id = p_site
    AND (EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL)
      OR NOT EXISTS (SELECT 1 FROM pages p JOIN captures c ON c.page_id = p.id WHERE p.site_id = s.id))
    AND NOT EXISTS (
      SELECT 1 FROM takedown_requests t
      CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
      WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
        AND (lower(s.host) = d.host OR right(lower(s.host), length(d.host) + 1) = '.' || d.host)))
$$;

-- Watches a profile for an account, in place of another one (p_replace) when asked. p_slots: how many its plan allows.
-- 'watching', or why not: 'no-account', 'not-available', 'not-watched' (p_replace is not one of its stores), 'full'.
CREATE FUNCTION set_watch(p_user uuid, p_profile uuid, p_goal text, p_slots integer, p_replace uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE used integer;
BEGIN
  PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'no-account'; END IF;
  IF EXISTS (SELECT 1 FROM watch_selections WHERE user_id = p_user AND profile_id = p_profile AND active) THEN
    UPDATE watch_selections SET goal = p_goal WHERE user_id = p_user AND profile_id = p_profile;
    RETURN 'watching';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM watch_profiles WHERE id = p_profile AND status = 'active' AND watch_allowed(site_id)) THEN RETURN 'not-available'; END IF;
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

CREATE FUNCTION stop_watch(p_user uuid, p_profile uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE watch_selections SET active = false, ended_at = now() WHERE user_id = p_user AND profile_id = p_profile AND active;
  RETURN FOUND;
END $$;

-- An account's Watch data, for the export beside user_data() (migration 40).
CREATE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watched_stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'page', p.page_url, 'market', p.market, 'viewport', p.viewport,
        'goal', w.goal, 'active', w.active, 'since', w.started_at, 'ended_at', w.ended_at) ORDER BY w.started_at)
      FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id WHERE w.user_id = p_user), '[]'),
    'watch_issues', coalesce((SELECT jsonb_agg(jsonb_build_object('week', i.week, 'created_at', i.created_at,
        'stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', x.goal) ORDER BY x.position)
          FROM watch_issue_stores x JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id WHERE x.issue_id = i.id), '[]'),
        'answers', coalesce((SELECT jsonb_agg(jsonb_build_object('finding', f.fact, 'answer', b.answer, 'note', b.note, 'at', b.updated_at) ORDER BY b.created_at)
          FROM watch_feedback b JOIN watch_findings f ON f.id = b.finding_id WHERE b.issue_id = i.id), '[]')) ORDER BY i.week)
      FROM watch_issues i WHERE i.user_id = p_user), '[]'))
$$;

REVOKE ALL ON FUNCTION set_watch(uuid, uuid, text, integer, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION stop_watch(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION watch_allowed(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION watch_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION set_watch(uuid, uuid, text, integer, uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION stop_watch(uuid, uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION watch_allowed(uuid) TO sectionary_app;
GRANT EXECUTE ON FUNCTION watch_data(uuid) TO sectionary_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['watch_profiles', 'watch_checks', 'watch_findings', 'watch_reviews', 'watch_selections', 'watch_issues', 'watch_issue_stores', 'watch_feedback'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON %I TO sectionary_app', t);
    EXECUTE format('CREATE POLICY "web app" ON %I TO sectionary_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
-- The app writes a person's answer about a finding, and nothing else here. The weekly job and the staff queue bring
-- their own grants when they go live.
GRANT INSERT, UPDATE, DELETE ON watch_feedback TO sectionary_app;
