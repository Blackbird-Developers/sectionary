# Pinning a version of an A/B test (AB-08, built in AB-09)

Before the crawler takes a picture of a chosen version of a store's test (AB-09),
the A/B test tracking brief asks two things of each testing tool: how a browser is
held in one version, and whether such a visit is left out of the store's results.
This is the answer for Intelligems, the only tool read so far.

It comes from Intelligems' public docs and from the script two library stores
served on 4 December 2026 (the same build on both: the copies the tests pass
fetched). Nothing was visited for this. Checked on 5 December 2026.

Whether the crawler may pin a version at all was the owner's question 4 in the
brief. Ben answered yes on 9 December 2026, and pinning is built (AB-09,
`npm run ab-capture -- --pin`, [How the crawler pins](#how-the-crawler-pins-ab-09)).
The block on the tool's reports is on in every capture, pinned or not
([Our ordinary captures](#our-ordinary-captures)).

## Intelligems

### Holding a browser in one version

- Open a page the test targets with `?ig-preview=<test id>&igTg=<version id>`.
  Both ids are in the configuration the tests pass already reads.
- `ig-preview` puts the browser in preview mode. The script keeps that in its
  session storage, so it ends with the browser session; every capture opens a new
  browser context, so it never carries over to the next one. `igTg` picks the
  version: the script keeps it too, then takes `igTg` out of the address.
- Intelligems documents these parameters for headless stores
  ([Preview your site](https://headless.intelligems.io/usage/preview-your-site)).
  The script ordinary Shopify stores load reads the same two. Intelligems' own
  Preview button opens the store with a preview widget instead
  ([Content Test QA Checklist](https://docs.intelligems.io/content-testing/content-test-qa-checklist)).
- Only ever the id of a live test. Given the id of a test still in preview, the
  same link shows work the store has not released.

### Is that visit left out of the results?

Yes, by Intelligems' own rules, and one guard of ours is on top.

- In preview mode, every page view the script reports is marked as preview
  (`preview: "true"`, sent to `https://api.intelligems.io/v3/track`).
- Intelligems' default filters are always on, and one of them is: "Visitors who
  open an experiment in Intelligems preview mode are excluded"
  ([Filters](https://docs.intelligems.io/analytics/experiment-analytics/filters)).
  Its order checks also drop an order whose visitor had preview mode open before
  ([Data Reconciliation](https://docs.intelligems.io/analytics/metric-definitions/data-reconciliation),
  a beta page).
- That happens on Intelligems' side, where we cannot see it. So nothing of the
  visit should reach Intelligems at all: every capture now blocks that tracking
  address ([below](#our-ordinary-captures)), a pinned one would too, and the
  preview mark is a second guard.

### What does not work, or must not be used

- `igTg` alone. It forces the version too, but the visit is not marked as
  preview, so it would count as an ordinary visitor in that version.
- Getting round the test's audience. In preview mode the audience rules
  (countries, devices) still apply, unless the store's team switches preview to
  "all traffic", which the script reads from its own storage and never from the
  address. A test aimed at Ireland and the UK stays out of reach of a crawler
  elsewhere: as the brief says, record the rule, do not pretend to be elsewhere.

### How the crawler pins (AB-09)

Only `ab-capture --pin` pins; the crawl never does, and the capture records
`abPin` in its settings. The code is `src/ab-pin.ts` (the rules, no browser) and
`src/ab-pin-visit.ts` (the visits); `src/capture-page.ts` calls it after each
width is captured as usual.

- **Which tests.** A live content test whose versions need the tool to show
  (one that only swaps classes is pictured on the captured page, with no visit,
  by `src/ab-versions.ts`), of two to four versions, never a price, shipping,
  offer, redirect, theme or template test, live both in the day's tests pass
  and in the configuration the captured page itself loaded. One pinned test a
  page.
- **Which page.** The first page the test's rules certainly take in: the
  store's home page, the pages Blimp captured before, a few product and
  collection pages from the store's catalogue when Blimp has none
  (`src/ab-capture.ts catalogPages`), then a page the rules name: exactly, by
  the start of its path ("contains /products/<handle>", "starts-with
  /pages/<handle>"), or a product by the end of its address ("ends-with
  <handle>" is `/products/<handle>`). A path rule given as a whole address is
  read as its path, and a rule of the tool's own with nothing in it says
  nothing. When a pinned try finds the test changes no block of its page, the
  next try goes to another page it runs on and that try is not one of the
  test's two; a test is tried on four pages at most (Ben, 9 December 2026,
  after the survey found nine stores whose change was not on the home page).
- **Audience.** A device rule picks the widths visited. Any other rule (a
  country, a country left out, anything else) is never got round: the test is
  written to the ledger as skipped, with the rule as the reason.
- **Limits.** Every version at each width it runs at, at most eight pinned
  visits a store a day, counted in the ledger's `visits` field
  (`data/ab-captures.jsonl`); about 90 seconds a visit at most. Each visit is a
  new browser with the capture's settings, the report guard, the pace and
  robots.txt of `src/polite.ts` on the full pinned address, and the block list.
- **One address.** `pinUrl()` makes every pinned address, always with both
  parameters, and refuses a test in preview. A page request that names a version
  without `ig-preview` is stopped before it leaves the browser.
- **Before a visit.** The tool's script the captured page loaded must still read
  `ig-preview` and `igTg` and still put a preview mark in its reports, or the
  test is not visited ("script changed").
- **During a visit.** The reports of the visit the guard stops must show a
  preview: at least one marked, every page view marked, none that says it is
  not a preview and none the guard could not read. Other kinds of report
  (consent, tracking events) never carry the mark and may go without it: on
  Gruns, 9 December 2026, the 3 page views of a pinned visit were marked and
  its 27 consent and tracking reports had no preview field at all, and none
  said "not a preview". `igTg` must be gone from the address, or the
  visit's reports must be marked as a preview, which the script does only for
  a version it read from the address (Ben, 9 December 2026: Aurabora's script
  leaves `igTg` where it is, and its reports were marked; the log says so).
  No preview bar may be left on the page. A bar by one of the names in
  `src/ab-tools.ts` is hidden; one that will not hide fails. When none by those
  names is there, something named like the bar ("intelligems", "preview",
  "ig-") that floats over the page (fixed, sticky or laid over it), that
  the capture's own page did not have, and that is named after the tool itself
  or spans at least half the screen's width is taken for a bar under a name we
  do not know, and fails too. A small button is the store's own: on Magic Mind,
  9 December 2026, a 90 by 90 chat button stopped every visit. A section in the page's flow never counts: on
  Gruns, 9 December 2026, it was the buy box the test changes, which only
  one version shows and which carries a name like the tool's. No bar at all is clean: the first real
  run (9 December 2026) found none on the stores it visited, and Ben chose
  that. The bar is looked for again just before the pictures, for one that
  arrives late. Every block picture also makes fixed bars outside the block
  transparent. If any check fails, pinning stops for the rest of the run, for
  every store, and the log and ledger say why. A test it stops before any
  visit gets its try back (Ben, 9 December 2026): it can be asked for again
  the same day, and does not use up one of its two tries. A version that ends on another
  page is not pictured.
- **A bar that would not go.** When a bar is left on the page, the run also
  ends with a flag (Ben, 9 December 2026: "flag it so we know that it failed
  to remove the bar"): a warning on the Crawler workflow run's page, and at the
  end of the log what on the page may be the bar, the likeliest first, with a
  selector for each. Read only: nothing more is visited. The bar's selector
  then goes to the next run as `ab-capture --pin --preview-bar "<selector>"`,
  and into `PREVIEW_WIDGET_SELECTORS` in `src/ab-tools.ts` so later runs know
  it. Never name a store's own bar or header there: it would be hidden from
  the pictures.
- **Reports not marked.** When some of a visit's reports do not say preview,
  the run ends with a flag too (Ben, 9 December 2026, after Ilia: 3 of 6
  reports not marked): a warning on the run's page, and at the end of the log
  every report of that visit, in the order the guard stopped it, with what it
  says about preview and whether it stopped the visit (marked; no preview
  field, allowed; or STOPS: a page view with no preview mark, says it is not a
  preview, not readable, no body, no kind of event named), its address without
  the query, which layer stopped it, its content type, its size and the kinds
  of event it names. Never its body. "Says it is not a preview" means the tool
  counted the visit as a shopper's.
- **A survey.** `ab-capture --survey` (Ben, 9 December 2026: one run that
  shows every problem at once, instead of one a run) visits every pinned test
  not pictured yet, a test tried today or given up too, and runs every check
  of every visit without stopping at a failed one: every version is visited,
  and once all were seen, which blocks would be pictured. It ends with a table
  (a notice on the run's page, then each page, each visit PASS or FAIL with
  every check that failed, the reports in one line, what may be a bar, and how
  often each check failed). Nothing is kept: no picture, no version. Its ledger
  lines say `survey` and are never tries; their visits and pages still count
  against the store's day (eight pinned visits, two pages, a page visited
  again that day not counted twice). The guard stops every report as always,
  so no survey visit counts in a store's test.
- **A survey's pictures.** Every block of the page (up to 30, those that read
  differently from the capture first) is pictured in each version, in a survey
  and in a pinned run alike, version 1's twice at least five seconds apart, and
  once every version was seen the pictures are compared pixel by pixel with
  version 1's (`src/ab-pixels.ts`; Ben, 9 December 2026, after the survey found
  nine stores whose test changed no block by the reading). The reading of a
  block (its text, its pictures' addresses, the colours and fonts of its
  headings, buttons and links) misses a size, spacing, a border, a background
  picture or a photo swapped under the same address; the pictures do not. Each
  test gets a "pictures" row: a block looks different on screen and the reading
  saw no change, the reading saw it too, only a block that changes on its own
  (a slideshow, a countdown) differs, or no block looks different, so the
  change is not on this page or not shown until someone does something (a menu,
  the cart, a pop-up). The row names the blocks that differ (at most six), how
  much of each picture and where, and the end of the table counts the tests by
  verdict. A survey's pictures are never kept, and the people in them are not
  blurred.
- **Which blocks.** The blocks of the pinned page are matched to the capture's
  (same type, nearest place), and each is read as it looks: its text with any
  clock's digits masked, its pictures by file name, its style. Blocks that
  differ between versions and hold what the test says it changes are pictured
  (at most two); what another live test changes is left out. With no hint and
  more than three blocks changing, or when the version the capture shows cannot
  be told, the test is left alone rather than guessed. The version the capture
  was dealt is marked `captured` only when exactly one version looks like it,
  and its picture is a copy of the capture's own.
- **Which blocks, by their pictures.** When the reading finds no block the
  test changes, the blocks are chosen by their pictures (`src/ab-pixels.ts`
  `choosePictured`; Ben, 9 December 2026: Alya's badge, Aurabora's banner
  height and Magic Mind's stars, which the reading missed). A block is chosen
  when a version's picture looks different from version 1's, it does not change
  on its own (version 1's two pictures look the same, or the versions differ in
  size and version 1's size holds), it holds nothing another live test changes
  (and what the test says it changes, when it says), and the capture's own
  picture looks like one version's, so a slideshow stilled on another slide in
  each visit is never taken for the test. At most two, the same rules as the
  reading's for more than three. Every version's picture is its own visit's.
  When none is chosen, the note adds why, and a test whose reading saw no
  change is still sent to another page.
- **Tests whose versions are other pages.** A redirect, a template or a theme
  test changes no block: each version is another page (`src/ab-page-versions.ts`,
  Ben, 9 December 2026). With `--pin`, such a test is asked for on the page it
  runs on (a redirect's "from" page, the home page for its theme or the home
  page's template, the page its rules name for any other template),
  and after each width of that capture every version's page is opened by its
  own address (the page itself, the redirect's destination, the page with
  Shopify's `?view=<template>`, or with Shopify's theme preview), each in a
  fresh browser with the testing tool's script kept off the page: no preview
  link, no version dealt, nothing reported, and no check of the tool's to make.
  Its first screen is pictured, with the people blurred, into the manifest's
  `abPages` (`docs/CONTRACTS.md`). The importer files each as a version picture
  of the page's first block at its width (`ab_version_shots`), so Blimp shows
  it wherever it shows version pictures, under the same rules. robots.txt and the block list hold for every
  address, and when one version's address is left out, no page of the test is
  visited: Shopify's own robots.txt leaves out theme previews, so a theme test
  is pictured only where a store allows them. Only the store's own addresses
  (its host, its subdomains, the host its home page lands on); a page that
  answers with an error or sends the browser on is not pictured. A template is
  pictured on the home page for the home page's template, and for a page or
  product template on the first page of its kind its rules name exactly: for a
  test on chosen products, the first of them whose page the tests pass found
  in the store's product list (`src/ab-products.ts`, cocofloss, 14 December
  2026). Otherwise it is not pictured. The visits count against the store's eight a day, and one such test a
  page, on a page with no pinned test. Never in a survey.
- **People blurred.** Reviewers' names and photos, faces in testimonial and
  gallery sections and embedded posts are blurred in a pinned page before its
  pictures, exactly as in the capture's own (`src/people-blur.ts`,
  `docs/SHOPPER-DATA.md`). The blur comes after the blocks are read, so it never
  changes which version a block shows.

`npm run ab-pin-check` checks all of this end to end, on a local store with a
fake Intelligems script, with no network.

### Reviewing tests by hand (/review/ab)

On 10 December 2026 the first real pinning run pictured 12 of 74 live tests.
Most of the rest failed because the crawler could not tell where the change
shows: a cart drawer, a text the store fills in later, styles only, another
page. Ben chose a simpler way: a person looks first.

Review → **A/B tests** (`/review/ab`, staff only) lists every live test of the
stores we have, store by store. Each test says in short what it changes (the
version's description, else its changes in our words), where it runs, and links
to see each version: the tool's preview link on the test's page, a redirect's
own pages or a theme's preview. A template test's links are the tool's preview
link too, on the home page for its template or on the page its rules name (a
chosen product's): a plain `?view=` link is undone by the tool's script, which
keeps the visitor in the version it dealt them, so both links showed one page
(cocofloss, 14 December 2026). Price, shipping and
offer tests show greyed out and are never pictured. The reviewer answers **Can
picture** (the page, and where on it in their own words), **Can't picture** (no
visible change, only in the cart or checkout, needs a login, something else) or
**Skip**.

Answers are kept in `ab_test_reviews` (migration 0043), every one with who and
when; the newest not taken back is the test's answer. The page reads the tests
through the view `ab_tests_review`, which, unlike `ab_tests_shown`, carries the
tool's ids (the preview links need them) and the tests' names: only the staff
page and its route read it. Code: `web/src/lib/ab-review.ts` (links, wording,
checks), `web/src/server/ab-review-store.ts` (reads and writes),
`web/src/app/api/reviews/ab/route.ts`, `web/src/components/ab-review-board.tsx`.

Tests that stop are kept under **Finished** with their answers and pictures
(migration 0045), and never opened with a preview link again.

#### Picturing the "Can picture" answers

`npm run ab-asked -- --out <file>` (platform) writes the newest answer of each
live test where it is "Can picture", and `npm run ab-capture -- --asked <file>`
pictures only those tests, each on the page its answer gives
(`src/ab-capture-plan.ts` planAsked):

- The page is asked for on the store's own host (an answer given on
  actandacre.co.uk is asked for on actandacre.com, the same store), without the
  tool's preview parameters.
- A test whose versions need the tool is pinned as above; one whose versions
  are classes is captured plainly. The answer's words, a few at a time ("95%
  would recommend"), are hints to which block is the test's, beside the test's
  own (holdsHint). Copying a few words that show in the changed part helps most.
- A test whose versions are other pages (a redirect) is pictured page by page,
  as with `--pin` (`src/ab-page-versions.ts`), from the page the test runs on,
  whatever page the answer gave. Its visits count as pinned visits.
- An answer gets its own tries on its page: two, once a day, counted from when
  it was given, even where guessing had given up. Changing the answer starts
  afresh. A try that a failed safety check cut short is not counted against
  the answer. The store's pages and pinned visits for the day are shared with every
  other run, and the audience rules are never got round.
- A failed safety check still stops pinning for the rest of the run; the tests
  it kept from being visited get their try back (notReallyTried).

The review starts this by itself, now or in the night (docs/CRAWLER-AWS.md,
"A/B pictures"). By hand, in AWS: `ab-asked --out ../data/ab-tests/asked.json && ab-capture --asked data/ab-tests/asked.json && ab-broken && ab-outcomes`,
then the `image-process` and `import` it prints for the pages it kept.

Next: the learner reads the answers and their words.

#### The card, the part and the pictures (14 Dec 2026)

Ben asked for a review that is clearer and that lets him show the crawler where
the change is. Each card now has a plain label (Redirect, Whole pages, Page
change, Nothing visible), and "Can picture" asks three things:

1. **The page.** The test's own page when it names one; otherwise the store's
   pages Blimp has, product pages first when the test points there, or another
   page by its address. Never the home page standing in for every page.
2. **The part (optional).** The page's parts as Blimp captured them, web or
   mobile, top to bottom: the reviewer clicks the one that changes. The server
   keeps it by its place (`ab_test_reviews.part`, migration 0049): the section's
   id when the store gives one, its type, its order and where it starts (never
   its words), from Blimp's own part, never from the browser. The crawler
   finds it again by the id, else the same type nearest the same place at the
   width it was clicked at (`src/ab-pin-visit.ts` placeOfPart), pictures it
   first on every visit and chooses it, whatever the reading says.
3. **Pictures (optional).** Up to two screenshots of each version, pasted,
   dropped or picked. They go through the web app
   (`POST /api/reviews/ab/pictures`: PNG, JPEG or WebP by their bytes, at most
   5 MB) to the private bucket `sectionary-ab-pictures-944851228389`, listed in
   `ab_review_pictures`; staff see them through `/api/reviews/ab/pictures/<id>`.
   With `ANTHROPIC_API_KEY` (in AWS: `CRAWLER_ANTHROPIC` on) the crawler fetches
   them and Claude (`src/ab-claude.ts`) finds the part from them when none was
   clicked and nothing reads as changed, and checks Blimp's pictures of each
   version show what the reviewer's do. On "no-match" nothing is kept.
   `--no-claude` turns this off. Claude is asked only about answered tests that
   have pictures.

Each ledger line of an asked run names the answer (`answer`) and Claude's check
(`check`). `npm run ab-outcomes` (platform) keeps them in `ab_answer_runs`, once
each, and the card shows the newest: waiting, pictured, or missed with the
reason in plain words, **Fix it** and **Try again**. The piles are To answer,
Waiting, Missed, Pictured, Can't picture, All live and Finished.

Before the first use, once, in CloudShell: `bash ops/aws/ab-pictures-setup.sh --check`,
then without `--check`. It makes the bucket and lets the web app's task role
put and read pictures, and the crawler's read them.

#### Tests that cannot show (broken on the store)

A text or image edit names the part of the page it changes by CSS selectors,
and a text edit names the text it looks for there. When the store changes its
page after the test was made, the selectors can match nothing, and then the
test changes nothing: the tool still splits its shoppers, but every one sees
the same page. A new theme does this, because Shopify gives every section a new
id. actandacre's three "New - Bullet Points" tests aimed at
`#ia-block-template--19339902287971__...`, a section id of the store's September
theme, and its November and December themes renamed it. A person looking for the
change found none (Ben, 11 Dec 2026).

With `--pin`, the capture looks for those parts on the page it has just
captured, at each width, before any pinned visit (`src/ab-targets.ts`):

- Where every part of every version is missing, that width gets no pinned
  visit, and the capture says "the part of the page the test changes is not on
  it". The ledger line keeps what was found (`target`: a key of what the test
  aims at, and `gone` when it was missing at every width captured).
- Only what can be told for sure counts. A test with a script, styles, a
  redirect, or an edit that hides or removes something is never called broken.
  A text edit's part counts as there when its old text or its new text is (the
  capture is dealt a version like any shopper). A selector the browser cannot
  read leaves the part unknown.
- A broken test's looks are not tries, so it is never given up for them. It is
  left alone for 7 days (`AB_TARGET_RECHECK_DAYS`), or until the store edits it
  (the key changes), then looked for again (`brokenFor`).
- `npm run ab-broken -- --ledger ../data/ab-captures.jsonl` (platform) turns the
  newest finding of each live test into Blimp's own answer on /review/ab:
  "Can't picture", signed Blimp, saying the part could not be found. It never
  goes over a person's "Can picture". When a later look finds the part, it takes
  back its own answer.

A part that only appears once something is pressed (a cart drawer, say) is not
on the captured page either, so the answer says Blimp could not find the part,
and a person who can see the change presses Change.

## Our ordinary captures

Intelligems' script has its own bot check, and it knows only Google's crawlers
(Googlebot, AdsBot-Google, Storebot-Google): for them the script switches itself
off. Our crawler says it is SectionaryBot, which is not on that list. So when it
captures a page with a live Intelligems test, the script deals its browser a
version and, unless stopped, reports the page view like any visitor's: one
visitor per width, per page, per capture, the cart photo included (the cart's list of blocked hosts,
`config/analytics-hosts.txt`, does not have Intelligems). Intelligems says bots
are left out on its side but not how it recognises one
([Filters](https://docs.intelligems.io/analytics/experiment-analytics/filters)),
so we cannot count on that.

One page view without a purchase moves a test's numbers very little, but the
brief treats skewing a store's test as a real harm. So since 5 December 2026
every capture blocks those reports (`src/ab-guard.ts`, on the browser of the
capture, of the clips try-out and of the infrastructure smoke test; the address
is in `src/ab-tools.ts`). The script still loads and still deals the browser a
version, so the pictures show what a visitor sees; only its reports of the visit
never leave the browser. Two layers do it:

- Chromium's own list of blocked addresses, put on every page as it opens. Once
  a page has it, the browser stops a report before any route sees it, also as
  the page navigates away. Intelligems' real script (the saved copy, run on a
  local page behind a proxy that refuses everything) tried to report three page
  views; this list stopped all three, whether the capture went on to another page or
  just closed. Without the guard, all three left the browser.
- A route on the whole context, for what a page sends before its list is in
  place, in its first moments. A route alone is not enough: a beacon sent as the
  page navigates away (a redirect test's page can do that) got past it 4 times
  in 15, and never past both.

`npm run ab-versions-check` checks both layers, with no network. The bot page
says so (`docs/bot-page.md`). Another tool's report address joins the list when
its reader is written (AB-13).

## Still open

- The preview widget's markup. The selectors in `src/ab-tools.ts` are a careful
  guess, not checked on a real preview page. On 9 December 2026 the first real
  run (Everlane, The Body Shop) found no preview bar at all with these links:
  the flag listed only the stores' own announcement bar and header. Whether
  Intelligems ever draws one on a storefront for an outside visitor is not
  known; if it does under another name, the check above flags it.

For Intelligems to answer:

- Whether its bot filter recognises SectionaryBot.
- Whether a preview visitor is left out of visitor counts as well as of
  conversions and orders. The docs say "excluded" and no more.
- Whether it minds an outside party using the preview parameters on a store's
  site. Preview is meant for the store's own team: Intelligems reads a preview
  visitor as probably one of the store's employees. This belongs with the
  owner's question 4.

## Other tools

Not checked. Each needs the same two answers before AB-09 uses it (AB-13 picks
the next tools).
