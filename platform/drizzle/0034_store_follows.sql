-- Migration 29: following stores (A/B test tracking brief, "Later": an alert when a followed store starts or
-- ends a test, and a section in the weekly digest).
--
-- store_follows          One row per account and store it follows. Any signed-in account may follow up to 200
--                        stores (web/src/server/follows.ts). What its alerts and emails say about a store's
--                        tests follows its plan, as the app does: the tests themselves with "ab-tests", else only
--                        that the store started or ended one, as the block badge says.
-- users.alerts_seen_at   When the account last looked at its alerts (the "A/B tests" page's Following tab): a
--                        test that went live or ended after it counts as new.
-- users.follow_email     What the account gets by email about the stores it follows: 'weekly' (the digest, the
--                        default), 'daily' (an email the day after a followed store starts or ends a test) or
--                        'off'. Nothing is sent while it follows no store, and every email can turn it off.
-- users.follow_email_at  When the last of those emails went out: the next one covers what happened since.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE store_follows (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, site_id)
);
CREATE INDEX store_follows_site_idx ON store_follows(site_id);

ALTER TABLE users
  ADD COLUMN alerts_seen_at timestamptz,
  ADD COLUMN follow_email text NOT NULL DEFAULT 'weekly' CHECK (follow_email IN ('weekly', 'daily', 'off')),
  ADD COLUMN follow_email_at timestamptz;

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, and the web app's
-- role (migration 12) writes it. It already updates users.
ALTER TABLE store_follows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON store_follows FROM anon, authenticated;
GRANT INSERT, DELETE ON store_follows TO sectionary_app;
CREATE POLICY "web app" ON store_follows TO sectionary_app USING (true) WITH CHECK (true);
