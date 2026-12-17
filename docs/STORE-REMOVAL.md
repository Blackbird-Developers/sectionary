# Store removal and opt-out

The bot page and the terms promise a store owner that, on request, the store
leaves Blimp and is never crawled again. This page is how that works. The
tickets are RM-01 to RM-10 in the store removal brief (9 December 2026).

## The flow

1. **A request comes in.** Through the form on `/bot` (RM-02), or by email,
   which staff enter in the same queue. Each domain is one row in
   `takedown_requests`, and one form send shares a `submission_id`.
2. **The store is hidden at once.** A row of scope `store` that is `pending`,
   `verified` or `resolved` puts its host on the block list (`blocked_hosts`)
   through a database trigger (migration 0047). Nobody has to act, and it
   works over a weekend. See "What hidden means" below.
3. **The requester confirms their address.** The reply carries a link to
   `/bot/confirm`. Opening it changes nothing, and the button confirms. So a
   mail scanner that follows links can't confirm for anyone.
4. **Someone verifies the request.** It counts as verified when any one holds:
   - the address is at the store's own domain, and the requester confirmed it
     (verified automatically, `verified_via = 'email-domain'`);
   - the store's robots.txt carries the line from the reply,
     `# blimp-removal: <token>` (`robots`);
   - staff judge it genuine from the message (`staff`).

   Typing an address at the store's domain proves nothing on its own: anyone
   can type one. Only a confirmed one counts.
5. **The store is removed** within 48 hours: storage, rows and CDN, and the
   requester is told.
6. **Unverified after 14 days:** the request is closed as `rejected` and the
   store shown again.

An A/B-only request (scope `ab`) hides nothing. The store's A/B data is left
out of every answer at once (`ab_tests_shown`) and deleted at the next
`npm run ab-import`.

## Statuses

| Status | Meaning | Store |
|---|---|---|
| `pending` | In, not yet verified | Hidden, blocked |
| `verified` | Accepted, removal due | Hidden, blocked |
| `resolved` | Removed | Gone, blocked for good |
| `rejected` | Closed | Shown again, unless blocked another way |

## What hidden means

A blocked store has `sites.blocked_at` set, and its pages have no live
capture (`live_wanted()`, migration 0047). Every public reader goes
through one of these, so the store is gone from all of them within seconds:

- `blockJoins` and `wallJoins` (`web/src/server/blocks.ts`): the wall, search,
  a block's page, share links, the time machine and the MCP's blocks. They
  filter on `blocked_at`, so a blocked store's older approved captures are
  out too.
- `STORE_SHOWN` (`web/src/server/sites.ts`): store lists, the store page, the
  MCP's stores and follows.
- Boards show a saved store or block of a blocked store as gone.

`apply_host_block()` counts a content change (migration 0041), so every web
server drops its cached answers. Nothing is deleted, so lifting the block
brings the store back as it was.

**Changing the live-capture rule.** Since migration 0046 the rule for which
capture of a page is live lives in `live_wanted()` alone, and migration 0047
adds one line to it: a page of a blocked store wants none. A migration that
rewrites `live_wanted()` must keep that line, or blocked stores come back on
their next refresh. `platform/src/store-blocks.test.ts` fails if it goes, and
`blockJoins` filters on `blocked_at` as well, so the public pages stay safe
while it is fixed.

## The block list

`blocked_hosts` is the source of truth. One row per host covers its
subdomains, and a row with `lifted_at` set no longer blocks.

- `source = 'request'`: put there by a request. Lifted by the trigger when no
  request of scope `store` is still pending, verified or resolved.
- `source = 'staff'`: put there by hand. Only staff lift it.
- `source = 'file'`: from `config/blocklist.txt`. The file stays, and the
  crawler and both importers honour it too, so a store is never unblocked by a
  database fault.

The importer (`platform/src/import.ts`) refuses any manifest for a blocked
host. It reads the list again for each manifest, which catches a capture that
was already in flight when the request arrived.

## Removing a store

`removeStore` (`web/src/server/store-removal.ts`) runs from the staff queue's
**Remove the store** button, or from a terminal:

