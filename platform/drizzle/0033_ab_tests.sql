-- Migration 28: A/B test tracking (A/B test tracking brief): the recording step (AB-01), what the web
-- app may show of it (AB-07's display rules), and pictures of each version made in our own browser.
--
-- The tests pass (src/ab-pass.ts) reads each store's testing tool once a day and writes one line per
-- store; npm run ab-import (platform/src/ab-import.ts) brings the lines here and works out what each
-- experiment did. Only Intelligems is read so far. The web app reads tests only through ab_tests_shown
-- (at the end), never these tables.
--
-- ab_observations    One row per store per pass: what the pass found.
--   site_id, host    The store. host is kept beside the id because the pass may read a store the library
--                    does not hold (yet); site_id is filled when it does.
--   observed_at      When the page was read.
--   run              The file it came from (data/ab-tests/<day>.jsonl).
--   status           'ok'          a configuration was read, with live tests or without
--                    'unreadable'  a testing tool we do not read, or one whose configuration was not found
--                    'no-tool'     no testing tool we know on the page
--                    'refused'     the crawler's rules said no (robots.txt, a dead host)
--                    'error'       the page or the script did not load
--                    "Tool there, nothing live" (ok, live_count 0) and "no tool" are different on purpose,
--                    and neither means "this store runs no tests": tests run on a store's own server are
--                    invisible from outside.
--   reason           Why, for unreadable, refused and error.
--   page_url         The page read, after redirects.
--   tools_seen       Testing tools the page loads, known by name, readable or not.
--   tool, build      The tool read, and its own number for this version of the configuration
--                    (Intelligems' buildId).
--   config_hash      SHA-256 of the configuration as kept.
--   config           The configuration itself, with its secrets (the storefront token above all) removed
--                    by the reader. Kept only when it differs from the store's previous one; config_hash
--                    says which earlier row holds it. Staff only: the web app's role cannot read this
--                    column at all (below).
--   live_count       Experiments live in this configuration.
--
-- ab_experiments     One row per experiment of a store's tool.
--   tool_id          The tool's own id for it.
--   name             The tool's name for it, when the configuration carries one (Intelligems' does not).
--   exclusion_group  The group that names it, for one seen only as a trace of an earlier test.
--   type             'content', 'price', 'shipping', 'offer', 'redirect', 'theme' or 'unknown'. The brief's
--                    display rules hang on it: price tests are recorded and never shown until the legal
--                    read; shipping and offer tests wait for the owner (open question 2).
--   tool_type        The tool's own word for it (e.g. 'content/onsiteEdits').
--   pages, audience  Where it runs and who takes part, as web/src/contracts/ab-tests.ts writes them
--                    (AbPageRule[], AbAudience).
--   status           'live'              in the latest configuration read
--                    'preview'           set up and shown only to the store's own team
--                    'ended'             live once, then missing from 3 passes in a row that read the
--                                        store. One miss proves nothing: configurations are cached.
--                    'paused-or-unknown' named by the configuration but never seen live: a past or paused
--                                        test, or one not started
--   first_seen_at,   The first and the last pass that found it live or in preview; NULL for one only ever
--   last_seen_at     seen as a trace. How long it ran = last_seen_at - first_seen_at.
--   first_live_at    The first pass that found it live for shoppers, not in preview. NULL for one only ever
--                    seen in preview or as a trace: no screen shows such a test, even once it has ended.
--   first_noted_at,  The first and the last pass whose configuration named it at all.
--   last_noted_at
--   misses           Passes in a row, since it was last seen live, that read the store and did not find it.
--   ended_at         When it was marked ended (the pass that made the misses enough).
--
-- ab_variations      One row per variation of an experiment.
--   tool_id, name, control, share (0 to 100)
--   changes          What it changes, where readable (AbChange[]): a class added to the page, the text it
--                    shows instead of other text, a redirect, ...
--   first_seen_at, last_seen_at
--
-- ab_version_shots   Pictures of each version of a test, made by the crawler in its own browser
--                    (src/ab-versions.ts): when a captured page holds every version of a content test and
--                    the tool picks one with a class on <html> or <body>, the capture puts each version's
--                    classes on the page it has open and pictures every block that changed. No second
--                    visit, nothing run of the tool's. One row per block and version, written by the
--                    importer (platform/src/import.ts) from the manifest's abVersions.
--   block_id         The block pictured: a block of the capture that made the pictures, so a picture
--                    shows exactly when its capture shows (deleting the block deletes it).
--   host, tool,      The test and the version, by the tool's own ids, as ab_experiments and ab_variations
--   experiment_tool_id, variation_tool_id   hold them. A capture may come before the tests pass reads
--                    the store: the pictures are kept and join their test once it is recorded.
--   captured         The version the block's own screenshot shows (the one the tool gave the crawler).
--   image_key, thumbnail_key, image_width, image_height, blurhash   As on blocks: the picture's WebP and
--                    thumbnail (image pipeline), pixels, placeholder.
--   text             The block's visible text in this version, at most 400 characters.
--
-- A store on the block list, or with a take-down request that was not rejected, has no rows here: the
-- pass never reads a blocked store, and the importer deletes what these tables hold for either before
-- every import. Deleting a site deletes its rows too.
--
-- ab_tests_shown     The tests the web app may show, and only what of them it may show: the brief's
--                    display rules ("What we show, and what we hold back"), kept here so that no query
--                    of the app can get round them. A row is a test that
--                    - is a content, redirect or theme test. Price tests wait for the legal read,
--                      shipping and offer tests for the owner (open question 2); unknown ones are not
--                      shown either;
--                    - changes no price, shipping or offer in any variation, whatever its type says;
--                    - was live for shoppers (first_live_at) and is live or ended: never one only seen
--                      in preview or as a trace;
--                    - is not of a store with a take-down request that was not rejected (the importer
--                      deletes those rows too, but only when it next runs).
--                    Columns: our own id for the experiment (not the tool's), the store, tool, type,
--                    pages, audience, status, first_live_at, last_seen_at, ended_at, and the variations
--                    as the last pass that saw it found them ([{ id, name, control, share, changes }],
--                    id being our own id for the variation).
--                    Never the tool's ids, the experiment's own name, its exclusion group or the
--                    configuration. The web app cuts the changes down further (class names, selectors,
--                    addresses: web/src/server/ab-tests.ts) before anything leaves the server.
--
-- ab_version_shots_shown  The pictures the web app may show: only those of a test ab_tests_shown shows,
--                    and only of a version the last pass found in it. Columns: the block, our own ids for
--                    the test and the version (ab_tests_shown.id, its variations' id), captured, and the
--                    picture's keys and size. Never the tool's ids.
--
-- Security. RLS is on for the four tables and nothing is granted to anon or authenticated. The web
-- app's role (sectionary_app) has no policy on them, so it reads no row of them, and it cannot read
-- ab_observations.config at all (not granted). It reads ab_tests_shown and ab_version_shots_shown
-- instead: a view reads its tables with its owner's rights, which is what lets the app see the rows
-- the view lets through and no other. security_barrier keeps a caller's own conditions from running before the view's. The
-- importer and the report run as the owner, like every platform job.
-- Hand-written, mirrored in platform/src/schema.ts (the tables; the view, like wall_shown, is not).

CREATE TABLE ab_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid REFERENCES sites(id) ON DELETE CASCADE,
  host text NOT NULL,
  observed_at timestamptz NOT NULL,
  run text,
  status text NOT NULL CHECK (status IN ('ok', 'unreadable', 'no-tool', 'refused', 'error')),
  reason text,
  page_url text,
  tools_seen text[] NOT NULL DEFAULT '{}',
  tool text,
  build text,
  config_hash text,
  config jsonb,
  live_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ab_observations_host_time_uidx ON ab_observations(host, observed_at);
CREATE INDEX ab_observations_site_idx ON ab_observations(site_id, observed_at DESC);
CREATE INDEX ab_observations_time_idx ON ab_observations(observed_at DESC);

CREATE TABLE ab_experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid REFERENCES sites(id) ON DELETE CASCADE,
  host text NOT NULL,
  tool text NOT NULL,
  tool_id text NOT NULL,
  name text,
  exclusion_group text,
  type text NOT NULL DEFAULT 'unknown' CHECK (type IN ('content', 'price', 'shipping', 'offer', 'redirect', 'theme', 'unknown')),
  tool_type text,
  pages jsonb NOT NULL DEFAULT '[]',
  audience jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('live', 'preview', 'ended', 'paused-or-unknown')),
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  first_live_at timestamptz,
  first_noted_at timestamptz NOT NULL,
  last_noted_at timestamptz NOT NULL,
  misses integer NOT NULL DEFAULT 0,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ab_experiments_tool_id_uidx ON ab_experiments(host, tool, tool_id);
CREATE INDEX ab_experiments_site_idx ON ab_experiments(site_id, status);
CREATE INDEX ab_experiments_status_idx ON ab_experiments(status, type);

CREATE TABLE ab_variations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL REFERENCES ab_experiments(id) ON DELETE CASCADE,
  tool_id text NOT NULL,
  name text NOT NULL,
  control boolean NOT NULL DEFAULT false,
  share real,
  changes jsonb NOT NULL DEFAULT '[]',
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ab_variations_experiment_tool_id_uidx ON ab_variations(experiment_id, tool_id);

ALTER TABLE ab_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE ab_experiments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ab_variations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_observations, ab_experiments, ab_variations FROM anon, authenticated;
-- Migration 12's default privileges give sectionary_app SELECT on every new table. The raw configuration
-- is taken back out: every column of ab_observations but config.
REVOKE SELECT ON ab_observations FROM sectionary_app;
GRANT SELECT (id, site_id, host, observed_at, run, status, reason, page_url, tools_seen, tool, build, config_hash, live_count, created_at)
  ON ab_observations TO sectionary_app;

-- What the web app may show (ab_tests_shown, above).
CREATE VIEW ab_tests_shown WITH (security_barrier = true) AS
SELECT e.id, e.site_id, e.host, e.tool, e.type, e.pages, e.audience, e.status, e.first_live_at, e.last_seen_at, e.ended_at,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes) ORDER BY v.control DESC, v.name)
    FROM ab_variations v WHERE v.experiment_id = e.id AND v.last_seen_at = e.last_seen_at), '[]'::jsonb) AS variations
