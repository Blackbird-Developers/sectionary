# The Blimp MCP server (SEC-31)

An MCP server so Claude, Cursor and other agents can search the library.
Brief: `mcp-metadata-brief.md` (design metadata for the Blimp MCP, 16 Nov 2026).
This page covers what is built.

## Connect

1. Account page → **MCP API keys** → New key. The key is shown once.
2. Claude Code:

   ```
   claude mcp add --transport http blimp https://<site>/api/mcp --header "Authorization: Bearer <key>"
   ```

   Any client that speaks Streamable HTTP works the same way: the URL plus that header.

## How it is built

- One route, `web/src/app/api/mcp/route.ts`, on the same server code as the
  API (`web/src/server/mcp/`). No second service.
- MCP TypeScript SDK v2 (`@modelcontextprotocol/server`, `createMcpHandler`).
  Stateless: a fresh server per request, so it runs the same on Vercel and ECS.
  Serves the 2026-07-28 protocol and falls back to stateless 2025-era serving.
- **Auth:** a bearer key from `api_keys` (migration 13). Only the SHA-256 is
  stored, like session tokens. At most 5 active keys per account.
- **Plan:** the library stays Pro and Team. Owner decision, 18 Nov 2026 (brief
  section 12, item 2): no separate plan or metering. With `PLAN_GATES=on`
  (`mcpTier` in `web/src/server/plans.ts`):
  - **Pro, Team:** every tool.
  - **Trial (7 days):** every tool; each answer ends with the date the trial ends.
  - **Free:** can make a key and connect, and `blimp_list_taxonomy` answers.
    Every other tool answers `isError` with "This needs Blimp Pro … Upgrade at
    <site>/account", and no data, so the agent tells the user why instead of
    the client showing a failed connection (it used to be HTTP 402).

  The route checks the key, works out the tier and hands it to the server as
  `authInfo`, which a client cannot set; without it the server serves as Free.
- **Limits:** 120 requests a minute per key, 5,000 a day per account (Free: 30
  and 300), in the shared `rate_limits` table. Over the limit: 429 with `Retry-After`.

## Tools

All read-only (`readOnlyHint: true`) except one of the staff review tools
(below), all with an output schema, structured
content plus a short text rendering. v1 serves the library as captured; v2
serves the design metadata (brief section 4), which is `null` with a note
until a store is captured with `--styles`.

| Tool | What it does |
|---|---|
| `blimp_list_taxonomy` | Valid block types with meanings, page roles, style tags, industries, page types and platforms in the library, and how much is tagged |
| `blimp_search_blocks` | Plain-language query plus filters (block type, page type, industry, platform, app, viewport, style tag, has price / reviews / video, store). At most 20, cursor paging |
| `blimp_get_block` | One block: metadata and tagger output; optional `include` selects outline, style, up to 400 characters of text, and the screenshot URL (all by default) |
| `blimp_search_stores` | Stores by name, industry, platform, country, app |
| `blimp_get_store` | One store: stack, apps, captured pages, capture history |
| `blimp_get_store_design` | v2. The store design profile (L3): fonts, type scale, heading system, palette and accent, buttons, shape, spacing, layout habits, consistency counts, accessibility signals, and a DESIGN.md-style `summary` |
| `blimp_get_page_profile` | v2. One page type's profile (L2) at desktop and phone: type scale, headings with hierarchy checks, palette, buttons, density, components, accessibility signals |
| `blimp_get_store_flow` | v2. Home, collection, product and cart, each with its sections top to bottom (at most 20 per page) |
| `blimp_get_benchmark` | v2. What is typical (L4) per industry, page type and viewport: quartiles or shares, always with `n`; refuses under 10 stores and says why |
| `blimp_find_similar_blocks` | v2. Blocks like one from other stores, one per store: by embedding when there is one, else by section type |
| `blimp_list_ab_tests` | v2.3. The A/B tests stores run, live (the default) or ended in the last 180 days, by store, industry, the pages a test runs on, or type: what each version changes, the split, who sees it, when it was seen live, the block it changes, and for an ended test what the store kept (`outcome`, from our first capture after it ended: an observation, never a result). Content, redirect and theme tests only. At most 20, cursor paging |

The A/B tests come from the store pages' "A/B tests" tabs (`docs/CONTRACTS.md`,
"A/B test observations"), in the server's snake_case
(`web/src/server/mcp/ab-tests.ts`), versions named by letter as the app names
them. Price, shipping and offer tests, a testing tool's ids and its
configuration never reach the tool.

## Review tools (staff keys only)

A key whose owner has `users.is_staff` also gets the review tools
(`web/src/server/mcp/review-tools.ts`, block-review brief section 5). They are
registered for that key and for no other: a customer's key does not list them
and cannot call them. Staff is read from the database on every request, so
taking it away takes the tools away at once.

