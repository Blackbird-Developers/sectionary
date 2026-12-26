# Competitor Watch

An account picks stores to watch: five on Pro, one on Free. Each store's home page is checked once a week, a person
reviews what changed, and each account gets one private weekly issue. However many accounts watch a store, it is
checked once and reviewed once.

**So far it runs on made-up stores only.** It visits no website and sends no email. Every switch is off.

| Switch | Where | What it turns on |
|---|---|---|
| `WATCH_UI=on` | web | `/watch`, `/watch/[id]` and `/api/watch/*`; otherwise all 404 |
| `WATCH_SHOTS_DIR=<folder>` | web | The weekly pictures are served from this folder; unset, none is served or named |
| `WATCH_REVIEW=on` | web | `/review/watch` and `/api/reviews/watch/*`, for staff; otherwise all 404 |
| `WATCH_SAMPLES=on` | web | made-up examples and tests beside each change, and `/watch/samples`; never in a production build |
| `WATCH_SCHEDULE=on` | platform | `npm run watch-run`, which also refuses a database that is not on this computer, and the schedule's runs (below) |
| `WATCH_STOP=on` | platform | stops the schedule: no run starts new work, not even a retry that is due |
| `WATCH_CAP` | platform | the most checks in a week for the schedule, 10 when not set; 0 queues nothing |
| `WATCH_PUBLISH=on` | platform | `npm run watch-publish`: freezes the week's lists and builds the issues |
| `WATCH_REQUESTS=on` | web and platform | `/api/watch/requests`, staff's `/api/reviews/watch/requests`, `npm run watch-requests`, and the same work in each of the schedule's wakeups; otherwise 404, and neither does anything |
| `WATCH_CAPACITY` | platform | the most stores checked a week, for admitting them (below); 0 when not set |
| `WATCH_WEEKLY_AT` | platform | the weekly run on another day or at another time, UTC, like `tue 09:00`; Monday 06:00 when not set |
| `WATCH_LIBRARY` | web | a file of made-up examples for a private test: the idea in each issue (below). Never read in a production build |
| `WATCH_ADMIT=on` | platform | `npm run watch-admit` may write: admit, pause and resume a store. Its dry run and `--status` need no switch |

The menu shows Watch, and a store's page its Add to Watch button, only to an account that may use it (below).

## Who may use it: the pilot

With `WATCH_UI` on, Watch is still only for invited accounts. An account is invited by hand in the database, the way
staff are marked:

```sql
UPDATE users SET watch_pilot = true WHERE lower(email) = lower('someone@example.com');
```

Setting it back to false takes the account out at once; what it had chosen stays in the database, unseen.

| Who asks | Routes (`/api/watch/*`) | Pages (`/watch`, `/watch/[id]`) |
|---|---|---|
| Anyone, `WATCH_UI` off | 404 | 404 |
| Signed out | 401 `SIGN_IN_REQUIRED` | the sign-in prompt |
| Signed in, not invited | 404 `NOT_FOUND`, the same as off | 404 |
| Signed in and invited | the answer | the page |

One function decides it: `watchAccess(user)` in `web/src/server/watch.ts` answers `off`, `signed-out`, `not-invited` or
`ok`. Routes get it through `watchUser(request)`; a new page or route asks one of the two and nothing else. Staff
review has its own check (`watchReviewer`, `web/src/server/watch-queue.ts`): a reviewer is not in the pilot unless
invited, and an invited customer cannot review.

## A store's history

`/watch/stores/[id]` shows each week of one watched store, the newest first, read from the shared checks
(`web/src/server/watch-history.ts`): only approved changes, with their dates, page, market and screen. A week with no
check reads as missed, never quiet, and every week names the last check that worked. When the newest weeks were missed,
the page leads with that. A store the account doesn't watch is a 404.

The examples from other stores and the tests beside a change are made up (`web/src/lib/watch-samples.ts`) until real
ones are served, and show only with `WATCH_SAMPLES=on`.

## The idea in an issue

When staff approve a change they may say which shopper question it speaks to (`web/src/lib/watch-questions.ts`) and, in
one sentence that customers will read, how. The issue can then bring one idea: a reviewed example from another
category that answers the same question, and one test to try, with its measure. The rules are in
`web/src/lib/watch-recommendations.ts`, and `web/src/server/watch-recommend.ts` feeds them with what is saved.

- One idea an issue, however many stores changed. No example fits: the change stays, and the issue says there is no test.
- A quiet week can bring an idea from the library instead, with the date it was reviewed, and only when a store was
  checked and had not changed. A missed week, and a week whose change was withdrawn, bring none.
- It is worked out each time the issue is read, so a correction, a withdrawal, a removed store or an example taken down
  is in the next read of every issue. Which example it was is not kept with the issue yet: that needs a migration.
- An example can be in an issue when it was approved before the issue was written, or before its week ended. One that is
  approved after an issue came out is never added to it.
- The question and the sentence are kept with the decision (`watch_reviews.became`). A correction asks for them again.

