# Progress

The session log (SEC-35). One entry per working session, newest first: what
moved, what is waiting and on whom, and anything the next person needs to know.
PLAN.md changes only when scope does; the board mirrors every work item.

Earlier sessions are in Ben's vault copy (To Do's/New APP Mobbin Recreate).
This file starts on 2026-10-01 so every lane can append to it.

## 2026-12-27 · Art (with Claude): the page's picture and the blocks' own are made to agree

Branch `fix/page-picture-repair`. Lane A (`src/picture-repair.ts`, called from `src/capture-page.ts`). Art saw a
store's reviews block whole in its own picture and as empty cards on the picture of the page: embedded posts and a
video player only draw while they are on screen, and the page is pictured without scrolling.

- After both are taken, each block's picture is laid beside its place on the page's picture, in small cells. Where the
  page is empty and the block is not, the block's picture is put on the page's. Where the block is empty and the page
  is not (a block pictured a moment too early), the block's picture is cut again from the page's. Where they differ but
  neither is the emptier one (a slider on another slide), both stay.
- Nothing is repaired when a block is not the size its place on the page has, and a failure leaves the pictures as
  they were taken. The capture's log says what was repaired (`pictures: ...`). The manifest is unchanged.
- Tests: `src/picture-repair.test.ts`, on pictures drawn there. Not run on a real capture or in AWS yet. It may also
  be what Nike's white block pictures need (16 Dec, not looked into): only a test crawl will say.
- Not done: the Watch look (`src/watch-look.ts`) takes its weekly picture the same way and has no blocks' own
  pictures to repair it from.