| Tool | What it does |
|---|---|
| `blimp_list_reviews` | Reviews of blocks by status (by default what is waiting), action, issue, store, kind of reviewer. At most 20, cursor paging |
| `blimp_get_review` | One review with what is needed to decide it: the block and its screenshot URL, the blocks cut above and below it on its page, earlier reviews of the block, and what the agent may do |
| `blimp_resolve_review` | **Writes.** Decides a waiting review (`hide`, `keep`, `retake`, `retag`, `needs_person`) and records what was done in `note`, which the reviewer reads under My reviews |
| `blimp_review_summary` | Counts by issue, store, platform and theme, and the largest groups of one issue on one theme: one crawler fault, not that many block fixes |
| `blimp_review_examples` | Reviews a person decided, newest first, each with its block and the parts of the block the person marked. Worked examples to judge new blocks by; filter by action, issue, block type, or the kind of part marked |
| `blimp_review_lessons` | What the team's reviews taught: the review learner's current lessons (team rules, causes of bad blocks, tagger fixes, store notes, open questions), written daily from block reviews, Incoming decisions and site verdicts. `host` narrows the causes and notes to one store. An agent reads this before judging anything |
| `blimp_decision_examples` | Pages people approved or rejected in Incoming (with their screenshots as decided) and verdicts on stores from the Sites tab, newest first, each labelled fine or problem with the person's reason. Filter by source, label, store |
| `blimp_design_examples` | Each person's latest design rating of each store: tier, strengths, weak points and why, or the anchors of each tier. Filter by tier, strength, weak point, store. Staff only, tiers 1–2 and weak points included: never repeated publicly |
| `blimp_suggest_design_tier` | **Writes.** Suggests a store's design tier, strengths and weak points for a person to confirm in the Rate design pile; never a rating |

All of these learn from people's decisions only: an agent's own reviews and suggestions are never served as examples
(`web/src/server/mcp/learning.ts`, tested in `platform/src/mcp-learning.test.ts`). The server's instructions to a staff key
tell the agent to read the lessons and examples before deciding.

What an agent may and may not do (owner question 3, agreed 1 Dec 2026):

- It may hide **only `blank` and `sliver`** blocks without a person. Anything
  else it marks `needs_person` with its reason; the server refuses the hide.
- It cannot undo a review, say "anyway" to a check, or hide a whole section or
  site. Those are a person's, in the app.
- Every write goes through the same function the app's queue uses
  (`decideReview` in `web/src/server/reviews.ts`), so the hide checks and the
  page-retake rule cannot differ. Each is signed `agent "<key name>" (<owner>)`.
- Every decision is reversible by a person in the review queue.

`regions` on a review are the parts of the block a reviewer marked in the
queue: `element` (what it is: button, badge, label…), `issue` (what is wrong
with it, or null), `note`, the box in fractions of the block, and the same box
in the block's own pixels for cropping its screenshot. `earlier` is true when
the part was marked on a capture before the one the review is on now and the
block came back different: the box says where the part was, so read its words
and do not crop by it.

A waiting review from the reviewer `capture rules` is a rule's suspicion
(blank, whole-page or sliver, with what it measured as the comment), written by
the importer. An agent cannot hide one, whatever its issue (`agent_may_hide` is
false): it keeps it, sends the page for a retake, or marks it `needs_person`
and says what it sees. A person hides. The same holds for a flag from Blimp's
own model, whose reviewer is `Blimp` and its version (`Blimp 1.0`), written by
the daily check (docs/AI.md). After a hide on a home, collection, product or cart page the answer says
the block stays on that page and in the store's flow.

## Response rules

- **No source.** No HTML, CSS, class names or element ids. Queries never select
  them and `withoutSource` (`web/src/server/mcp/shape.ts`) strips them again.
- **Missing is null.** Style, outline, page profiles and the store design
  profile are `null` with a note until the crawler measures them (`--styles`,
  brief section 6). Benchmarks need 10 stores measured.
- **Accessibility signals** are signals, not an audit. A key counts as signed
  in, so the tools include a store's own; the public HTTP API leaves them out
  for signed-out requests (brief section 12 item 5).
- **Errors say what to do:** an unknown block type, industry or app names the
  closest valid values and points to `blimp_list_taxonomy`.
- **Untagged blocks** carry `block_type: null`, their theme's `type_hint` and a
  `tag_note`. A `block_type` filter also accepts a type hint. Tagger filters
  (style tag, has price, has reviews) only match tagged blocks.

## The same data over HTTP

Brief section 8: `GET /api/blocks/[id]` (with style, outline and tagger
output), `/api/sites/[host]/design`, `/api/benchmarks` and `/api/taxonomy`
read through the same functions as the tools (`web/src/server/design.ts`,
`web/src/server/mcp/data.ts`). Shapes in `docs/CONTRACTS.md`.

## Evaluation

`npm run mcp:eval` in `web/` (brief section 9.4): a throwaway Postgres with
the fixture manifests, `profile-sites` and `benchmarks` run as after an
import, a Pro account and key, and the official MCP client talking to the real
route through auth, plan gate and rate limits. Ten questions pinned to the
fixtures, with answers computed from the manifests rather than the server's
code; then the HTTP API is checked against the same answers, and every
response for source. Last, Free, trial and Pro accounts call the same route:
Free connects, gets the taxonomy and only upgrade messages from the ten
library tools (no store, block or design value in any of them); the trial gets
answers with its end date; Pro gets answers with neither note. All pass. These are scripted calls: they prove the tools
and data can answer, not that a given model picks the right calls.

## Not yet

- `blimp_compare_stores`, after the compare pilot (brief step 9).
- Design data in production fills in as stores are recaptured with
  `--styles` (brief section 7.5). `--styles` stays off by default until
  the 20-store accuracy check (brief section 10) passes.
- Owner decision in brief section 12 item 3: thumbnails or full screenshots
  for agents (today: thumbnails plus the screenshot URL).

## Checking it locally

`platform/src/local-db.ts` gives a throwaway Postgres with every migration;
import `fixtures/manifests`, add a user and a key, run `next dev` with that
`DATABASE_URL`, and call the endpoint with any MCP client.
