-- Migration 22: block reviews. Staff flag a block in the app, say what is wrong, and hide it from
-- the wall or bring it back; every decision is a row that a person or an agent can read and answer.
--
-- users.is_staff        Who may review. Set by hand, here, for now:
--                         UPDATE users SET is_staff = true WHERE lower(email) = lower('someone@example.com');
--                       Every review route checks it on the server (web/src/server/staff.ts); nothing
--                       else reads it. users.role (migration 20) is the onboarding job title, not this.
--
-- block_reviews         One row per review of a block.
--   block_id            The block reviewed. A recapture makes new block rows and deleting a capture
--                       deletes its blocks, so this goes NULL then and capture_key says what it was.
--   capture_key         { host, url, viewport, index, top, height, type }: where the block sat, so the
--                       review can be found again for the matching block of a later capture.
--   scope               'block'; 'section' when one decision covered every copy of a section in the
--                       store (a broken header on 30 pages); 'page' for a page retake.
--   parent_id           The review that opened this one: hiding a blank block opens a page retake.
--   reviewer_*          A person (their users.id and email) or an agent (its name).
--   action, issue,      Same shape as ReviewAnswer in platform/src/hide-blocks.ts, so the script reads
--   score, comment      answers from a file or from here. issue is one of a short fixed list for
--                       people (web/src/lib/review-rules.ts); an agent's own labels are kept as given.
--   proposed_*          For 'retag' (manual tagging, a later step).
--   status              'open' (waiting for a decision or, for a retake, for the crawler), 'applied',
--                       'rejected' (decided against, or undone), 'needs_person' (an agent was unsure).
--   resolved_*,         Who closed it, when, and what they did: the answer the reviewer reads.
--   resolution_note
--   checks              The warnings raised before the action, and which ones the reviewer overrode.
--   applied_blocks      The blocks this review hid, so bringing them back undoes exactly that.
--
-- The web app's role could not write blocks at all (migration 12). It now may set the three
-- wall_hidden columns and nothing else on that table: a block is never deleted or moved off its page
-- from the app.
--
-- Blocks already hidden (npm run hide-blocks, 26 Nov 2026 review) get a row each, so there is one
-- history. Hand-written, mirrored in platform/src/schema.ts.

ALTER TABLE users ADD COLUMN is_staff boolean NOT NULL DEFAULT false;

CREATE TABLE block_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  block_id uuid REFERENCES blocks(id) ON DELETE SET NULL,
  capture_key jsonb NOT NULL,
  scope text NOT NULL DEFAULT 'block' CHECK (scope IN ('block', 'section', 'page')),
  parent_id uuid REFERENCES block_reviews(id) ON DELETE SET NULL,
  reviewer_kind text NOT NULL CHECK (reviewer_kind IN ('person', 'agent')),
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewer_label text NOT NULL,
  action text NOT NULL CHECK (action IN ('keep', 'hide', 'retake', 'retag')),
  issue text,
  score smallint CHECK (score BETWEEN 1 AND 5),
  comment text,
  proposed_type text,
  proposed_tags text[],
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'rejected', 'needs_person')),
  resolved_by text,
  resolved_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  resolution_note text,
  checks jsonb NOT NULL DEFAULT '[]',
  applied_blocks uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX block_reviews_status_idx ON block_reviews(status, created_at DESC);
CREATE INDEX block_reviews_block_idx ON block_reviews(block_id);
CREATE INDEX block_reviews_reviewer_idx ON block_reviews(reviewer_id, created_at DESC);
CREATE INDEX block_reviews_page_idx ON block_reviews((capture_key->>'host'), (capture_key->>'url'));

-- Same posture as every table since migration 11: RLS on, nothing for the Data API roles, and the
-- web app's role (migration 12) writes it.
ALTER TABLE block_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON block_reviews FROM anon, authenticated;
GRANT INSERT, UPDATE ON block_reviews TO sectionary_app;
CREATE POLICY "web app" ON block_reviews TO sectionary_app USING (true) WITH CHECK (true);

-- Hide and bring back, from the app. Columns only: nothing else about a block can change there.
GRANT UPDATE (wall_hidden, wall_hidden_reason, wall_hidden_at, updated_at) ON blocks TO sectionary_app;

-- One history: a row for each block hidden before this table existed. wall_hidden_reason reads
-- "review: <issue> (<score>/5): <reason>" (reasonOf in platform/src/hide-blocks.ts).
INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, score, comment,
  status, resolved_by, resolved_at, resolution_note, applied_blocks, created_at, updated_at)
SELECT b.id,
  jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index,
    'top', b.top, 'height', b.height, 'type', coalesce(b.block_type, b.type_hint)),
  'agent',
  CASE WHEN b.wall_hidden_reason LIKE 'review:%' THEN 'claude-haiku (26 Nov 2026 review)' ELSE 'hide-blocks' END,
  'hide',
  substring(b.wall_hidden_reason FROM '^review: ([a-z-]+)'),
  substring(b.wall_hidden_reason FROM '\(([1-5])/5\)')::smallint,
  nullif(regexp_replace(coalesce(b.wall_hidden_reason, ''), '^review: [a-z-]+( \([1-5]/5\))?(: )?', ''), ''),
  'applied', 'hide-blocks', coalesce(b.wall_hidden_at, now()), 'Hidden from the wall.', ARRAY[b.id],
  coalesce(b.wall_hidden_at, now()), coalesce(b.wall_hidden_at, now())
FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
WHERE b.wall_hidden;
