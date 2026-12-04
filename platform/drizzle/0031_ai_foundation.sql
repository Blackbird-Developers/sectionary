-- Migration 31: what Blimp's own model learns from (docs/AI.md). The record of its versions is not here: the model keeps
-- it in a database of its own in AWS (platform/ai-db/, applied by npm run ai -- migrate).
--
-- ai_split(host)       'test' for 15 stores in 100, 'train' for the rest. A hash of the host, so a store stays where it is
--                      for good. The model never trains on a test store's decisions, so its test is stores it has never
--                      seen, as every new store is.
--
-- feedback_log         Every decision about a capture, one row each, from the three places they are made: block reviews,
--                      pages decided in Incoming, and site reviews. The model's training data is cut from it (npm run ai
--                      -- export) and the weekly counts count it.
--   id                 'r:<id>' a block review, 'c:<id>' a page decided in Incoming, 's:<id>' a site review: the marks the
--                      learner's lessons cite.
--   source             'block', 'page' or 'site'.
--   at                 When the decision that stands was made (for a flag still waiting: when it was raised).
--   raised_by          Who made the review: 'person'; 'rule' (the capture rules, the retake rules, the importer); 'ai' (an
--                      agent through the MCP review tools, or an AI review brought in with npm run hide-blocks).
--   by_person          A person stands behind the decision: their own review, or one a person decided. The model trains on
--                      these alone: an AI's own decisions are not ground truth.
--   label              What the decision says about what was reviewed:
--                        'problem'  a block hidden or sent for a page retake, a page rejected in Incoming, a site found a
--                                   problem or not valuable;
--                        'fine'     a block kept (a keep, or a flag or a retake turned down), a page approved, a site found
--                                   valuable;
--                        NULL       nothing decided yet, a type correction (retag), or a review undone, withdrawn or
--                                   turned into a page retake (the retake carries it).
--                      A review turned down without anyone keeping the block is told by who closed it and the note that
--                      says so: the importer (resolved_by 'import'), an undo ('Undone …'), a flag sent for a retake instead,
--                      a hide brought back by a later keep (that keep is its own row), and withdrawals ('Withdrawn …',
--                      'Closed when …'). A hide let go of because its page was captured again ('No longer in force: …')
--                      stood until then, so it stays a problem. platform/src/ai.test.ts holds each of these.
--   about_block        For a block review: what it says is about its block's own screenshot. False for a hide of a whole
--                      site (scope 'site'), and for a page retake no review of the block opened: one sent from Incoming
--                      or from a site review names the page's first block only to have one (incoming.ts, site-reviews.ts).
--                      A retake opened by a hide or a flag (parent_id) is about the block that hide or flag was on.
--   on_this_capture    For a block review: it was decided on the capture its block belongs to. A decision made before the
--                      page was captured again follows the same block to the new capture (carryReviews in
--                      web/src/server/recapture.ts), and that screenshot is not the one that was judged: false.
--   failure_key        For a problem: issue|page type|platform|cut|viewport, '-' where not known. One key is one kind of
--                      failure, so a fix shows as its key's count falling (failure_weekly).
--   split              ai_split(host).
--
-- failure_weekly       Problems per week (starting Monday, UTC) and failure key: all of them, and those a person stands
--                      behind.
--
-- npm run ai (platform/src/ai.ts) reads them: export cuts the training data from feedback_log into S3, and failures counts
-- failure_weekly. The web app's role reads them too, and writes nothing here. Hand-written.

CREATE FUNCTION ai_split(p_host text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE WHEN ((('x' || substr(md5('blimp-split-1:' || lower(coalesce(p_host, ''))), 1, 7))::bit(28)::int) % 100) < 15
    THEN 'test' ELSE 'train' END
$$;

CREATE VIEW feedback_log WITH (security_invoker = true) AS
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
    (r.scope IN ('block', 'section') OR (r.scope = 'page' AND r.parent_id IS NOT NULL)) AS about_block,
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

CREATE VIEW failure_weekly WITH (security_invoker = true) AS
SELECT date_trunc('week', at AT TIME ZONE 'UTC')::date AS week, failure_key, count(*)::int AS n,
  count(*) FILTER (WHERE by_person)::int AS by_people
FROM feedback_log
WHERE label = 'problem'
GROUP BY 1, 2;

-- Nothing for the Data API roles; the web app's role reads.
REVOKE ALL ON feedback_log, failure_weekly FROM anon, authenticated;
GRANT SELECT ON feedback_log, failure_weekly TO sectionary_app;
