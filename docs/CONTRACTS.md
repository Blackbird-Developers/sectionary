# Contracts

The three shapes that cross lanes. Everything else is private to a lane and
can change freely. The types live in `web/src/contracts/`; this page explains
them and the rules for changing them.

| Contract | File | Written by | Read by | Sample |
|---|---|---|---|---|
| Capture manifest | `manifest.ts` | Lane A, one `manifest.json` per captured page | Lane B importer | `fixtures/manifests/` |
| Items | `block.ts`, `store.ts` | Lane B API (sample JSON today) | Lane C screens | `web/public/sample/*.json` |
| HTTP API | `api.ts` | Lane B | Lane C | `fixtures/api/*.json` |
| Design profiles and benchmarks | `design.ts` | Lane B jobs (`profile-sites`, `benchmarks`) | Lane C API, MCP server | built from `fixtures/manifests/myzoobox.com` |
| A/B test observations | `ab-tests.ts` | Lane A tests pass (`ab-pass`), one JSON line per store per day | Lane B importer (`ab-import`) | `fixtures/ab-tests/observations.jsonl` |
| Watch captures (proposed) | `watch-capture.ts` | Lane A Watch capture entry point, one per weekly look | Lane B weekly job (`watch-run`) | `fixtures/watch/capture/` |

## Rules

1. **Propose before you change.** Say what you need in the board task
   "Contracts v1", then open a PR that touches only `web/src/contracts/`,
   `docs/CONTRACTS.md` and the fixtures. Label it `contract`. All three lanes
   review it.
2. **Inside a milestone, contracts only grow.** Adding an optional field is
   fine. Renaming, removing, or changing the meaning of a field waits for a
   milestone boundary and bumps `CONTRACT_VERSION` in `api.ts`.
3. **Fixtures move with the contract.** A contract PR updates the fixtures in
   the same commit, so the other lanes can adapt against real examples.
4. **The compiler guards the manifest.** `src/contract-check.ts` fails
   `npm run typecheck` if the crawler's output stops matching `manifest.ts`.
   Change the contract first, then the crawler.
5. **Contract files are pure types.** No imports from Next.js, Node or any
   library, and `manifest.ts` has no imports at all, because the crawler
   type-checks it under a stricter module resolution.

## The capture manifest

Lane A writes `data/<host>/<page-slug>/manifest.json` next to the images:

```
data/myzoobox.com/home/
  manifest.json
  desktop.jpg            full page at 1440px, 2x (2880 pixels wide)
  mobile.jpg             full page at 390px, 2x
  blocks/d-02-hero.jpg   d = desktop, m = mobile; index; type hint
  blocks/d-02-hero.mp4   optional: a clip of a block that moves by itself (see "Moments and clips")
  moments/d-menu-open-after.jpg   optional: a moment's before or after frame (see "Moments and clips")
  versions/d-02-6606d517-1.jpg    optional: one version of a store's A/B test, pictured by us (see "A/B test observations")
```

- `site`: host, origin, detected platform, theme (`name`, `schema_name`,
  `schema_version` on Shopify), page builder, apps, currency, locale.
- `page`: url, `type` (home, collection, product, cart, article, page, other),
  slug, `capturedAt` (ISO), title, description, canonical, og image, h1.
- `viewports.desktop` / `.mobile`: either the full-page file with its height
  and the segmentation strategy used, or an `error`.
- `blocks[]`: one entry per block per viewport, with `file` relative to the
  manifest's folder (null if that screenshot failed), position, size, type
  hint, headline, first 2,000 characters of text (the API serves the first 400), counts of buttons, images and
  videos, and the background colour.

The importer should treat `host + page.url + capturedAt` as the identity of a
capture, and keep every capture: history is a feature.

Two things real stores do, both visible in the fixtures:

- `site.host` is the store's identity and the folder name. `site.origin` and
  `page.url` can sit on another host, because stores redirect to `www.` or to
  a regional address (`stance.eu.com` serves its pages from `de.stance.com`).
  Group by `site.host`, never by the URL's host.
- Only pages worth importing have a manifest. Bot walls, geo-blocks, empty
  pages and password pages fail in the crawler and leave no manifest behind,
  so the importer needs no junk filter. A home page folder may also hold a
  `links.json` (the crawler's own notes); ignore it.

### Fixtures for the importer

`fixtures/manifests/` holds real manifests from the 50-store pilot, chosen by
`scripts/make-fixtures.mjs`: the four My ZOO Box pages that have been there
from the start (tests may name them), one store per platform (three for
Shopify, for theme variety) with its home, a product and a collection page,
and real examples of each awkward case. `fixtures/manifests/index.json` lists
every fixture with its platform, page type and what it shows
(`edge:redirected-host`, `edge:region-in-path`, `edge:platform-unknown`,
`edge:no-theme-info`, `edge:block-without-image`, `edge:viewport-failed`).
An importer that loads every entry of that index without special cases passes
the M1 exit test. Images are not part of the fixtures.

### Design metadata (additive, SEC-31)

Three optional fields carry measured design data for the MCP server. They are
present only on captures made with `--styles`; older captures lack them and
every reader must treat them as missing (`null`), never estimate them.

- `blocks[].style` (`BlockStyle`): the block's text styles (at most 8, with
  their share of characters), background, text colours, accent, contrast pass
  share, layout (columns, media side, width, padding, alignment), corner radius,
  shadows, imagery and commerce facts.
- `blocks[].outline` (`OutlineNode[]`): the block's contents top to bottom,
  depth 3, at most 40 nodes, repeats collapsed into a `count`.
- `pageStyles.desktop` / `.mobile` (`PageStyles`): the page's type scale,
  heading distribution, palette roles, button variants, shape, spacing,
  density, component counts and accessibility signals. `partial: true` means
  the measuring budget ran out.

**Measurements, never source.** These fields hold names, sizes, colours,
counts and short labels. They never hold HTML, CSS, class names, inline
styles, font files or URLs to them (`docs/bot-page.md`). The existing `tag`,
`id` and `classes` on a block stay in the manifest for the importer and are
never served through the MCP.

Budget: the three fields add at most 20 KB per viewport, measured as compact
JSON (no indentation; the crawler writes manifests indented, which adds about
half again). The myzoobox.com product page adds 12.7 KB on desktop.

### Design profiles and benchmarks (additive, SEC-31)

Built by the platform from the design metadata above, never by the crawler.
Types in `web/src/contracts/design.ts`.

- `StoreDesignProfile` (L3), stored in `sites.design_profile` by
  `npm run profile-sites`: the store's heading, body and UI families, type
  scale, heading system per level (sizes per viewport, weight, case, and how
  many distinct sizes a level takes across pages), merged palette with the
  accent named, primary and secondary buttons, shape, spacing, layout habits,
  consistency counts and accessibility signals, plus `summary`: a
  DESIGN.md-style paragraph from a fixed template, no AI call. Built from the
  latest capture with page styles of each page type; stores without one keep
  a null profile.
- `Benchmark` (L4), rows of the `benchmarks` table, rebuilt by
  `npm run benchmarks`: per industry (or `all`), page type (or `all`)
  and viewport, each numeric metric's quartiles and each categorical metric's
  shares, always with `n`, the stores measured. Rows under
  `MIN_BENCHMARK_N` (10) are not stored.
- **Accessibility signals are signals, not an audit.** A store's own
  (`StoreDesignProfile.accessibility`, `PageStyles.accessibility`) are
  served to signed-in accounts and MCP keys only; benchmarks across stores
  are public.

The importer runs `profile-sites` then `benchmarks` after every import. They
remain available as standalone repair/rebuild commands. Run `embed` explicitly
afterward because it calls a paid external service.

### Design data API (additive, SEC-31)

Brief section 8. Shapes in `api.ts`, real responses in `fixtures/api/`
(written by `npm run mcp:eval -- --write-fixtures` in `web/`, which also
checks that each endpoint gives the same numbers as the MCP tool beside it).

