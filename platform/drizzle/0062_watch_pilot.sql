-- Migration 62: Competitor Watch for invited accounts only, and a store swap that checks the store again under the lock.
--
-- users.watch_pilot   Who may use Watch while it is a pilot. Set by hand, here, as is_staff is (migration 22):
--                       UPDATE users SET watch_pilot = true WHERE lower(email) = lower('someone@example.com');
--                     Every Watch customer route and page asks on the server (watchAccess, web/src/server/watch.ts);
--                     nothing else reads it. It is apart from is_staff: reviewing the weekly checks gives no place in
--                     the pilot, and the pilot gives no say over a check.
--
-- set_watch()         As in migration 60, with two things more. A store has to be paid for (funded) to be chosen, as the
--                     lookup already said (coverageOf): the two disagreed. And the store's row is held (FOR SHARE) from
--                     the look to the end, so a pause, an end of funding or a change of status either lands before the
--                     look and is seen, or waits until the choice is written. A swap that is refused changes nothing:
--                     the store it would have replaced is still watched.
--
-- watch_data()       As in migration 60, and it says whether the account is in the pilot, so the export leaves nothing out.

ALTER TABLE users ADD COLUMN watch_pilot boolean NOT NULL DEFAULT false;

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
  -- Held until this ends: whoever pauses the store or stops paying for it waits, or was here first and is seen.
  PERFORM 1 FROM watch_profiles WHERE id = p_profile AND status = 'active' AND funded AND watch_allowed(site_id) FOR SHARE;
  IF NOT FOUND THEN RETURN 'not-available'; END IF;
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

-- An account's Watch data, for the export beside user_data() (migration 40): now with whether it is in the pilot.
CREATE OR REPLACE FUNCTION watch_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'watch_pilot', coalesce((SELECT watch_pilot FROM users WHERE id = p_user), false),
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
