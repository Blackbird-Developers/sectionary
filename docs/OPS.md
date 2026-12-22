# Infrastructure

The accounts Sectionary runs on, what is done, and the crawler server. Values
(passwords, keys, connection strings) are never written here or in git: they
live in the password manager and in env files outside the repo.

## Status (15 Oct 2026)

| Service | What for | Status |
|---|---|---|
| Supabase | Postgres, auth emails | Done. Own project (not Next Level's), Ireland, Free plan. `DATABASE_URL` in Vercel; functions in Dublin. Free plan holds the waitlist and a first import, not the full capture's vectors (decision with SEC-17). Auth setup: [AUTH-AND-BILLING.md](AUTH-AND-BILLING.md). |
| Object storage | Block images | On AWS since 3 Nov 2026 (images copied, database addresses moved), from DigitalOcean Spaces (`sectionary-blocks`, FRA1) to **AWS S3** `sectionary-blocks-eu` (eu-west-1, private) behind CloudFront `d1jstas0718wp8.cloudfront.net` (Free plan, CORS on). Uploads use the IAM user `sectionary-blocks-writer`. Steps: [AWS.md](AWS.md), Images. Spaces stays up a week after the switch, then goes. |
| Vercel | The web app | Done. |
| Crawler | Playwright away from our PCs | In AWS instead of a VPS: the `sectionary-crawler` task, run from GitHub ([CRAWLER-AWS.md](CRAWLER-AWS.md)). Live once `ops/aws/crawler-setup.sh` has run. |
| Anthropic API key | AI tagger, "copy as brief" | Open. A key in its own Sectionary workspace with a monthly spend limit. |
| Voyage API key | Search embeddings | Open. |
| Paddle | Billing | Sandbox setup in [AUTH-AND-BILLING.md](AUTH-AND-BILLING.md). |

## The crawler VPS

Not used: the crawler runs in AWS instead ([CRAWLER-AWS.md](CRAWLER-AWS.md)),
where `hello-capture` is its first run too. This section stays for reference.

A Hetzner CX22 (2 vCPU, 4 GB, about €5 a month) or a DigitalOcean droplet of
the same size, Ubuntu 24.04, SSH key login.

```bash
ssh root@<server> 'bash -s' < ops/vps-setup.sh
```

The script is safe to run again. It installs Node 24, git, Chromium with its
system libraries, a firewall that lets only SSH in, a `sectionary` user with
the repo in `~/sectionary`, and the settings file **outside the repo**:
`/etc/sectionary/sectionary.env` (mode 600, loaded into the user's login
shells). Fill it in over SSH from the password manager:

```bash
ssh root@<server>
sudo -u sectionary nano /etc/sectionary/sectionary.env
```

### Done when: the hello-world capture

```bash
sudo -iu sectionary bash -c 'cd ~/sectionary && npm run hello-capture'
```

It screenshots https://example.com in Chromium, converts it to WebP, uploads it
to the bucket under `hello/`, reads it back through `S3_PUBLIC_BASE_URL` and
prints `PASS <url>`. A `FAIL` says which setting is missing or what came back
(a 403 usually means the upload was private: `S3_ACL=public-read` for Spaces).
It also runs on a PC with the settings in the repo's `.env`, or any file named
by `SECTIONARY_ENV`.

Only Lane A runs the crawler against third-party stores (CONTRIBUTING.md). The
VPS changes where it runs, not who runs it.

## API keys with caps

- **Anthropic**: console.anthropic.com → a workspace named Sectionary → an API
  key in it → workspace limits: a monthly spend limit (start with $200, the
  first full tagging run is estimated at $300 for 100k blocks on Sonnet, PLAN.md
  section 10, so raise it for that run on purpose). The tagger has its own cost
  cap per run too (`TAGGER_MAX_COST_USD`). Goes in `platform/.env` and, for
  "copy as brief", Vercel's `ANTHROPIC_API_KEY`.
- **Voyage**: dashboard.voyageai.com → API key, with a usage limit in billing.
  Goes in `platform/.env` and Vercel's `VOYAGE_API_KEY` (same `VOYAGE_MODEL` in both).

## Security

What the code cannot do for itself. Do these once, in order, after
`npm run db:migrate` has applied 0011 and 0012.

1. **Supabase Data API off.** Project Settings → Data API: switch it off (or
   remove `public` from Exposed schemas). The app never uses it; migration 0011
   already took away every grant and policy it could use, this closes the door too.
2. **The app's own database role.** Supabase → SQL editor, with a new long
   random password (a password manager's generator, never pasted in chat or a file
   in the repo):

   ```sql
   ALTER ROLE sectionary_app WITH LOGIN PASSWORD '<new password>';
   ```

   Then the web app's `DATABASE_URL` (Vercel, later AWS) becomes the same pooler
   address with the user `sectionary_app.<project-ref>` and that password.
   `platform/.env` keeps `postgres`: migrations and the capture pipeline own
   the tables. Check the site still loads, signs in and saves to a board before
   moving on; to undo, put the old `DATABASE_URL` back.
3. **TLS to the database.** Project Settings → Database → SSL Configuration:
   Enforce SSL on. The app already asks for TLS on any database not on the same machine.
4. **Hosting settings.** `NEXT_PUBLIC_SITE_URL` set to the site's address, and
   `TRUSTED_PROXY_HOPS` if the host has more than one proxy in front of the app
   (`web/.env.example`).
5. **Script policy.** `next.config.ts` sends a report-only
   `Content-Security-Policy` for scripts. Open the site and Paddle checkout with
   the browser console open; once nothing is reported, make it enforced.

The rate limits the app applies itself are listed in AUTH-AND-BILLING.md.

## Email about followed stores

An account that follows stores gets an email about their A/B tests, weekly
(the default) or daily, only when there is news (docs/CONTRACTS.md,
"Following stores"). What is built: `npm run follow-emails` in `web/` reads
the database in `DATABASE_URL`, makes every email that is due and writes each
one (`.html` and `.txt`, with its headers) to a folder: a dry run that sends
nothing and changes nothing. With `--send` it stops: no sender is set up yet.
What sending needs, in order:

1. **A sender in the job.** Amazon SES, the account that already sends the
   sign-in codes (login@getblimp.ai, AUTH-AND-BILLING.md). The web app has no
   AWS SDK; `@aws-sdk/client-sesv2` is the plain way (a new dependency), each
   email sent with its `List-Unsubscribe` and `List-Unsubscribe-Post` headers,
   then marked sent (`markFollowEmailSent`). Its own address, such as
   alerts@getblimp.ai, on the domain SES has verified.
2. **Its settings.** `AUTH_ENCRYPTION_KEY` (the same as the web app's: the
   "Stop these emails" links are signed with it, and the job refuses to run
   without it), `NEXT_PUBLIC_SITE_URL` for the links, and a `DATABASE_URL`
   whose role may read `users` and `store_follows` and update `users` (the web
   app's role can).
3. **A schedule.** Once a day, after the A/B tests pass is imported, so a day's
   news goes out the same day. An EventBridge schedule running the web image's
   `npm run follow-emails -- --send` is the AWS shape.
4. **Bounces and complaints.** An address that bounces or marks the email as
   spam has its `follow_email` set to `off`, from SES's notifications.
5. **The privacy page.** It still describes the waitlist ("we email you once,
   when your invite is ready"). Before the first email goes out, it says what
   following stores keeps and sends, and how to stop it.

## Also types

A block that is two kinds of section at once (migration 0058), off unless
`ALSO_TYPES` is `on`.

- **What it is.** A block keeps its one main type. A reviewer correcting the
  type can add up to two more, its "also" types (`block_also_types`). The
  wall's type filter then finds the block under each of them too. Only people
  set them; neither tagger writes them.
- **Turning it on.** Apply migration 0058 before setting `ALSO_TYPES=on` on
  the web task. The code is safe to deploy before the migration: while the
  switch is off nothing reads or writes the new table or columns.
- **Turning it off.** Unset the switch. The rows stay, and nothing reads them.
- **Not yet.** The public API and the MCP tools still send one type a block,
  and the review learner does not yet learn from an added type.

## My day

The review team's daily list (`/review/day`, migration 0056), off unless
`REVIEW_DAY` is `on`.

- **Turning it on.** Apply migration 0056 before the deploy, add the people to
  `review_people`, then set `REVIEW_DAY=on` on the web task. There is no
  schedule to set up: the web servers make the list themselves
  (`web/src/server/review-day-daily.ts`).
- **Who settles disagreements.** One person with `can_settle` in
  `review_people`. They may have every other permission too (migration 0057),
  and settle a disagreement they are part of, since nobody else can. When two
  ratings are two tiers or more apart, the store goes on their My day and they
  get an email (`web/src/server/review-day-notice.ts`), sent as the app's other
  emails are, so it needs `EMAIL_SENDING=ses`. Their score decides. With nobody
  chosen, a disagreement waits and the team's view says so.
- **When it runs.** Every half hour on weekdays from 06:00 to 20:00, Belgrade
  time. The first run makes the day's list, the others only fill gaps. The log
  says `[review day]` with how many tasks were given out.
- **How many.** Each person gets `stores_a_day` new stores (2 unless set in
  `review_people`) every working day, on top of whatever they left unfinished,
  which carries over. Ratings and settlements come on top of that.
- **Between lists.** At a weekend, on a day off or before 06:00 no list is made,
  and My day shows what is still unfinished from the last one. A review finished
  then counts for the day it was finished.
- **Earlier days.** My day lists the last 14 days: what each person finished,
  what they left unfinished and the time they spent. People see their own;
  those with `sees_team` see everyone's.
- **Days off.** Weekends, 25 to 28 December 2026 and 1 to 4 January 2027, written
  in `DAYS_OFF` (`web/src/server/review-day-store.ts`). Any other day off is
  added there. My day does not know about one person's leave: set `active` to
  false in `review_people` and what they had goes to others.
- **Times.** Review times are deleted after 12 months, the decisions stay. This
  runs only while `REVIEW_DAY` is `on`: after turning it off for good, delete
  what is left in `review_time` by hand.

## Block layout

A block's layout is how it is arranged (image beside text, grid, steps), kept apart from its type, which says what it is for. The list is in `web/src/lib/layouts.ts`. A reviewer picks it right after the type when correcting a block.

Off until both of these are done, in this order:

1. Apply `platform/drizzle/0059_block_layout.sql` (one nullable column on `blocks`, two on `block_reviews`, a partial index and a column grant).
2. Set `BLOCK_LAYOUT=on` for the web app.

While the switch is off nothing reads or writes the new columns, so the code can be deployed first. Turning it off again hides the layout step and leaves what was saved in place.

Not done yet: neither tagger suggests a layout, the wall cannot be filtered by one, and the public API and MCP do not send it. The two types that are really layouts ("image with text" and "video") are still in the type list; the picker puts them last and marks them.
