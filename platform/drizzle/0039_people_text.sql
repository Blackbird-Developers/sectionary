-- Migration 39: shoppers' personal data in block text (docs/SHOPPER-DATA.md, PD-02).
--
-- Reviews, testimonials and customer photo galleries (block types product-reviews, testimonials, ugc-gallery) are
-- stored as a structural note that starts "Section layout:", not as what the people in them wrote. The importer,
-- the AI tagger, the rule tagger and npm run scrub-people write the full note themselves (web/src/lib/people-data.ts
-- layoutNote). This trigger is the safety net for every other path that gives a block one of these types (a
-- reviewer correcting a type, a recapture copying one, an undo): page text left on such a block becomes a short
-- note, and its headline goes, since nothing here can tell a store's heading from a reviewer's title.
--
-- A block with no text keeps none (the capture rules read "no text" as a blank capture). The generated search
-- vector (migration 0004) follows by itself; search_terms needs a refresh, which npm run scrub-people does.
-- Existing rows are not changed here: npm run scrub-people -- --write does that, with the full note.
--
-- Hand-written; nothing in platform/src/schema.ts changes.

CREATE OR REPLACE FUNCTION blocks_people_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.block_type IN ('product-reviews', 'testimonials', 'ugc-gallery')
     AND btrim(coalesce(NEW.text, '')) <> '' AND NOT starts_with(NEW.text, 'Section layout:') THEN
    NEW.text := 'Section layout: '
      || CASE NEW.block_type WHEN 'product-reviews' THEN 'reviews' WHEN 'testimonials' THEN 'testimonials' ELSE 'customer photo and social post gallery' END
      || '. ' || NEW.images || CASE WHEN NEW.images = 1 THEN ' image, ' ELSE ' images, ' END
      || NEW.buttons || CASE WHEN NEW.buttons = 1 THEN ' button.' ELSE ' buttons.' END;
    NEW.headline := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS blocks_people_text ON blocks;
CREATE TRIGGER blocks_people_text BEFORE INSERT OR UPDATE OF block_type, text ON blocks
  FOR EACH ROW EXECUTE FUNCTION blocks_people_text();
