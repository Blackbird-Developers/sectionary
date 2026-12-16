# Sectionary (codename)

A reference library for real websites and online stores, cut into **blocks**
(hero, featured collection, buy box, reviews, FAQ, cart…) at desktop and phone
width, with the platform, theme and apps behind each store detected
automatically. Mobbin for storefronts, at block level, at scale.

Live preview: https://sectionary-pink.vercel.app

## Start here

| If you want to know | Read |
|---|---|
| Who does what, the milestones, how we avoid collisions | [docs/TEAM-PLAN.md](docs/TEAM-PLAN.md) |
| Branches, pull requests, setup, the rules | [CONTRIBUTING.md](CONTRIBUTING.md) |
| The shapes that cross lanes and how to change them | [docs/CONTRACTS.md](docs/CONTRACTS.md) |
| What we are building and why | [docs/PLAN.md](docs/PLAN.md) |
| The name question | [docs/NAMES.md](docs/NAMES.md) |
| Sign-in, plans and Paddle billing | [docs/AUTH-AND-BILLING.md](docs/AUTH-AND-BILLING.md) |
| Infrastructure accounts and the crawler VPS | [docs/OPS.md](docs/OPS.md) |
| Blimp's own model: its training data, scores, versions and rollback | [docs/AI.md](docs/AI.md) |

Work is tracked on the private Next Level space **SEC**. Three lanes: Capture
(`src/`, Ben), Platform (`platform/` and the API routes, Buna), Web (`web/`,
Leke).

## Layout

```
src/crawl.ts          the crawl worker: works through the queue unattended (npm run crawl)
src/sample-seeds.ts   picks a varied set of stores for a pilot run
src/prune-seeds.ts    holds back the validated rows that are not stores (npm run prune-seeds)
src/review-sheets.ts  contact sheets for reviewing a crawl by eye
src/queue.ts          the crawl queue, one SQLite file: data/queue.sqlite
src/capture-page.ts   captures one page: both viewports, screenshots, manifest
src/capture.ts        one-off capture CLI for a single store or URL
src/page-script.ts    runs inside the page: block detection, platform/app detection, links
src/discover.ts       which pages to capture: Shopify's JSON feeds, or the home page's links
src/polite.ts         polite-crawler rules: bot UA, robots.txt, pacing, block list
src/polite-check.ts   22 checks for the rules above (npm run polite-check)
src/ab-pass.ts        the A/B tests pass: each store's home page and testing tool, two requests (npm run ab-pass)
src/ab-intelligems.ts reads Intelligems' configuration into tests; ab-observe.ts, ab-tools.ts and ab-describe.ts beside it
src/ab-versions.ts    during a capture, our own picture of each version of a test the page holds (npm run ab-versions-check)
src/ab-guard.ts       in every capture, a testing tool's reports of the visit are blocked (npm run ab-versions-check)
src/ab-capture.ts     after the pass, captures once a page where a new test runs, so its versions are pictured (npm run ab-capture)
src/ab-capture-plan.ts  which pages for which tests, and what came of a capture; the ledger's lines
src/ab-pin.ts         with ab-capture --pin, which tests may be pinned and which blocks a version changes (docs/AB-PINNING.md)
src/ab-pin-visit.ts   the pinned visits: each version opened with the tool's preview link, checked, pictured (npm run ab-pin-check)
src/harvest.ts        seed harvester: finds and ranks the stores to capture
src/build-index.ts    folds manifests into data/index.js for the local viewer
scripts/serve.js      local viewer server (npm run viewer -> http://localhost:4321)
scripts/export-sample.mjs  exports captured blocks into web/public/sample
viewer/index.html     local viewer for what was captured
config/               blocklist.txt (opt-outs), own-sites.txt (our stores), not-stores.txt (judged by eye), list-pages.txt
seeds/                stores.validated.csv (the list we capture), stores.heldback.csv (not stores, with reasons), candidates.csv (everything found)
docs/bot-page.md      copy for the /bot page
web/                  the Next.js app (Vercel: https://sectionary-pink.vercel.app)
data/                 capture output, Tranco list (git-ignored)
```

## Setup (Windows, C: drive nearly full)

```powershell
cd D:\dev\sectionary
$env:npm_config_cache="D:\dev\_claude-tmp\npm-cache"; $env:TEMP="D:\dev\_claude-tmp\temp"; $env:TMP="D:\dev\_claude-tmp\temp"
npm install
```