- Off by default (Ben, 28 Dec, at Art's ask for a real capture first): the crawler in AWS runs only main's code, so a
  store cannot be captured with this before the merge. `crawl --picture-repair` turns it on for one run, and the run's
  log says so; every other capture, instant retakes included, is as before. The manifest is the same either way.
- To go live: the merge (no migration), then one store captured in AWS with `--picture-repair` (Nike), its pictures
  looked at in Incoming, then a one-line change turns it on by default (`pictureRepair` in `DEFAULT_CAPTURE` and in
  the crawl's options).

## 2026-12-21 · Ben (with Claude): a page that reloads itself is opened once more

Branch `fix/self-reload-retry`. Lane A (`src/capture-page.ts`), lane B (`platform/src/retake-run.ts`), lane C (the
Incoming panel), and the words they share in `web/src/lib/capture-failure.ts`.

- **What happened**: Nike's store finder (www.nike.com/ie/retail) reloaded itself while the crawler read its web
  version. The width was dropped ("Execution context was destroyed"), the retake still counted as done, and
  Incoming said only "Nothing was captured at this width." The first try that day failed outright ("no block could
  be captured"): a page that loads again after it is cut into blocks loses the marks they were found by, so every
  block picture fails, with no error for the page.
- **Now**: a page that moves while it is read, or loads again after it is cut into blocks, is opened once more in
  the same browser (what the store set on the first visit is kept; the usual pace). Once only, never with a cart.
  If it does it again the width fails as `page-left: reloaded itself, on both tries` (or `went to <address>`,
  without the query).
- **Retake note**: a page captured at one width keeps "Captured in part: the web version did not capture (…)",
  shown after "Retake done". It used to be wiped when the job finished.
- **Panel**: an empty width says why, also for captures made before this change.
- Tests: `src/page-left.test.ts` (made-up pages that reload once, every time, or go elsewhere),
  `web/src/server/capture-failure.test.ts`, `platform/src/retake-jobs.test.ts`.
- To go live: the merge alone, which builds the crawler. No migration.
- Not looked into yet: Nike's block pictures come out white while its full-page picture is right (12 Dec capture:
  the web header and footer, three phone store-list blocks). Finding out needs a test crawl in AWS.

## 2026-12-16 (evening) · Ben (with Claude): small customer photos are blurred too

Branch `fix/people-blur-small`. Lane A only (`src/people-blur.ts`).

- **PR 190 checked on the store it was made for** (Hydrant, both pages taken
  again): the customers' videos, the names and the headings come out right, on
  desktop and phone.
- **Left over: small photos.** Pictures under 40px were kept as icons, and the
  strip of customers' photos above the reviews is 31px high on a phone. From 20px
  on, a picture in a section about people is now blurred unless it is an icon:
  drawn (svg), named as one, or the same picture side by side, as stars are.
- **Labels of figures stay readable**: "Sticks Sold" under "17M+", "Average
  Rating" under "4.8" were taken for names.
- To go live: the merge alone, which builds the crawler. No migration.
- Seen, not looked into: the phone clip of Hydrant's moving reviews is cut too
  low and shows part of the next section (the picture of the block is right).

## 2026-12-16 (afternoon) · Ben (with Claude): the blur goes inside widgets

Branch `fix/people-blur-widgets`. Lane A only (`src/people-blur.ts`).

- **Customers' videos had clear faces** (Hydrant, "Real Customers, Real
  Results"). The widget keeps its videos in a part of the page of its own (a
  shadow root), which the blur never entered. It now goes inside, at every depth,
  and puts its style sheet there too. A widget that is locked (a closed root) is
  blurred whole from outside, in a section about people only.
- **Videos that come later**: every video in a section about people is blurred by
  the style sheet, so one that a carousel puts in between two pictures, or while
  a clip is recorded, is never clear. Sections found once are remembered.
- **Names**: capitals ("JORDAN P."), a buyer's badge after the name, "Sam T., RD",
  "Priya Patel, 34", and a name on a card that is a link. One review on its own
  beside a product is found by its "Verified Buyer". Labels in capitals ("LOW
  SUGAR") stay readable.
- **Titles**: "Real Results" in a heading is no longer taken for a name.
- To go live: the merge alone, which builds the crawler. No migration.
- Not done: pictures taken before this keep what they show. No approved page with
  a customer gallery was captured after the blur went in (9 December), so those
  all predate it. Retaking or hiding them is for Ben, Buna and Leke to decide.

## 2026-12-16 (afternoon) · Ben (with Claude): what the first A/B run showed

**The first run started from the site worked end to end** (9 tests, 20 minutes):
1 pictured, 1 in part, 5 missed, 2 no longer live. Three faults were ours:

- **A store that moved** (Lane A). cocofloss.com's pages now open on cocolab.com,
  and a version's page was refused there as another address. Where the same path
  opens on another site, the versions are now asked for on that site
  (`movedTo`, `planAt` in `src/ab-page-versions.ts`). One page sent on to another
  page is still refused.
- **A page rule we could not read** (Lanes A and C). Gruns' "does not start with
  /a/" made the test look absent everywhere. Now `not-starts-with` and
  `not-ends-with` are read by the crawler and the site.
- **The blur of people** (Lane A). A heading such as "Real Customers, Real
  Results" over an empty section made the blur take the whole page around it, and
  with it the product's photo and plan names (Hydrant). It now stays inside the
  heading's own section, or the one right under it (`src/people-blur.ts`).
- **The card's words** (Lane C). "The test does not run on that page" and "the
  store sent Blimp to another page" replace "could not picture it".
- To go live: the merge alone, which builds the crawler and the site. No
  migration, nothing in CloudShell. Then Hydrant and Cocofloss want a new try.
- Not done: Craft Mix's original page sent us to the new one, cause unknown.
  Gruns' change is inside the menu, which the crawler does not open.

## 2026-12-16 (morning) · Ben (with Claude): A/B pictures, now or later

**"Can picture" starts the crawler by itself.** Until now an answer waited
until someone typed the command in AWS: 9 tests were waiting since 13 December.
Now the card asks when, as page retakes do: Now starts within seconds, Later
waits for Start all or 02:00 UTC. A missed test has Try again, now or later. The
card shows the step and the time left (docs/CRAWLER-AWS.md, "A/B pictures").

- Database (Lane B): migration 0051 adds `ab_test_reviews.later_at`, the job and
  run tables and their trigger. The 9 waiting answers become Later.
- AWS (Lanes A and B): the retake dispatcher also starts A/B runs
  (`platform/src/ab-run.ts`, command `ab-run`). `ab-capture` got `--beside` (one
  ledger for every run) and `--report` (what came of each answer).
- The page (Lane C): `web/src/components/ab-review-board.tsx`,
  `web/src/lib/ab-review.ts`.
- **To go live, in this order:** migration 0051 in production; the merge, which
  builds the crawler and the site by itself; then `bash crawler-setup.sh` again in
  CloudShell, with main's copy of the script: it moves the dispatcher to the new
  image. Until then answers queue and nothing starts.
- 0051 goes in after 0052 and 0053, which are in production already. It touches
  nothing of theirs, and the order was tried on a database that had both.
- Waiting on Buna for the migration, platform/ and web/src/server, and on Leke for
  the board and web/src/lib. Not yet run in AWS.
- Not done: the day's A/B tests pass still has no schedule.

## 2026-12-16 · Ben (with Claude)

**The picture of a whole page comes out whole, and three small faults of the last
Oura retake.** Ben opened reMarkable's home page in Incoming: cream holes over the
hero, while the hero's own picture was fine.

- **Holes (src/page-picture.ts):** Chrome paints a page in tiles and has memory
  for so many. One shot of a long page at double sharpness asks for more, and
  the tiles that do not fit come back in the page's background colour, the same
  ones each time. The page is now taken in parts of 2,000 CSS pixels at most, cut
  where a block begins when one does, and joined. On made-up heavy pages the one
  shot left 30 to 80% unpainted and the parts none, in Chromium and in Chrome.
- **A pause between two parts:** a shot asked for right after another could come
  back nearly blank, as the browser had not painted it yet: 37 of 108 parts in
  Chromium with three pages at once, none after two frames' wait. Chrome, which
  the crawler uses in AWS, gave none in 288 either way. Found by the new test
  failing now and then, after the first merge (PR 185).
- **Empty stretches:** the page was pictured before its blocks, so a section that
  loads once it is on screen was not there yet. It is now pictured after them,
  from the top, and the blocks' `top` and `height` are measured with it: the
  screens draw the blocks' edges over this picture. Of the 399 newest page
  pictures, 99 had a flat part where the block's own picture shows something;
  some of those are one of these two faults, others harmless (a carousel, a
  popup).
- **One template twice, where pages name none (src/discover.ts, buildOf):** pages
  count as one template when the styles between header and footer are 80% the
  same (90% for a landing page). Oura's two charging cases share 94%, a ring and
  a case 11%. They had been taken as landing pages, which were never compared.
  A new page is also compared with the store's own pages in the same folder: six
  of those at most are read again, within the 20 reads a retake may make.
- `/store`, `/shop` and `/collections` read "Shop" instead of "collection-list".
- "Back from a retake" counts the harvest run that is picked, like the piles
  beside it; it always showed every run's.

**Order:** no migration. A merge builds the crawler and the site by itself. Page
pictures taken before that keep their holes until the page is captured again.
Waiting on Buna for web/src/server and on Leke for web/src/lib and the component.
Not yet run in AWS on a real store.

## 2026-12-15 (night) · Ben (with Claude)

**Page names save on the live site, a site retake finds the pages a store keeps in
its menus and sitemap, and a failed retake says so.** Ben retook ouraring.com as
"Whole site", got two pages, and could not change what they were called. He asked
for a list of what was wrong and then for all eight fixes.

- **Page names never worked in production.** Migration 0052 turned row level
  security on for `page_names` and gave the app's role its grants, but no policy,
  so the app read no names and could write none. Migration 0053 adds it.
  `platform/src/app-role.test.ts` now checks every table the app may use as the
  app's own role: the other tests connect as the owner, who skips the rules.
- The list of names opened outside the window on a wide screen: the pop-up's
  opening animation held its end state, so the pop-up, not the window, was what
  the list measured from (globals.css, `.dialog-in`). The name can now be
  changed on the card too.
- **New pages (src/discover.ts):** sitemap files whose name says nothing are read
  when none is named for pages (Oura keeps all 85 in `/growth/sitemap.xml`),
  still three requests at most. After the last picture, a home page that is asked
  for more pages also opens the header's menus, for links that are not in the
  page before (src/menu-links.ts, desktop, presses no link). The bot page already
  says both. Oura's real list, replayed offline: 8 new pages instead of none.
- Tax, compliance and licence texts and `/404` are left out. `/membership` is not.
- **Failed retakes (server/retake-jobs.ts):** one whose page still has its retake
  open is shown until someone tries it again or closes it (`again`), in a Failed
  list in Retakes, and counts as "needs you". Before, it left the screen after 20
  minutes and the page then said it waited for the crawler, which never came:
  gap.com, farfetch.com and yesstyle.com since 12 and 13 Dec. Asking for a retake
  of such a page now queues it again; it only added a note to the dead one.
- A retake that found few new pages says why, and one that could not capture what
  it found gives the reason (platform/src/retake-run.ts, exploreNote).

**Order:** migration 0053 is in production since 15 Dec 17:25Z; it makes names work
on the site as it was (checked on getblimp.ai: Claude's names show, and one saved
and was undone). A change to it needs a new migration. Waiting on Buna for
platform/ and web/src/server, and on Leke for web/src/lib, the components and
globals.css. Not yet run in AWS: the menus and the sitemap reading, on a real
store.

## 2026-12-15 (late) · Ben (with Claude)

**Pages have names, clean pages are approved in a window with Undo, and public
lists are never a day old.** Three things Ben met on ouraring.com: 11 of its 12
pages said "Other", "Approve 12 clean pages" was a browser pop-up that approved
legal notices with the rest, and the store still showed one page after he had
approved twelve.

- Names (web/src/lib/page-names.ts): About us, How it works, Size guide, Team,
  Legal and so on, for pages whose type is `page` or `other`. `pages.type` is
  untouched, so the crawler, flows, benchmarks and the wall's filters work as
  before. A person's name wins, then the rule on the address and title, then
  Claude's, then the type.
- A person sets a name in Incoming's side panel. It is kept by store and
  address (`page_names`, migration 0052), so a new capture keeps it, and
  "Use Blimp's own name" gives it back.
- `npm run name-pages` (platform) asks Claude about the pages no rule names,
  with the team's latest corrections as examples. It sends our own record of
  the page, never a picture and never customers' words. It runs after a site
  retake that looked for new pages, when the task has the key. `--dry-run`
  prints the price: 21 pages on 15 Dec, about 6 cents.
- Incoming's approve window (components/incoming-approve.tsx) shows every clean
  page of the store or run. Legal and company pages start unticked, only
  ticked pages go live, and Undo takes them back for an hour
  (`approve-pages` and `undo-approve` replace `approve-clean`).
- `PUBLIC_CACHE` is `max-age=60, s-maxage=60`. The day of
  `stale-while-revalidate` let browsers and the CDN show a list from yesterday
  once more after an approval; now a change shows within about a minute. Once
  a minute, one visitor per list waits for a fresh answer.
- A store's "similar pages" match on the name, and an unnamed page has none.
- Deleting a folder asks in Blimp's own window too.

**Order:** migration 0052 goes to production before the merge. Page and block
queries read `page_names`, and the merge also builds the crawler's image, whose
retakes write it. Waiting on Buna for platform/ and web/src/server, and on Leke for
the components. Not done: the Blocks page filter still works by type.

## 2026-12-15 (evening) · Ben (with Claude)

**Merged crawler fixes reach page retakes by themselves, a site retake says how
many new pages it found, and legal notices are skipped.** Two whole-site retakes
of ouraring.com on 15 Dec still ran the 14 Dec image: only a hand-started
Crawler run built a new one. They brought 10 new pages, several of them legal
notices, and the page never mentioned them.

- A merge into `main` that touches the Crawler workflow's `paths` now builds the
  image and registers the task definition, and runs no command
  (docs/CRAWLER-AWS.md, After a merge). Merges build one at a time.
- **A migration the crawler needs must be run before the merge.** The crawler has
  no check like the web app's, so retakes would fail until it is run.
- ECR keeps 10 images, and `main` had up to 15 such merges a day last week, so the
  always-on dispatcher's image could be deleted within a day. The setup script now
  tags that image `dispatch`, which ECR keeps.
- The page's line, the site's line and the toast say "the new capture and 7 new
  pages wait in Incoming" (web/src/lib/retake-progress.ts, newPagesOf, read from
  the note the run already leaves).
- The search for new pages skips intellectual property, conformity, trust center,
  patents, CCPA and similar notices (src/discover.ts, LEGAL).
- Waiting: Leke's review (web/src/lib, web/src/components), and Ben's yes to push.
  After the merge, run `bash crawler-setup.sh` the same day, so ECR keeps the
  dispatcher's image. The tag and the push build have not run in AWS yet.

## 2026-12-15 · Ben (with Claude)

**Site retakes find landing pages, and no two pages on one template.** A "More
pages", "Landing pages" or "Whole site" retake only followed the home page's
links and judged each page by its address. Menu links (collections, products)
filled every slot: Nike's "Landing pages" retake on 12 Dec took two product
grids, Oura's "More pages" took /why-oura as a shop page, and cocofloss and
myzoobox each got two or three collections on one template.

- More places to look (src/discover.ts): each home page link now says where it
  sits (menu, page body, footer; collectPlacedLinks), the store's own
  subdomains count (go.brand.com, not checkout or help), and the store's
  sitemap adds its pages, most recently changed first (at most three files).
- Each candidate is read once as plain HTML before it is chosen (checkPage, at
  most twenty a retake): a page that is gone or sends visitors home is left
  out, one of another kind moves to that kind's slot, and a "Landing pages"
  retake never takes a grid or a product. A store that refuses plain requests
  is judged by address after three tries.
- No two collections or products on one template: Shopify's newer themes name
  the template in every section id, which our blocks keep, so the retake plan
  sends the store's templates (`knownTemplates`, web/src/server/retake-plan.ts)
  and the crawler skips a new page on one of them or one it just took. Landing
  pages are not compared: page builders put very different pages on one
  template. About two thirds of our Shopify product and collection pages carry
  a template id; other platforms rarely name one.
- BOT_VERSION 1.2; the bot page says so.
- Waiting: review by Buna (retake-plan.ts) and Leke (bot page, review rules).
  The first retake after the deploy shows it working; its log line says how
  many were checked, gone and on a template the store has.

## 2026-12-10 (afternoon) · Leke (with Claude)

**A store's newer crawl replaces its older product and collection pages, and a
store shows one locale (migration 0046). Run the migration before merging.**

0045 went live at 12:32. Leke saw two things it left:

- thesill.com's 9 Dec crawl picked other products (Waxed Amaryllis Bulb, Olive
  Tree). Approving one added it beside the old product pages (Plant of the
  Month Club, Gift Card). Leke's call: a newer crawl replaces the store's older
  pages of that type. Now product and collection pages whose newest approved
  capture is more than 12 hours older than the store's newest crawl capture of
  that type stop showing. Retakes and A/B captures are not crawls, so they
  don't hide anything, and a retaken old page shows again beside the new ones.
  Home and cart keep 0045's rule.
