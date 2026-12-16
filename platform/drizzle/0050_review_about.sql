-- Migration 50: what a block review is about: one block, a full page, or a whole site (Leke, 15 Dec 2026).
--
-- A page retake is always scope 'page', because the crawler captures pages, whoever asked for it and why: a reviewer
-- looking at one block, at a page, or at a whole site. A retake of a page or a site also names the page's first block,
-- only to have one, so the review learner and the MCP review tools read "this header needs a retake" where the
-- reviewer had said "this page does". And a page whose blocks were hidden together read as many separate block hides.
--
-- block_reviews.about says it outright:
--   'block'  the review is about that block (or that section of the store): its type, place and screenshot are the evidence.
--   'page'   about the full page. The block named is a stand-in (a retake), or one of the page's blocks hidden with it.
--   'site'   about the whole site. The block named is a stand-in.
-- The app writes it. A row written without it (a script, or the app as it was before this) gets it from review_about().
-- No decision changes: updated_at is left alone, so the learner does not read old reviews again.

CREATE FUNCTION review_about(p_scope text, p_parent uuid, p_issue text, p_comment text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_scope = 'site' OR p_issue = 'whole-site' THEN 'site'
    WHEN p_scope IN ('block', 'section') THEN 'block'
    -- A page retake: opened by a hide or a flag of a block, it is about that block.
    WHEN p_parent IS NOT NULL OR p_comment LIKE 'Opened automatically:%' THEN 'block'
    ELSE 'page' END
$$;

ALTER TABLE block_reviews ADD COLUMN about text;

UPDATE block_reviews r SET about = CASE
  -- The blocks of a page hidden together, in a review of that page (web/src/server/site-reviews.ts, hideSite).
  WHEN r.action = 'hide' AND r.issue = 'site-review' AND r.resolution_note LIKE 'Hidden from the wall with its page%' THEN 'page'
  -- A retake a person asked for from the block's own panel. Those asked in a review of the page carry the issue
  -- 'site-review', and those sent from Incoming carry the words written on the capture.
  WHEN r.action = 'retake' AND r.scope = 'page' AND r.parent_id IS NULL AND r.reviewer_kind = 'person' AND r.block_id IS NOT NULL
    AND r.issue IS NOT NULL AND r.issue NOT IN ('site-review', 'whole-site')
    AND NOT EXISTS (SELECT 1 FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
      WHERE s.host = r.capture_key->>'host' AND p.url = r.capture_key->>'url' AND c.review_note = r.comment AND c.review_status = 'retake')
    THEN 'block'
  ELSE review_about(r.scope, r.parent_id, r.issue, r.comment) END;

ALTER TABLE block_reviews ALTER COLUMN about SET NOT NULL,
  ADD CONSTRAINT block_reviews_about CHECK (about IN ('block', 'page', 'site'));

CREATE FUNCTION fill_review_about() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.about IS NULL THEN
    NEW.about := review_about(NEW.scope, NEW.parent_id, NEW.issue, NEW.comment);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER block_reviews_fill_about BEFORE INSERT ON block_reviews FOR EACH ROW EXECUTE FUNCTION fill_review_about();

-- feedback_log as in migration 31, with about_block read from the column. A retake asked from a block's own panel now
-- counts as about its block (Blimp's model may learn from it); blocks hidden with their whole page no longer do.
CREATE OR REPLACE VIEW feedback_log WITH (security_invoker = true) AS
SELECT f.id, f.source, f.at, f.host, f.url, f.page_type, f.platform, f.viewport, f.cut, f.block_id, f.capture_id, f.scope,
  f.action, f.issue, f.status, f.label, f.raised_by, f.by_person, f.about_block, f.on_this_capture, f.comment, f.note, f.regions, f.outcome,
  CASE WHEN f.label = 'problem' THEN concat_ws('|', coalesce(f.issue, CASE WHEN f.source = 'page' THEN 'rejected' ELSE 'other' END),
    coalesce(f.page_type, '-'), coalesce(f.platform, '-'), coalesce(f.cut, '-'), coalesce(f.viewport, '-')) END AS failure_key,
  ai_split(f.host) AS split
FROM (
  -- Block reviews, with the block's page and store. A block a newer capture replaced is gone (block_id NULL): its
  -- capture_key still names the store and the page.
  SELECT 'r:' || r.id AS id, 'block'::text AS source, coalesce(r.resolved_at, r.created_at) AS at,
    r.capture_key->>'host' AS host, r.capture_key->>'url' AS url,
    coalesce(p.type, kp.type) AS page_type, coalesce(s.platform, ks.platform) AS platform,
    coalesce(b.viewport, r.capture_key->>'viewport') AS viewport,
    regexp_replace(CASE WHEN coalesce(b.viewport, r.capture_key->>'viewport') = 'mobile' THEN c.mobile->>'strategy' ELSE c.desktop->>'strategy' END,
      '\+refine$', '') AS cut,
    r.block_id, b.capture_id, r.scope, r.action, r.issue, r.status,
    CASE
      WHEN r.action = 'hide' AND r.status = 'applied' THEN 'problem'
      WHEN r.action = 'hide' AND r.status = 'rejected' AND r.resolution_note LIKE '%No longer in force:%' THEN 'problem'
      WHEN r.action = 'retake' AND r.status IN ('open', 'applied', 'needs_person') THEN 'problem'
      WHEN r.action = 'keep' AND r.status = 'applied' THEN 'fine'
      WHEN r.action IN ('hide', 'retake') AND r.status = 'rejected' AND r.resolved_by IS DISTINCT FROM 'import'
        AND coalesce(r.resolution_note, '') NOT LIKE 'Undone %'
        AND coalesce(r.resolution_note, '') NOT LIKE 'Sent for a page retake instead.%'
        AND coalesce(r.resolution_note, '') NOT LIKE '%Brought back by %'
        AND coalesce(r.resolution_note, '') NOT LIKE 'Withdrawn%'
        AND coalesce(r.resolution_note, '') NOT LIKE 'Closed when %'
        AND coalesce(r.resolution_note, '') NOT LIKE '%No longer in force:%' THEN 'fine'
    END AS label,
    CASE WHEN r.reviewer_kind = 'person' THEN 'person'
      WHEN r.reviewer_label IN ('capture rules', 'retake rules', 'import') THEN 'rule' ELSE 'ai' END AS raised_by,
    (r.reviewer_kind = 'person' OR r.resolved_by_id IS NOT NULL) AS by_person,
    (r.about = 'block') AS about_block,
    (c.created_at IS NOT NULL AND coalesce(r.resolved_at, r.created_at) >= c.created_at) AS on_this_capture,
    r.comment, r.resolution_note AS note, r.regions, r.outcome
  FROM block_reviews r
  LEFT JOIN blocks b ON b.id = r.block_id
  LEFT JOIN captures c ON c.id = b.capture_id
  LEFT JOIN pages p ON p.id = c.page_id
  LEFT JOIN sites s ON s.id = p.site_id
  LEFT JOIN sites ks ON b.id IS NULL AND ks.host = r.capture_key->>'host'
  LEFT JOIN pages kp ON kp.site_id = ks.id AND kp.url = r.capture_key->>'url'
  UNION ALL
  -- Pages a person approved or rejected in Incoming: not migration 26's approval of what was already live, nor the
  -- importer giving way to a newer capture. Sending one for a retake is a block review already.
  SELECT 'c:' || c.id, 'page', c.reviewed_at, s.host, p.url, coalesce(c.incoming->'page'->>'type', p.type), s.platform, NULL,
    regexp_replace(c.desktop->>'strategy', '\+refine$', ''), NULL, c.id, 'page',
    CASE c.review_status WHEN 'approved' THEN 'approve' ELSE 'reject' END, NULL, c.review_status,
    CASE c.review_status WHEN 'approved' THEN 'fine' ELSE 'problem' END, 'person', true, NULL, NULL, NULL, c.review_note, '[]'::jsonb, NULL
  FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
  WHERE c.review_status IN ('approved', 'rejected') AND c.reviewed_at IS NOT NULL AND c.reviewed_by IS NOT NULL
    AND c.reviewed_by NOT IN ('migration 26', 'import')
  UNION ALL
  -- Site reviews: a verdict on a store, or a flag on it or one of its pages. Hiding or retaking a whole site is written
  -- as block reviews (above). A verdict taken back (status 'rejected') says nothing any more.
  SELECT 's:' || v.id, 'site', coalesce(v.resolved_at, v.created_at), v.host, v.page_url, NULL, s.platform, NULL, NULL, NULL, NULL,
    CASE WHEN v.page_url IS NULL THEN 'site' ELSE 'page' END, CASE WHEN v.verdict IS NULL THEN 'flag' ELSE 'verdict' END,
    coalesce(v.issue, CASE WHEN v.verdict = 'not-valuable' THEN 'low-value' END), v.status,
    CASE WHEN v.status = 'rejected' THEN NULL WHEN v.verdict = 'valuable' THEN 'fine' WHEN v.verdict IN ('problem', 'not-valuable') THEN 'problem' END,
    CASE WHEN v.reviewer_kind = 'person' THEN 'person' ELSE 'ai' END, (v.reviewer_kind = 'person' OR v.resolved_by_id IS NOT NULL), NULL, NULL,
    v.comment, v.resolution_note, '[]'::jsonb, NULL
  FROM site_reviews v LEFT JOIN sites s ON s.id = v.site_id
  WHERE v.action IS NULL
) f;

-- Closed to the Data API's roles, as every function is (migration 38). The app calls review_about through the trigger.
REVOKE ALL ON FUNCTION review_about(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION fill_review_about() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION review_about(text, uuid, text, text) TO sectionary_app;
