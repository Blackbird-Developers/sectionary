-- Migration 63: Competitor Watch's weekly cutoff. Each account's issue for a week holds the stores it watched when the
-- week's cutoff came: the Monday after it, 00:00 UTC. A store added, swapped or stopped at that instant or after it
-- counts from the next week's issue.
--
-- Until now the issue was built from whatever the account watched at the moment the builder ran, and a store stopped
-- and taken again lost its dates. So a late run, or a run that died and was started again, could build a different issue.
--
-- watch_selection_spans   Every stretch an account watched a store: from when, to when, and for which goal. Kept by a
--                         trigger on watch_selections, so set_watch(), stop_watch() and anything else that writes a
--                         selection keep it right. It is what a week's list is read from, at any later time: who
--                         watched what at the cutoff. Private to the account, removed with it.
-- watch_weeks             One row a week once its list is frozen. Written once; a second run finds it and freezes nothing.
-- watch_week_selections   The frozen list: account, store, goal and place in the list. The issue builder reads this
--                         and nothing else (publishWeek, web/src/server/watch-issues.ts), so run again after an
--                         account changed its stores it builds the same issue. Private to the account, removed with it.
--
-- None of the three is opened to the web app's role: the publishing command runs as the owner, and the app reads an
-- issue through watch_issues and watch_issue_stores as before.

CREATE TABLE watch_selection_spans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES watch_profiles(id) ON DELETE CASCADE,
  goal text NOT NULL,
  started_at timestamptz NOT NULL,
  -- Null: still watched.
  ended_at timestamptz,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
-- One open stretch an account and store.
CREATE UNIQUE INDEX watch_selection_spans_open_key ON watch_selection_spans (user_id, profile_id) WHERE ended_at IS NULL;
CREATE INDEX watch_selection_spans_user_idx ON watch_selection_spans (user_id, started_at);
CREATE INDEX watch_selection_spans_profile_idx ON watch_selection_spans (profile_id);

CREATE TABLE watch_weeks (
  -- The Monday (UTC) the week starts on, as in watch_checks.
  week date PRIMARY KEY CHECK (extract(isodow FROM week) = 1),
  -- When its list was to be frozen: the Monday after, 00:00 UTC.
  cutoff_at timestamptz NOT NULL,
  frozen_at timestamptz NOT NULL DEFAULT now(),
  accounts integer NOT NULL DEFAULT 0,
  stores integer NOT NULL DEFAULT 0
);

CREATE TABLE watch_week_selections (
  week date NOT NULL REFERENCES watch_weeks(week) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES watch_profiles(id) ON DELETE CASCADE,
  goal text NOT NULL,
  position smallint NOT NULL,
  PRIMARY KEY (week, user_id, profile_id)
);
CREATE INDEX watch_week_selections_user_idx ON watch_week_selections (user_id);
CREATE INDEX watch_week_selections_profile_idx ON watch_week_selections (profile_id);

-- What is watched today becomes its first stretch; what was stopped keeps the one stretch its row still knows.
INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at, ended_at)
  SELECT user_id, profile_id, goal, started_at, CASE WHEN active THEN NULL ELSE greatest(coalesce(ended_at, started_at), started_at) END FROM watch_selections;

CREATE FUNCTION watch_selection_span() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The selection itself is taken away (an account or a store removed, or by hand): so is its history.
    DELETE FROM watch_selection_spans WHERE user_id = OLD.user_id AND profile_id = OLD.profile_id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.active THEN
      INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at) VALUES (NEW.user_id, NEW.profile_id, NEW.goal, NEW.started_at);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.active AND NOT OLD.active THEN
    -- Taken again: a new stretch. The one before stays as it ended.
    INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at) VALUES (NEW.user_id, NEW.profile_id, NEW.goal, NEW.started_at);
  ELSIF OLD.active AND NOT NEW.active THEN
    UPDATE watch_selection_spans SET ended_at = greatest(coalesce(NEW.ended_at, now()), started_at)
      WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL;
  ELSIF NEW.active THEN
    -- Still watched: the goal, or its start, was changed.
    UPDATE watch_selection_spans SET goal = NEW.goal, started_at = NEW.started_at
      WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION watch_selection_span() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER watch_selection_span AFTER INSERT OR UPDATE OR DELETE ON watch_selections
  FOR EACH ROW EXECUTE FUNCTION watch_selection_span();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['watch_selection_spans', 'watch_weeks', 'watch_week_selections'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
    -- New tables are readable by the web app's role by default (migration 12). These three are not for it.
    EXECUTE format('REVOKE ALL ON %I FROM sectionary_app', t);
  END LOOP;
END $$;

-- An account's Watch data, for the export beside user_data() (migration 40): now with every stretch it watched a store.
CREATE OR REPLACE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watch_pilot', coalesce((SELECT watch_pilot FROM users WHERE id = p_user), false),
    'watched_stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'page', p.page_url, 'market', p.market, 'viewport', p.viewport,
        'goal', w.goal, 'active', w.active, 'since', w.started_at, 'ended_at', w.ended_at) ORDER BY w.started_at)
      FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id WHERE w.user_id = p_user), '[]'),
    'watch_periods', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', h.goal, 'from', h.started_at, 'to', h.ended_at) ORDER BY h.started_at, s.host)
      FROM watch_selection_spans h JOIN watch_profiles p ON p.id = h.profile_id JOIN sites s ON s.id = p.site_id WHERE h.user_id = p_user), '[]'),
    'watch_issues', coalesce((SELECT jsonb_agg(jsonb_build_object('week', i.week, 'created_at', i.created_at,
        'stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', x.goal) ORDER BY x.position)
          FROM watch_issue_stores x JOIN watch_profiles p ON p.id = x.profile_id JOIN sites s ON s.id = p.site_id WHERE x.issue_id = i.id), '[]'),
        'answers', coalesce((SELECT jsonb_agg(jsonb_build_object('finding', f.fact, 'answer', b.answer, 'note', b.note, 'at', b.updated_at) ORDER BY b.created_at)
          FROM watch_feedback b JOIN watch_findings f ON f.id = b.finding_id WHERE b.issue_id = i.id), '[]')) ORDER BY i.week)
      FROM watch_issues i WHERE i.user_id = p_user), '[]'))
$$;
