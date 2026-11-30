-- Migration 23: a block's type corrected by hand, and kept.
--
-- A reviewer can now say "this is a hero, not a banner" (a 'retag' review, migration 22). The
-- correction is written to blocks.block_type and blocks.tags like the tagger's answer, and marked:
--
-- blocks.tag_source     'ai' (the tagger or the rule tagger, every block until now) or 'manual'.
-- blocks.tag_locked_at  When a person set the type. While tag_source is 'manual' neither tagger
--                       writes block_type or tags again, whatever its run is asked to redo; only
--                       npm run tag-blocks -- run --retag-locked gives a block back to the AI.
--
-- block_reviews.previous_*  What the block had before a retag was applied, so undo puts back
--                       exactly that (type, tags, and whose they were).
--
-- The web app's role may now set those four columns on blocks, next to the three wall_hidden ones
-- (migration 22). Still nothing else: a block is never deleted or moved from the app.
--
-- The column is added with a constant default, which only changes the catalogue, and its check is
-- NOT VALID: it holds for every write from now on without reading the 68,000 existing rows while
-- the table is locked (a full pass takes this database 3 to 19 s). Every existing row is 'ai' by
-- the default, so there is nothing for a validation to find.
--
-- Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE blocks
  ADD COLUMN tag_source text NOT NULL DEFAULT 'ai',
  ADD COLUMN tag_locked_at timestamptz;
ALTER TABLE blocks ADD CONSTRAINT blocks_tag_source_check CHECK (tag_source IN ('ai', 'manual')) NOT VALID;

ALTER TABLE block_reviews
  ADD COLUMN previous_type text,
  ADD COLUMN previous_tags text[],
  ADD COLUMN previous_source text;

GRANT UPDATE (block_type, tags, tag_source, tag_locked_at) ON blocks TO sectionary_app;
