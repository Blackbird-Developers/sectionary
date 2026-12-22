# The crawler in AWS

The crawler (Lane A: `npm run crawl` and the commands around it) runs in AWS, so
no computer has to stay on for it. The code and the commands are the same as on
a computer. Only two things change: where the commands run, and where the files
are kept.

## Running a command

**Actions → Crawler → Run workflow** on GitHub, then type the command as it goes
after `npm run` on a computer. The workflow (`.github/workflows/crawler.yml`)
does three things:

1. It builds the image of the commit (`ops/crawler/Dockerfile`), unless ECR
   already has it, as it does soon after a merge ([After a merge](#after-a-merge)).
2. It starts the `sectionary-crawler` task in the `sectionary` cluster with your
   command.
3. It prints the command's output as it comes, and fails when the command fails.

| What | Type this |
|---|---|
| How the crawl is going (safe while one runs) | `crawl --report` |
| Once, before the first crawl: the computer's queue, from the hand-over bucket (Carrying a computer's queue over) | `queue-copy-in` |
| Carry on with what is queued | `crawl` |
| Queue the top 50 stores and capture them (read the warning below the table first) | `crawl --seed seeds/stores.validated.csv --limit 50` |
| Ask a running crawl to stop cleanly | `crawl --stop` |
| Failed and partial stores again | `crawl --retry-failed` |
| Start some stores over | `crawl --hosts a.com,b.com --recapture` |
| The images, to S3 (a page already done is skipped; add `--force` to do every page again) | `image-process data` |
| The import, into the database | `import ../data` |
| Retakes, from plan to import (`image-process` does only the retaken pages and any it has not finished; `import` still reads every page) | `retakes --plan retakes.json && crawl --retakes retakes.json && image-process data && import ../data` |
| A crawl that follows the stores' recipes | `recipes --out recipes.json && crawl --recipes recipes.json` |
| The day's A/B tests pass, then a capture of each new test, pinned versions included (`docs/AB-PINNING.md`) | `ab-library && ab-pass --seed data/ab-tests/library.csv && ab-capture --pin && ab-broken` |
| Picture the tests people answered "Can picture" on /review/ab, by hand (the review starts it by itself: [A/B pictures](#ab-pictures)) | `ab-asked --out ../data/ab-tests/asked.json && ab-capture --asked data/ab-tests/asked.json && ab-broken && ab-outcomes` |
| Blimp's own "Can't picture" answer on /review/ab for the tests a capture found cannot show (`docs/AB-PINNING.md`) | `ab-broken` |
| What the pass saw, into the database, its numbers, and what each new version does (Claude's key) | `ab-import && ab-report && ab-describe` |
| The smoke test: capture example.com, upload it, read it back | `hello-capture` |

> **Before the first `crawl --seed` in AWS:** the queue there starts empty
> (What is kept between runs). It knows nothing of the stores a computer has
> already captured, so seeding it captures those stores again, and their pages
> fill Incoming as new captures. Carry the computer's queue over first
> (Carrying a computer's queue over), or seed only stores Blimp does not have
> yet, with `--hosts`. Until the queue has stores, `crawl --seed` without
> `--hosts` stops and says so. `--empty-queue-ok` lets it fill an empty queue
> on purpose.

- **Pasted commands work.** You can paste `npm run` and the `--` after the name,
  so `npm run crawl -- --report` works too.
- **`&&` joins commands.** The next one starts only when the one before has
  worked. Nothing else a shell does (`;`, `|`, `>`) is accepted.
- **Each command runs in its own folder,** as on a computer:
  - the crawler's commands run in the repository;
  - `import`, `retakes`, `recipes`, `ab-library`, `ab-import`, `ab-report`,
    `ab-describe`, `ab-asked`, `ab-broken`, `ab-outcomes`, `ab-run`, `name-pages`, `retake-run`, `retake-dispatch`, `tag-blocks` and `rule-tag` run in `platform/`.

  So write paths as you would there (`import ../data`), and leave out `cd`.
  The commands `ab-capture` prints at the end for the pages it kept are typed
  the same way, without `npm run` and `cd`.
- **`RULE_HIDES=on` is a flag here.** That setting of the importer's
  `platform/.env` becomes `import ../data --rule-hides`.

**Long runs.** A GitHub run follows the task for 5 hours 40 minutes at most.
After that the run ends green with a note, and the task carries on by itself:

- `crawl --report` shows how it is going;
- `crawl --stop` stops it;
- its whole log stays in CloudWatch (`/ecs/sectionary-crawler`) for 30 days.

**Cancelling a run** while it follows the task stops the task, the way Ctrl+C
stops a crawl. The pages in flight finish first. ECS waits two minutes at most,
then ends the task, and the stores still running go back in line at the next
start.

## After a merge

A merge into `main` that changes what goes into the crawler's image (the
workflow's `paths`) builds the image and registers it as the newest revision of
`sectionary-crawler`. It starts no crawl and runs no command. Nobody has to run
the workflow for it.

- **Page retakes use it from then on.** Wait for the merge's Crawler run to end
  green before you retake a page to try a fix. A retake run that is already
  going keeps its image, and takes the pages sent while it goes.
- **The dispatcher does not.** It keeps the image it was set up with until
  `bash crawler-setup.sh` runs again (Setting it up, step 6). Do that after a
  change to `retake-dispatch`.
- **A migration goes in before the merge** (`cd platform && npm run
  db:migrate`). Nothing here waits for it. The web app refuses to start on a
  database that lacks a migration, and ECS rolls it back; the crawler has no such
  check. Three cases to know:
  - merged code that reads or writes a new table or column: every retake fails
    from the minute the image is registered until the migration runs;
  - a column added in `platform/src/schema.ts` to a table the importer writes
    (`sites`, `pages`, `captures`, `blocks`, `capture_diffs`) is enough, even if
    no crawler code uses it: every insert names all the columns in that file;
  - the web deploy failing for a missing migration does not stop the crawler's
    image. The two workflows do not wait for each other.

  To put it right, run the migration and press Try again on the failed retakes.
- **Merges build one at a time.** When several wait, only the newest is built,
  and GitHub shows the ones it skipped as cancelled.
- **The last image registered is the one retakes use.** Running an old Crawler
  run again (Re-run jobs) therefore puts its older code back. Run the workflow on
  `main` (`crawl --report` will do) to return to the newest.

## Instant retakes

Pressing **Retake this block** or **Retake the full page** in a review (or
**Retake** in Incoming) starts the retake in AWS at once. Either way the crawler
captures the whole page; `block_reviews.about` says which it was asked for. Nobody runs a command for it.

1. The retake review opens, and the database queues a job for its page
   (migration 0035, the trigger on `block_reviews`).
2. The dispatcher, the always-on service `sectionary-retake-dispatch`, sees
   the job within 5 seconds. It starts the `sectionary-crawler` task (its
   newest revision) with `retake-run --run <id>`. One run at a time: pages sent
   while a run is going join it.
3. The run plans the page from the reviewers' notes (the same plan as
   `retakes --plan`), captures it into its own folder under `data/retakes/`,
   uploads the pictures and imports it. Its own folder has its own lock, so a
   retake runs while a long crawl goes on. A retake records everything a page
   can show (`--clips --sliders --product --play --interact`): clips of what
   moves, sliders and videos pressed, the product gallery and options, an FAQ
   opened, cards hovered, quick views and filters. That makes a retake about
   3.5 minutes a page.
4. The new capture waits in Incoming, like any capture.

While it runs, the page's card shows the step, the time left and a bar. When it
ends, a toast says so: **Retake done** (with a link to Incoming), or **Retake
failed** with the reason and **Try again**. The time left starts from measured
times (about 4 minutes for one page: 1½ to start the task, about 1 a page, and
under 1 to upload and import) and then follows the typical retake of late.

- **It follows the same rules** as `retakes`: a page whose retakes did not fix
  it twice waits for a person, and the job says so instead of capturing it.
- **A failed retake is never tried again by itself.** It stays in the Failed
  list in Retakes until someone presses Try again, asks for a retake of that
  page again, or closes it. A store that refuses the crawler refuses it again.
- **A run that stops answering** (no heartbeat for 3 minutes, or its task
  stopped) is closed by the dispatcher, and its pages fail with a note. Try
  again queues them anew.
- **Logs:** the run's under `crawler/`, the dispatcher's under `dispatch/`, both
  in `/ecs/sectionary-crawler`.
- **The dispatcher runs the crawler image it was set up with.** The runs
  themselves always use the newest. After a change to `retake-dispatch`, run
  the setup script again to move the dispatcher to the newest image.

## A/B pictures

Answering **Can picture** on /review/ab (or **Try again** on a test that was
missed) asks when, as a page retake does. Nobody runs a command for it.

- **Now**: the database queues a job for the answer (migration 0051, the trigger
  on `ab_test_reviews`). The same dispatcher sees it within 5 seconds and starts
  the same crawler task, with `ab-run --run <id>`.
- **Later, with others**: the answer waits (`ab_test_reviews.later_at`) until
  someone presses **Start all** under Waiting, or the first 02:00 UTC after it.

`ab-run` (`platform/src/ab-run.ts`) takes the queued answers and does what the
commands above did by hand:

1. reads the stores' tests as they are today (`ab-pass --hosts`, `ab-import`);
2. pictures the answers (`ab-capture --asked`) into its own folder under
   `data/ab-runs/`, so it runs while a long crawl goes on. It shares the one
   ledger, `data/ab-captures.jsonl` (`--beside data`), so the limits hold
   whichever run visits a store: two pages and eight preview visits a day;
3. uploads and imports the pictures it kept, which wait in Incoming under the
   run "ab-capture <day>";
4. runs `ab-broken` and `ab-outcomes`, so each card says how it went.

The card shows the step and the time left, then **Pictured**, or **Missed** with
the reason. One page takes about 8 minutes from the press; a store's pages go one
after another, two stores at a time.

- **A store whose visits for the day are used up** puts its answer back to Later
  for the next night, and the card says why.
- **Trying again counts as a new answer**: the limits of one try a day and two
  tries an answer start afresh from the press. The store's own limits do not.
- **One A/B run at a time**, beside a retake run if one is going. Trouble with one
  kind never holds up the other.
- **Two A/B captures never share the ledger**: `data/ab-captures.lock`. While an
  `ab-capture` started by hand is going, an A/B run fails with a note. Press Try
  again once it has ended.

## What is kept between runs

One EFS file system, `sectionary-crawler`, is mounted at `/mnt/crawler`. It
holds what a computer keeps on its disk, in the same places:

- **`data/`**: the captures, the queue (`data/queue.sqlite`), the log and the
  report.
- **`data-archive/`**: captures that were replaced.
- **`seeds/`**: the seed lists. Each run brings in this commit's lists, the way
  `git pull` would:
  - a list the crawler has not changed takes the commit's version;
  - a list the crawler changed in AWS (harvest, validate and prune-seeds write
    there) is kept, and the log says so.

  A list changed in AWS does not reach git by itself.
- **`retakes.json` and `recipes.json`**: the two plans. They are kept under
  these two names only, in the repository and in `platform/` alike. A plan with
  another name is lost when its run ends.

Everything else in the task starts fresh each run.

The file system starts empty. What a computer has crawled so far stays on that
computer, together with its queue. To carry on from that queue, it is copied
in once (Carrying a computer's queue over, below). Until it is, a
`crawl --seed` in AWS would capture again the stores the computer already
captured, so it stops unless `--hosts` names the stores (see the warning under
Running a command).

## Carrying a computer's queue over (once)

Only the queue moves: `data/queue.sqlite`, the one file that says which stores
are done, which failed and which wait. The captures stay on the computer.

1. **On the computer, finish with it.**
   - Stop every crawl there.
   - Import what it captured: `npm run image-process -- data`, then
     `npm run import -- ../data` in `platform/`. The queue in AWS counts those
     stores as done, so nothing captures them again.
   - Check that `data/queue.sqlite` holds all its changes. No
     `queue.sqlite-wal` with anything in it should be beside it. If one is, run
     `npm run crawl -- --report` once: closing the queue folds the changes in.
2. **Hand the file over.** Upload `data/queue.sqlite` to the S3 bucket
   `sectionary-crawler-handover-944851228389`, as `queue.sqlite`. Use the S3
   console (the bucket, then Upload), or CloudShell: Actions, then Upload file,
   then
   `aws s3 cp queue.sqlite s3://sectionary-crawler-handover-944851228389/queue.sqlite`.
   The bucket is private, and it deletes what is put in it after 7 days.
3. **Run `queue-copy-in`** from the workflow. Here is what it does:
   - It takes the crawl lock, so no crawl starts meanwhile.
   - It fetches the file to the task's own disk and checks it there: SQLite's
     integrity check, and the queue's tables.
   - It switches the file from WAL, the journal a computer keeps, to DELETE,
     the journal a network file system needs.
   - It puts the file in place in one step.
   - It never replaces a queue that has stores, unless `--replace` says so. It
     does replace an empty one, as `crawl --report` leaves on a new file
     system.
   - It prints the file's sha256. In PowerShell,
     `Get-FileHash data\queue.sqlite` on the computer should print the same.
4. **Compare.** `crawl --report` in AWS shows the same numbers as
   `npm run crawl -- --report` on the computer. From then on the crawl runs
   here, and the computer no longer crawls.

## What differs from a computer

- **The IP address is AWS's,** and a new one each run. Some stores show a wall
  to a data centre more often than to a home connection. Those pages fail with
  their reason (`wall:...`), as they do on a computer.
- **Still one crawl at a time.** Tasks share the queue, so `data/crawl.lock` now
  records which machine holds it.
  - A running crawl touches the lock every 30 seconds.
  - A lock nobody has touched for 3 minutes is taken over.
  - `--force` works as before.
- **No viewer and no `--headed`:** there is no screen. Look at captures in the
  app, after the import.
- **Linux fonts.** Chromium has the fonts Playwright installs on Debian, not the
  ones Windows has. Stores that use their own web fonts look the same. Text in
  system fonts may look slightly different.
- **No S3 keys.** The task uploads with its own role, `sectionary-crawler-task`.
  That role may write to `sectionary-blocks-eu` and read what is handed over in
  `sectionary-crawler-handover-944851228389`, and nothing else. The `S3_*`
  settings are in the task definition.
- **The network file system needs two settings,** both already in the image:
  - `CRAWL_TMP` puts Chromium's scratch files on the task's own disk.
  - `QUEUE_JOURNAL_MODE=DELETE` makes the queue use SQLite's older journal,
    which works on a network file system. WAL does not.
- **The user agent carries the bot page,** https://www.getblimp.ai/bot
  (`SECTIONARY_BOT_URL`).

## Settings and secrets

- **The task definition,** `ops/aws/crawler-task.json`: 2 vCPU, 8 GB, the S3
  settings, the bot page, and the hand-over bucket (`CRAWLER_HANDOVER`).
- **The secret `sectionary/crawler`** holds two values, and a third once
  Claude's key is added:
  - `DATABASE_URL`: the database that `import`, `retakes` and `recipes` use.
    This is the `postgres` login, the same one `platform/.env` has. The web
    app's `sectionary_app` may not write captures, so it will not do.
  - `FIRECRAWL_API_KEY`: the harvester's key. It may be empty.
  - `ANTHROPIC_API_KEY`: Claude's key, for `ab-describe`, `name-pages` and `tag-blocks`
    (Setting it up, step 7). The task gets it only while the repository variable
    `CRAWLER_ANTHROPIC` is `on`: a task that names a key its secret lacks does
    not start at all, so the key goes in first and the variable after, and to
    take it out the variable goes off first (Setting it up, step 7). Without
    it, both send nothing, say so, and do not fail.
- **The image** is `ops/crawler/Dockerfile`, and
  `ops/crawler/Dockerfile.dockerignore` says what goes into it.
  `src/crawler-image.test.ts` checks that it holds every file the commands
  import.
- **A pull request that changes what goes into the image** checks it before
  it reaches `main`. The workflow's `image` job runs the tests above, builds
  the image as a run would, and starts its commands on an empty
  `/mnt/crawler`. It uses no AWS, no secret and no database.
- **The command** is read by `ops/crawler/run.ts`.

## Setting it up (once)

Do this in AWS CloudShell, in eu-west-1, signed in as someone who may create
roles, security groups and file systems.

1. **Check first.** Upload `ops/aws/crawler-setup.sh` and run
   `bash crawler-setup.sh --check`. It says what is there and what it would
   make, and changes nothing.
2. **Make what is missing.** Run `bash crawler-setup.sh`.
   - It asks for `DATABASE_URL` and the Firecrawl key. Neither is shown, and
     both are kept only in the secret.
   - It makes the ECR repository, the log group, the two roles, the two
     security groups, the EFS file system (with its mount targets and access
     point), the hand-over bucket and the secret.
   - On the deploy role it adds `sectionary-crawler-github-policy` and lets
     sessions last six hours, so a run can follow a long crawl.
   - It may be run again at any time.
3. **Set the GitHub variables.** In GitHub → Settings → Secrets and variables →
   Actions → Variables, add the four the script prints: `CRAWLER_SUBNETS`,
   `CRAWLER_SECURITY_GROUP`, `CRAWLER_EFS` and `CRAWLER_EFS_ACCESS_POINT`. The
   workflow stays off until `CRAWLER_SUBNETS` is set.
4. **Run the smoke test.** The first run is `hello-capture`. It prints
   `PASS <url>` when Chromium, the upload and CloudFront all work. It touches no
   store and no database.
5. **Carry the computer's queue over** before the first crawl (above).
6. **Instant retakes.** Once the Crawler workflow has run on a commit with the
   retake code (a merge, or any command: `crawl --report` will do), run
   `bash crawler-setup.sh` again. It makes the role and the service
   `sectionary-retake-dispatch` on that image. Migration 0035 must be applied
   first (`cd platform && npm run db:migrate`).
7. **What each A/B test version does.** `ab-describe` asks Claude what each
   version of a test changes, from the test's own settings (docs/CONTRACTS.md,
   "What each version does"). Migration 0037 must be applied first. Then:
   - run `bash crawler-setup.sh --claude-key`. It asks for an Anthropic API
     key of the Sectionary workspace (docs/OPS.md), shows it nowhere, and adds
     it to the secret beside what is there. It changes nothing else;
   - after that, add the repository variable `CRAWLER_ANTHROPIC` with the
     value `on`;
   - the first run, `ab-describe --dry-run`, lists what it would send and about
     what that would cost, and sends nothing. Then `ab-describe`;
   - to take the key out later, keep this order: set `CRAWLER_ANTHROPIC` to
     `off`, run the Crawler workflow once (any command, `crawl --report` will
     do) so a revision of `sectionary-crawler` without the key is registered,
     and only then remove the key from the secret. Instant retakes start the
     newest revision, and one that names a key the secret lacks does not
     start. A new key goes in with `--claude-key`, as above.

## Cost

- **Fargate** bills only while a task runs. 2 vCPU and 8 GB cost about 12 cents
  an hour, or about 3 dollars for a whole day of crawling.
- **EFS** costs about 33 cents a GB a month for files in use. Files untouched
  for 30 days move to Infrequent Access, which costs far less, and move back the
  first time they are read. Reading and writing cost a few cents a GB.
- **Instant retakes:** the dispatcher is always on, at 0.25 vCPU and 1 GB:
  about 14 dollars a month with its public address. Each retake run is a crawler task for a few
  minutes, about 1 cent a page.
- **Claude, for `name-pages`:** what a page is when its address and title do
  not say (about us, landing page, legal). Sonnet 5.5, about a third of a cent
  a page, once per page. It runs by itself after a site retake that looked for
  new pages; `name-pages --dry-run` prints the price and sends nothing.
- **Claude, for `ab-describe`:** Opus 5.5, at 4 dollars a million tokens in and
  20 out, comes to a few cents a version. The first run, over the versions of
  the tests live now, is a few dollars; after that only new and changed
  versions are sent, cents a day. Each run prints its tokens and about what
  they cost, and sends 100 versions at most (`--limit`).
- **The rest is small:** ECR keeps the last 10 images, about 1.5 GB each, and
  the one the dispatcher runs (tagged `dispatch`). The logs are kept 30 days.

## Who runs it

Only Lane A runs the crawler against third-party stores (CONTRIBUTING.md). That
does not change: in AWS the crawler still runs from one place, and starting the
workflow is Lane A's job. Once it runs here, no computer crawls.

The one exception is a retake a reviewer asks for (Instant retakes): the review
starts it, one page at a time, through the same crawler and the same rules.