The reviewed examples are in the database (migration 0071). They are loaded by hand, never kept in this repository, and
the app reads them and writes none: `watch_examples` has one example a row (`EditorialExample` in
`web/src/lib/watch-recommendations.ts`), and `watch_store_categories` the category of each store that can be watched, by
its address. The table takes no made-up example.

An example shows when all of this holds: it is `approved` and `active`; a second person reviewed it (`secondReviewed`,
`approvedAt`) after the page was seen (`observedAt`); its store is in another category than the watched one
(`targetCategory`); its `decision` is one of the questions in `web/src/lib/watch-questions.ts`, word for word, and the one
the change was given; and no text in it is empty or holds a link. Save it before the week's issues are made. To take it
down, set its `sourceStatus` to `removed`. Without an example an issue has its changes and no idea.

For a private test on one computer a file of made-up examples takes their place: `WATCH_LIBRARY` names it. They are marked
as made up on the screen, and a production build never reads the file. The question a quiet week may speak to is in that
file only, so far.

## See it

From `web/`, then open the address it prints:

```bash
npm run watch:demo
```

## Which stores are checked: admitting, pausing and resuming

A store gets its weekly check through one door: `npm run watch-admit`, from `platform/` (`platform/src/watch-admit.ts`,
`admitStores` in `web/src/server/watch-admit.ts`). Staff run it. It visits nothing; it decides whether the weekly job may.

```bash
npm run watch-admit -- --file stores.json --cap 10                                   # dry run: what it would do
WATCH_ADMIT=on npm run watch-admit -- --file stores.json --cap 10 --by you@blimp.example --apply
npm run watch-admit -- --status                                                      # every profile, and when it is next due
WATCH_ADMIT=on npm run watch-admit -- --pause <profile id> --reason "Why" --by you@blimp.example
WATCH_ADMIT=on npm run watch-admit -- --resume <profile id> --cap 10 --reason "Why" --by you@blimp.example
```

`stores.json` is a list such as `[{ "store": "beanpost.example", "market": "IE" }]`; `page`, `viewport` and
`settingsVersion` are optional.

- **One profile a storefront, page, market, viewport and settings version.** `www`, the scheme, a query and a trailing
  slash do not make another store, so the same list run twice, or one store written two ways, makes one profile.
  Another market, viewport or page is another profile with a baseline of its own: regional versions are never compared.
- **An address is read as text.** Nothing is visited. An address in numbers, a name inside a network, a port or a
  password in the address is refused.
- **Capacity** (`--cap`, or `WATCH_CAPACITY`; 0 without both, which admits none) is the most stores checked a week:
  profiles paid for and not paused. It is counted with the exclusions under one lock, so two runs at once cannot both
  take the last place.
- **Refused:** a store on the block list (`config/blocklist.txt`, `config/own-sites.txt`), one whose removal was
  approved, one the library hides, and any store once every place is taken.
- **The block list's copy.** The web app's image does not hold the two files, so every run of this command that writes,
  and every pass of `npm run watch-requests`, copies them into `watch_blocked_hosts` (migration 67), where the web app
  reads them. A host added to the files is refused on the site from the next such run. If either file cannot be read
  the copy is left as it is, and the command says so: an empty copy would unblock every store.
- **A test page on this computer.** `WATCH_ADMIT_LOCAL=on` also lets in a page served by the computer the command runs
  on, written in full: `http://127.0.0.1:4192/` or `http://localhost:3000/`. The profile keeps that address, port
  included, and is made by the same decisions as a store's: capacity, the block list, approved removals. It is for a
  test, so the command refuses the switch on any database that is not on this computer. Every other address that is
  not a public store's stays refused, with or without it.
- **The dry run** makes the same decisions in the same transaction and undoes them, so it cannot differ from the real run.
  A line that is a store further up the list written another way reads "same store" and is counted once.
- **The preview on made-up stores.** `npm run watch-admit-preview` (from `platform/`, `platform/src/watch-admit-preview.ts`)
  runs the dry run as its own process on a throwaway database, with the list in `fixtures/watch/admit/preview.json`: one
  store written two ways, the same store for another market, and a store whose removal was approved. It runs twice with
  places free and once with none, then prints what was expected beside what happened, and checks that every table and
  the queue of checks hold the same rows afterwards. It visits nothing and admits nothing.
- **Pause** stops the check: none is queued, one that waits is not made, nobody can newly choose the store, and its
  place is free. Accounts that watch it keep it, shown as paused. **Resume** looks at the exclusions and the capacity
  again, and brings the store back as it was: watchable if it had two comparable approved checks.
- **A profile that is not paid for** reads as paused everywhere, is not checked and takes no place.
- **The record:** every admission, refusal, pause and resume is a row in `watch_admissions`, with who (a staff
  account), why, and the places taken at that moment. Everything that writes needs `--by`, a staff account's address.
