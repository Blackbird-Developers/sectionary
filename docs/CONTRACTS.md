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
  `.recipe`, migration 0030).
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