| Endpoint | Out | Same data as | Fixture |
|---|---|---|---|
| `GET /api/blocks/[id]` | `BlockDetail`: the `Block` plus tagger output, `style`, `outline`, `capturedAt` | `blimp_get_block` | `block.detail.json` |
| `GET /api/sites/[host]/design` | `SiteDesign` | `blimp_get_store_design` | `site.design.json` |
| `GET /api/benchmarks?industry=&page=&vp=&metric=` | `BenchmarksResponse` | `blimp_get_benchmark` | `benchmarks.json` |
| `GET /api/taxonomy` | `Taxonomy` | `blimp_list_taxonomy` | `taxonomy.json` |

- `Block` itself does not change: style and outline are on the detail
  endpoint only, so the wall's list payload does not grow.
- Missing is null: tagger fields until a block is tagged, `style` and
  `outline` for captures made before design metadata, `design` (with
  `note`) for stores without such a capture.
- `SiteDesign.design.accessibility` is null for signed-out requests, with
  `accessibilityNote`; signed in, it is filled and the response is
  `private, no-store`.
- Unknown `industry`, `page` or `metric` on `/api/benchmarks` is 400
  `INVALID`, naming the closest valid values. `items` is empty when fewer
  than `minN` stores were measured; `stores` says how many have the page.

When images move to object storage (SEC-9) the key layout will be
`sites/<host>/<capturedAt>/<viewport>/<nn>-<type>.webp` and the manifest gains
an optional `assetBase`. That is an additive change.

### How a page was captured (additive)