```bash
npm run remove-store -- yourstore.com            # from web/: what would go
npm run remove-store -- yourstore.com --apply    # remove it
```

In order:

1. The host goes on the block list (`source = 'staff'`) if it isn't there yet.
2. **Files.** Every key the store's rows point at (`store_object_urls()`,
   migration 0048), and everything under its folders in the bucket
   (`<host>/` and `www.<host>/`), are listed and deleted. A key another
   store's rows also point at is kept: keys written before 3 Dec 2026 could
   lack the host and be shared (`src/capture-root.ts`). If any file fails to
   delete, the run stops there with the rows kept, so running it again finds
   the rest.
3. **Rows**, in one transaction (`remove_store_rows()`): the store and its
   subdomains, pages, captures, blocks (text, headline, AI description, search
   vectors), change records, technology, A/B records, block, site and design
   reviews, retakes, capture recipes, board items, follows, block views.
   Boards keep a count, `boards.removed_items`, and say "N saves were removed
   at the store's request".
4. **CDN**: an invalidation of the store's folders on the images distribution.
5. **Record**: a `store_removals` row with files found, deleted and kept, rows
   per table, the invalidation and the outcome. The store's requests become
   `resolved`.
6. **Email**: each requester is told it is done.

Running it twice gives the same result: the second run finds nothing and
records zeros. Afterwards, a search of every table for the host finds it only
in `blocked_hosts`, `takedown_requests` and `store_removals`
(`npm run removal:acceptance` checks this).

## The staff queue

`/review/removals` (linked from Review): open requests with their age,
whether the address is confirmed and at the store's domain, the robots.txt
line, and what the store still holds. Actions: **Check robots.txt**,
**Verify** (staff judgement), **Remove the store** (type its address to
confirm), and **Close, show the store again**. Requests that come by email are
entered here and hide the store at once. Hosts can be blocked and lifted by
hand.

## The clock

The promise is 48 hours. The queue shows how many requests are open and the
age of the oldest, red from 24 hours. Every 15 minutes each web server
(`web/src/server/removal-daily.ts`, started by `instrumentation.ts`):

- warns once per request at 24 hours: in the log, and by email to
  `REMOVAL_ALERTS_TO` when set;
- closes a request still `pending` after 14 days as `rejected`, with a note,
  which shows the store again.

## Settings

- `NEXT_PUBLIC_CONTACT_EMAIL` (GitHub Actions variable): the address the bot
  page, the terms and the emails give. The deploy warns without it, and the removal form works either way (RM-01).
- `EMAIL_SENDING=ses`: the reply and the confirm link go out through SES, like
  the account emails. Without it the request is still saved and the store
  hidden, but no reply is sent.
- `IMAGES_BUCKET` (`sectionary-blocks-eu`), `IMAGES_DISTRIBUTION_ID`
  (`E2GU7OCV7AC7N4`, the images distribution, not the site's),
  `S3_PUBLIC_BASE_URL` (`https://d1jstas0718wp8.cloudfront.net`) and
  `AWS_REGION`: where files are deleted. Without the first two, removal
  refuses and deletes nothing. The web task's role needs `s3:ListBucket` and
  `s3:DeleteObject` on the bucket and `cloudfront:CreateInvalidation` on the
  distribution.
- `REMOVAL_ALERTS_TO`: comma-separated addresses for the 24-hour warning.
  Unset, the warning is only logged.
- `REMOVAL_CLOCK=off` stops the clock on a server.

## Limits

- Five requests an hour per visitor, three a day per store. The form has the
  waitlist's honeypot.
- At most ten other domains in one request.

## What we cannot recall

Search engines and social sites may hold cached copies of pictures, and
database backups keep rows until they expire. The reply and the bot page say
so, and neither claims instant erasure everywhere. The old DigitalOcean Spaces
bucket (`sectionary-blocks`, docs/AWS.md) holds copies from before 3 Nov 2026
until it is deleted, and staff AI snapshots in `AI_BUCKET` built before a
removal keep what they held (the brief's question 3). Later snapshots read the
database, so they leave the store out.
