-- Migration 40: deleting an account (docs/ACCOUNT-DELETION.md, DEL-01 to DEL-03, DEL-07).
--
-- The privacy page promises that anyone can have their account and data deleted. Until now a plain delete failed:
-- four references to users had no delete rule, so Postgres refused. And some data was left behind with nothing
-- linking it to the user. This migration adds:
--
--   delete rules   orgs.owner_id CASCADE: no code makes orgs today, and there is no membership table, so an org is
--                  only ever its owner's. A team feature must revisit this. boards.created_by,
--                  board_items.added_by, takedown_requests.requester_user_id SET NULL: a contributor's items on
--                  someone else's board stay with that board. The person's own boards already go (owner_id CASCADE,
--                  migration 9), with every item in them.
--   account_deletions  One row per deleted account: when, who ran it, and keyed fingerprints (HMAC, made by the
--                  web app from AUTH_ENCRYPTION_KEY) of the address and the Paddle customer. Not the address itself.
--                  Staff can answer "was this address deleted?" by computing its fingerprint. A late Paddle notice
--                  for a deleted customer is stored without its body (web/src/server/paddle.ts).
--   delete_user()  The whole delete in one transaction. The web app calls it for "Delete my account" and for
--                  staff deleting by email. It refuses while a paid plan is live (active, trialing or past_due,
--                  with no cancellation booked), and the person cancels in Paddle first.
--   user_data()    One account's data as JSON, for the staff export and the preview before a delete.
--
-- delete_user runs as its owner (the role running migrations), since the app's role (migration 12) may not delete
-- most of these rows, nor auth.users. Deleting auth.users removes users, and from there every table that cascades.
-- Only sectionary_app may call either function (migration 38 already closes functions to anon and authenticated).
--
-- What delete_user removes or changes, besides the cascades:
--   block_views     'u:<id>' rows (no foreign key)
--   waitlist        the row with the same address
--   rate_limits     counters keyed by the user id (two-step, API keys). Counters keyed by a hashed address or IP
--                   clear themselves within a day.
--   takedown_requests  the requester's address becomes 'deleted account'. The request stays: it is a record
--                   about a store.
--   paddle_events   the body of each notice for this account or its Paddle customer is dropped. Event id, type,
--                   time and outcome stay. Whether our copies must be kept for tax is an open question (the
--                   brief's question 3). This is the step to change if they must.
--   staff labels    review rows store the reviewer's address as text next to the id (block_reviews,
--                   site_reviews, design_ratings, captures, capture_recipes). The address becomes
--                   'former staff <6 random characters>': the review stays, and a person's ratings still count as
--                   one person's.
--
-- Hand-written, mirrored in platform/src/schema.ts.

-- Delete rules. The constraints are found by column, not by name: the names Postgres gave them are not written
-- down anywhere.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    JOIN (VALUES ('orgs', 'owner_id'), ('boards', 'created_by'), ('board_items', 'added_by'),
                 ('takedown_requests', 'requester_user_id')) AS want(tbl, col)
      ON c.conrelid = format('public.%I', want.tbl)::regclass AND a.attname = want.col
    WHERE c.contype = 'f' AND c.confrelid = 'public.users'::regclass
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;

ALTER TABLE orgs ADD CONSTRAINT orgs_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE boards ADD CONSTRAINT boards_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE board_items ADD CONSTRAINT board_items_added_by_fkey FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE takedown_requests ADD CONSTRAINT takedown_requests_requester_user_id_fkey
  FOREIGN KEY (requester_user_id) REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE account_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deleted_at timestamptz NOT NULL DEFAULT now(),
  email_fingerprint text NOT NULL,
  paddle_customer_fingerprint text,
  by_kind text NOT NULL CHECK (by_kind IN ('self', 'staff')),
  by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT account_deletions_staff_named CHECK (by_kind = 'self' OR by_user_id IS NOT NULL)
);
CREATE INDEX account_deletions_email_idx ON account_deletions(email_fingerprint);
CREATE INDEX account_deletions_customer_idx ON account_deletions(paddle_customer_fingerprint) WHERE paddle_customer_fingerprint IS NOT NULL;

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles. The web app's role reads
-- the log (late Paddle notices, the staff page); only delete_user writes it.
ALTER TABLE account_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_deletions FROM anon, authenticated;
CREATE POLICY "web app" ON account_deletions TO sectionary_app USING (true) WITH CHECK (true);

