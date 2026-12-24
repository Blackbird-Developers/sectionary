-- Migration 65: the record of who was admitted to Competitor Watch's weekly check, paused and resumed.
--
-- Until now only tests and the demo made a watch_profiles row. A store now gets its weekly check through one door,
-- admitStores() in web/src/server/watch-admit.ts, which staff run as `npm run watch-admit` (platform/src/watch-admit.ts).
-- It looks at the block list, approved removals and what is left of the capacity under one lock, and makes at most one
-- profile for a storefront, page, market, viewport and settings version: the UNIQUE of migration 60 is what replaying
-- the same list runs into.
--
-- watch_admissions   One row for each decision that changed something or refused a store: admitted, refused because
--                    every place was taken ('full') or because the store may not be checked ('excluded', with why),
--                    paused and resumed. Who decided (a staff account, or nobody when a customer's request led to it),
--                    why, and how many places were taken out of how many at that moment. A store already admitted,
--                    asked for again, writes nothing. Rows are never changed. It names no customer.
--
-- Closed to the web app's role: the command runs as the owner.

CREATE TABLE watch_admissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Null for a store that was refused before it had a profile, or whose profile is gone.
  profile_id uuid REFERENCES watch_profiles(id) ON DELETE SET NULL,
  host text NOT NULL,
  page_url text NOT NULL,
  market text NOT NULL,
  viewport text NOT NULL,
  settings_version integer NOT NULL,
  action text NOT NULL CHECK (action IN ('admit', 'pause', 'resume')),
  outcome text NOT NULL CHECK (outcome IN ('admitted', 'full', 'excluded', 'paused', 'resumed')),
  reason text CHECK (length(reason) <= 1000),
  -- The most stores that may be checked a week when this was decided, and how many were before it.
  cap integer,
  taken integer,
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'request')),
  by_user uuid REFERENCES users(id) ON DELETE SET NULL,
  -- The clock, not the start of the transaction: one run decides on many stores, and the record keeps their order.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX watch_admissions_profile_idx ON watch_admissions (profile_id, created_at);
CREATE INDEX watch_admissions_host_idx ON watch_admissions (host, created_at);

ALTER TABLE watch_admissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON watch_admissions FROM anon, authenticated;
-- New tables are readable by the web app's role by default (migration 12). This one is not for it.
REVOKE ALL ON watch_admissions FROM sectionary_app;
