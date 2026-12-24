-- Migration 70: two faults found in review of BLIMP-71, both from 0063.
--
-- The staff export failed as the web app's role. watch_data() reads watch_selection_spans, which 0063 closed to
-- sectionary_app, and ran with the rights of whoever called it: the export (web/src/server/account-deletion.ts) runs
-- as sectionary_app, so it stopped with "permission denied for table watch_selection_spans", for every account,
-- whether it used Watch or not. watch_data() now runs as its owner, like set_watch() and stop_watch(). It reads one
-- account, the one it is given, and only sectionary_app may run it (migration 60).
--
-- A store taken again could start its new stretch before the last one ended. now() is when the transaction began,
-- not when it writes: a watch that began a moment before a stop, and waited, wrote its start from before the stop's
-- end. The two stretches then overlapped, and a cutoff in that moment put the store twice in the week's list, so
-- freezing the week stopped with a duplicate key for every account, on every run. Now a stretch never starts before
-- the last one of the same account and store ended: set_watch() takes the later of the two for the selection, and
-- the trigger keeps the same rule for anything else that writes one. A stretch that already overlaps is moved to start
-- where the one before it ended.

ALTER FUNCTION watch_data(uuid) SECURITY DEFINER;

-- Stretches that start before an earlier one of the same account and store ended: none should exist, as Watch has run
-- nowhere. Moved to start where the last one ended, and to end no earlier than that.
WITH o AS (
  SELECT id, max(ended_at) OVER (PARTITION BY user_id, profile_id ORDER BY started_at, ended_at NULLS LAST, id
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS last_end
  FROM watch_selection_spans
)
UPDATE watch_selection_spans h SET
    watched_since = CASE WHEN h.watched_since = h.started_at THEN o.last_end ELSE h.watched_since END,
    started_at = o.last_end,
    ended_at = CASE WHEN h.ended_at IS NULL THEN NULL ELSE greatest(h.ended_at, o.last_end) END
  FROM o WHERE o.id = h.id AND o.last_end > h.started_at;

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
  -- Taken again: from now, or from when it was stopped if a stop that began after this one ended it later.
  INSERT INTO watch_selections (user_id, profile_id, goal) VALUES (p_user, p_profile, p_goal)
    ON CONFLICT (user_id, profile_id) DO UPDATE SET active = true, goal = EXCLUDED.goal,
      started_at = greatest(now(), watch_selections.ended_at), ended_at = NULL;
  RETURN 'watching';
END $$;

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
    -- Taken again: a new stretch, and a new watch. The one before stays as it ended, and the new one starts no
    -- earlier than that, so no cutoff falls in both.
    SELECT greatest(NEW.started_at, max(h.ended_at)) INTO at FROM watch_selection_spans h
      WHERE h.user_id = NEW.user_id AND h.profile_id = NEW.profile_id;
    INSERT INTO watch_selection_spans (user_id, profile_id, goal, started_at, watched_since) VALUES (NEW.user_id, NEW.profile_id, NEW.goal, at, at);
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
