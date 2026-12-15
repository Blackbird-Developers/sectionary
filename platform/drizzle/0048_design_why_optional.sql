-- Migration 48: a design rating's line saying why is optional for every tier (Leke, 14 Dec 2026).
--
-- Since migration 28 a 4 (Exceptional) or a 1 (Weak) needed a line saying why, checked here and in the app
-- (lib/design-rating.ts, cleanRating). The Rate design panel now asks instead for what the store does well and what
-- it does badly (at least one of each), with the score as the last step, and the why line is optional throughout.
-- Ratings already kept are unchanged.

ALTER TABLE design_ratings DROP CONSTRAINT IF EXISTS design_ratings_why;
