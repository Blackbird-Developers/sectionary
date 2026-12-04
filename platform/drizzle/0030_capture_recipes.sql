-- Migration 30: what the crawler does differently for a store, and which try a page retake is.
--
-- capture_recipes       How the crawler captures one store's pages, or one type of them: a recipe (the
--                       contract's CaptureRecipe, docs/CONTRACTS.md). It can wait longer before it
--                       scrolls, scroll slower, wait longer for each block's pictures, look for popups
--                       again before each block's shot, hide the elements it names, cut the page
--                       another way, and leave out blocks thinner than it says.
--   host                The store, as the crawler names it (sites.host). Text, like block_reviews'
--                       capture_key, so a recipe outlives a site row that is replaced.
--   page_type           NULL: every page of the store. Set (home, product…): that type of page only,
--                       on top of the store's own (web/src/lib/recipes.ts, recipeFor).
--   recipe              The recipe. Never a place on one page (hideAt): that belongs to the retake.
--   source              'retake': kept from a page retake whose new capture was approved
--                       (web/src/server/recapture.ts); a later one that worked is merged into it.
--                       'person': set by hand (npm run recipes -- --set), which replaces it.
--   note, made_by       What it came from, in words, and who made it (the approver, or a person).
--   from_review         The page retake it came from, for 'retake'.
-- One recipe per store and page type. The crawler has no database: npm run retakes writes each
-- page's recipe into the plan it hands over, and npm run recipes -- --out writes them all for an
-- ordinary crawl (npm run crawl -- --recipes FILE).
--
-- block_reviews.attempt  For a page retake: which try at its page this one is. 1, then 2 after a try
--                        that did not work (outcome 'failed', migration 29), counted since the page's
--                        last retake that worked. NULL until npm run retakes plans it. After two that
--                        did not work, a retake waits for a person (status 'needs_person') instead of
--                        going to the crawler. A person who sends it back for one more try sets the
--                        next number, which lets it through once.
-- block_reviews.recipe   The recipe the planner gave that try (what the crawler was told to do).
--
-- The app's role writes block_reviews already (migration 22) and gets capture_recipes as below.
-- Hand-written, mirrored in platform/src/schema.ts.

CREATE TABLE capture_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host text NOT NULL,
  page_type text,
  recipe jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('retake', 'person')),
  note text,
  made_by text NOT NULL,
  from_review uuid REFERENCES block_reviews(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX capture_recipes_key_uidx ON capture_recipes (host, (coalesce(page_type, '')));

-- Same posture as site_reviews (migration 25): RLS on, nothing for the Data API roles. The web app's
-- role reads them and keeps the one a retake that worked teaches (an approval in Incoming).
ALTER TABLE capture_recipes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON capture_recipes FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON capture_recipes TO sectionary_app;
CREATE POLICY "web app" ON capture_recipes TO sectionary_app USING (true) WITH CHECK (true);

ALTER TABLE block_reviews
  ADD COLUMN attempt smallint CHECK (attempt > 0),
  ADD COLUMN recipe jsonb;
