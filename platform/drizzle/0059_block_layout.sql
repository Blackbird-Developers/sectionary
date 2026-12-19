-- Migration 59: a block's layout, next to its type.
--
-- A block's type (blocks.block_type) says what the block is for: a hero, a "how it works" walk-through.
-- The type list also held arrangements ("image with text"), so a reviewer had to choose between two things
-- that were both true. Layout is now its own field: how the block is arranged, from a closed list
-- (web/src/lib/layouts.ts).
--
-- blocks.layout                  NULL: nobody has said. Only people set it so far (a reviewer correcting a
--                                block); neither tagger writes it.
-- block_reviews.proposed_layout  What a retag set or proposes. NULL: it did not touch the layout. 'none':
--                                it cleared it.
-- block_reviews.previous_layout  What the block had before a retag was applied, so undo puts it back.
--
-- Nothing reads or writes any of this while BLOCK_LAYOUT is not "on" (web/src/server/layout.ts), so the
-- code is safe to deploy before this is applied.
--
-- Adding a nullable column with no default rewrites nothing. The index is partial: every block starts
-- without a layout, so it is empty when made.
--
-- Number 59: 0058 is the also-types migration, in a pull request of its own.
--
-- Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE blocks ADD COLUMN layout text;
CREATE INDEX blocks_layout_idx ON blocks (layout) WHERE layout IS NOT NULL;

ALTER TABLE block_reviews
  ADD COLUMN proposed_layout text,
  ADD COLUMN previous_layout text;

-- The web app's role sets a block's layout, as it sets its type (migration 0023). It already inserts and
-- updates block_reviews by a table grant (migration 0022).
GRANT UPDATE (layout) ON blocks TO sectionary_app;
