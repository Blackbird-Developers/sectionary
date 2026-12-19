-- Migration 58: a block can be more than one kind of section.
--
-- A block has one type (blocks.block_type). Some are two things at once: a feature list that is also a
-- "how it works" walk-through. A reviewer correcting the type can now add up to two more, its "also" types.
-- The main type stays what it was for everything that reads one type; the wall's type filter also finds
-- a block by its also types.
--
-- block_also_types             One row per block and extra type, in the order the reviewer gave them.
--                              A table of its own, not a column on blocks: adding it reads and locks
--                              nothing that exists, and only hand-reviewed blocks ever get a row.
--                              At most two per block and never the block's main type: the app holds
--                              that (web/src/lib/review-rules.ts, MAX_ALSO_TYPES).
-- block_reviews.proposed_also  What a retag set or proposes. NULL: it did not touch them.
-- block_reviews.previous_also  What the block had before a retag was applied, so undo puts it back.
--
-- Nothing reads or writes any of this while ALSO_TYPES is not "on" (web/src/server/also-types.ts).
-- Only people set also types: neither tagger writes them.
--
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE block_also_types (
  block_id uuid NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
  type text NOT NULL,
  position smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (block_id, type)
);
CREATE INDEX block_also_types_type_idx ON block_also_types (type);

ALTER TABLE block_reviews
  ADD COLUMN proposed_also text[],
  ADD COLUMN previous_also text[];

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, the web app's role by grant and policy.
ALTER TABLE block_also_types ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON block_also_types FROM anon, authenticated;
CREATE POLICY "web app" ON block_also_types TO sectionary_app USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON block_also_types TO sectionary_app;