FROM ab_experiments e
WHERE e.type IN ('content', 'redirect', 'theme')
  AND e.status IN ('live', 'ended')
  AND e.first_live_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM ab_variations v
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.changes) = 'array' THEN v.changes ELSE '[]'::jsonb END) AS c(change)
    WHERE v.experiment_id = e.id AND c.change ->> 'kind' IN ('price', 'shipping', 'offer'))
  AND NOT EXISTS (
    SELECT 1 FROM takedown_requests t
    CROSS JOIN LATERAL (SELECT regexp_replace(regexp_replace(regexp_replace(lower(btrim(t.host)), '^https?://', ''), '^www\.', ''), '/.*$', '') AS host) AS d
    WHERE t.status IS DISTINCT FROM 'rejected' AND d.host <> ''
      AND (e.host = d.host OR right(e.host, length(d.host) + 1) = '.' || d.host));
REVOKE ALL ON ab_tests_shown FROM anon, authenticated;
GRANT SELECT ON ab_tests_shown TO sectionary_app;

-- Pictures of each version (ab_version_shots, above).
CREATE TABLE ab_version_shots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_id uuid NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
  host text NOT NULL,
  tool text NOT NULL,
  experiment_tool_id text NOT NULL,
  variation_tool_id text NOT NULL,
  captured boolean NOT NULL DEFAULT false,
  image_key text NOT NULL,
  thumbnail_key text,
  image_width integer,
  image_height integer,
  blurhash text,
  text text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ab_version_shots_uidx ON ab_version_shots(block_id, tool, experiment_tool_id, variation_tool_id);
CREATE INDEX ab_version_shots_test_idx ON ab_version_shots(host, tool, experiment_tool_id);
ALTER TABLE ab_version_shots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ab_version_shots FROM anon, authenticated;

-- What the web app may show of them (ab_version_shots_shown, above).
CREATE VIEW ab_version_shots_shown WITH (security_barrier = true) AS
SELECT s.block_id, t.id AS test_id, v.id AS variation_id, s.captured, s.image_key, s.thumbnail_key, s.image_width, s.image_height, s.blurhash
FROM ab_version_shots s
JOIN ab_experiments e ON e.host = s.host AND e.tool = s.tool AND e.tool_id = s.experiment_tool_id
JOIN ab_tests_shown t ON t.id = e.id
JOIN ab_variations v ON v.experiment_id = e.id AND v.tool_id = s.variation_tool_id AND v.last_seen_at = e.last_seen_at;
REVOKE ALL ON ab_version_shots_shown FROM anon, authenticated;
GRANT SELECT ON ab_version_shots_shown TO sectionary_app;