- every-foods.com was crawled under `/collections/all-products` and
  `/de/collections/all-products` minutes apart, and 0045 showed the later
  English one among German pages. Within one crawl, the address in the store's
  locale (what most of its newest crawl uses) now wins.

Old block ids and board items follow to the same section of the store's newest
live page of that type. Approval and takedown notes name the pages that stop or
start showing. Approvals lock per store.

"The blocks still show the old ones" on thesill.com was the CDN: `/api/blocks`
is `s-maxage=60, stale-while-revalidate=86400`, so the first load after a
change can be one stale copy. The next load is fresh.

Preview before running: `docs/0046-preview.sql` (read-only). Copy SQL from
GitHub's raw file: copying from the chat added non-breaking spaces that
Supabase rejected.

## 2026-12-10 · Leke (with Claude)

**Approvals replace the page they recapture, everywhere (migration 0045). On
`leke`, not merged; run the migration before merging.**

After the blurred Moon Juice recapture was approved, the old capture's review
block (`6b61ae04-…`, shoppers' names readable) still opened. Where old blocks
still reached users:

- every reader that joined `blockJoins` (direct links `?open=` and
  `/api/blocks/[id]`, boards and share links, the brief, the MCP's
  `blimp_get_block` and similar blocks) gated on *approved*, not *live*;
- the time machine showed every approved capture's block and full page;
- a recapture under another address (`/en-ie/…`, `?variant=`, a trailing
  slash) was a separate page, live beside the old one: wall, search, facets,
  Sites, flows and the MCP all showed both.

The wall, search (full text and semantic), facet counts, `wall_shown` and
`search_terms` were already live-only.

What changed:

- `pages.match_key` (`page_match_key(url)`: no scheme, host, query, fragment,
  trailing slash or leading language/market segment) groups a store's
  addresses of one page. `refresh_live_capture` keeps one live capture per
  group: the newest approved. A takedown brings the older one back, under its
  own address. The importer's "one waiting capture per page" covers the group.
- `blockJoins` reaches live captures only. `approvedBlockJoins` is kept for
  the A/B version pictures, which are history on purpose.
- An old block id: `/api/blocks/[id]` 308s to the block in its place
  (`live_block_for`: same viewport and section, nearest position) or answers
  410; the wall swaps `?open=` to the new id. Staff still open old blocks.
- Boards: an approval moves items to the blocks in their place
  (`follow_board_items`, merging duplicates, keeping notes). The migration does
  the same once for what was replaced before; reads follow too.
- Time machine: users see a replaced capture's date and diff, `withheld`, with
  no picture; staff see everything.
- Incoming shows a recapture under a new address beside the page it replaces,
  and the approval note says which address stops showing.

Tests: `web/src/server/live-replaces.test.ts` (npm test) and
`review:acceptance` section 27 (15 checks). Paste files for Supabase:
`_tmp/0045_live_replaces.preview.sql` (read-only: which pages stop showing)
and `_tmp/0045_live_replaces.supabase.sql` (migration + its
`sectionary_migrations` row). Numbered 0045 because the open store-removal PRs
(#155–#157) take 0043 and 0044.

## 2026-12-02 · Leke (with Claude)

**Two fixes from reviewing vollebak.com in the site review. On `leke`, not
merged.**

- **The larger preview of a block went off the popup.** Resting on a card near
  the right of the review popup opened its preview half outside it. The
  popup's opening animation makes the popup the thing `fixed` is measured
  from, so the preview was placed by the window and drawn from the popup's
  corner, then cut at its edge. It is now put in the browser's top layer, and
  opens to the left of the card when the right has no room inside the popup
  (`web/src/components/site-block-picker.tsx`).
- **vollebak.com's blocks were stored 70% darker, and this is in the capture,
  not the app.** Its sign-up popup is a real `<dialog>` that opens 30 seconds
  in. The capture made the dialog transparent but could not reach its
  `::backdrop`, so every block shot after that was taken under it.
  `hidePinned` (`src/page-script.ts`) now takes the backdrop away with the
  dialog, and also catches a dialog or popover that opened after its last
  scan. Tried on the live site in a browser: popup open, page at full
  brightness, and both back after `restorePinned`. Not run through a real
  capture (no Playwright on this machine).
- **Waiting on:** the stored vollebak.com pictures stay dark until the site is
  captured again with this code. Other stores whose popup is a `<dialog>` on a
  timer will have the same dark blocks; nobody has looked for them.

**Design profiles and benchmarks rebuild by themselves after an approval
(migration 0027). On `leke`, not merged.** Follows incoming approval below,
which left them to a script.

- **Run migration 0027 before this code is deployed.** It adds `design_stale`
  (the stores whose live captures changed since their design data was built)
  and lets the app's role write what the rebuild writes: a store's
  `design_profile` columns, `benchmarks`, and clearing that list.
- The database fills the list itself, in `refresh_live_capture`, the one place
  a page's live capture moves: an approval in the app, `npm run approve`, a
  takedown and a deleted capture all land there.
- The app rebuilds from it in the background, two minutes after the last
  approval and at most ten after the first (`web/src/server/design-rebuild.ts`):
  the profile of each listed store, then the benchmarks. One rebuild at a time
  across servers; a server restarted before its timer fired picks the list up
  at the next look at `/review/incoming`, which says "catching up on N stores"
  meanwhile.
- The builders moved to `web/src/server/` (`design-profile.ts`,
  `profile-sites.ts`, `benchmarks-build.ts`) so the app can run them;
  `npm run profile-sites` and `npm run benchmarks` are thin wrappers and still
  work. `npm run approve` rebuilds through the same function.
- Tests: `platform/src/design-rebuild.test.ts` runs an approval, its carry and
  the rebuild under `SET ROLE sectionary_app`, the role the app connects as
  (every other test connects as the owner, which hides a missing grant);
  `review:acceptance` now 258 checks.
- Not tested: two servers rebuilding at once (the local database is one
  session, so the lock cannot be contended there).

**Block review: incoming approval (brief section 8, migration 0026). Not merged:
on `leke`, its own release.** Nothing the importer brings in is shown until a
staff member approves it.

- **Run migration 0026 before this code is deployed.** It marks every capture
  that exists as approved and every page's live capture as its latest one, so
  release day shows exactly what was shown before. The importer refuses to run
  against a database without it.
- **The rule lives in the database, once.** `captures.review_status` (pending,
  approved, rejected, retake) and `pages.live_capture_id`, the newest approved
  capture of each page, kept by a trigger (`refresh_live_capture`). Every reader
  joins on that column: the wall's view, `/api/blocks`, `/api/sites` and its
  page route, flows, the time machine, search, boards, the MCP data, the tagger,
  embeddings, design profiles and benchmarks. `blockJoins` in
  `web/src/server/blocks.ts` reaches approved captures only; staff review code
  uses `anyBlockJoins`. A status changes only through `set_capture_status()`;
  the app's role cannot write `captures` or `pages`.
- **The importer** writes every new capture as pending, with its harvest run
  (`--run <label>`), and no longer touches an existing store or page row: the
  manifest's platform, theme, apps and titles wait on the capture
  (`captures.incoming`) and are written when it goes live. An older capture of
  the same page still waiting gives way to the newer one. The capture rules
  still run at import (they are what fills "problems found"); the carry of
  reviews across a recapture moved from import to approval
  (`web/src/server/recapture.ts`, shared with the platform).
- **`/review/incoming`** (staff only; `/api/reviews/incoming`): by harvest run,
  three piles (problems found, AI unsure, looks clean), by store. A page opens
  large with its block cuts drawn over the screenshot at both widths, and for a
  recapture the live version beside it with what changed. A approve, R retake,
  X reject (both ask why), arrows, Esc. A block cut opens the usual flag panel,
  for "approve with changes". Clean pages are approved by store or by run.
  Rejected and retaken pages are listed for a fortnight and can be put back.
- **Taking a live page down** (reject or retake of an approved capture): with an
  older approved capture that one shows again; without one the server warns the
  page disappears, asks a second confirmation when it is a step of the store's
  flow, and refuses a store's last page until confirmed. What was warned and
  overridden is on the capture (`review_checks`).
- **`npm run approve`** (platform): `--status` (how much waits, how old, and a
  check that no page's live capture has drifted from the rule), and `--all`,
  `--run`, `--host` with `--by <name>` (dry run without `--apply`). It rebuilds
  the wall's set, design profiles and benchmarks. Used for a first import and
  by every test that imports fixtures.
- Tests: `review:acceptance` sections 23 and 24 (nothing visible after an import
  on the wall, in search, on a store page, in a flow or through the MCP's data,
  signed out and as a customer; every incoming route 404 for non-staff; a
  recapture and a rejection change nothing; takedown checks), 256 checks;
  platform `wall.test.ts` for the view, the trigger and the role's rights.
- **Not done.** No AI pass runs on waiting captures: "AI unsure" fills only if
  an agent writes reviews. Design profiles and benchmarks were not rebuilt by an
  approval made in the app (done since: see the entry above, migration 0027). No MCP
  tools for approving. Waiting screenshots still sit in the public image store
  at unlisted addresses (owner question 8). An approval reaches the wall at its
  next rebuild, up to ten minutes. Owner questions 6, 7 and 9 were taken at the
  brief's default: a person approves everything, the pile's age is shown with
  no alert, and everything is gated.

## 2026-12-01 · Leke (with Claude)

**Block review: the small gaps, and the capture rules in flag-only mode (brief
section 7).** No migration: every change is in rows and columns that exist.

- **Capture rules.** Three faults a rule can see: a blank capture, a whole page
  cut as one block, an empty strip. The rules are in
  `web/src/lib/review-rules.ts` (`ruleFlag`, `RULE_LIMITS`);
  `platform/src/rule-flags.ts` runs them. The importer runs them on every new
  capture (`--no-rules` leaves them out) and writes each suspect as a flag from
  the agent "capture rules" in the Flagged pile of `/review`, with what it
  measured. **A flag hides nothing and opens no retake.** A block that is hidden
  or reviewed is left alone; a recapture withdraws what the rules did to the
  capture before and they look at the new one.
- **Measured against the 26 Nov Haiku answers and tuned from them**
  ([the report](../platform/eval/reports/rule-flags-2026-12-01-haiku.md);
  25,153 blocks with their screenshots, from the run's folder, no database):
  - blank: a screenshot of one flat colour (under 0.1% differing) whatever text
    the page has, or under 1% with no text. 234 flags; the review hid or retook
    220 and kept 14, and all 14 are blank when looked at. The brief's rule (no
    text only) found 20 of them.
  - sliver: 40px became 60px. Nine flags, all hidden by the review (one at
    40px). It will stay quiet: a strip with a word or a logo is a judgement.
  - whole-page: over three screens is 748 flags and the review kept 81% (long
    grids, and whole pages it was told to keep). This review cannot confirm the
    rule. It flags, never hides, and is measured by what people decide.
- **Hiding by rule is built and off.** `RULES_MAY_HIDE` is blank and sliver (the
  two an agent may hide). A run has to ask: `npm run import -- <dir>
  --rule-hides` (or `RULE_HIDES=on` in `platform/.env`), `npm run rule-flags --
  --apply --hide`. A rule's hide is the app's hide, on the record as an applied
  review from "capture rules"; a blank hide opens a retake of its page; a
  store's last blocks on the wall are flagged, not hidden; K in the Hidden pile
  brings one back.
- **Flag-only for now (Leke, 1 Dec).** No import or backfill asks the rules to
  hide. It holds against agents too: an agent on the MCP cannot hide a flag a
  capture rule made, even a blank or a sliver (`agentMayHide`); it keeps it,
  asks for a retake or marks it `needs_person`. A person hides.
- `npm run rule-flags` (in `platform/`) is for blocks captured before the rules
  existed: dry run by default, `--apply`, `--hide`, `--only blank,sliver`,
  `--host`, `--limit`, `--no-images`. It reads every block's thumbnail (a blank
  capture can be any size), so the first run over the library takes a while.
  `--measure [answers.jsonl] [--blocks <folder> --images <folder>]` scores the
  rules and repeats the score at other thresholds; with no file it reads the
  decisions in `block_reviews`.
- `npm run hide-blocks -- --open` no longer applies a rule's flag: only the
  flags people left. `--status` now says how old the waiting flags and retakes
  are, and how many flags the rules made.
- **Flow warning.** A hide on a home, collection, product or cart page raises a
  `flow-step` check (no confirmation): the block stays on its page and in the
  store's flow. The queue, the flag panel and the MCP say so after the hide; the
  queue links the flow; `hide-blocks` counts the flow pages before it hides.
- **Marked parts.** The retake a hide opens now carries the parts marked on the
  hide. `npm run retakes` prints them with where they were on the page, and its
  CSV gained a `marked` column (last). Across a recapture they follow their
  review; on a block that came back different they are marked `earlier` and
  drawn dashed. A retake that is answered says how many parts were marked.
- **Eval-set append.** `npm run tag-blocks -- eval` now appends every type
  corrected by hand to `platform/eval/tagger-corrections.json` before it scores
  (it was a command someone had to remember). One taken back is dropped; one
  whose block is gone stays.
- **Queue size and age.** Under the pile's description `/review` says how long
  the oldest review has waited, how many are over 7 days, and for flags how many
  came in and were decided in the last 14 days (`reviewAges`, on the counts
  request).
- `review:acceptance` gained section 22 for all of this. Its Hidden pile check
  for a site hide failed in some runs before today (section 18 picks blocks by
  random page id); it now counts what was already hidden.
- Not done: section 8 (incoming approval). `npm run mcp:eval` does not start on
  this machine (`@modelcontextprotocol/client` is not installed); the review
  tools are covered by `review:acceptance` section 17.

## 2026-12-01 · Ben (with Claude)

**The review learner (migration 0024).** Staff review blocks by hand in the
app (migration 22). The learner reads every decision a person made there and
keeps what it teaches, so the manual work is never lost. It never reviews a
block itself and never writes `block_reviews`. The aim is fewer retakes, the
expensive part: the harvester recaptures a whole store, not a page.

- What it keeps: causes of bad blocks with a proposed harvester, tagger or app
  change for a person to approve; store notes for retakes; how the team decides;
  the types people correct; questions where the decisions disagree.
- It runs once a day inside the app on AWS (`server/learner-daily.ts`, started by
  `instrumentation.ts`), from 05:00 UTC. `learner_runs` hands the day to one
  server, so it runs once however many servers there are. A day with nothing new
  costs nothing: the model is only asked about new decisions. Off with
  `LEARNER_DAILY=off`; it uses the app's `ANTHROPIC_API_KEY`.
- Each run reads the decisions changed since the last one (an undo makes one new
  again; one under a minute old waits), 40 at a time with their thumbnails,
  Claude Sonnet 5.5, $3 cap a run. A merge never drops a lesson the model left
  out. The lessons are saved in `learner_runs` after every group.
- Staff read the lessons at `/review/lessons` (linked from `/review`).
- `npm run learn` in `platform/` runs the same code now (`--dry-run`, `--fresh`,
  `--status`, `--md FILE` to share the lessons as Markdown).
- `npm run retakes` prints the learner's note beside each store, and its CSV
  gained a `learner_note` column.
- **Before merging:** run `npm run db:migrate` in `platform/` (migration 0024),
  or the deploy rolls back.
- A trial run on the first 21 decisions (Leke, 30 Nov to 1 Dec) cost $0.10. Its
  main finding: marking a block blank opens a page retake that the team then
  cancels every time, and thin blank collection-grid strips come from grids
  that had not loaded. Several of the 21 look like tests of the app.

## 2026-11-26 · Ben (with Claude)

**Block review and the hide mark (migration 0019).** Many blocks on the Blocks
page offer nothing to someone browsing (a lone photo, a copyright sliver, a bare
line of text, a "collection is empty" page). They stay part of their page, so
Sites keeps them: `blocks.wall_hidden` takes a block off the Blocks page only.

- Review: Claude Haiku 5.5 over every block then on the wall (22,867, Message
  Batches, $1.61): keep 18,122, hide 3,873, retake 801. Rules settled in a
  300-block pilot with Ben: judge a block against its own kind; complete page
  parts (headers, footers, carts including empty carts, grids, forms) are kept.
  The run's files are in `_tmp/block-review/` on Ben's PC (not in the repo).
- Migration 0019: `wall_hidden`, `wall_hidden_reason`, `wall_hidden_at`;
  `wall_shown` rebuilt with `AND NOT b.wall_hidden`; the blocks trigger watches
  `wall_hidden`; `blocks_wall_idx` covers it. When a shown block is hidden, the
  store's next copy of that section takes its place.
- `npm run hide-blocks -- --from answers.jsonl [--except ticks.txt] [--apply]`,
  `--unhide <file>`, `--status`. Dry run unless `--apply`; rebuilds the wall after.
- `wall.test.ts`: "nothing changed ... one rebuild" picked the lowest block id,
  which is random per import, and failed whenever that block's section had no
  second copy. It now picks a block that has one.
- Waiting: the team's review and merge (the migration needs `npm run db:migrate`
  on production), then Ben's approval of the hides before `--apply`.

## 2026-11-20 · Buna (Lane B)

**SEC-31 in production (AWS).** Merging #55 and #56 deployed to ECS (checked
by image digest). Production migrations 0001–0016 all applied: 0016 had
been applied by hand and is now recorded. Backup before any change:
a full \`pg_dump\` of \`public\`, kept off the repo.

- MCP plans (#56): every plan can connect. Free gets the taxonomy, and every
  library tool answers with how to upgrade, never data. The trial gets
  everything plus its end date. Library data stays Pro and Team.
- Free rule tagger written to production: 81,302 of 117,225 blocks (69.4%)
  have a \`block_type\` (product 70%, home 62%, collection 76%, cart 80%). The
  95% target needs the paid AI tagger on the rest (\`--untagged-only\`), and
  that needs the owner's spend approval.
- \`benchmarks\` run on production: 2,444 rows, none under n = 10 (page length,
  block count, images per screen, block types per page). Store design profiles:
  0, because no production capture has \`--styles\` yet.
- The 20-store accuracy review is ready to do: [ACCURACY-REVIEW.md](ACCURACY-REVIEW.md).
- Open: \`PLAN_GATES\` and the Paddle prices are not set on the ECS service;
  the Vercel URL has not changed since about 3 Nov; \`account:acceptance\` fails one
  check on \`main\` ("Free: filters other than Store and Block type are
  dropped", 86 vs 172), which needs its own fix. \`blimp_compare_stores\` waits for
  the compare pilot.

## 2026-11-19 · Codex

**SEC-31 repository completion pass.** The contract gaps found in review are
closed: imports now rebuild L3 profiles and L4 benchmarks; `blimp_get_block`
supports selective `include`; the public store-design answer uses the shared
response cache while signed-in accessibility data remains private; and capture
hard-enforces the 20 KB design-metadata budget per viewport, marking trimmed
profiles partial. MCP evaluation (ten pinned questions, HTTP parity and source
safety), all 52 platform tests, all 11 web tests, all 42 root tests, the 31
browser style checks, and all three type-checks pass.

Still an operational release gate, not something this checkout can truthfully
mark done: the human 20-store browser/devtools accuracy comparison, production
tagging/import/embedding/recapture, and `blimp_compare_stores` after the compare
pilot defines its aligned-comparison contract.

## 2026-11-18 · Buna (Lane B)

**SEC-31: MCP v2, the design data API, design-aware search.** On `buna`, not
pushed. No migration.

- MCP v2: `blimp_get_store_design`, `blimp_get_page_profile`,
  `blimp_get_store_flow`, `blimp_get_benchmark`, `blimp_find_similar_blocks`
  (brief step 8). `npm run mcp:eval` in `web/` runs the ten evaluation
  questions against the fixtures through the real route: all pass.
- Brief section 8 (step 5): `GET /api/blocks/[id]` now carries tagger output,
  style and outline (`BlockDetail`); new `/api/sites/[host]/design`,
  `/api/benchmarks`, `/api/taxonomy`. Contract commit separate, with real
  fixtures in `fixtures/api/`; Lane C please review. A store's own
  accessibility signals go to signed-in accounts only.
- Brief 7.4: blocks from `--styles` captures are embedded with their outline's
  heading and button text and the store's design summary. After an import
  run `profile-sites`, `benchmarks`, then `embed`.
- Size budget: the only `--styles` fixture (myzoobox.com product page, 5
  blocks) adds 12.7 KB desktop and 11.5 KB mobile, about 2 KB a block, so a
  20-block home page may pass 20 KB. Measure on a long page before turning
  `--styles` on by default.
- Waiting: the 20-store accuracy check (a person with dev tools, brief
  section 10), then `--styles` on by default and a recapture; production runs
  of the tagger, `profile-sites`, `benchmarks` and `embed`; owner decisions in
  brief section 12 item 3 (thumbnails or full screenshots; item 2 decided:
  the MCP stays in Pro and Team);
  `blimp_compare_stores` after the compare pilot.

## 2026-10-28 · Buna (Lane B)

**Free plan with a 7-day trial, two-step sign-in, session fix.** On `buna`.

- Free plan, mostly the "free trial, then locked" model with two pieces of
  "blur the good stuff": every account gets Pro for 7 days, no card; after
  that Free opens 3 blocks a day, filters by Store and Block type only, has no
  Copy as brief, time machine, copy image or source link, and its boards are
  read-only. Signed out: blurred wall, and opening a block asks for an account.
  Enforced by the API (`can(access, feature)` in `server/plans.ts`), shown in
  the UI as locks and a trial badge in the app bar.
- Two-step sign-in with an authenticator app (TOTP), optional per account on
  the account page: QR setup, ten recovery codes, `/auth/two-step` after the
  email link, five tries, codes usable once.
- Session fix: the cookie is now renewed when the session slides (it used to
  expire 30 days after sign-in however often it was used). Sign out everywhere.
- Migration `0010_trial_two_step.sql` and the new `AUTH_ENCRYPTION_KEY`
  variable: see [AUTH-AND-BILLING.md](AUTH-AND-BILLING.md). `npm run
  account:acceptance` covers all of it and passes.
- Lane C files touched, for Leke's review: block dialog (locks), filter bar
  (locks), block card (blur), app bar (trial badge), account page (two-step card).

## 2026-10-15 · Buna (Lane B)

**SEC-27 · auth with magic links.** Built on `buna`. Supabase sends the link
and a six-digit code; the link uses the token-hash pattern and lands on
`/auth/confirm`, which signs in on a button press (mail scanners cannot use up
the token). The app keeps its own httpOnly session cookie, not Supabase's
JWT. `/account` signs in, shows the plan and signs out. Boards now belong to
the signed-in account; token boards are claimed on the first signed-in visit.
Migration `0009_accounts_billing.sql` (not yet applied to Supabase).

**SEC-28 · plans and Paddle billing.** Free, Pro, Team. Paddle.js checkout on
`/account`, signed webhooks at `/api/paddle/webhook` (idempotent, ordered),
customer portal for card, invoices and cancelling. Gates: Free has a daily
cap on opened blocks (`POST /api/views`) and no boards. **The gates stay off
until `PLAN_GATES=on`**, so staging keeps working for us.

- `npm run account:acceptance` (web/): 41 checks against a throwaway Postgres,
  a stand-in Supabase Auth and signed webhooks, all passing. Also driven in
  Chromium at 375px and 1280px against `next dev` (link on a second device,
  code, used link, gates, purchase, cancellation, sign out): all passing.
  WebKit (Safari's engine) not run: its download failed on this PC.
- Waiting on Ben: apply the migration; Supabase Site URL, custom SMTP and the
  two email templates; Paddle sandbox products, tokens and webhook; the Vercel
  variables. All listed in [AUTH-AND-BILLING.md](AUTH-AND-BILLING.md). The
  "done when" checks (real Safari, Chrome, a phone, a sandbox purchase and
  cancellation) need that setup.
- Contract: additive `Account`, `Plan`, `ViewCheck`, `GET /api/account`,
  `GET /api/boards`, `POST /api/views`. Raise in "Contracts v1".
- Lane C files touched, for Leke's review: `/account` and `/auth/confirm`
  pages, the account icon in the app bar, the limit panel in the block
  dialog, and the sign-in and plan gate messages in the boards components.
- Follow-up: Team seat invites.

**Ops · infrastructure.** [OPS.md](OPS.md) records what exists (Supabase,
DigitalOcean Spaces instead of R2, Vercel) and what is open (VPS, capped
Anthropic and Voyage keys). `ops/vps-setup.sh` sets up an Ubuntu VPS with
Playwright and the settings file outside the repo; `npm run hello-capture` is
the done-when check (capture, upload, read back). Not run yet: this PC has no
bucket key, and the VPS does not exist yet.

## 2026-10-01 · Leke (Lane C)

**SEC-47 · the app on the API.** In review as PR #15 (leke → main).

- With the API settings on, every page used to fetch one page of
  `/api/blocks` and `/api/stores` (60 rows) and treat it as the whole
  library: the wall showed 60 blocks and Flows counted 4 stores of 15.
- The wall now sends each query to `/api/blocks` and pages through the
  cursor; the sample JSON path still works for local development. Both sit
  behind one `WallSource` (`web/src/lib/load-blocks.ts`).
- `/api/blocks` gained `video` and `color` filters, facets for every filter
  and `nearMiss`, in one SQL pass that gives the same results as the browser
  code (checked on nine filter combinations). `GET /api/blocks/[id]` makes
  pasted `?open=` links work.
- A Store filter (`?host=`) on the wall. It also fixes the site profile's
  "See all N blocks" link, which was being ignored.
- `GET /api/sites` lists every store with its latest pages; Sites and Flows
  read it. Counts match the database.
- The M2 exit test passes against a local Postgres with the fixture
  manifests imported, at phone width.
- Waiting: a staging deployment, which needs the Vercel host (SEC-34,
  SEC-48). Staging sets `DATABASE_URL` and `NEXT_PUBLIC_BLOCKS_SRC`,
  `_STORES_SRC`, `_SITES_SRC` as in `web/.env.example`, and imports with
  `S3_PUBLIC_BASE_URL` so block images resolve.
- Waiting: a contract PR for `video`, `color`, `nearMiss`, comma-separated
  `vp` and `GET /api/sites`, to be raised in SEC-37 first. Lane B (Buna) to
  review the API changes in PR #15.
- Open question: on the API the flow view and the page viewer show full-page
  screenshots, not clickable blocks with markers as on the sample. Switching
  is small if wanted.

**SEC-25 · waitlist.** The `waitlist` table now exists in Supabase, with RLS
on and recorded in `sectionary_migrations` beside the earlier migrations, so
`npm run db:migrate` stays safe. Waiting: `DATABASE_URL` in Vercel (same step
as staging) so sign-ups save, and the domain (SEC-33).

**Housekeeping.** Stale uncommitted work from 2026-09-23 (an early
server-side block index) is parked on branch `wip/block-index-0923`. It is
superseded by PR #15 and can be deleted after that merges.