- **Next due** is not stored: it is this week until the week's check exists, then next week, and nothing while the
  store is paused, not paid for or removed (`admissionStatus`).

## Asking for a store that is not checked yet

An account asks once (`POST /api/watch/requests`, "Add to Watch"). From then on it is told one thing, **requested**,
until the store is published or staff decline it for good. Everything in between is staff's to see and nobody else's.

**A store that may not be asked for is "unavailable".** That is a store on the block list, one whose removal a Blimp
admin approved, and one the library has and does not show: the three reasons admission refuses a store, as one rule
(`watch_unavailable()`, migration 67). The lookup (`GET /api/watch/coverage`) answers `unavailable`, so the page
offers no form. The save looks again and answers 409 `WATCH_UNAVAILABLE` with "This store is currently unavailable.":
no request, no storefront and no store row is written, and nothing is queued. Nobody is told which reason it is. A
removal request that waits, is verified or was rejected changes nothing. A save and an approval at the same instant
take turns: the save sees the approval, or was there first.

A request that was saved before its store became unavailable reads `unavailable` from that moment, whatever it read
before. The next pass ends it without a word when the store was blocked or removed (the request's state becomes
`unavailable`, with no reason kept), and a profile that came from it and that nobody watches is no longer paid for.
A store the library only hides keeps its request: it may be shown again.

**Each request keeps its type** (`watch_requests.kind`), which the server decides when it is saved: `index` when the
library did not have the store, `monitor` when it had the store without a weekly check. The answer carries it, so the
page says "Site Indexing Requested" or "Weekly Monitoring Requested" after a reload too. One pass takes both types
through the same door.

1. **Saved.** The address is read as text (`storefrontOf`): the home page of the host, in the pilot's market, on a
   desktop. Nothing is visited. Behind the account's private request (`watch_requests`) stands one shared candidate
   for the storefront (`watch_candidates`), however many accounts ask and however they write the address. Sent again,
   the request is found and nothing is added.
2. **Looked at.** `WATCH_REQUESTS=on npm run watch-requests -- --cap 10` (from `platform/`, `workRequests`) takes
   each waiting storefront, the longest waiting first, through the same door as staff's admissions: the block list,
   approved removals and the capacity, under one lock. Admitted, it gets one profile and its first check is queued for
   this week. Otherwise it keeps waiting and the candidate's `hold` says why. Safe to run again, on a schedule, and
   twice at once: one profile, one place, one first check.
3. **Checked and reviewed.** The weekly job makes the check and a person reviews it, once, like any other. After the
   first approval the job queues the next week's check by itself. A check that fails, or that staff reject, changes
   nothing an account is told.
4. **Published.** Once two comparable checks are approved and the store is still paid for and allowed, the next run
   publishes it and tells every account that asked. Nobody approves a third time: staff's two approvals are the
   decision. One approved check, or two of which the second could not be compared with the first, publish nothing.
   Until that moment the store cannot be chosen by anyone (`watch_offered()`), and the lookup calls it unknown, so
   nobody learns that someone asked. A publication that does not go through leaves every request as it was, and the
   next pass tries again.
5. **Chosen.** Publishing chooses nothing for anybody. The account takes the store, or swaps it in, through
   `set_watch()`, which counts its places and looks at the store again under the lock. A switch that fails keeps the
   store it had.

