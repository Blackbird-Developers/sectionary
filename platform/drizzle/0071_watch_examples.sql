-- Migration 71: the reviewed examples a brief may suggest, and the category of a store that can be watched.
--
-- Until now the examples came from a file that a production build never reads (web/src/server/watch-recommend.ts), so
-- a brief in production had no example and no test to try. They are in the database from here on, and never in the
-- repository: the records name real stores and quote their pages, and are loaded by hand.
--
-- watch_examples          one reviewed example, as the selector reads it (lib/watch-recommendations.ts,
--                         EditorialExample). A made-up example cannot be stored: the check refuses any record that
--                         does not say "fictional": false, so nothing invented reaches a customer from here. Whether
--                         an example may be shown (approved, second review, source still there, dates) is decided on
--                         each read by the selector, from the record itself.
-- watch_store_categories  the category of a store that can be watched, by its address, in the same words the examples
--                         use for theirs. A store without one gets no example.
--
-- Neither holds anything of an account. The web app reads both and writes neither.

CREATE TABLE watch_examples (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{2,80}$'),
  example jsonb NOT NULL CHECK (jsonb_typeof(example) = 'object' AND example ->> 'id' = id AND example -> 'fictional' = 'false'::jsonb),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE watch_store_categories (
  -- The storefront as text, as watch_candidates has it: lower case, no www.
  host text PRIMARY KEY CHECK (host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND length(host) <= 253),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 2 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['watch_examples', 'watch_store_categories'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON %I FROM anon, authenticated', t);
    EXECUTE format('REVOKE ALL ON %I FROM sectionary_app', t);
    EXECUTE format('GRANT SELECT ON %I TO sectionary_app', t);
    EXECUTE format('CREATE POLICY "web app" ON %I TO sectionary_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
