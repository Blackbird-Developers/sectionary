-- Migration 32: weak points beside strengths on a design rating (the Rate design tab).
--
-- A rater ticks what a store does best (strengths, migration 0028) and now also what it does badly: the
-- same areas (web/src/lib/design-rating.ts DESIGN_STRENGTHS), so "weak on mobile" can be said of a store
-- that is strong on desktop. An area is a strength or a weak point in one rating, never both.
--
-- design_ratings
--   weaknesses        What the store does badly, from the same fixed list as strengths. Staff only: like
--                     tiers 1 and 2 it is never sent outside staff screens, and it changes no order. It is
--                     kept per rating (who said it, when, about which captures); nothing on sites sums it.
--
-- Added with a constant default, which only changes the catalogue. Mirrored in platform/src/schema.ts.

ALTER TABLE design_ratings ADD COLUMN weaknesses text[] NOT NULL DEFAULT '{}';
