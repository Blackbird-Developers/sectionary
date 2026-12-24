-- Migration 69: a goal changed on a store still watched now starts a new stretch (BLIMP-71), so a week keeps the goal it
-- had at its cutoff, whenever its list is frozen.
--
-- Until now the trigger of 0063 wrote the new goal over the open stretch in watch_selection_spans. A cutoff that nobody
-- ran, frozen later, then took the new goal into the week that had ended, and the account export showed the new goal
-- from the day the store was taken.
--
-- Now the change ends the open stretch and starts the next one at the same instant, with the new goal. A cutoff falls
-- in exactly one of the two: the old one when the change came at the cutoff or after it ("at or after belongs to the next
-- week"), the new one when it came before. So a week's list never holds a store twice. The same goal again changes
-- nothing.
--
-- watched_since   When the account began watching the store without a break: the same on every stretch a goal change
--                 starts, new when the store is stopped and taken again. The week's list is ordered by it (the longest
--                 watched first, and the plan's places go to those), so a goal change does not move a store down the
--                 list or out of a one-place plan.

ALTER TABLE watch_selection_spans ADD COLUMN watched_since timestamptz;
-- Every stretch so far was a watch without a break of its own: a goal change wrote over it, it never started a stretch.
UPDATE watch_selection_spans SET watched_since = started_at;
ALTER TABLE watch_selection_spans ALTER COLUMN watched_since SET NOT NULL,
  ADD CONSTRAINT watch_selection_spans_since_check CHECK (watched_since <= started_at);

CREATE OR REPLACE FUNCTION watch_selection_span() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The selection itself is taken away (an account or a store removed, or by hand): so is its history.
    DELETE FROM watch_selection_spans WHERE user_id = OLD.user_id AND profile_id = OLD.profile_id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.active THEN
      INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at, watched_since) VALUES (NEW.user_id, NEW.profile_id, NEW.goal, NEW.started_at, NEW.started_at);
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.active AND NOT OLD.active THEN
    -- Taken again: a new stretch, and a new watch. The one before stays as it ended.
    INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at, watched_since) VALUES (NEW.user_id, NEW.profile_id, NEW.goal, NEW.started_at, NEW.started_at);
  ELSIF OLD.active AND NOT NEW.active THEN
    UPDATE watch_selection_spans SET ended_at = greatest(coalesce(NEW.ended_at, now()), started_at)
      WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL;
  ELSIF NEW.active THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      -- Still watched, and when the watch began was changed (by hand: the app never does): so is the open stretch's
      -- start, when it began with the watch, and kept no earlier than the watch otherwise.
      UPDATE watch_selection_spans SET watched_since = NEW.started_at,
          started_at = CASE WHEN started_at = watched_since THEN NEW.started_at ELSE greatest(started_at, NEW.started_at) END
        WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL;
    END IF;
    IF NEW.goal IS DISTINCT FROM OLD.goal THEN
      -- Still watched, a new goal: the open stretch ends and the next begins at the same instant, watched since the same.
      -- A stretch that would end the instant it began is not kept: no cutoff can fall in it.
      SELECT greatest(now(), h.started_at) INTO at FROM watch_selection_spans h
        WHERE h.user_id = NEW.user_id AND h.profile_id = NEW.profile_id AND h.ended_at IS NULL;
      INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at, ended_at, watched_since)
        SELECT user_id, profile_id, goal, started_at, at, watched_since FROM watch_selection_spans
        WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL AND started_at < at;
      UPDATE watch_selection_spans SET goal = NEW.goal, started_at = at
        WHERE user_id = NEW.user_id AND profile_id = NEW.profile_id AND ended_at IS NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION watch_selection_span() FROM PUBLIC, anon, authenticated;

-- An account's Watch data, for the export beside user_data() (migration 40): each goal of a store with its own dates,
-- and when the account began watching the store.
CREATE OR REPLACE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watch_pilot', coalesce((SELECT watch_pilot FROM users WHERE id = p_user), false),
    'watched_stores', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'page', p.page_url, 'market', p.market, 'viewport', p.viewport,
        'goal', w.goal, 'active', w.active, 'since', w.started_at, 'ended_at', w.ended_at) ORDER BY w.started_at)
      FROM watch_selections w JOIN watch_profiles p ON p.id = w.profile_id JOIN sites s ON s.id = p.site_id WHERE w.user_id = p_user), '[]'),
    'watch_periods', coalesce((SELECT jsonb_agg(jsonb_build_object('store', s.host, 'goal', h.goal, 'from', h.started_at, 'to', h.ended_at, 'watching_since', h.watched_since)
        ORDER BY h.started_at, s.host)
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