`capture` (`ManifestCapture`) on the manifest says how the crawler took the
page: `crawler` (name and version, as in its user agent), `commit` (its git
commit, short, or `CRAWLER_COMMIT` when the copy that ran has no git; null
when neither says) and `options`, the crawler's own option names and their
values for this page, after any were switched off for it (moments on someone
else's store, say). Where files went, the robots lane and a cart's cookies are
not in it. Manifests written before it lack it, and readers treat it as
missing. The importer keeps it as `captures.settings` (migration 0029), and the
review learner reads it beside each decision on the capture, so a cause that a
crawler change fixed can be told from one that stayed. `CONTRACT_VERSION`
stays 1.

`capture.recipe` (optional) is the recipe the crawler was given for the page,
a page retake's or its store's (below). It is absent when the crawler had
none, so a capture made as always says nothing new.

### Recipes and retake plans (additive)

A recipe (`CaptureRecipe`) says what the crawler does differently for a store
or a page. Every field is optional, and an empty recipe changes nothing:

| Field | What the crawler does |
|---|---|
| `settleMs` | waits this much longer (ms, at most 20,000) after the page loads, and half as much again after scrolling |
| `scroll: "slow"` | scrolls down in smaller steps with longer pauses, twice |
| `imageWaitMs` | waits up to this long (ms, at most 20,000) for each block's pictures |
| `recheckOverlays` | closes popups and looks for floating layers again before every block's shot |
| `hide` | hides these CSS selectors (at most 20, each at most 200 characters, with no `{`, `}`, `;`, `<`, `@` or comments) |
| `hideAt` | one page only: places (`HidePoint`: viewport, `x` as a fraction of the width, `y` in CSS pixels) where people marked a popup or a banner; the layer floating there is hidden, never the page's own content |
| `cut` | cuts the page this way (`CutWay`: `shopify-sections`, `semantic` or `flow`) when that finds blocks, the usual choice otherwise |
| `minHeight` | the thinnest block in CSS pixels (40 to 400; 80 without a recipe) |

The crawler has no database, so recipes reach it in two files, both
`{ version: 1, madeAt, … }`:

- A retake plan (`RetakePlan`), written by `npm run retakes -- --plan FILE`
  (platform) and read by `npm run crawl -- --retakes FILE`. Its `pages`
  (`RetakePlanPage`) are captured one by one, not store by store: `host`,
  `url`, `pageType`, `platform`, `attempt` (1 for the first try at the page,
  then 2 after one that did not work), `why` in words, the `recipe`, and the
  page retakes (`block_reviews` ids) the try answers. The platform records
  each try and its recipe on those retakes (`block_reviews.attempt` and
  `.recipe`, migration 0030). A home page's try that also looks for new pages
  (a site retake's reach) carries `explore` (`more`, `landing` or `whole`),
  `known` (the store's page addresses, never captured again) and
  `knownTemplates` (its collection and product pages' templates, as
  `shopify:<id>` from the section ids its blocks keep), so the crawler takes
  no new collection or product built on one of them (src/discover.ts). On a
  store whose pages name no template the crawler compares how the new pages are
  built, with each other and with a few of the `known` ones, read again as HTML.
- A recipe book (`RecipeBook`), written by `npm run recipes -- --out FILE` and
  read by `npm run crawl -- --recipes FILE`: each store's recipe for every page
  (`pageType` null) and per page type, the page type's on top. It never holds
  `hideAt`: places belong to one page's retake.

The crawler checks both files field by field against these limits and leaves
out what does not check out (src/recipe.ts); it reads nothing of the platform
but these types. A store's recipes are kept in `capture_recipes` (migration
0030): set by a person (`npm run recipes -- --set`), or kept from a retake
that worked, when its capture is approved. `CONTRACT_VERSION` stays 1.

## Items

`Block` and `Store` are what the web app renders. Today they come from
`web/public/sample/blocks.json` and `stores.json`; from M2 they come from the
API. The shapes are identical on purpose, so switching is two environment
variables (`web/src/lib/data-source.ts`).

`Block.src` may be a path or an absolute URL. The web app resolves paths
against its asset base. `Block.w` and `Block.h` are CSS pixels and must be
present: the wall reserves the block's aspect ratio before the image loads.

## HTTP API v1

- `GET /api/blocks` with `BlocksQuery` returns `BlocksResponse`.
- `GET /api/stores` with `StoresQuery` returns `StoresResponse`.
- `GET /api/sites/[host]` returns `SiteProfile`.

A page's optional `name` (`SiteProfile.pages`) and a block's optional
`pageName` say what the page is when its type is only `page` or `other`, or
when a person has named it: `about`, `how-it-works`, `faq`, `legal` and so on.
The list is `PAGE_NAMES` in `web/src/lib/page-names.ts`. Both are absent when
nobody knows more than the type. `type` and `pageType` are unchanged, and the
`page` filter goes by them.

Public lists are cached for a minute (`max-age=60, s-maxage=60`) and never
served older than that.

Cursor pagination everywhere (`Page<T>`): an opaque `cursor` in, `nextCursor`
or null out, plus `total`. Multi-value filters are comma-separated
(`platform=shopify,woocommerce`). Errors are `{ error, code? }` with a fitting
HTTP status. `facets` on `/api/blocks` carries `platform`, `theme` and `app`
counts; each facet is counted under every other active filter, so choosing an
app still shows what the other apps would give.

## Boards, time machine and briefs (additive, M3)

All additive: no existing field changed, `CONTRACT_VERSION` stays 1. Shapes in
`api.ts`, real responses in `fixtures/api/`.

| Endpoint | In | Out | Fixture |
|---|---|---|---|
| `POST /api/boards` | `BoardCreate` | `BoardCreated` (201) | `board.created.json` |
| `GET /api/boards/[id]` | `x-board-token` | `Board` | `board.json` |
| `PATCH /api/boards/[id]` | `x-board-token`, `BoardPatch` | `Board` | |
| `DELETE /api/boards/[id]` | `x-board-token` | 204 | |
| `POST /api/boards/[id]/items` | `x-board-token`, `BoardItemAdd` | `Board` | |
| `PATCH /api/boards/[id]/items/[key]` | `x-board-token`, `{ note }` | `Board` | |
| `DELETE /api/boards/[id]/items/[key]` | `x-board-token` | `Board` | |
| `GET /api/share/[slug]` | | `SharedBoard`, or 404 while sharing is off | `share.json` |
| `GET /api/blocks/[id]/history` | | `BlockHistory` | `block.history.json` |
| `GET /api/blocks/[id]/tests` | | `BlockTests` (see "A/B test observations") | `block.tests.json` |
| `GET /api/sites/[host]/tests` | | `SiteTests` (see "A/B test observations") | `site.tests.json` |
| `GET /api/tests` | `status`, `industry`, `platform`, `page`, `block`, `type`, `offset` | `LibraryTests` (see "A/B test observations") | `tests.json` |
| `GET /api/follows` | session | `Follows` (see "Following stores") | `follows.json` |
| `PATCH /api/follows` | session, `{ email }` | `{ email }` | |
| `PUT /api/follows/[host]` | session | `FollowState` | |
| `DELETE /api/follows/[host]` | session | `FollowState` | |
| `GET /api/alerts` | session; `count=1` | `Alerts`, or `{ unread }` | `alerts.json` |
| `POST /api/alerts/seen` | session | `{ seenAt }` | |
| `POST /api/emails/unsubscribe` | `u`, `t` (the email's link) | 200, or 303 to the page | |
| `POST /api/brief` | `BriefRequest` | streamed `text/plain` (Markdown) | |

- **Boards before accounts.** Until auth (SEC-27) a board belongs to whoever
  holds its edit token. `POST /api/boards` returns it once; the web app keeps
  it in the browser and sends it as `x-board-token`. Only its SHA-256 is
  stored. A wrong or missing token is 403. When accounts arrive, a signed-in
  user claims a board by presenting its token.
- **Share links.** `shareSlug` exists from creation; `/b/<slug>` and
  `/api/share/<slug>` serve the board only while `shared` is true. Turning
  sharing off and on again keeps the same link. `SharedBoard` has no ids and no
  tokens.
- **Reordering** sends the full list of item keys: `PATCH { order: [...] }`.
- **Saved library and saved sites (migration 16).** A board has a `kind`:
  `folder` (every board before, and still the default) or `library`, the
  account's one Saved list. `POST /api/boards { kind: "library" }` returns that
  list, making it when there is none. An item is a block or a whole site:
  `kind: "site"` items have `blockId: null`, `host` and `site` (the `Store`).
  `POST .../items` takes `{ blockId }` or `{ host }`; the item routes take the
  item's key, a block id or a host. Share links (`SharedBoard`) carry blocks
  only for now. Old clients see no change on boards that hold only blocks.
- **Time machine.** Every capture of the block's page, newest first. `block`
  is the best match in that capture (same viewport and type, nearest index
  and position), null when the page had no such block. `fullPage` is derived
  from the capture's block keys; it is only as right as the image key layout
  (see the note on keys below). The history fixture comes from a test database
  with a seeded older capture, so its dates and changes are made up.
- **Briefs.** `target` is `claude-code`, `cursor` or `designer`. The server
  looks the block up itself (database, or the sample JSON when there is no
  database) and never trusts a block sent by the browser. With
  `ANTHROPIC_API_KEY` set, Claude writes it from the screenshot and metadata;
  without it, `x-brief-source: template` and the brief is assembled from
  metadata alone.

Image keys and history: the importer derives keys from each capture's folder
path, without `capturedAt`. If a recapture is written to the same folder as
the previous one, both captures point at the same image and the time machine
compares identical pictures. The layout in the manifest section below
(`sites/<host>/<capturedAt>/...`) avoids that.

## Moments and clips (additive)

Two optional additions to the capture manifest and to `Block`, from the
moments brief and the video-sections brief (17 Nov 2026). The crawler writes
them only when asked (`--moments`, `--clips`). A capture without them is
exactly what it is today: no `moments` key and no `moment`, `motionHint` or
`clip` field. `CONTRACT_VERSION` stays 1. The shapes are in `manifest.ts` and
`block.ts`.

**Moments** are what a store does when a shopper uses it: the first-visit
popup, the open menu, a sticky add-to-cart bar, a changed product option, a
quick view, the answer to an add to cart, the cart drawer (`MomentKind`).

- `moments[]` on the manifest holds one `ManifestMoment` per moment and
  viewport: what the crawler did (`trigger`), up to three `frames` (`before`,
  `after`, `panel`), for an add to cart the `response` (drawer, modal, toast,
  redirect, inline or none), `confidence` and `ms`. Only
  `confidence: "high"` is for display; `low` is kept to tune detection.
- The panel a moment reveals is also written as an ordinary block with
  `moment` set. Its `typeHint` is `popup`, `menu`, `sticky-add-to-cart`,
  `quick-view`, `cart-drawer` or `add-to-cart-<response>`. It continues the
  viewport's block indexes, with at most six per viewport, so the image
  pipeline, importer, tagger and wall take it as they are. `panelRef` names
  that block, and the `panel` frame points at the same image (one file,
  referenced twice).
- `before` and `after` are screen-sized shots, saved as
  `moments/<d|m>-<kind>-<role>.jpg`. `variant-change` has no panel: it is a
  before and after pair.

**Clips** are 3 to 8 second silent loops of blocks that move by themselves:
background video, slideshows that play on their own, scrolling text and
animation (`MotionKind`). The crawler's own browser records them in the same
visit, before animations are switched off for the screenshots. The store's
video files are never downloaded. The page is slowed down while it is
recorded and the clip is sped back up, so it plays at the page's real speed
(src/time-warp.ts). With `--sliders`, a slideshow that only moves when pressed
gets a clip too: after the screenshots, the crawler presses the slideshow's
own next arrow (or its dots, or scrolls it) three times while recording. Its
`clip.kind` is `carousel`; nothing else in the contract changes.

With `--product`, on product pages, three interactions are recorded after
everything else (src/product-clips.ts). The photo gallery's thumbnails are
clicked, and the clip (`carousel`) goes on the product block when it has none
yet. Two new ordinary blocks may be added, continuing the viewport's block
indexes after any moment panels: `product-options` (the option pickers, its
clip showing two other choices being made) and `size-guide` (the panel the
size guide opens, its clip showing it appear). Both clips are kind
`animation`. The importer, API and player take them as they are.

- `motionHint` on a block says why the crawler looked at it. It is present
  whenever the crawler looked, even when nothing was recorded (most
  slideshows do not play on their own).
- `clip` on a block is the recording: `file` (an MP4 next to the block's
  image, null when recording or encoding failed), its pixel size (at most
  1080 wide on desktop, 780 on a phone), `durationMs`, `bytes` and the `rect`
  of the block that was recorded. The block's screenshot is the clip's poster.

`Block`, the API's item, gains `moment` (the kind, on a panel block) and
`clip` (`{ kind, src, w, h, ms, rect? }`, where `src` resolves like the
image's `src` and `rect` is the recorded part of the block in CSS pixels from
its top-left corner, `{ x, y, w, h }`; absent means the whole block). The web
app draws the clip over exactly that part of the screenshot.

Examples, written by hand until the crawler writes real ones:
`fixtures/manifests/myzoobox.com/products-zoologist-club-sibling-kit-easy-reader-3-month-plan`
has four desktop moments (a sticky add-to-cart bar, an option change, an add
to cart answered by a drawer, and the drawer itself) and their two panel
blocks. `fixtures/manifests/myzoobox.com/home` has a clip on the hero at
each width. `index.json` marks them `example:moments` and `example:clip`.
Re-running `scripts/make-fixtures.mjs` replaces them.

These come later, with the work that needs them:

- `_moment` in `src/contract-check.ts`, with the crawler's moment type;
- the database columns and importer (Lane B);
- `moment` and `motion` filters on `GET /api/blocks`;
- the cards, viewer and flows (Lane C).

## A/B test observations (additive)

From the A/B test tracking brief (AB-01 to AB-05). The tests pass
(`src/ab-pass.ts`) reads each store's home page and, when that page loads a
testing tool we can read, the tool's configuration file: two requests through
`src/polite.ts`, and, only when a test runs on chosen products, up to two pages
of the store's public product list (`src/ab-products.ts`), nothing else. Such a
test's `product` page rule then becomes a `path` rule equal to each chosen
product's page (`/products/<handle>`); a test none of whose products the list
names keeps its `product` rule. It writes one `AbObservation` per store per
day, as a line of `data/ab-tests/<YYYY-MM-DD>.jsonl` (UTC day). The importer
(`platform/src/ab-import.ts`) turns the lines into the `ab_observations`,
`ab_experiments` and `ab_variations` tables (migration 0033). A new file and
new tables; the additions to the manifest and the API are below, and
`CONTRACT_VERSION` stays 1. The shapes are in `ab-tests.ts`.

- `status` says what the pass found: `ok` (a configuration was read, and
  `reading` holds it), `unreadable` (a tool is on the page but its
  configuration was not read: no reader for that tool yet, or its script not
  found), `no-tool` (the page loads none of the tools in `AbToolName`),
  `refused` (`src/polite.ts` said no, robots.txt for example; `reason` says
  which) or `error` (the page or the script failed; `reason` in a few words,
  such as `page answered 423`). `no-tool` never means "runs no tests":
  server-side tests are invisible to us.
- `toolsSeen` lists every testing tool the page loads, read or not, so the
  report can say which tool is worth a reader next.
- `reading` is one tool's configuration: `build` (the tool's own build
  number, when it gives one), `scriptUrl`, `configHash` (SHA-256 of the
  configuration as canonical JSON), `config` (the configuration itself, every
  key or token in it replaced by `[redacted]`), `experiments` and `traces`.
- `experiments` are the tests live or in preview. `type` is `content`,
  `price`, `shipping`, `offer`, `redirect`, `theme` or `unknown`, from the
  tool's own markers, and `toolType` keeps the tool's own words. `pages` are
  `AbPageRule`s (`{ on, match, value }`), `audience` the countries in and out,
  devices and any other rule in words, and `variations` each have a name,
  `control`, a `share` of traffic in percent and the `changes` that could be
  read (`AbChange`: a class added to `<html>`, text replaced, an image
  swapped, a redirect, and so on).
- `traces` are tests the configuration only names (left in an exclusion
  group): paused, finished or never started. The importer records them as
  `paused-or-unknown` and nothing more.

The importer keeps every pass as a row, and the configuration only when its
hash changed since the last one kept for the store. An experiment gets a first
and a last seen (live or in preview) and becomes `ended` after `ENDED_AFTER`
(3) passes in a row without it, each one able to tell: a pass that read the
tool's configuration, or that found no trace of the tool on the page. A store
on the block list, or with a take-down request that was not rejected, has no
rows: they are deleted at the start of every import and its lines skipped.

What the web app shows: the raw `config` and the tools' ids never. The web
app's database role reads no row of the A/B tables (RLS on, no policy) and
cannot read the `config` column at all. It reads the view `ab_tests_shown`
(migration 0033), which lets through only content, redirect and theme tests
that were live for shoppers (`first_live_at`), live or ended, with no price,
shipping or offer change in any variation, of stores without a take-down
request; and of those, never the tool's ids, the experiment's own name or the
configuration. Price tests are not shown until the legal read; shipping and
offer tests wait for the owner (`HELD_BACK` in `src/ab-describe.ts`).

`GET /api/blocks/[id]/tests` (additive, in `api.ts`) answers `BlockTests`:
the store's shown tests seen from one block, for the block viewer's badge and
its "A/B test" panel. `badge` is `{ state: "live" | "ended", where }` when the
store runs a live test anywhere, or an ended one ran on this block or its
page, `{ state: "shipped", where: "block" }` when the block shows the version
a store shipped once a test ended (below; a live test of the block itself
still comes first), and null otherwise (then nothing is listed). The tests
listed are the store's live ones, the ended ones for 180 days
(`ENDED_LISTED_DAYS`) and, for good, an ended one we pictured on the block's
page (those first). Each `AbTestShown` says
`where` it is (`block`: the block holds a text the test changes, or we
pictured the test's versions on it; `page`: the test's page rules take in the
block's page; `store`: elsewhere), our own `title`, its pages and audience in
plain words (countries and devices; any other audience rule only counted), the
days it was seen live, the variations with their shares, what each changes
(the text swapped, or a sentence of ours: never a class name, selector,
address or script) and its `picture` (below), `captured`, the variation
our capture shows, when the capture recorded it or the block's text tells,
and `picturedAt` (additive), the time of the capture the pictures come from
when that is not the block's own.
`tests` is null for a plan without the `ab-tests` feature (Pro and Team for
now: the brief's open question 3); signed-out viewers get 401, as for opening
a block. The matching and the cutting down are `web/src/lib/ab-tests.ts`; the
fixture is Sisterly's test seen from its home-page hero, with the pictures of
both versions.

### Pictures of each version

Phase 2 of the brief: our own picture of each version, never the store's or
the tool's. Where a page holds every version of a live content test and each
version is nothing but classes on `<html>` or `<body>` (Intelligems class
swaps, such as Sisterly's headline test), the capture shows each version in
its own browser after the block pictures, takes a picture of each block that
changes, and puts the page back as the tool left it (`src/ab-versions.ts`).
No second visit and no request: the tool's script is the one the page loaded,
kept by the browser, and none of the tool's code runs again.
`--no-ab-versions` turns the step off. A test whose versions need the tool's
own code is pictured the other way, and only when asked for (AB-09,
`ab-capture --pin`): the page is opened once per version with the tool's
preview link, marked as a preview so the store's results leave the visit out
(`docs/AB-PINNING.md`), and the blocks of the capture that the version changes
are pictured. Both ways write the same fields, below. Other tools wait for
AB-08.

- `abVersions[]` on the manifest (additive) holds one `ManifestAbVersion` per
  picture: the tool's `experimentId` and `variationId` (never shown), the
  `viewport` and `ref` of the block pictured, `captured` (the capture's own
  pictures show this version), `file` (`versions/<d|m>-<NN>-<test>-<n>.jpg`:
  the block's index, eight hex characters of a hash of the test's id, the
  version's place from 1; null when the picture failed, with `error`), its
  size in CSS pixels and the block's text in that version (up to 400
  characters). At most two tests, four versions each and two blocks a test
  changes, per page and viewport. `_abVersion` in `src/contract-check.ts`
  keeps the crawler's type a `ManifestAbVersion`.
- The image pipeline encodes them like block pictures (WebP, `_thumb.webp`,
  blurhash) and lists them in `images.json`. The importer writes
  `ab_version_shots` (migration 0033), one row per picture, keyed by the
  block and the tool's ids, and replaces them whenever the capture is
  imported again.
- The web app reads them only through the view `ab_version_shots_shown`,
  which keeps a picture only when `ab_tests_shown` lets its test through and
  gives our ids (`test_id`, `variation_id`), never the tool's. Each of
  `ab_tests_shown`'s variations carries our `id` for that.
- `AbVariationShown.picture` (additive) is `{ src, thumb, width, height }`
  (image pixels; `src` and `thumb` resolve like a block's `src`) or null. The
  pictures come from the capture the viewed block belongs to, in its
  viewport: of the block itself when the test changes it, otherwise of the
  first block of the page it changes. `captured` then comes from the capture's
  record, which beats reading the block's text, and the test is named from the
  pictured block's headline, so it has one name on every block of the page.
  When the block's own capture has no picture of a test, they come from the
  newest approved capture of the same page, at the same width, that has them
  (with `picturedAt`), so what Blimp pictured while a test was live stays after
  the page is captured again and after the test is over. "Of the block itself"
  then means the block of that capture that stands for this one, found as the
  time machine finds it (same type, nearest index, nearest position), and
  `captured` comes only from the block's own capture.
- `npm run ab-capture`, after the day's pass, makes sure a live test gets
  such pictures even when no crawl comes by while it runs: for each test whose
  versions it can picture and no capture has, it captures a page the test runs
  on, once (two pages a store a day, a test tried twice at most), and keeps the
  capture only when it pictured a version (`src/ab-capture.ts`, its plan in
  `src/ab-capture-plan.ts`, its tries in `data/ab-captures.jsonl`). Its
  captures are ordinary manifests: the image pipeline and the importer take
  them as they are, and they wait in Incoming like any other. With `--pin` it
  also pictures, by pinning, a test whose versions need the tool (AB-09,
  `docs/AB-PINNING.md`): a ledger line then carries the pinned visits made
  for the test (`visits`), and a test whose audience rule the crawler never
  gets round is written down as `skipped`, with the rule as the reason.

### Pages of a redirect or template test (additive)

A test that sends visitors to another address, or shows another template or
theme of the page, changes no block of the capture: what changes is the whole
page. `ab-capture --pin` pictures it another way (AB-09, Ben, 9 December 2026):
each version's page is opened by its own address (the redirect's destination,
the page with `?view=<template>`, the page with Shopify's theme preview), in a
browser of the crawler's own with the testing tool's script kept off the page,
so the tool deals no version and is told of no visit, and the first screen is
pictured at each width. robots.txt holds as for every page: Shopify's own file
leaves out its theme previews, so a theme test is pictured only where a store
allows them.

- `abPages[]` on the manifest (additive) holds one `ManifestAbPage` per
  version and viewport, on the manifest of the page the test runs on (a
  redirect's "from" page): the tool's `experimentId` and `variationId` (never
  shown), `viewport`, `kind` (`redirect`, `template` or `theme`), `url` (the
  address pictured), `original` (the version that leaves the visitor on the
  page as it is), `file` (`versions/<d|m>-page-<test>-<n>.jpg`: eight hex
  characters of a hash of the test's id, the version's place from 1; null when
  the picture failed, with `error`), the screen's size in CSS pixels and the
  page's title in that version (up to 200 characters). At most one such test
  per page.
- The image pipeline encodes them like block pictures and lists them in
  `images.json`. The importer files each as a version picture of the
  capture's first block at its viewport (`ab_version_shots`, the top of the
  page it pictures), with `captured` false and the title as its text, so the
  web app shows it wherever it shows version pictures, through
  `ab_version_shots_shown` and its rules. No migration, and `AbVersionPicture`
  in the web API is then the version's first screen for such a test.
- A template change in the tests pass (`ab-tests.ts`) carries `view`
  (additive): the template the version shows, as Shopify's `?view=` takes it,
  null for the page's usual template. `template` stays the kind of page.

### What each version does (additive)

Most versions change the page with their own code or styles, and a sentence of
ours says nothing about that ("Changes the page with its own code"). So after
each import, `npm run ab-describe` (platform) asks Claude what such a version
of a shown test does: one whose changes include a script, styles, a hidden
part, a swapped image, a redirect or another change we can only name (`script`,
`style`, `hide`, `image`, `redirect`, `other`; `DESCRIBED_KINDS` in
`web/src/lib/ab-described.ts`). A text change is shown as it is, so a version
that only swaps text is not sent. Claude works from that version's own part of
the configuration the pass already read (its code, styles, text edits and
redirects), the test's name and pages, and the names the store gave the
versions. Nothing is visited for it.

- **`AbDescribed`** (`ab-tests.ts`) is kept on the variation, in
  `ab_variations.described` (migration 0037). Its fields:
  - `summary`: one sentence;
  - `items`: `{ part, change, colors }`, the part of the page in plain words,
    what happens to it, and the colours it sets as `#rrggbb`;
  - `pricing`: true when any change shows or alters a price, a discount, a
    shipping cost or an offer;
  - `hash`, `model`, `at`. `hash` is the SHA-256 of what it was written
    from: the variation's part of the configuration, the test's name and
    pages, the version names, the prompt's version and the model. A version is
    described once, and again only when that changes. One Claude could not
    tell, or declined, is kept with an empty `summary` and no `items`, so it is
    not sent again; the web app shows nothing for it.
- **No code in the text.** No class name, selector, address or code reaches
  it: the prompt asks for none, and both `ab-describe` and the web app drop an
  item that still has one.
- **What the web app shows.** `ab_tests_shown`'s variations carry `described`
  (migration 0037). `AbVariationShown.described` (additive) is `{ summary,
  items }`, or absent or null in three cases: the version is not described
  yet; `pricing` is true, held back like price, shipping and offer tests
  themselves; or nothing is left to show, because Claude could not tell or
  declined, or every line read as code (`cleanDescribed` drops them).
  `summary` can be empty while `items` still show: a summary that reads as
  code is emptied, and the items stay. When a version has one, its sentences
  of ours (`note`) give way to it, and the text it swaps stays.
- **Agents.** `blimp_list_ab_tests` gives the same, as `described` on each
  version.
- **Theme and template versions are left undescribed.** Their configuration
  names a template and nothing more, because the change is in the store's own
  theme.
- **The fixtures.** `fixtures/api/*.tests.json` and `fixtures/api/tests.json`
  show the shape on Sisterly's second version. That version only swaps text,
  so `ab-describe` would leave it as it is: the fixture is there for the shape.

### A store's tests over time

Phase 3 of the brief (AB-06, AB-10): the store page's "A/B tests" tab, from
what is already recorded, with no new request to the store.
`GET /api/sites/[host]/tests` (additive, in `api.ts`) answers `SiteTests`:
`count` and `live`, how many of the store's tests may be shown and how many
of those are live, and `tests`, at most 50 of them, live first (newest start
first), then ended (latest seen first). Each is an `AbTestShown` without
`where` (there is no viewed block), plus `block`:

- `block` (`AbTestBlock`) is where the test can be seen: `blockId`, the page's
  `pageUrl` and `pageType`, the `viewport` and the capture's `capturedAt`; or
  null. With pictures, it is the first block pictured in the newest approved
  capture that has them (desktop before mobile), and the pictures, `captured`
  and the title come from that capture. Without, it is the first block of the
  store's live captures (desktop first, the home page first) whose text the
  test changes, on a page its rules take in.
- `tests` is null for a plan without `ab-tests`, as for a block; signed-out
  viewers get 401, a 404 says no store at that host is shown.
- `summary` (`SiteTestsSummary`, additive) is how the store tests (the brief's
  "testing intensity per store"), worked out from the tests `tests` lists, so
  only from tests that may be shown: `since`, the first day we saw one live;
  `quarters`, how many went live in each calendar quarter (UTC, `2026-Q4`), the
  last eight at most, this one last (our record starts with our first pass, so
  the oldest may be a part quarter); `ended`, how many have ended, the median
  of their `days` (null with none) and how many of them `shipped` a version or
  `kept` the original (`outcome`, below); `kinds`, what they change
  (`AbTestKind`: `headline`, `copy`, `image`, `layout`, `content`, `theme`, or
  `page` for a redirect test), the commonest first; `pages`, where they run
  (`AbPageKind`, below), in a shopper's order, a test counted under each kind it
  runs on. Null with no test, and whenever `tests` is null.

The web app keeps the tab in the URL (`/sites/<host>?tab=tests`); the block
panel links to it. The fixture is Sisterly's one live test, pictured.

### Live tests across the library

Phase 4 of the brief (AB-14): the "A/B tests" page (`/tests`), every store's
tests in one list, again from what is already recorded.
`GET /api/tests` (additive, in `api.ts`) answers `LibraryTests` for one of
two lists, `status=live` (the default: the newest start first) or
`status=ended` (ended in the last 180 days, the latest seen first), filtered
by `industry` (the store's key in `INDUSTRY_LABEL`), `platform` (the store's,
as `Store.platform`), `page` (an `AbPageKind`), `block` (the type of the block
the test changes, as the wall's `block` filter has it) and `type` (`content`,
`redirect` or `theme`; anything else is ignored, so a price test can never be
asked for). `offset` pages through them, 24 at a time, of at most 1000 read.

- `totals` counts the live and the ended tests that pass the filters, for the
  page's switch; `count` is the list's own, and `next` the next page's offset
  or null.
- `facets` gives each filter's values with how many tests choosing one would
  list, counted with the other filters as they are; a chosen value stays with
  0 when nothing is left. `page` and `block` are also what the library tests
  most (the brief's "across the library"), which the page draws above its list.
- A test's `block` is the first block of the wall it changes (desktop first, the
  home page first, a `-part` slice as its section): the same reading as the wall's
  A/B test filter, below. A test of a whole page (redirect, theme), or of a block
  we have not captured, has none and is in no `block` count.
- `page` kinds are read from the test's page rules as a block's page is matched:
  `home`, `collection`, `product`, `cart`, `other`, or `every` when the rules
  take in every kind (or there are none). A test on every page is listed under
  `every`, not under each kind.
- Each of `tests` is the store tab's `SiteTestShown` plus `store` (`host`,
  `brand`, `industry`), with the same display rules, pictures and block. Never a
  site id.
- `tests` is null for a plan without `ab-tests` (the page offers Pro with the
  live count); signed-out viewers get 401.

The page keeps its filters in the URL (`/tests?status=ended&industry=...`), so
a filtered list can be shared. The fixture is the same test, with its store.

### A/B tests on the wall

The brief's "findable on the wall": `GET /api/blocks` takes `ab` (additive),
`live` for the blocks a live test changes and `ended` for those only a test
that ended in the last 180 days changed (both: either), the tests the "A/B
tests" page lists. A block is in a test when the block panel would say
the test is on it (`where: "block"`, or a picture of a version made of it),
for tests that may be shown only. Like every A/B test answer it needs a plan
with `ab-tests` (with `PLAN_GATES=on`; with the gates off everyone has it): anyone
else's `ab` is dropped, as a Pro filter is for Free, and an answer that asks for
it then is never cached for others (`Cache-Control: private, no-store`).
`facets.ab` comes only with an answer that uses `ab`, so no other answer says
how many blocks are under test. The tests' blocks are worked out from the tests
and the wall's own rows, kept five minutes in production.

### What a store kept

Phase 5 of the brief (AB-11): once a test has ended, which version the store
kept, read when the API answers from captures already made, with no new
request to the store and no migration. `AbTestShown.outcome` (additive, on the
block panel's tests, the store tab's and the library's) is an `AbOutcome`, or
null while nothing says:

- The evidence is our first approved capture of each of the store's pages
  after `endedAt` (within 90 days, `OUTCOME_WITHIN_DAYS`), on the pages the
  test's rules take in, and only the text those blocks show (`text`, never the
  headline, which can hold a hidden version). A block that shows a text one
  version swaps in points to that version; one that shows the original text a
  version replaces points to the control.
- `kind` is `shipped` when every block that says anything points to the same
  variation, and `kept` when they point to the original; `variation` indexes
  `variations` (null for the original when no version is marked control).
  Blocks that disagree, or one that shows two versions, give null.
- `block` (`AbTestBlock`) is the first block that showed it; its `capturedAt`
  is when we saw it. A test of images or styling alone gives null: only text
  is read.
- It is an observation, never a result: the app says "Shipped version B" or
  "Kept the original" with the date we saw it, never that a version won.

A block of such a capture that shows the shipped variation gets the
`shipped` badge. The fixtures' test is live, so `outcome` is null there.

### A/B tests for agents

The MCP server (v2.3.0) answers `blimp_list_ab_tests`: the library's list
above, `status`, `industry`, `page`, `type`, and one `store` by host, 20 at a
time with a cursor. Each test is the same `LibraryTestShown` in the server's
snake_case (`server/mcp/ab-tests.ts`), versions named by letter as the app
names them, with `outcome` as above, picture addresses, and links to the
store's tab and the block. Price, shipping and offer tests, a tool's ids and
its configuration never reach it; a Free key gets the upgrade text and no
data, as for the other library tools.

The sample, `fixtures/ab-tests/observations.jsonl`, holds the brief's two
stores as read on 4 Dec 2026 (Sisterly: one content test on the home page for
Ireland and the UK, two variations at 50% each, both headlines; Spacegoods:
Intelligems with nothing live and seven tests named in four exclusion groups),
a store with no tool and one that turned the crawler away. The pages and
scripts they were read from are in `fixtures/ab-tests/<host>/`, trimmed, with
a fake storefront token. `_abObservation` in `src/contract-check.ts` keeps the
pass's output an `AbObservation`.

### Following stores

Phase 6, the brief's "Later": an account follows stores and hears when one
starts or ends an A/B test, in the app and by email. Migration 0034 adds
`store_follows` (account, store, when; at most 200 stores an account) and
three `users` columns: `alerts_seen_at`, `follow_email` (`weekly`, the
default, `daily` or `off`) and `follow_email_at` (the last email sent). All
shapes are in `api.ts`; every route needs a signed-in session (401 without,
and for a write from another site), on any plan.

- `GET /api/follows` answers `Follows`: the stores, the latest followed first,
  each a `FollowedStore` (`host`, `brand`, `industry`, `followedAt`, and `live`,
  how many of its tests are live now), with `max` (200) and `email`.
  `PATCH /api/follows` with `{ email }` changes the email (400 for anything
  but the three).
- `PUT /api/follows/[host]` follows a store users may see, `DELETE` stops;
  both answer `FollowState` (`host`, `following`, `count`). 404 for a host
  that is no such store; 409 `TOO_MANY_FOLLOWS` past 200.
- `GET /api/alerts` answers `Alerts`: the followed stores' tests that went
  live or ended in the last 30 days (`days`), the latest first, the latest 50
  of `total`. Each `AbAlert` has the test's id, its `store`, its latest
  `event` (`started` or `ended`, with `at`) and every event in the window
  (`events`), `fresh` when that came after `seenAt`, and `test`, the
  `LibraryTestShown` the library's list draws, null for a plan without
  `ab-tests`. `unread` counts the fresh ones; `following`, the stores.
  `?count=1` answers `{ unread }` alone, for the nav's dot.
  `POST /api/alerts/seen` sets `seenAt` to now (the Following tab does when it
  opens).
- The tests are read through `ab_tests_shown` and the display rules, as on
  every other A/B test screen: a price, shipping or offer test never makes an
  alert, a "started" or an "ended". A test "went live" at its first pass seen
  live and "ended" when the pass marked it ended.

The email (`lib/follow-email.ts`) says the same since the last one: weekly or
daily, only when there is news (an account with none stays due until there
is), never further back than 30 days. Each test as the app names it, its
versions, how long an ended one ran and what the store kept, or, for a plan
without `ab-tests`, only that a test started or ended and what Pro adds. Every
email has "Stop these emails": `/emails/unsubscribe?u=<user id>&t=<token>`,
where a button turns it off (opening the page alone does nothing), and the
`List-Unsubscribe` header's one-click POST to
`/api/emails/unsubscribe?u=&t=` (RFC 8058). The token is an HMAC of the user
id keyed from `AUTH_ENCRYPTION_KEY` (`server/unsubscribe.ts`): no sign-in
needed, and a new key ends every older link. `npm run follow-emails` (from
`web/`) makes the due emails and writes them to a folder; there is no sender
yet (docs/OPS.md, "Email about followed stores"). The fixtures are the
library's test, followed.

### Competitor Watch (additive)

Types are in `web/src/contracts/api.ts` (`Watch…`), tables in migration 0060, and how it works in [WATCH.md](WATCH.md).
Every route is a 404 until `WATCH_UI` is `on`, 401 signed out, a 404 again for a signed-in account that is not in the
pilot (`users.watch_pilot`, migration 0062), and `private, no-store` whatever it answers. `watchAccess()` in
`web/src/server/watch.ts` decides this for routes and pages alike.

| Route | Answer |
|---|---|
| `GET /api/watch` | `WatchList` |
| `PUT /api/watch/[profileId]` with `WatchChange` | `WatchList`; 409 `WATCH_FULL` when every place is taken; 404 when the store cannot be watched (paused, not paid for, taken off), and then a swap leaves the old store watched |
| `DELETE /api/watch/[profileId]` | `WatchList` |
| `GET /api/watch/[profileId]/shots/[checkId]` | The picture of the page that weekly check saw (`WatchShot.url`), `image/jpeg`, `private, no-store`. Only for an account that watches the store, a store that may still be shown, and a check a person approved that has a picture. Everything else is one 404: nothing tells a check waiting for review from one that does not exist. Also 404 while `WATCH_SHOTS_DIR` is unset. |
| `GET /api/watch/coverage?store=` | `WatchCoverage`. Status `unavailable` (migration 0067) for a store that may not be asked for or watched: blocked, removed by a Blimp admin, or hidden by the library. It never says which |
| `GET /api/watch/issues` | `WatchIssues` |
| `GET /api/watch/issues/[id]` | `WatchIssue`; 404 for another account's |
| `POST /api/watch/issues/[id]/feedback` with `WatchFeedback` | `{ answers }` |
| `GET /api/watch/requests?store=` | `WatchRequest`: `none`, `requested`, `declined` with `declineReason`, `published` with `profileId`, or `unavailable`. `kind` is the type of the account's request, `index` or `monitor`, and null when it has none. Also a 404 until `WATCH_REQUESTS` is `on` |
| `POST /api/watch/requests` with `WatchRequestSave` | `WatchRequest`. Safe to repeat. 400 when it is not a public store's address; 409 `WATCH_REQUESTS_FULL` at 20 open requests; 409 `WATCH_UNAVAILABLE` ("This store is currently unavailable.") when the store may not be asked for, with nothing saved. Also a 404 until `WATCH_REQUESTS` is `on` |

Staff review of the weekly checks: `GET /api/reviews/watch`, `POST /api/reviews/watch/[checkId]` and
`POST /api/reviews/watch/findings/[id]` all answer `WatchReviewQueue`. They are a 404 to anyone who is not staff, and
until `WATCH_REVIEW` is `on`. Being staff gives no place in the pilot, and the pilot gives no say over a check. Where a
waiting check took a picture, its `WatchReviewItem` names it (`shot`, and `beforeShot` for the check it is compared
with) and each draft change its place on the two (`beforeBox`, `afterBox`). Those paths are
`GET /api/reviews/watch/[checkId]/shot`: a JPEG for staff only, and a 404 once the check is decided.

Staff's view of the stores that were asked for (migration 0066): `GET /api/reviews/watch/requests` and
`POST /api/reviews/watch/requests/[id]` with `WatchRequestDecision` (the final decline with the reason written for the
customer, or the reopening of a declined store) answer `WatchRequestQueue`: one row a storefront, how many accounts
wait and never who. A 404 to anyone who is not staff, and until `WATCH_REVIEW` and `WATCH_REQUESTS` are both `on`.

### What the crawler hands to Watch (proposed, contract `watch-capture/2`)

One weekly look at one store's home page, in `web/src/contracts/watch-capture.ts`. Lane A writes it, Lane B's weekly
job reads it; Lane C sees only what the job makes of it. The four samples in `fixtures/watch/capture/` are made up and
marked `"simulated": true`. `npm --prefix platform run watch:samples` prints what the job would do with each.

Version 2 adds the picture and nothing else. A reader accepts `watch-capture/1` too: it is version 2 without `shot`
and `box`, and may carry neither.

| Field | Meaning |
|---|---|
| `requestedUrl`, `effectiveUrl` | The address asked for, and the one read after every redirect that was followed. `effectiveUrl` is null when the store was not contacted. |
| `market` | `requested` (the profile's), `worker` (the country the request left from, measured on the worker for this look), `served` and `servedFrom` (the market the page itself says, read from the address, the currency or the country picker). Two capital letters, as `watch_profiles.market`. |
| `viewport` | `desktop` 1440x900 or `mobile` 390x844, as `src/capture-page.ts` sets them. |
| `settingsVersion` | The capture settings used. Looks with other settings are never compared. |
| `capturedAt` | When the look ended, UTC with milliseconds: `2026-12-21T09:12:00.000Z`. |
| `httpStatus` | The final HTTP status, or null when no answer came. A complete capture always has one, and it is 2xx. |
| `outcome: "complete"` + `sections` | The page in order, top to bottom: `type`, `headline`, `text`, `button` (the button's words), the same shape as `SeenSection` in `watch-compare.ts`. Never empty, and at least one section has a heading. |
| `sectionsCut` | On a complete capture only, and only ever `true`: the page had more sections than a look keeps (the first 40, top to bottom), so `sections` stops before the page does. Left out when every section was kept. `watchObservation()` carries it to the observation, so the comparison can tell a section pushed past the cut from one taken away (BLIMP-70). Additive: every capture valid before is valid still, so the contract stays `watch-capture/1`. |
| `shot` (version 2) | On a complete capture only, and optional: the one picture taken of the page, as `{ key, width, height }`. `key` is where the JPEG is kept in Watch's private storage (`watch/<profile>/<week>/<check>-<attempt>.jpg`), never an address; width and height are the picture's own pixels, at most 65,000 tall. Left out when no picture was asked for or it could not be taken: the look is still complete. A failed capture never has one. |
| `sections[].box` (version 2) | Where the section sits on `shot`: `{ top, height }` in the picture's pixels. Only when the capture has a `shot`, and left out for a section the picture does not show. Never on `seen`. Pictures are never compared with each other: only the words are. |
| `outcome: "failed"` + `failure`, `retry`, `detail`, `seen` | Why it did not work, in one word; whether trying again this week may help; what happened, for staff only; and for `partial` and `other-market` what did load, for staff to look at. A failed capture has no `sections`, so it cannot be read as a page. |

Why a look is skipped, whether it is tried again this week, and the word an account is told once the store is published
(`WATCH_CAPTURE_PROBLEM`; the sentences are `PROBLEM` in `web/src/lib/watch.ts`, and `error` has none of its own, so it
reads "Something went wrong on our side."):

| Skip | When | `retry` | Account word |
|---|---|---|---|
| `refused-by-us` | robots.txt, the block list or a removal request: the store was not contacted | no | `error` |
| `redirected-away` | a redirect to another site or a refused address: stopped before following it | no | `other-address` |
| `blocked` | 401, 403, 429 or a bot wall | no | `blocked` |
| `password` | the store's password page | no | `blocked` |
| `not-found` | 404 or 410 | no | `not-found` |
| `timeout` | no answer in time | yes | `timeout` |
| `partial` | the page loaded in part, or its blocks have no heading | yes, except a finished page whose blocks have no heading (then `seen` keeps them) | `empty-page` |
| `other-market` | the store served the page for another market | no | `other-view` |
| `error` | something failed on our side | yes | `error` |
| `unverified-market` | a complete page, but the worker's country was not measured, or is not the one asked for | only when not measured | `error` |

`refused-by-us` is told as `error`, not `blocked`: "The store did not let us open the page." is not true when we chose
not to contact it, and the general sentence reveals neither the block list nor a removal request.

Who is told what: before a store is published (an indexing request still pending, BLIMP-79 and BLIMP-80), capture
results and problem words go to staff only. A final failure is not a decline, and the `PROBLEM` sentences are never
shown as the reason for one: only staff decline a request, with a reason written for the person who asked, and a way
to try again. The word above is told to an account only for a week missed on a store that is already published.

What may be compared: `watchObservation()` turns a capture into the comparison's `Observation` only when it is complete
and its market is verified. Verified means `market.worker` equals `market.requested`, and `market.served` is the same
or unknown (null). A look whose `served` is unknown is compared on the worker's country alone, so a store that changes
its market with no sign in the address, the currency or a country picker is a known limit. A page the store served for
another market is written one way only: failed, `other-market`, with what loaded in `seen`; `readWatchCapture()` refuses
a complete capture whose `served` is another market. Anything skipped leaves the profile's last approved check as it
was (`watch_profiles.last_check_id`, which only a person's approval moves), so the next look is compared with that
one, never with a skipped one. Whether two observations then match (same address, market, screen and settings) stays
`compareChecks()`'s to decide. A skipped look's answer carries its `problem` and `retry`, so the weekly job takes both
from the contract instead of working them out.

What the weekly job does with a failure: `retry: true` is `LookError(problem, final = false)` in
`platform/src/watch-run.ts`, so the store is tried again this week, `TRIES` (3) times in all, then the week is missed.
`retry: false` is `final = true`: the week is missed at once. Either way the check keeps the problem word and no
observation.

#### Beside the crawler's manifest

The capture is a separate, smaller record than the manifest (`web/src/contracts/manifest.ts`), which stays unchanged.
Where they overlap they use the same names and formats:

| Watch capture | Manifest | Difference |
|---|---|---|
| `host` | `site.host` | Same. |
| `requestedUrl` | `page.url` | Same. |
| `effectiveUrl` | none | New. The manifest has no final address, so a redirect to another country's page would not show. |
| `capturedAt` | `page.capturedAt` | Same format (`toISOString()`, UTC with milliseconds). The manifest stamps the start of a capture, Watch the end of the look. |
| `viewport` | the `desktop` / `mobile` keys, `ManifestViewport.width` | Same names and sizes (`VIEWPORTS`). Watch also keeps the height. |
| `market` | `site.currency`, `site.locale`, both optional | New: the country asked for, the one the request left from, the one served and how that was known. |
| `settingsVersion` | `capture.options`, `capture.commit` | Watch needs one number to compare by; the manifest keeps every option. |
| `httpStatus` | `viewports[v].status` | Same meaning, one per look. |
| `sections[]` `type`, `headline`, `text` | `blocks[]` `typeHint`, `headline`, `text` | Same meaning. |
| `sections[].button` | `blocks[].buttons` (a count); `outline` button `text` (only with `--styles`, at most 40 characters) | Watch needs the button's words on every look: `src/watch-look.ts` reads the first visible button's words in each block. |
| `outcome`, `failure`, `retry`, `detail` | `viewports[v].error`, `blocks[].error` (free text) | New: one typed word, so a failure is never read as an empty page. |
| none | screenshots, styles, moments, clips, A/B versions | Not in Watch, which keeps text only (`watch_checks.observation`). |

#### The look itself (BLIMP-67, `src/watch-look.ts`)

`watchLook(browser, polite, ask)` makes one capture of one page; `npm run watch-look -- <url> --market IE [--viewport
desktop|mobile] [--settings 1]` prints it. One page only: no site discovery, nothing written to the
library, no screenshots. It reuses the crawler's rules and steps (the block list, robots.txt, the private-address guard,
`openAndSettle`, `collectBlocks`) and never throws for anything a store does. Watch asks `collectBlocks` for sections no
taller than one screen (`maxHeight`), because it tells sections apart by their headings: with the finder's usual limit
of about two screens, a short page's middle came out as one block holding several sections, and a section added or
taken away inside it was not seen. Every other capture keeps the usual limit.

Redirects are walked one at a time without following any. Before each next address is asked for, it must be, in this
order: a web address, off the block list, the same store (`www.` and a country subdomain count; on a platform that gives
each store its own subdomain, such as `myshopify.com`, `webflow.io` or `wixsite.com`, the whole host must match:
`SHARED_HOSTS`), a public address, and allowed by its robots.txt. A redirect that fails a rule stops there, before contacting it. The page the walk ended on is
handed to the browser from that same answer, so the store is asked for it once; a script that sends the browser
elsewhere afterwards is checked by the same rules. At most five redirects. A page that reloads itself is asked for
once more, as the crawler does: one that reloads only once (to set a cookie, say) reads fine the second time, and one
that reloads again stops the look as `error`, tried again later in the week.

| What happened | `failure` | `retry` |
|---|---|---|
| The address asked for is on the block list, refused by robots.txt, private or not a web address | `refused-by-us` | no |
| A redirect (or a script) leads to another site, a blocked or refused address, or more than five redirects | `redirected-away` | no |
| 401, 403, 429, or a bot wall instead of the store | `blocked` | no |
| The address ends on `/password`, or the page is the store's password page | `password` | no |
| 404 or 410 | `not-found` | no |
| No answer in time (30 s a request by default) | `timeout` | yes |
| No block loaded, or blocks with no heading while the page still shows it is loading (a skeleton, a spinner, `aria-busy`) | `partial` | yes |
| Blocks loaded with no heading and nothing still loading: the page has no heading tags, so it reads the same an hour later | `partial` | no, and `seen` keeps the blocks |
| The page reloads itself again after one more try | `error` | yes |
| The page says another market: the country picker or the address names another country, or it is priced in euros on a profile watched from outside the euro area | `other-market` | no |
| 5xx, a connection error, robots.txt or the name of a redirect's host not answering | `error` | yes |

`market.served` is read from the store's country picker, then the address (`/en-us/`, `uk.`), then a currency spent in one
country only (USD, GBP and others). Euros name no single country, so they leave `served` null.

`market.worker` is measured for each look by `measureWorker()` (`src/watch-worker.ts`): the crawler's AWS task asks its own
task metadata (`ECS_CONTAINER_METADATA_URI_V4`, an address inside the task, so nothing outside is contacted) for its
availability zone, and the zone's region gives the country (`eu-west-1c` is Ireland, IE). Off AWS, a region not in the
table, or metadata that does not answer gives null, with the reason, and a look with no worker is never compared. The
country is never read from a setting: `--worker-market` is accepted only with `--simulated`, for made-up pages. Known
limit: this is the country the worker runs in, as AWS places it; a store that places visitors by a lookup of their
address could still place an AWS address elsewhere. `market.served` is what catches that, when the page says it.

Section words are kept to 1,000 characters, with e-mail addresses and phone numbers replaced. A look keeps the page's
first 40 sections; when `collectBlocks` found more (its `dropped` count), the complete capture says `sectionsCut: true`.

Tests on made-up pages served from the computer they run on: `src/watch-look.test.ts`. Art's three versions of one
made-up home page (`fixtures/watch/pages/beanpost/`) through the real check and Watch's comparison: `npm run
watch-look:art`. Ten made-up store homepages, one each in the markup habits of Shopify (a Dawn-style theme), Shopify
Hydrogen, WooCommerce, BigCommerce, Magento, Squarespace, Wix, Webflow, PrestaShop and Salesforce Commerce Cloud, each with
an edited copy and a copy with only week-to-week noise (`fixtures/watch/pages/<store>/`, expected findings in
`fixtures/watch/pages/labels.json`): `npm run watch-look:pages` (`-- --out <folder>` saves the thirty captures as samples),
tested by `src/watch-look-pages.test.ts`. Two more made-up homepages for Watch's known weak spots, laid out the same way
(`fixtures/watch/cases/<store>/`, labels in `fixtures/watch/cases/cases.json`, BLIMP-91 for BLIMP-70): `lanternway`, a
page of 45 blocks (a look keeps 40, and says `sectionsCut: true`) given one new banner at the top, and `brambleford`, a banner whose title is a styled
div, not a heading, with its title reworded. `npm run watch-look:cases` prints the four results with missed changes and
false alarms apart, and answers each case's question (is the last section a look kept reported removed; is the banner
found, said to be unsure, or is the week wrongly quiet). `src/watch-look-cases.test.ts` keeps the two edits as todo
tests of what Watch should do, until BLIMP-70 fixes the comparison; the no-change copies must stay quiet. Today both
edits are wrong: `lanternway` gives the new banner and a false "section removed" for the last section the look kept, and
`brambleford` reads as unchanged. A banner section named as an announcement bar is furniture and left out on purpose, so
`lanternway`'s new banner is an ordinary banner section. One made-up Irish homepage for the first scheduled check in staff
review (BLIMP-92), `fixtures/watch/irish/corrlough/`: the page as it is, a copy a week later with only noise (a new cache
number, session token and basket count) and the page with only its main button reworded. `npm run watch-look:irish`
runs the three through the real check, market IE and desktop, and Watch's comparison, and expects the copy unchanged and
one finding, the button, for the reworded page (`-- --out <folder>` saves the captures). `npm run watch-look:irish --
--serve [--port 4192] [--version original|copy|button]` makes no look: it keeps one version at
`http://127.0.0.1:4192/` for a weekly run on the same computer to read, and serves another after a request to
`/_blimp/version/<version>`, so a test clock can move the page on a week. A process that looks at 127.0.0.1 must set
`CRAWLER_ALLOW_PRIVATE=1`. Tested without a browser by `src/watch-look-irish.test.ts`. The four
commands are kept out of AWS (`NOT_IN_AWS` in `ops/crawler/run.ts`). The
worker's country: `src/watch-worker.test.ts`, against a made-up metadata address on this computer.

Unlike the other contract files this one holds two small functions, `readWatchCapture()` and `watchObservation()`. They
have no imports and use nothing but the language, so the crawler and the platform check a capture by the same rule
without either importing the other's code. Tests: `src/watch-capture.test.ts` (crawler) and
`platform/src/watch-capture.test.ts` (platform).
