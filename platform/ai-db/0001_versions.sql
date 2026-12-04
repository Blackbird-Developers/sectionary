-- The model's database, migration 1: the record of Blimp's model, version by version (docs/AI.md).
--
-- This database is the model's own, in our AWS account (Amazon RDS for PostgreSQL, eu-west-1), not the app's database on
-- Supabase. `npm run ai -- migrate` applies the files in platform/ai-db/ in name order, each once (platform/src/ai-db.ts).
-- What the model learns from stays with the app: the views feedback_log and failure_weekly (migration 31 in
-- platform/drizzle/), which npm run ai -- export cuts into snapshots in S3.
--
-- ai_models            Blimp's model, version by version. Version 0 is the capture rules (ruleFlag and RULE_LIMITS in
--                      web/src/lib/review-rules.ts): the score every version has to beat, live from the start.
--   name, version      The model and its number: 'blimp' '0', then '1.0', '1.1' …
--   kind               'rules' or 'model'.
--   base_model         The open model a version was trained from (its Hugging Face name and revision).
--   artifact           Where its weights are, an s3:// address. Kept for good, so a version can come back.
--   dataset            The data snapshot it was trained on (npm run ai -- export names each one).
--   status             'candidate' registered; 'shadow' checks new captures and decides nothing; 'live' its decisions
--                      count; 'retired' was live; 'rejected' did not pass, or a person turned it down. One live version
--                      per name.
--   card, notes        Its model card (what it is, what it learned from, what it is for and not for) and its release
--                      notes (what it fixed, what changed).
-- ai_benchmarks        One version scored on one snapshot's test items: its scores and the ids of the items it got wrong,
--                      so two versions are compared on the same items (which ones it fixed, which it broke).
-- ai_model_events      Everything that happened to a version, oldest first: registered, benchmarked, shadow, live,
--                      rolled-back, retired, rejected. Who did it and why. Nothing here is deleted.
--
-- npm run ai writes them as the database's owner. blimp_ai_reader reads them and writes none: the role the web app's page
-- of versions will read as.

CREATE TABLE ai_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  version text NOT NULL CHECK (version ~ '^[0-9]+(\.[0-9]+)*$'),
  kind text NOT NULL CHECK (kind IN ('rules', 'model')),
  base_model text,
  artifact text,
  dataset text,
  status text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate', 'shadow', 'live', 'retired', 'rejected')),
  card text,
  notes text,
  made_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'rules' OR (base_model IS NOT NULL AND artifact IS NOT NULL AND dataset IS NOT NULL))
);
CREATE UNIQUE INDEX ai_models_version_uidx ON ai_models (name, version);
CREATE UNIQUE INDEX ai_models_live_uidx ON ai_models (name) WHERE status = 'live';

CREATE TABLE ai_benchmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id uuid NOT NULL REFERENCES ai_models(id),
  dataset text NOT NULL,
  scores jsonb NOT NULL,
  wrong text[] NOT NULL DEFAULT '{}',
  made_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ai_benchmarks_uidx ON ai_benchmarks (model_id, dataset);

CREATE TABLE ai_model_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The order things happened in, also within one statement (version 0's two events share a moment).
  seq bigint GENERATED ALWAYS AS IDENTITY,
  model_id uuid NOT NULL REFERENCES ai_models(id),
  event text NOT NULL CHECK (event IN ('registered', 'benchmarked', 'shadow', 'live', 'rolled-back', 'retired', 'rejected')),
  made_by text NOT NULL,
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_model_events_model_idx ON ai_model_events (model_id, seq);

-- Version 0: the capture rules, live since they began flagging at import.
WITH v0 AS (
  INSERT INTO ai_models (name, version, kind, status, made_by, notes, card)
  VALUES ('blimp', '0', 'rules', 'live', 'ai-db/0001_versions.sql',
    'The capture rules as they stand: blank, whole-page and sliver, at the limits npm run rule-flags -- --measure set (web/src/lib/review-rules.ts, RULE_LIMITS).',
    'Blimp 0 is not a trained model: it is the three capture rules the importer runs on every new capture. It sees a blank screenshot, a whole page cut as one block, and an empty strip, from the block''s size, its text and the pixels of its screenshot. It says nothing about popups, cut sections, missing pictures or what a block is worth. Every version after it has to score better on the same test items.')
  RETURNING id
)
INSERT INTO ai_model_events (model_id, event, made_by, note)
SELECT id, 'registered', 'ai-db/0001_versions.sql', 'Version 0: the capture rules, the score every version has to beat.' FROM v0
UNION ALL
SELECT id, 'live', 'ai-db/0001_versions.sql', 'Live since the rules began flagging new captures at import.' FROM v0;

CREATE ROLE blimp_ai_reader NOLOGIN;
GRANT SELECT ON ai_models, ai_benchmarks, ai_model_events TO blimp_ai_reader;
