-- Migration 25: reviews of whole sites, and the part of a block a review is about.
--
-- block_reviews.regions   The parts of the block the reviewer marked (cropped) in the review queue:
--                         [{ x, y, w, h, element, issue, note }], each a box in fractions (0 to 1)
--                         of the block's own width and height, so it holds at any image size.
--                         element says what the part is (button, badge, label…); issue, only when
--                         something is wrong with it, says what (blank, cut-off, broken…), and note
--                         why. Both lists are in web/src/lib/review-rules.ts. Empty for a review of
--                         the whole block. An agent reads them through the MCP review tools, next
--                         to the decision the person made, to learn what a person looks at and
--                         what they call it.
--
-- site_reviews            One row per review of a site (a store), by a person or an agent: staff
--                         flag a site from the Sites page or its profile, and say whether it is of
--                         value or what is wrong with it.
--   site_id, host         The site. host is kept beside the id so the review still reads when the
--                         site row is gone.
--   page_url              NULL for a review of the whole site. Set, the review is about that one
--                         page of it (flagged from the page's own view): its hide takes that
--                         page's blocks off the wall and its retake asks for that page alone. A
--                         page review carries no verdict, and does not count as the site reviewed.
--   verdict               NULL while it is only a flag, then 'valuable' (worth having in the
--                         library), 'problem' (worth having, but something is wrong: issue says
--                         what) or 'not-valuable' (nothing a user would learn from).
--   issue, comment        What is wrong, from a short fixed list (web/src/lib/review-rules.ts), and
--                         the reviewer's words.
--   action                NULL for a flag or a verdict. 'hide': every block of the site was taken
--                         off the wall. 'retake': every page of the site was sent for a retake.
--   made_reviews          The block_reviews rows that action wrote (the one site-wide hide, or a
--                         page retake per page), so undoing it undoes exactly those.
--   status                'open' (flagged, waiting for a verdict), 'applied' (a verdict was
--                         given or an action taken), 'rejected' (the flag was dismissed, or the
--                         verdict or action undone), 'needs_person' (an agent was unsure).
--   resolved_*,           Who gave the verdict, when, and their note.
--   resolution_note
--
-- A verdict is a record and nothing more. The two actions do what a block review does, for the
-- whole site at once, and are written where block reviews are, so the Hidden pile, bringing a
-- block back and the crawler's retakes all see them:
--   hide     one block_reviews row with scope 'site' (new here) whose applied_blocks are the
--            site's blocks that were on the wall. Hidden from the wall only: the site keeps its
--            page under Sites, and its blocks stay on their pages. Bringing it back un-hides
--            exactly those blocks.
--   retake   one block_reviews 'retake' row per page of the site, as a reviewer asking for each
--            page would have made.
-- Nothing is ever deleted.
--
-- The column is added with a constant default, which only changes the catalogue. Hand-written,
-- mirrored in platform/src/schema.ts.

ALTER TABLE block_reviews ADD COLUMN regions jsonb NOT NULL DEFAULT '[]';

-- A hide of a whole site is scope 'site'. NOT VALID: the new check holds for every write from now
-- on without reading the existing rows, which all passed the narrower one it replaces.
ALTER TABLE block_reviews DROP CONSTRAINT block_reviews_scope_check;
ALTER TABLE block_reviews ADD CONSTRAINT block_reviews_scope_check CHECK (scope IN ('block', 'section', 'page', 'site')) NOT VALID;

CREATE TABLE site_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid REFERENCES sites(id) ON DELETE SET NULL,
  host text NOT NULL,
  page_url text,
  reviewer_kind text NOT NULL CHECK (reviewer_kind IN ('person', 'agent')),
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewer_label text NOT NULL,
  verdict text CHECK (verdict IN ('valuable', 'problem', 'not-valuable')),
  action text CHECK (action IN ('hide', 'retake')),
  made_reviews uuid[] NOT NULL DEFAULT '{}',
  issue text,
  comment text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'rejected', 'needs_person')),
  resolved_by text,
  resolved_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_reviews_status_idx ON site_reviews(status, created_at DESC);
CREATE INDEX site_reviews_site_idx ON site_reviews(site_id, created_at DESC);
CREATE INDEX site_reviews_reviewer_idx ON site_reviews(reviewer_id, created_at DESC);

-- Same posture as block_reviews (migration 22): RLS on, nothing for the Data API roles, and the web
-- app's role reads and writes it.
ALTER TABLE site_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON site_reviews FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON site_reviews TO sectionary_app;
CREATE POLICY "web app" ON site_reviews TO sectionary_app USING (true) WITH CHECK (true);
