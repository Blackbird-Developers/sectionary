# Made-up stores for Competitor Watch

None of these stores exist. Each folder is a week (its Monday), each file one
store's home page as a weekly check would read it: `url`, `observedAt` and
`sections`, or `{ "problem": "timeout" }` for a check that fails. Read by
`npm run watch-run` (platform), `npm run watch:acceptance` and
`npm run watch:demo` (web).

`capture/` holds one made-up example of each kind of look the crawler hands to
Watch (contract `watch-capture/1`, `web/src/contracts/watch-capture.ts`): a
page that loaded in full, a store that refused us, a page that loaded only in
part, and a page the store served for another market. All four are marked
`"simulated": true`. Only the first may be compared; the comparison is against
the same store's week of 2026-12-14. See them with
`npm --prefix platform run watch:samples`.

`pages/beanpost/` holds Art's three versions of one made-up home page for
BLIMP-67: `home.html` (the original), `home-edited.html` (the main headline and
its button changed, nothing else) and `home-copy.html` (a byte-for-byte copy).
`npm run watch-look:art` serves them from this computer only, runs each through
the real browser check (`src/watch-look.ts`) and Watch's comparison, and should
show two changes for the edited copy and none for the untouched one.

The other folders in `pages/` are ten more made-up stores for BLIMP-67, each
home page written in the markup habits of one ecommerce platform (Shopify,
Shopify Hydrogen, WooCommerce, BigCommerce, Magento, Squarespace, Wix, Webflow,
PrestaShop, Salesforce Commerce Cloud), in three versions: `home.html`,
`home-edited.html` (a real edit) and `home-copy.html` (no change a person would
see, only noise: a new nonce or cache number, a basket count, a countdown, a
grid in another order, a carousel on another slide). `pages/labels.json` says
what changed in each edit and what noise each copy carries.
`npm run watch-look:pages` checks all thirty against the labels.

`cases/` holds two more made-up stores in the same three versions, for Watch's
known weak spots (BLIMP-91): `lanternway`, a page with more sections than a
look keeps, given a new banner at the top, and `brambleford`, a banner whose
title is not a heading, reworded. `cases/cases.json` labels them, and
`npm run watch-look:cases` checks them, with missed changes and false alarms
apart. The ten stores' 20 pairs in `pages/` are unchanged.

`irish/corrlough/` is one made-up Irish store for BLIMP-92, the first scheduled
check in staff review: `home.html`, `home-copy.html` (a week later, only a new
cache number, session token and basket count) and `home-button.html` (only the
main button reworded). `npm run watch-look:irish` checks the three, and
`npm run watch-look:irish -- --serve` keeps one open on 127.0.0.1 for a local
weekly run to read.