`playwright` is pinned to 1.58.0 because Chromium 1208 is already installed
in `%LOCALAPPDATA%\ms-playwright`. Secrets go in `.env` (git-ignored):
`FIRECRAWL_API_KEY` for the harvester's search source.

## Commands

| Command | What it does |
|---|---|
| `npm run harvest` | Builds `seeds/stores.csv`: stores from ecomm.design's API, stores.gallery and catalog.cool sitemaps, industry searches and hand-picked articles, ranked by Tranco traffic rank, alive and shop-like only. Merges with the previous run. Flags: `--limit 1000`, `--sources ecomm,gallery,catalog,search,lists`, `--no-live`, `--fresh`. |
| `npm run polite-check` | Verifies robots parsing, block list, pacing and a live robots.txt. |
| `npm run wall-check` | Verifies that bot walls and geo-blocks are recognised and that normal pages are not mistaken for one. Offline. |
| `npm run capture -- myzoobox.com --discover` | Captures a store: pages found through Shopify's JSON, desktop + mobile, full page + every block, platform/theme/apps, manifests. Robots and pacing enforced; skips logged in `data/crawl-log.jsonl`. |
| `npm run capture -- --seeds seeds/phase0.txt --discover` | Same for a seed list. |
| `npm run crawl -- --seed seeds/stores.validated.csv --limit 50` | Puts the top 50 stores in the queue and captures them, three stores at a time. See "The crawl worker" below. |
| `npm run crawl` | Carries on with whatever is still queued (after a stop, a crash or a reboot). |
| `npm run crawl -- --report` | Progress, failure reasons, disk use and time left. Safe while a crawl is running. |
| `npm run crawl -- --stop` | Asks a running crawl to finish its pages and stop cleanly. |
| `npm run image-process -- data` | Every page under the folder (all of `data`, a store or one page) to S3: its pictures as WebP with thumbnails, its clips, and an `images.json` beside its manifest for the importer. A page already done is skipped: its `images.json` is at least as new as its manifest and lists everything the manifest names. So a run after a crawl or a retake does only the new pages, and those that failed before. Add `--force` to do every page again (after changing `IMAGE_SLICE_HEIGHT`, say). Writes `data/images/_audit-<time>.json` and exits 1 if anything failed. |
| `npm run prune-seeds` | Holds back the rows of `seeds/stores.validated.csv` that are not stores (see "Seed quality" below) and writes them to `seeds/stores.heldback.csv` with the reason. `-- --dry` previews. Follow with `npm run export-stores`. |
| `npm run sample-seeds -- --n 50` | Picks a varied set of stores for a pilot run into `seeds/pilot-50.csv`: Shopify capped at half, every other platform represented, industries rotated, clear store evidence first. Same input, same output. |
| `npm run review-sheets` | Contact sheets of a crawl in `data/_review/`: the top of each store's home, product and collection page, desktop and mobile. The fast way to spot consent dialogs, popups, bot walls and geo-blocks. |
| `npm run ab-pass -- --seed data/ab-tests/library.csv` | The A/B tests pass: for each store, its home page and, when that page loads a testing tool we can read (Intelligems), the tool's configuration. Two requests per store, at most once a day, through `src/polite.ts`. Writes `data/ab-tests/<day>.jsonl`; a store already in today's file is skipped. `--hosts a.com,b.com` for a few stores, `--limit`, `--parallel 4`. See "The A/B tests pass" below. |
| `npm run ab-capture` | After the day's tests pass: for each live test whose versions the capture can picture (`src/ab-versions.ts`) and that no capture has pictured yet, captures a page it runs on once, as the crawl does, so no test's versions are missed between two crawls. Two pages a store a day, forty a run; a test is tried twice at most and never again once pictured (`data/ab-captures.jsonl`). A capture that pictured nothing is thrown away; one that did replaces the page's last capture, which moves to `data-archive/`. Takes the crawl's lock. Ends with the `image-process` and `import` commands for the pages it kept. `-- --dry-run` shows the plan and visits nothing; `--pass`, `--hosts`, `--limit`, and the crawl's `--styles`/`--clips` flags. `--pin` also pictures tests whose versions need the testing tool: after each width is captured, the page is opened once per version with the tool's preview link, marked as a preview so the store's results leave it out (one such test a page, at most eight pinned visits a store a day, counted in the ledger's `visits`; a test with a country or other audience rule is skipped, the rule written as the reason; a test is tried on the page its rules name, also loosely ("contains /products/<handle>"), or on product and collection pages from the store's catalogue, and a try that found nothing on its page sends the next to another page, four pages at most; one failed safety check stops pinning for the rest of the run, and a test it stopped before any visit gets its try back). A preview bar that could not be removed is flagged at the end of the run, with what on the page may be the bar; `--preview-bar "<selector>"` names it for the next run. `--survey` runs every check of every pinned visit without stopping at a failed one and ends with a table of them all, with each test's versions compared picture by picture (whether the test changes something on screen the reading of the blocks misses); it keeps nothing and spends no try. The crawl never pins. See `docs/AB-PINNING.md`. |
| `npm run ab-pin-check` | Checks pinned versions (`src/ab-pin-visit.ts`) end to end through the capture, on a local store with a fake Intelligems script and no network: both versions pictured with the preview widget hidden, the preview mark read from each kind of report, a script that ignores `ig-preview` stops pinning for the run, a script without the parameters gets no pinned visit, a version that opens another page or a test for phones only, another test dealt again, a preview bar by an unknown name flagged and then hidden once named, no bar at all pictured as clean beside the store's own `ig-feed`, a named bar that will not hide flagged, a bar that arrives late caught just before the pictures, consent and tracking reports with no preview field beside marked page views pictured, a page view with no preview mark stopping pinning with every report listed, a reviewer's name and photo blurred in a pinned picture as in the capture's own, both parameters on every pinned page, and nothing leaving the browser (a local proxy that refuses everything but the fake store). |
| `npm run ab-versions-check` | Checks the capture's A/B versions step (`src/ab-versions.ts`) on local pages in Chromium, with no network: both versions pictured, the page put back, no request made, a late popup kept out of the pictures, and the tests it must leave alone. Also that a testing tool's reports of the visit never leave the browser (`src/ab-guard.ts`): as the page loads, once it is up, and as it navigates away, measured at a local proxy that refuses everything. |
| `npm run viewer` | Serves the local viewer at http://localhost:4321. |
| `node scripts/export-sample.mjs myzoobox.com` | Copies captured blocks into `web/public/sample` for the web app. |
| `cd web && npm run dev` | The web app locally (http://localhost:3000). `vercel deploy --prod --yes` deploys it. |

## The crawl worker

`npm run crawl` is the unattended capture run. It runs in AWS too, from
GitHub, with the same commands and nothing on a computer:
[docs/CRAWLER-AWS.md](docs/CRAWLER-AWS.md). The queue is one file,
`data/queue.sqlite` (the SQLite built into Node, nothing to install), so the
capture lane needs no database server.

For each store it captures the home page, then picks two collection pages, two
product pages and the cart. The pages a store features on its own home page
come first (they are the merchandised ones). On Shopify the JSON feeds fill
the gaps, fullest non-empty collections first, because the top of the feed is
often an empty or internal collection. Pages of one store go one at a time;
`--parallel 3` (default) is how many stores run side by side.

What it is built to survive:

- **A crash, a kill, a reboot.** Run `npm run crawl` again. Stores that were
  mid-capture go back in line, and pages already captured are not captured
  twice. The page list chosen for a store is remembered, so a resume captures
  the same pages.
- **A page that hangs.** Each viewport of each page has a hard limit of 150
  seconds. The page is recorded as failed and the run moves on.
- **A browser that dies.** A new one is started and the page is tried again.
- **Throttling and flaky sites.** A store whose home page fails for a passing
  reason (429, 5xx, timeout, robots.txt unreachable) cools off for five minutes
  and gets one more try (`--retry-delay`, `--max-attempts`). A bot wall (403)
  or a dead domain is marked failed straight away.
- **Two runs at once.** `data/crawl.lock` holds the running process id. A
  second crawl refuses to start, because two crawls from one IP get both
  throttled. A lock left by a killed run is detected and taken over.

Stopping: Ctrl+C once (the pages in flight finish, the stores go back to the
queue), or `npm run crawl -- --stop` from another terminal. `--retry-failed`
puts failed and partial stores back in line; `--hosts a.com,b.com --recapture`
starts the named stores over, every page afresh, and moves their old captures
to `data-archive/` (outside `data/`, because the importer reads every
manifest under the folder it is given). Every page is logged to
`data/crawl-log.jsonl`, and each run ends by writing `data/crawl-report.md`.

Store states: `pending`, `running`, `done` (every page captured), `partial`
(some pages or one viewport failed), `failed`, `skipped` (robots.txt or the
block list said no, or the store sits behind Shopify's password page).

Walls are recognised, never worked around. A human check ("press and hold"),
an access-denied page or a geo-block usually answers "200 OK" and would pass
for a captured page. `detectWall` in `src/page-script.ts` knows their wording
(`npm run wall-check` tests it offline), and the page fails with a reason such
as `wall:human-check: "Please verify you are a human..."`. A page that loads
but has nothing to cut into blocks fails the same way, with the page's own
words as the reason (`no-content: "..."`), and its files are removed so they
cannot be imported. robots.txt that does not answer is a hiccup, not a "no":
it gets a second try, and if that fails the store ends `partial`.

Known gap: on stores with free-form addresses (most Magento, Salesforce and
custom builds) the home page's links cannot be told apart by their address, so
only the home page is captured. The report counts those stores. Each home page
also saves its links (`links.json`), so better discovery can be re-run later
without visiting the store again.

## How a page is cut into blocks

`collectBlocks` in `src/page-script.ts` runs inside the page. It tries three
ways and trusts none of them blindly:

1. **Shopify's own section markers** (`.shopify-section`).
2. **Tags and page-builder classes**: `header`, `footer`, `section`, Elementor
   and Webflow section classes.
3. **The page's flow**: starting at the body, take the full-width rows, and
   keep descending into anything taller than about two screens.

Each way is scored by **how much of the page's height it covers with
block-sized pieces**. The first way that covers at least 60% wins (markers
beat tags, tags beat flow); otherwise the best cover wins. The score exists
because a way can "work" and still miss nearly everything: farrow-ball.com has
a header and a footer tag and 16 plain rows in between (14% covered), and
jbhifi.com.au marks only its header and footer as Shopify sections (8%).

Details that matter:

- An element's own height cannot be trusted. store.dji.com's `main` claims one
  screen while its content runs for eight, so the cutter measures how far the
  content extends.
- A child counts as a row only if it is at least half the screen wide, so
  side-by-side columns never split their parent. A product grid stays one
  block however tall it is.
- Pinned and absolutely placed elements are overlays, not rows, except a
  header laid over the hero (wide, short, at the top). A sticky layer as tall
  as the screen is a pinned backdrop (anker.com's video stages), not a row:
  its picture would only repeat its neighbours.
- Blocks with nothing to look at are dropped: no words, no media, no
  background picture. Page builders space their rows with empty strips and
  reserve scroll room with empty full-screen boxes.
- The header has a safety net. A pinned header often sits in a zero-height
  wrapper that no walk through the rows reaches (zwift.com), so if no chosen
  block is or contains the header, it is looked up near the top and added.
- The walk from the body always makes its first cut, however short the page
  (amydiener.com is under two screens and used to come out as its footer).
- A block's label comes from the block itself. What a split wrapper says about
  itself is passed down as `<type>-part`; the body's classes never are
  (WordPress puts `wp-custom-logo` there).
- The manifest records which way won (`strategy`: `shopify-sections`,
  `semantic`, `flow`, with `+refine` when something tall was split).

**Nothing floats on a block's picture.** While one block is photographed,
everything pinned to the screen that is not part of it is hidden and then put
back: sticky headers, chat bubbles, discount tabs, location dialogs and their
backdrops. The sticky header still gets a clean shot of its own. The full-page
picture hides the same things but keeps a header pinned to the top, because
that is part of the design. Pinned elements are looked for twice, at the top
and further down, because many headers only become pinned after scrolling.
Hidden by making them transparent, which moves nothing on the page and which
no child element can override. Never clicked. A pinned layer as large as the
screen that sits behind the content (a video backdrop) is left alone.

Before a block is photographed the capture waits up to three seconds for the
pictures inside it, because lazy images only start loading once the block is
on screen.

Both widths are captured at 2x sharpness (desktop 2,880 pixels wide, phone
780), JPEG quality 88. The manifest's sizes stay in CSS pixels (1440 and 390).
A very tall page is cut off at the JPEG limit of 65,535 pixels, which at 2x is
32,500 CSS pixels.

To judge the result by eye: `npm run review-sheets -- --blocks` shows every
block a page was cut into, in order (`--type product`, `--viewport mobile`,
`--stores-per-sheet 3`). Measured on 21 September 2026 on the home pages of 24
non-Shopify stores: 198 blocks, 8 bad (4%). Known leftovers: a heading that
is its own row becomes its own block, a very tall section that cannot be
split stays one giant block, and a store whose content never loads for the
crawler (shop.swatch.com) yields blank blocks.

## Seed quality

The validator judged pages by their words, and publishers, agencies and
software vendors that run a shop plugin have the same words as a store
(labusinessjournal.com, feedonomics.com and chargeflow.io all passed). Weak
store evidence alone proves nothing the other way: Nike, Gap, Wayfair and
Ulta score "weak" because their pages are built with JavaScript. So the
judgement is by eye, written down in `config/not-stores.txt` with a reason
per host, and `npm run prune-seeds` applies it together with three automatic
cases: hijacked domains (gambling or news spam), "coming soon" pages with no
store evidence, and domains that forward to a marketplace or a domain seller.
Held rows go to `seeds/stores.heldback.csv`; removing a host from the list
lets it back in on the next run. On 22 Sep 2026: 1,005 rows, 968 kept, 37
held.

The better judge is the capture itself: a store where the crawler finds no
product page with a price and an add-to-cart button is not a store. That
check runs after the full capture (SEC-49).

## The A/B tests pass

Records which A/B tests the library's stores are running (A/B test tracking
brief). The block viewer shows them: an "A/B testing" badge at the top right
of a block whose store runs a test, and an "A/B test" panel with the versions,
who sees them and for how long, within the brief's display rules (never price,
shipping or offer tests). The store's page has an "A/B tests" tab: how the
store tests (tests seen, how many went live each quarter, how long one
typically runs, what they change and where), then every test it has run on a
timeline, live first, each with its versions side by side and a way into the
block it changes. The "A/B tests" page (`/tests`) lists the tests of every
store in the library, live now or ended lately, under what they test most by
page and by block, filtered by industry, platform, kind of page, block and
type; the wall's "A/B test" filter finds the blocks themselves, those a live
test changes or an ended one changed. Once a test has ended, our next capture of
its pages shows which version the store kept ("Shipped version B" or "Kept
the original", an observation, never a result), and a block that shows the
shipped version says so. Agents get the same list from the MCP tool
`blimp_list_ab_tests` (`docs/MCP.md`). A signed-in account can follow a store
(Follow, on its page) and hear when it starts or ends a test: the "A/B tests"
page's Following tab, a dot on the nav, and an email weekly or daily
(`npm run follow-emails` in `web/` makes it; nothing sends it yet, see
`docs/OPS.md`). One day's run, from the repository root:

```
cd platform && npm run ab-library && cd ..             # data/ab-tests/library.csv: library stores, less block list and take-downs
npm run ab-pass -- --seed data/ab-tests/library.csv    # data/ab-tests/<day>.jsonl, one line per store
npm run ab-capture -- --pin                            # a page of each new test captured once, pinned versions too; prints the steps for what it kept
npm run image-process -- data/<store>/<page>           # each page ab-capture kept: its pictures, as after a crawl
cd platform && npm run ab-import && npm run ab-report  # into the database, then the numbers
npm run ab-describe                                    # (still in platform/) what each new version does, in plain words (Claude)
npm run import -- ../data/<store>/<page> --run "ab-capture <day>"   # (still in platform/) each page kept; it waits in Incoming
```

What a page is, when its address does not say ("About us", "Landing page"), is
in `web/src/lib/page-names.ts`. `npm run name-pages -- --dry-run` (in
`platform/`) lists the pages only Claude can name and the price; without
`--dry-run` it names them.

The pass makes two plain requests per store and nothing else: no browser, so
nothing on the page runs and the visit never takes part in a store's test.
It reads Intelligems only for now; the report counts the other tools it
finds, to choose the next reader. A test is `ended` only after three passes in
a row without it. Secrets are stripped from every configuration before it is
written, and nothing is recorded for a store on the block list. The shapes are
in `docs/CONTRACTS.md` ("A/B test observations").

A picture of a version the page does not hold itself would need the testing
tool to hold our browser in that version. How Intelligems does that, and
whether such a visit is left out of a store's results, is in
`docs/AB-PINNING.md` (AB-08). None of that is built.

Every capture blocks a testing tool's reports of its visit (`src/ab-guard.ts`,
Intelligems' only for now), so a capture is not counted as a visitor in a
store's test: Intelligems' own bot check knows only Google's crawlers. Its
script still loads and deals our browser a version, so the pictures show what a
visitor sees. Why two layers, and what was measured: `docs/AB-PINNING.md`.

The capture adds our own picture of each version where it can
(`src/ab-versions.ts`). When a page holds every version of a live content test
and each version is only classes on `<html>` or `<body>` (Intelligems class
swaps, such as Sisterly's headline test), the capture shows each version in
its own browser after the block pictures, pictures each block that changes,
and puts the page back. No second visit, no request and nothing pressed, so the
store's test is not touched. The panel shows the pictures under each version.
A test whose versions need the tool's own code is left alone there, as are
other tools for now. `--no-ab-versions` on `capture` or `crawl` turns it off.

Those tests are pictured only by `npm run ab-capture -- --pin` (AB-09, the
owner's yes of 9 December 2026). After each width of the capture, the page is
opened once per version with Intelligems' preview link, in a fresh browser
whose reports of the visit are blocked as in every capture, and the tool marks
the visit as a preview, so the store's results leave it out. Only the blocks
the test changes are pictured, at most two (by how they read, or by their
pictures when the reading sees no change), and the test is left alone when
that cannot be told. A test whose versions are other pages (a redirect, the
home page's template, a theme) is pictured whole: each version's page, opened
by its own address with the tool kept off, its first screen into `abPages`. One such test a page, at most eight pinned visits a store
a day; a test meant only for some countries is skipped, never got round. The
tool's script is checked before each test, and every visit is checked as it
runs (its reports marked as a preview, `igTg` gone or the reports marked, no preview bar left; a page
with no bar at all is clean): one failure stops pinning for the rest of the
run, and the tests it stops before their visit keep their try. A preview bar
it could not remove is flagged at the end of the run, with what on the page may
be the bar, so its selector can be given to the next run (`--preview-bar`).
Reports that do not show a preview are flagged the same way, each listed with
why: every page view must say preview; consent and tracking reports, which never
carry the mark, may go without it. `ab-capture --survey` runs every check of
every pinned visit without stopping and lists them all at the end, keeping
nothing and spending no try, so one run shows every problem at once. Why and
how: `docs/AB-PINNING.md`.

A test can start and end between two crawls of its store, so the day's run
does not wait for the crawl: after the pass, `npm run ab-capture` captures a
page where each new test runs (the home page first, then the pages Blimp
already has, then a page the test's own rules name), once, until its versions
are pictured. The block panel keeps those pictures for good: a block shows the
pictures of its own capture, else those of the newest earlier capture of its
page that has them, with the day they were made ("Pictured by Blimp on …,
while the test was live"), after the page is captured again and after the test
is over. An ended test pictured on a page stays listed on that page's blocks;
any other ended test is listed for 180 days.

## Why the crawler scripts go through `scripts/with-dns-pool.mjs`

Node resolves host names on a pool of four threads. A crawler that meets a few
dead domains (each lookup hanging for about ten seconds) blocks that pool, and
every other request then times out looking like "robots unreachable". The
launcher starts `tsx` with `UV_THREADPOOL_SIZE=64`, which has to happen before
the process starts. `npm run validate`, `harvest`, `capture` and `ab-pass` use it; if you
run `tsx` directly, export the variable first.

## Crawler conduct

Every third-party request identifies as `SectionaryBot/<version>` (appended to
the real browser UA), honours robots.txt, keeps to one navigation per second
per host or the site's Crawl-delay, and skips anything in
`config/blocklist.txt`. Only the stores in `config/own-sites.txt` (ours) bypass
robots. Never add a third-party site there.

Cookie consent dialogs are hidden with a style rule, never clicked: a bot
cannot give consent, so none is recorded. Newsletter popups are closed, never
submitted. A 403 is a "no": the store is marked failed and not retried.