**A final decline** is staff's alone (`POST /api/reviews/watch/requests/[id]`, or `npm run watch-requests --
--decline <candidate id> --reason "..." --by you@blimp.example`). It needs a reason written for the customer; each
account that asked sees "declined" with that reason and may ask again, which is a new request. Staff's own note stays
with staff. No capture result, hold or problem word is ever a decline: a store that refuses us waits for a person to
decide, in their own words. Declining stops the store's weekly check and frees its place. Staff reopen a declined
store with `--retry`, and the next run goes on with it.

**What staff see** (`/review/watch/requests`, from `GET /api/reviews/watch/requests`, or `npm run watch-requests --
--queue`): one row a storefront, how many accounts wait and never who, what holds it, and how its checks stand. The
page declines with the reason for the customer (and a note that stays with staff) and reopens a declined store; one
asked for again since its decline says so.

**Private to the account:** its requests are in its export (`watch_data()`: what it typed, the status, and the reason
it was given) and go when the account is deleted. The shared candidate, the profile and the checks stay, and the
other accounts' requests are untouched.

Not built: withdrawing a request, a timeline of progress, and requests that expire.

## How a week goes

1. `queueWeek` makes one check for each store that is funded and may be shown. The database allows one check a store and
   week (`UNIQUE`), so running it again adds nothing.
2. `runWeek` takes each check under a lease, looks at the page and compares it with the last approved check
   (`web/src/server/watch-compare.ts`, rules only). A look that fails is tried three times, then the week is "missed". A
   run that dies gives its check back when its lease ends.
3. A person decides at `/review/watch` (`web/src/server/watch-review.ts`). Each decision is kept with its reason, and what was corrected,
   in `watch_reviews`. Nothing unreviewed is ever shown. Weeks of one store are approved in order: a later one already
   waiting is compared again, so a change is reported once.
4. `npm run watch-publish` (`platform/src/watch-publish.ts`) gives each account its issue: it freezes the list of
   stores each account watched at the week's cutoff, then builds the issues from that list. The issue keeps which
   stores it covers; the changes are read through the shared check, so one correction reaches every issue.

## The weekly cutoff and publishing

**A week's cutoff is the Monday after it, 00:00 UTC.** A week is named by its Monday: the week of 14 December is 14 to
20 December, and its list is frozen at Monday 21 December 00:00 UTC. The issue for that week holds the stores the
account watched when that moment came. A store added, swapped or stopped at that instant or after it counts from the
next week's issue. The test market is Ireland (`IE`). (Art, 21 December 2026.)

```bash
WATCH_PUBLISH=on npm run watch-publish                                  # the week that ended last, from platform/
WATCH_PUBLISH=on npm run watch-publish -- --week 2026-12-14             # that week: a missed cutoff, or a run to finish
WATCH_PUBLISH=on npm run watch-publish -- --week 2026-12-14 --limit 1   # at most one issue in this run
```

It prints one line, for example `Week of 2026-12-14: list frozen now (2 accounts, 2 stores). 2 issues made, 2 in all.`
"made" is what this run added. It adds `1 account still to do: run it again.` while accounts wait for their issue,
and `1 account skipped: no longer in the pilot.` for an account taken out since the list was frozen. The week is
complete when nobody is still to do.

- **Who is in the list:** accounts in the pilot, with the stores they watched when the cutoff came (taken before it,
  and not stopped before it), the longest watched first, as many as the plan allows.
- **Where it reads from:** the history of what was watched (`watch_selection_spans`, kept by a trigger on
  `watch_selections`), not what is watched now. So a run on Wednesday, or weeks late, freezes the same list.
- **A goal changed** on a store still watched counts from the next cutoff, like any other change: the change ends one
  stretch and starts the next at the same instant, so a cutoff falls in exactly one of them (migration 0069). The
  store keeps its place in the list: the list is ordered by `watched_since`, when the account began watching the
  store, which a goal change keeps and a stop followed by a new watch starts again.
- **A store taken again** never starts its new stretch before the last one ended, even when a watch and a stop are
  sent at the same moment (migration 0070). So no cutoff falls in two stretches, and a store is never twice in a week's
  list.
- **Frozen once:** the list is saved in `watch_weeks` and `watch_week_selections` in one transaction. A second run
  finds it and changes nothing, whatever the accounts did meanwhile.
- **A run that died, or was stopped by `--limit`:** run the same command again. Accounts that have their issue are
  left alone; the rest get theirs.
- **An account taken out of the pilot** after the list was frozen gets no issue, on that run or a later one: the pilot
  is asked again as each issue is written. An issue it already had stays in the database and no route gives it to an
  account outside the pilot. Put back in the pilot later, a run for that week gives it the issue it missed.
- **A cutoff nobody ran:** run it with `--week` for that Monday. A week whose cutoff has not come is refused.
- **Quiet and missed weeks** get an issue too: it says the store did not change, or was not checked and why.
- **A check approved late** shows in the issue when it is approved; nothing unreviewed is ever shown.
- **Two things are read as they are when the list is frozen**, because no history of them is kept: who is in the
  pilot, and the plan (how many stores). Run on time and they are right.

The demo and the acceptance script run this command; neither calls the builder itself.

**The pilot replay.** `npm run watch-replay` (from `platform/`, `platform/src/watch-replay.ts`) runs the command on a throwaway
database with made-up accounts, for the week of 14 December 2026 and its cutoff: a run stopped after one issue and
run twice more (two issues in all), choices changed after the cutoff, an account that took its store at the cutoff's
exact instant, a week nobody ran, an account taken out of the pilot before its issue was written, and goals changed
at and after a cutoff nobody ran. It prints each command with what it printed, and 21 checks. `npm test` runs it too.

## Rules to keep

- A store can be watched after two comparable approved checks (`watch_profiles.status` becomes `active`), and is
  checked only while `funded` is true. It is false by default.
- Places are counted by `set_watch()` in the database, under a lock. The app's role cannot write selections itself.
- Under that lock `set_watch()` looks at the store again: it must be active, paid for and allowed to be shown, whatever
  the lookup said a moment before. It holds the store's row meanwhile, so a pause either comes first and is seen or
  waits. A swap that is refused changes nothing: the store it would have replaced is still watched.
- A check keeps what it saw as text in `watch_checks.observation`. It makes no capture and changes no library page.
- A store that Blimp has only because Watch checks it is on none of the site's lists, and its own address there is a 404:
  to list it would tell that someone asked for it. Admitting it marks its row (`sites.sources`, `WATCH_SOURCE`), and
  `STORE_SHOWN` (`web/src/server/sites.ts`) leaves it out until a capture of it goes live.
- `watch_reviews` is there to be learned from. `watch_selections`, `watch_issues` and `watch_feedback` are private to
  the account: never use them for training, and never show them to another account.
- Only an approved removal takes a store out of Watch (`removal_approved()`, migrations 64 and 68). While a request
  waits, when the owner is verified and when an admin says no, the store is checked, shown and can be chosen as before.
  The same holds for a request that is only `resolved`: that says it was closed, by a command or a time limit, and
  nobody approved anything. Only the status `approved` counts. Once approved, the store shows nothing, in past issues
  too, cannot be chosen, and its waiting check is not made.
- The migration that brings the admin's decision (BLIMP-29) has to keep an approved request reading as approved after
  the removal was carried out, or the store comes back: keep the status, or record the approval in a column of its
  own and change `removal_approved()`, the one place Watch reads a request.
- An approval and a swap take turns on the store's row. A swap that meets an approved removal is refused and keeps the
  store it would have replaced. A swap that got there first keeps its place; the store then shows as unavailable.
- A check that is running when a removal is approved writes nothing: what it saw is dropped, the check is missed and
  not tried again. A check that waits for review then can no longer be approved or rejected, and no later run visits
  the store.
- The rules leave out products inside a grid, menus, cookie notices and rotating banners. A page whose headings cannot
  be read is "not comparable", never "no change", so its store cannot be watched.
- Nothing here depends on the store's platform.

## The two-account check

From `web/`:

```bash
npm run watch:integration             # one week, as two customers and a reviewer use it
npm run watch:integration -- --prove  # each known fault put in, one at a time
```

One made-up store, Leaf Club, is checked by the weekly job from its command line, in a throwaway database. Two
customers watch it, and one person reviews for staff, through the app's own routes. Weeks 1 and 2 make the store
watchable. In week 3 the job finds two changes, both customers' issues are published while the check waits, staff
approve one change and dismiss the other, and each customer answers with a note. The job and the publishing run more
than once. It visits no website, sends nothing and uses no AI.

Issues are published by `publishWeek` (`web/src/server/watch-issues.ts`), which is what `npm run watch-publish` runs:
the week's list is frozen at its cutoff, and each customer gets one issue. The check calls it in its own process, so
that `--prove`'s faults reach it; the command line around it is checked by `npm run watch-replay` (`platform/`).

It fails on:

- a duplicate: a second check of the store in a week, or a second issue for a customer;
- a draft shown: anything before the review, or after it a change staff did not approve;
- a cross-account read: a customer opening, answering or seeing the other's issue, answers, notes or account.

It ends with the week's counts, `1 check, 1 review (2 decisions on changes), 2 issues`, also written as JSON to
`WATCH_COUNTS_FILE` when that is set. Its output names no account or id.

`--prove` puts in one fault at a time (`scripts/watch-inject.mjs` changes the code in memory, for that run only) and
passes only when each fault is caught by its own checks and nothing else fails:

| Fault | What it changes | Caught by |
|---|---|---|
| `duplicate-issue` | publishing no longer skips an account that has its issue, and the database's rule is gone | 3 `duplicate` checks |
| `draft-before-review` | an issue reads a check that waits for review as approved, and shows its changes | 3 `draft` checks |
| `visible-draft` | approving a check publishes every change, the dismissed ones too | 3 `draft` checks |
| `cross-account-read` | an issue is read by its id alone, not by its owner's | 4 `private` checks |

If the code a fault changes is rewritten, `--prove` stops and says so: rewrite the fault, don't drop it.

In CI the check is a job of its own, and adds its counts to the job summary. The concurrency suite
(`platform/src/watch-concurrency.test.ts`) runs in another job, with a real Postgres; there `WATCH_TEST_REQUIRED=on`
makes a missing database a failure, so a skipped run never shows green. To turn the two-account check off, delete its
job in `.github/workflows/ci.yml`: nothing else uses it.

When Watch checks real pages, the real weekly command takes the place of the fixture job (`runJob` in
`web/scripts/watch-integration.mts`); the checks and the counts stay.

## The schedule

`platform/src/watch-schedule.ts` says when the weekly job and the publisher run. It is off unless `WATCH_SCHEDULE=on`,
and nothing starts it in AWS (below). The lab runs it on one computer.

| Trigger | When | What it does |
|---|---|---|
| Weekly run | Monday 06:00 UTC, or `WATCH_WEEKLY_AT` | queues the week's checks, up to `WATCH_CAP`, and looks at those due |
| Wakeup | every 5 minutes | ends what can no longer happen, and looks at the checks due again: a failed look once its 30 minutes are over, a run that died once its 10-minute lease has ended. With `WATCH_REQUESTS=on` it first does what `npm run watch-requests` does: it admits the stores accounts asked for, up to `WATCH_CAPACITY`, and publishes a store once its two comparable checks are approved |
| Publishing | Monday 00:00 UTC, the cutoff of the week that just ended | freezes that week's list and makes each account's issue, as `npm run watch-publish` does; off unless `WATCH_PUBLISH=on` as well |

The weekly run and the wakeups use the weekly job (`watch-run.ts`) as it is: a look is tried three times in all, and a
run repeated never queues or looks at a check twice. The publishing run uses the publisher (`watch-issues.ts`) as it is:
run again, it makes no issue twice. Every run has an id, such as `weekly-20270104T0600Z-1a2b3c`, and prints it with
the week's totals: due, attempted, missed, pending, approved and published. A store that was due but never queued
counts as due, and as missed once its week is over.

Runs may overlap. A week is queued under one lock, a check is held by one run on its lease, stores are admitted by one run
at a time, and a week's list is frozen once.

Alerts go to a local alert log, one JSON line each, and an alert is raised once. Each is for one of two people: who looks
after the runs (`ops-on-duty`), or who reviews the checks (`review-on-duty`). [WATCH-RECOVERY.md](WATCH-RECOVERY.md)
says what to do about each.

| Alert | For | When |
|---|---|---|
| `missed-run` | `ops-on-duty` | two hours after the weekly run's time (Monday 08:00 UTC), a store that was due by that time has no check, though the cap leaves room for it. A store admitted or resumed later waits for the next run and is not missed |
| `missed-wakeup` | `ops-on-duty` | a check waited two hours or more past the time of its next try, so the wakeups did not come, or the schedule was stopped. It comes from the first run after the gap. Once a day at most |
| `retries-exhausted` | `ops-on-duty` | a check failed its last try and is missed that week: the third, or the first when trying again would not help, as with a store that refuses us or a page that is not there |
| `missed-publish` | `ops-on-duty` | from Monday 02:00 UTC, two hours after the cutoff, when publishing is on and an account in the pilot that watched stores at the cutoff has no issue for the week that ended |
| `week-full` | `ops-on-duty` | the week has all the checks `WATCH_CAP` allows, and a store that is due has none. Once a week |
| `places-full` | `ops-on-duty` | a store an account asked for waits because all the places `WATCH_CAPACITY` allows are taken. Once a week |
| `overdue-review` | `review-on-duty` | a check has waited 48 hours for a decision. Once a day, from 06:00 UTC, for as long as one waits |

A cap of 0, or no capacity, is a choice and raises nothing.

To stop it, set `WATCH_STOP=on`: no run starts anything, not even a retry or a publishing run that is due. Take it off
and work goes on where it was, with nothing done twice.

`npm run watch-schedule-replay` (from `platform/`) plays all of this on a test clock, with a throwaway database,
made-up stores, a made-up look and a temporary alert log: 42 checks, which `npm test` runs too. The test clock reaches
the database's own `now()` because PGlite runs in the same process; a real Postgres keeps its own time.

One run now, on a database on this computer and with made-up pages:

```bash
WATCH_SCHEDULE=on npm run watch-schedule -- weekly --fixtures ../fixtures/watch --alerts alerts.jsonl   # or wakeup
WATCH_SCHEDULE=on WATCH_PUBLISH=on npm run watch-schedule -- publish
```

### In AWS: not turned on

`ops/aws/watch-schedules.json` is how AWS would start the three runs: three EventBridge schedules, each starting the
`sectionary-crawler` task with `watch-schedule weekly`, `wakeup` or `publish`. Nobody has applied it and every schedule
in it is disabled; `npm test` checks that, and that its times are the ones above. Enabled by mistake it would still do
nothing: the crawler's image does not know the command yet, and the command refuses any database that is not on this
computer. What has to be there first:

- the approval, and a name for each of the two people on duty;
- a look at real stores for the command, which has made-up pages only;
- the alert log as a table, which needs a migration (two tasks cannot safely write one file), and a way to reach the
  person;
- `watch-schedule` among the commands the crawler's image runs (`ops/crawler/run.ts`), and the switches on its task;
- a role that may start that task, as `ops/aws/crawler-dispatch-policy.json` allows the retakes' dispatcher;
- one start of each by hand. The scheduler's own pages do not show a task's command given in `Input`, or say which
  revision a task definition named without one means there (ECS itself takes the newest), so both have to be seen working;
- an alarm from outside for when the wakeups themselves stop.

A wakeup every 5 minutes is 288 task starts a day. At about 2 minutes each, on the crawler's size, that is about 35 dollars
a month; a small task that is always on, as the retakes' dispatcher is, costs about 14 ([CRAWLER-AWS.md](CRAWLER-AWS.md)).

## The lab: the schedule on a test clock, with the app

From `web/`:

```bash
npm run watch:lab
```

It needs `npm ci` in `web/` and in `platform/`, whose `tsx` it runs under. One process holds a throwaway database with
every migration, the schedule on a test clock, and the app at http://localhost:3210 on that same database, with every
Watch switch on. The clock starts at Monday 30 November 2026 05:50 UTC (`--start` sets another time) and runs on from
there. There are four made-up stores, market IE, put in as stores that can be watched already, and four people on Pro.
Sign in at http://localhost:3211/one (account A) or /two (account B), both in the pilot, /three (not in the pilot), or
/staff (reviews the checks at /review/watch). Each sign-in is a new session. Nobody watches anything at first.

From a second terminal, in `web/`, move the clock on:

```bash
npm run watch:clock -- --to 2026-11-30T06:05Z
```

`--by 7d` (or `3h`, `30m`, `1w`) and `--next` move it too. With no option it says where the clock is and what is due
next, and `--run weekly`, `--run wakeup` or `--run publish` runs one now. The clock only moves forward. On the way,
everything due runs in order and prints its line: the publishing run at Monday 00:00 UTC, the wakeup at 02:00 that
checks the issues are out, the weekly run at 06:00, the wakeup at 08:00 that checks it happened, a wakeup whenever a
check is due again, and the one that tells a check has waited two days for a decision. Ctrl+C in the first terminal
ends it, database and all. Started again, it is a fresh one.

`--weekly "tue 09:00"` puts the weekly run on another day or at another time. `--keep <folder>` keeps the database there
instead of in memory, and `--resume` then goes on where that lab was stopped.

**The pilot run** (`npm run watch:pilot`) is this lab with the whole journey of one made-up home page, from the first
request for it to the weekly briefs, a correction and a removal: [WATCH-PILOT.md](WATCH-PILOT.md) has its steps and the
counts to expect, and `npm run watch:pilot-check` does all of them by itself.

A run with the made-up pages (`fixtures/watch/<week>/<host>.json`):

| Move the clock to | What prints | Then |
|---|---|---|
| `2026-11-30T06:05Z` | the weekly run: 4 queued, 3 looked at, 1 missed (`pawplan.example` has no page that week, which raises `retries-exhausted`) | staff approves the three first checks; A watches `beanpost.example` and `leafclub.example`, B watches `beanpost.example` |
| `2026-12-07T06:05Z` | at 00:00 the publishing run for the week of 30 November: list frozen now (2 accounts, 3 stores), 2 issues made; at 06:00 the weekly run: 3 looked at, 1 to try again (`suds.example`) | A's /watch shows "First check done"; staff sees Beanpost with two changes (the headline and the offer), Leaf Club with none and Pawplan's first check, and approves them |
| `2026-12-14T06:05Z` | on 7 December `suds.example` times out again at 06:35 and at 07:10, its third try, which raises `retries-exhausted`; on 14 December at 00:00 the publishing run for the week of 7 December: list frozen now (2 accounts, 3 stores), 2 issues made | B's issue: 2 changes at 1 store, each with what the page said before and after |

The stores count is per account: a store two accounts watch counts twice.

### With the crawler's look

`--look crawler` is the crawler's own look (`src/watch-look.ts`) in one headless browser, so it needs `npm ci` at the top of
the repository as well, and Playwright's Chromium (or `CRAWLER_BROWSER=chrome` for Google Chrome). It reads a store at the
address on this computer that `--store` or `--unknown` gives it, and visits nothing else. `--look <module>` takes any
other module that exports `createLook()`, which resolves to `{ look, close }` (`Look` is in `platform/src/watch-run.ts`).

Serve the made-up Irish store from the top of the repository, on this computer only:

```bash
npm run watch-look:irish -- --serve
```

Then, from `web/`:

```bash
npm run watch:lab -- --look crawler --store corrlough.example=http://127.0.0.1:4192/ --start 2026-11-23T05:50Z
```

`--store <name>=<url>` admits the store with the real `npm run watch-admit`, as its own process with `WATCH_ADMIT=on` and
`WATCH_ADMIT_LOCAL=on`, and prints what it said. The command names a page on this computer by its address, and the Watch
page's lookup takes no address in numbers, so the lab then gives the store `<name>` and the address `https://<name>/`:
accounts find it by that, one that asks for it gets this same store, and its page is still read at `<url>`. Like any
store that was just admitted it is new: A and B can watch it once staff has approved two comparable checks. Only the lab
lets its look read a page on 127.0.0.1 (`CRAWLER_ALLOW_PRIVATE`, which it sets for itself).

