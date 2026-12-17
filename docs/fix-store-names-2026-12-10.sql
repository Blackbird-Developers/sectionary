-- Store names saved after a subdomain (store.duolingo.com was "store"): 41 stores, from the live list on 10 Dec 2026.
-- Each row changes only while the store still has the old name, so running it twice, or after a hand edit, changes nothing more.
-- Paste into the Supabase SQL editor and run. Same result as `npm run fix-brands -- --write` in platform/.

UPDATE sites s SET brand = v.new_name, updated_at = now()
FROM (VALUES
  ('store.duolingo.com', 'store', 'duolingo'),
  ('store.dji.com', 'store', 'dji'),
  ('store-usa.arduino.cc', 'store-usa', 'arduino'),
  ('shop.ecobee.com', 'shop', 'ecobee'),
  ('store.tomorrowland.com', 'store', 'tomorrowland'),
  ('shop.penguin.co.uk', 'shop', 'penguin'),
  ('merch.raycast.com', 'merch', 'raycast'),
  ('store.penny-arcade.com', 'store', 'penny-arcade'),
  ('us.boden.com', 'us', 'boden'),
  ('shop.brooklynmuseum.org', 'shop', 'brooklynmuseum'),
  ('shop.a24films.com', 'shop', 'a24films'),
  ('be.diesel.com', 'be', 'diesel'),
  ('shop.hodinkee.com', 'shop', 'hodinkee'),
  ('store.shopware.com', 'store', 'shopware'),
  ('eu.turtlebeach.com', 'eu', 'turtlebeach'),
  ('onlinedoctor.lloydspharmacy.com', 'onlinedoctor', 'lloydspharmacy'),
  ('uk.huel.com', 'uk', 'huel'),
  ('uk.morphe.com', 'uk', 'morphe'),
  ('shop.farmsanctuary.org', 'shop', 'farmsanctuary'),
  ('shop.tropicfeel.com', 'shop', 'tropicfeel'),
  ('store.losttype.com', 'store', 'losttype'),
  ('us.foursigmatic.com', 'us', 'foursigmatic'),
  ('ca.keepcup.com', 'ca', 'keepcup'),
  ('ca.leftonfriday.com', 'ca', 'leftonfriday'),
  ('shop.gessato.com', 'shop', 'gessato'),
  ('us.dryrobe.com', 'us', 'dryrobe'),
  ('int.hismileteeth.com', 'int', 'hismileteeth'),
  ('us.hismileteeth.com', 'us', 'hismileteeth'),
  ('intl.lespecs.com', 'intl', 'lespecs'),
  ('eu.neomwellbeing.com', 'eu', 'neomwellbeing'),
  ('eur.farer.com', 'eur', 'farer'),
  ('store.leibal.com', 'store', 'leibal'),
  ('brandshop.dmb.at', 'brandshop', 'dmb'),
  ('chapters.indigo.ca', 'chapters', 'indigo'),
  ('global.prana.com', 'global', 'prana'),
  ('ro.moleskine.com', 'ro', 'moleskine'),
  ('shop.met-helmets.com', 'shop', 'met-helmets'),
  ('shop.minecraft.net', 'shop', 'minecraft'),
  ('shop.palaceskateboards.com', 'shop', 'palaceskateboards'),
  ('shop.swatch.com', 'shop', 'swatch'),
  ('us.dbjourney.com', 'us', 'dbjourney')
) AS v(host, old_name, new_name)
WHERE s.host = v.host AND s.brand = v.old_name;

-- Every web server drops its cached lists, so the Sites page shows the new names within seconds.
SELECT nextval('content_changes');
