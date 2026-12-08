-- The model's database, migration 2: what each version said about new blocks (docs/AI.md, The daily check).
--
-- Once a day `npm run ai -- check` has every trained version in shadow or live look at the blocks captured since it
-- went into shadow that nobody has decided on yet, in a SageMaker job, and keeps its answer for each block here.
-- A version in shadow only answers. The live version also acts on the app's database (Supabase): it hides a block
-- it is sure is wrong and flags one it is less sure of, as the capture rules do. A block is looked at once per
-- version.
--
-- ai_checks            One version's answer about one block.
--   block_id           The block in the app's database (blocks.id). Another database, so no foreign key: a block that
--                      a newer capture replaced is gone there, and its answer stays here.
--   capture_id, host   Its capture and its store, as they were when it was looked at.
--   job                The SageMaker job that answered.
--   mode               'shadow' or 'live': what the version was when it answered.
--   verdict, issue     'fine', or 'problem' and which fault. NULL when it could not answer (its picture could not be
--                      fetched).
--   confidence         How sure it was of its answer, 0 to 1.
--   action             What it did in the app: 'none', 'flagged' (a flag waits for a person in /review) or 'hidden'
--                      (off the wall; K in the review queue brings it back). Only the live version does anything.
--   note               Why it did less than its answer asked: a store's last blocks are flagged rather than hidden,
--                      and a block someone decided on while it was being looked at is left as they decided.
--
-- People's later decisions on the same blocks are in the app's feedback_log, by block: check compares the two.

CREATE TABLE ai_checks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  model_id uuid NOT NULL REFERENCES ai_models(id),
  block_id uuid NOT NULL,
  capture_id uuid NOT NULL,
  host text NOT NULL,
  job text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('shadow', 'live')),
  verdict text CHECK (verdict IN ('fine', 'problem')),
  issue text,
  confidence real CHECK (confidence BETWEEN 0 AND 1),
  action text NOT NULL DEFAULT 'none' CHECK (action IN ('none', 'flagged', 'hidden')),
  note text,
  checked_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((verdict IS NOT NULL AND verdict = 'problem') OR (issue IS NULL AND action = 'none'))
);
CREATE UNIQUE INDEX ai_checks_block_uidx ON ai_checks (model_id, block_id);
CREATE INDEX ai_checks_model_idx ON ai_checks (model_id, checked_at);

GRANT SELECT ON ai_checks TO blimp_ai_reader;