`--unknown <name>=<url>` in place of `--store` puts nothing in: the store is there once an account asks for it, so one
request can be followed from the click to the brief. Ask for `corrlough.example` at /watch, then:

```bash
npm run watch:clock -- --run wakeup
```

The wakeup admits the store and makes its first check, which staff approve at /review/watch. The weekly run on the
Monday after makes the second (`--to 2026-11-30T06:05Z`), staff approve that too, and one more `--run wakeup` publishes
the store: the account that asked can watch it. All of it is on the lab's clock. `npm run watch-requests` does the same
work outside the lab, on this computer's date and at the store's real address, so it has no part in this.

To move the page on for a week, open http://127.0.0.1:4192/_blimp/version/copy (only noise: a new cache number, session
token and basket count) or /button (the main button reworded) before the clock reaches Monday 06:00, and /original to
go back.

A run like this, with staff approving each week: the week of 23 November read the original page (a first check), and the
week of 30 November the copy (unchanged). That is two comparable checks, so from then on the store could be watched, and A
and B watched it that Monday. The week of 7 December read the button version ("The main button changed from “Shop the
knits” to “Find your jumper”."). The publishing run at 7 December 00:00 made 2 quiet issues ("Checked. Nothing material
changed."), and the one at 14 December 00:00 made 2 issues, each with that one change.

## The weekly picture

Decided 26 December 2026: Watch keeps one picture of the page with each weekly check, so the history can show before
and after as pages. Built so far is taking, keeping and serving it, and showing it to the account and to the reviewer.

- **Taken by the look** (`src/watch-look.ts`, `WatchAsk.shot`), last, and only when the look is complete: one JPEG of
  the whole page from its top, as the library takes its own (floating things hidden, people blurred, moving parts
  still). The capture names it (`shot`) and says where each section sits on it (`sections[].box`). A look that did
  not work leaves no picture, and a picture that could not be taken does not fail the look.
- **Kept beside the check** (migration 0072): `watch_checks.shot_key`, `shot_width`, `shot_height`. Only a check
  waiting for review or approved can have one. The key is `watch/<profile>/<week>/<check>-<attempt>.jpg`, written once
  and never reused. It is a place in Watch's private storage, never an address, and never the library's public bucket.
- **Never compared.** Changes come from the words alone, as before. Each change now also says which section of each
  page it is about (`watch_findings.before_section`, `after_section`), which is where to look on the two pictures.
- **Deleted** when a person rejects the check (in the same statement), when the check or its profile is deleted, when
  the store's removal is approved, and when it is older than the 26 weeks the history shows. A profile's last approved
  check keeps its picture however old, and so does the check a kept week was compared with. The database lists the
  key (`watch_shot_removals`) and the weekly job removes the file, then the row (`platform/src/watch-shots.ts`); a file
  that could not be removed stays listed and is tried again.

- **Handed out by the app only** (`GET /api/watch/[profileId]/shots/[checkId]`, `web/src/server/watch-shots.ts`): to
  an account that watches the store, while the store may be shown, for a check a person approved. Anything else is the
  same 404. The answer is never kept by a browser or a CDN, so a store taken down stops showing before any clean-up
  runs. The app reads the folder `WATCH_SHOTS_DIR`; unset, it serves no picture and the history names none.
- **Named in the history** (`readHistory`): an approved week has `shot`, a changed week also `beforeShot` (the check it
  was compared with), and each change `beforeBox` and `afterBox`, its place on the two. All are paths of the app and
  pixel boxes: no storage key ever leaves the server.

- **Shown in the store's history** (`/watch/stores/[profileId]`, `web/src/components/watch-shots.tsx`): a changed week
  puts the earlier page beside this week's, each change outlined with its number from the list ("Whole page"), or cuts
  each change's own section out of the two ("Changes only"). Outlines and cut-outs are CSS over the one picture. A week
  with no picture, or one whose picture does not load, reads in words alone. `/watch/samples` shows it on two made-up
  drawings (`web/public/watch-samples/`).

- **Shown to the reviewer first** (`/review/watch`, `reviewShots` and `shotForReview` in `web/src/server/watch-shots.ts`):
  a check that waits shows its picture beside the one of the check it is compared with, each draft change outlined, and
  each change's own section cut out where it is decided, so a notice over the page or a half-loaded page is rejected
  before any customer sees it. Staff ask at their own path, `GET /api/reviews/watch/[checkId]/shot`: staff only, a 404
  while `WATCH_REVIEW` is off, and only for a check that waits or the one a waiting check is compared with. Once the
  check is decided that path answers 404, and the approved picture is the watchers' route's to serve.

Not built: a private bucket (the only store is a folder on one computer, written by `npm run watch-run -- --shots
FOLDER` and read through `WATCH_SHOTS_DIR`, as the weekly job only reads made-up pages), small
pictures on the week strip, and the slider and page-over-time views. Still to decide: whether 26 weeks is the right time to keep them.

## Going live needs migrations 0060 to 0072 first

The web app refuses to serve until every migration in its build is applied, so apply all thirteen before the merge.

## Going back

Roll the code back first, then run `platform/rollback/watch-0060-0072.sql`. It drops the eighteen `watch_*` tables, the
functions, the four triggers and `users.watch_pilot`, and takes the thirteen files out of the migration ledger so a later release
runs them again. It loses every Watch row and who was invited, and nothing else: the block list itself is two files
and is not touched. The pictures are files in Watch's private storage, which the script cannot reach: empty the
`watch/` prefix by hand. `npm run test:pg` proves it: after the script, a database that held Watch rows has the schema from
before 0060, and the thirteen files apply again.

## Not built yet

The weekly job's look at real stores (the crawler's look reads only pages on this computer, in the lab), and email.
