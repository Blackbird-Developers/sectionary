-- Migration 27: design profiles and benchmarks rebuild by themselves after an approval.
--
-- Store design profiles (sites.design_profile) and benchmarks are built from the captures users see.
-- Until migration 0026 the importer rebuilt both at the end of every run. With the approval gate an
-- import shows nothing, so the rebuild belongs to the approval, and approvals are made in the app:
-- without this the numbers stayed as they were until someone ran `npm run profile-sites` and
-- `npm run benchmarks` by hand.
--
-- design_stale     One row per store whose live captures changed since its design data was built.
--                  Written by the database itself, in the one place a page's live capture moves
--                  (refresh_live_capture, migration 0026): an approval in the app, `npm run approve`,
--                  a takedown and a deleted capture all land here without any of them remembering to.
--   since          When the first such change happened. The rebuild clears the rows it has covered
--                  (those no newer than when it started), so a change made while it runs stays listed.
--
-- The app rebuilds from this list in the background, a little after the last approval
-- (web/src/server/design-rebuild.ts): the profile of each listed store, then the benchmarks. For that
-- its role may write what those two jobs write, and nothing else about a store:
--   sites       design_profile, design_profile_at, updated_at
--   benchmarks  insert and delete (the table is rebuilt whole, in one transaction)
--   design_stale  delete

CREATE TABLE design_stale (
  site_id uuid PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  since timestamptz NOT NULL DEFAULT now()
);

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, and the
-- web app's role (migration 12) reads and clears it.
ALTER TABLE design_stale ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON design_stale FROM anon, authenticated;
GRANT SELECT, DELETE ON design_stale TO sectionary_app;
CREATE POLICY "web app" ON design_stale TO sectionary_app USING (true) WITH CHECK (true);

GRANT UPDATE (design_profile, design_profile_at, updated_at) ON sites TO sectionary_app;
GRANT INSERT, DELETE ON benchmarks TO sectionary_app;

-- The rule of migration 0026, unchanged (a page's live capture is its newest approved one), and now
-- a page whose live capture moved lists its store as stale.
CREATE OR REPLACE FUNCTION refresh_live_capture(p_page uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  WITH moved AS (
    UPDATE pages p SET live_capture_id = l.id
    FROM (SELECT (SELECT c.id FROM captures c WHERE c.page_id = p_page AND c.review_status = 'approved' ORDER BY c.captured_at DESC LIMIT 1) AS id) l
    WHERE p.id = p_page AND p.live_capture_id IS DISTINCT FROM l.id
    RETURNING p.site_id
  )
  INSERT INTO design_stale (site_id) SELECT site_id FROM moved ON CONFLICT (site_id) DO NOTHING;
$$;
