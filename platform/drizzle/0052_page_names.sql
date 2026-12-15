-- Migration 52: what a page is, in words: "About us", "How it works", "Landing page" (Ben, 15 Dec 2026).
--
-- pages.type comes from the address alone and knows a shop's own pages (home, collection, product, cart); every other
-- page is 'page' or 'other', and Incoming and the store page called them just that. Most say what they are in their
-- address or title, which is worked out when they are read (web/src/lib/page-names.ts) and not kept here. This table
-- holds the rest:
--   source 'person'  a staff member named the page in Incoming. It wins over everything, and stays with the page: the
--                    next capture of it has the same name.
--   source 'ai'      neither the address nor the title said it, so Claude read the page (npm run name-pages,
--                    platform/src/name-pages.ts). 'other' when it could not tell, so it is not asked again every day.
-- One name per page as users see it (pages.match_key, migration 0045): the same page under another address, such as
-- /en-ie/pages/x, has it too.
--
-- was, was_source: what Blimp called the page when a person named it, and who had said so (null: nobody knew). These are
-- the corrections Claude is shown as examples the next time it names pages.
-- The name changes nothing pages.type decides: how a page is captured, what it replaces, the wall's Page filter.
-- The names themselves are the app's (PAGE_NAMES in web/src/lib/page-names.ts); the database only checks their shape,
-- so a new one needs no migration.

CREATE TABLE page_names (
  site_id uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  match_key text NOT NULL,
  name text NOT NULL CHECK (name ~ '^[a-z][a-z-]{1,30}$'),
  source text NOT NULL CHECK (source IN ('person', 'ai')),
  was text,
  was_source text CHECK (was_source IN ('address', 'ai')),
  -- A person's email as the other reviews keep it, or the model's name.
  set_by text NOT NULL,
  set_by_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, match_key)
);
-- The corrections, newest first.
CREATE INDEX page_names_person_idx ON page_names (updated_at DESC) WHERE source = 'person';

ALTER TABLE page_names ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON page_names FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON page_names TO sectionary_app;