-- Returns 'deleted', 'not_found' or 'live_subscription'. p_by_kind is 'self' or 'staff', with p_by_user the staff
-- member. The fingerprints come from the web app (web/src/server/account-deletion.ts).
CREATE FUNCTION delete_user(p_user uuid, p_by_kind text, p_by_user uuid, p_email_fingerprint text, p_customer_fingerprint text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  u users%ROWTYPE;
  addr text;
  former text := 'former staff ' || substr(md5(gen_random_uuid()::text), 1, 6);
BEGIN
  SELECT * INTO u FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF u.paddle_subscription_id IS NOT NULL AND u.plan_status IN ('active', 'trialing', 'past_due') AND u.plan_cancel_at IS NULL THEN
    RETURN 'live_subscription';
  END IF;
  addr := lower(coalesce(u.email, ''));

  -- Staff labels, before the ids they sit next to are nulled. Only for someone who has reviewed: the address
  -- comparisons read whole tables.
  IF u.is_staff
     OR EXISTS (SELECT 1 FROM block_reviews WHERE reviewer_id = p_user OR resolved_by_id = p_user)
     OR EXISTS (SELECT 1 FROM site_reviews WHERE reviewer_id = p_user OR resolved_by_id = p_user)
     OR EXISTS (SELECT 1 FROM design_ratings WHERE reviewer_id = p_user)
     OR EXISTS (SELECT 1 FROM captures WHERE reviewed_by_id = p_user) THEN
    UPDATE block_reviews SET reviewer_label = former WHERE reviewer_kind = 'person' AND (reviewer_id = p_user OR lower(reviewer_label) = addr);
    UPDATE block_reviews SET resolved_by = former WHERE resolved_by_id = p_user OR lower(resolved_by) = addr;
    UPDATE site_reviews SET reviewer_label = former WHERE reviewer_kind = 'person' AND (reviewer_id = p_user OR lower(reviewer_label) = addr);
    UPDATE site_reviews SET resolved_by = former WHERE resolved_by_id = p_user OR lower(resolved_by) = addr;
    UPDATE design_ratings SET reviewer_label = former WHERE reviewer_kind = 'person' AND (reviewer_id = p_user OR lower(reviewer_label) = addr);
    UPDATE captures SET reviewed_by = former WHERE reviewed_by_id = p_user OR lower(reviewed_by) = addr;
    UPDATE capture_recipes SET made_by = former WHERE lower(made_by) = addr;
  END IF;

  UPDATE takedown_requests SET requester_user_id = NULL, email = 'deleted account', updated_at = now()
    WHERE requester_user_id = p_user OR lower(email) = addr;
  DELETE FROM block_views WHERE viewer = 'u:' || p_user::text;
  DELETE FROM waitlist WHERE lower(email) = addr;
  DELETE FROM rate_limits WHERE key LIKE '%:u:' || p_user::text;
  UPDATE paddle_events SET payload = '{"redacted": true}'::jsonb
    WHERE user_id = p_user OR (u.paddle_customer_id IS NOT NULL AND payload -> 'data' ->> 'customer_id' = u.paddle_customer_id);

  INSERT INTO account_deletions (email_fingerprint, paddle_customer_fingerprint, by_kind, by_user_id)
    VALUES (p_email_fingerprint, p_customer_fingerprint, p_by_kind, CASE WHEN p_by_kind = 'staff' THEN p_by_user END);

  -- The sign-in identity. users goes with it (ON DELETE CASCADE, migration 1), and everything that cascades from users.
  DELETE FROM auth.users WHERE id = p_user;
  -- A users row whose auth.users row was already gone (deleted by hand in Supabase) would survive that.
  DELETE FROM users WHERE id = p_user;
  RETURN 'deleted';
END $$;

-- One account's data as JSON: what the account page and the staff page say is held, and the staff export.
-- No secrets: no session or key fingerprints, no two-step secret, no recovery codes (only how many are left).
CREATE FUNCTION user_data(p_user uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN u.id IS NULL THEN NULL ELSE jsonb_build_object(
    'account', to_jsonb(u) - 'totp_secret' - 'totp_pending_secret' - 'totp_last_step',
    'sessions', coalesce((SELECT jsonb_agg(jsonb_build_object('user_agent', s.user_agent, 'created_at', s.created_at,
        'last_seen_at', s.last_seen_at, 'expires_at', s.expires_at) ORDER BY s.created_at) FROM sessions s WHERE s.user_id = u.id), '[]'),
    'recovery_codes_left', (SELECT count(*) FROM recovery_codes r WHERE r.user_id = u.id AND r.used_at IS NULL),
    'api_keys', coalesce((SELECT jsonb_agg(jsonb_build_object('name', k.name, 'prefix', k.prefix, 'created_at', k.created_at,
        'last_used_at', k.last_used_at, 'revoked_at', k.revoked_at) ORDER BY k.created_at) FROM api_keys k WHERE k.user_id = u.id), '[]'),
    'boards', coalesce((SELECT jsonb_agg(jsonb_build_object('id', b.id, 'kind', b.kind, 'name', b.name, 'description', b.description,
        'shared', b.shared, 'created_at', b.created_at,
        'items', coalesce((SELECT jsonb_agg(jsonb_build_object('block_id', i.block_id, 'store', i.site_host, 'note', i.note, 'added_at', i.created_at)
          ORDER BY i.position) FROM board_items i WHERE i.board_id = b.id), '[]')) ORDER BY b.created_at)
      FROM boards b WHERE b.owner_id = u.id), '[]'),
    'items_on_other_boards', coalesce((SELECT jsonb_agg(jsonb_build_object('board_id', i.board_id, 'block_id', i.block_id, 'store', i.site_host,
        'note', i.note, 'added_at', i.created_at) ORDER BY i.created_at)
      FROM board_items i JOIN boards b ON b.id = i.board_id WHERE i.added_by = u.id AND b.owner_id IS DISTINCT FROM u.id), '[]'),
    'store_follows', coalesce((SELECT jsonb_agg(jsonb_build_object('store', st.host, 'since', f.created_at) ORDER BY f.created_at)
      FROM store_follows f JOIN sites st ON st.id = f.site_id WHERE f.user_id = u.id), '[]'),
    'opened_blocks', coalesce((SELECT jsonb_agg(jsonb_build_object('day', v.day, 'block_id', v.block_id) ORDER BY v.day, v.created_at)
      FROM block_views v WHERE v.viewer = 'u:' || u.id::text), '[]'),
    'waitlist', (SELECT jsonb_build_object('source', w.source, 'joined_at', w.created_at) FROM waitlist w WHERE lower(w.email) = lower(u.email)),
    'takedown_requests', coalesce((SELECT jsonb_agg(jsonb_build_object('store', t.host, 'reason', t.reason, 'status', t.status, 'created_at', t.created_at)
      ORDER BY t.created_at) FROM takedown_requests t WHERE t.requester_user_id = u.id OR lower(t.email) = lower(u.email)), '[]'),
    'billing_events', coalesce((SELECT jsonb_agg(jsonb_build_object('event_id', p.event_id, 'type', p.event_type, 'at', p.occurred_at, 'outcome', p.outcome)
      ORDER BY p.occurred_at) FROM paddle_events p WHERE p.user_id = u.id), '[]')
  ) END
  FROM (SELECT 1) one LEFT JOIN users u ON u.id = p_user
$$;

REVOKE ALL ON FUNCTION delete_user(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION user_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION delete_user(uuid, text, uuid, text, text) TO sectionary_app;
GRANT EXECUTE ON FUNCTION user_data(uuid) TO sectionary_app;
