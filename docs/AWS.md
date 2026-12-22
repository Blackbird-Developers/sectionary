# Hosting on AWS (ECS Express Mode)

The web app moves from Vercel to Amazon ECS Express Mode in eu-west-1
(Ireland), next to the Supabase project. Supabase stays: the database and
sign-in do not move. Images moved from DigitalOcean Spaces to S3 behind
CloudFront (Images, below); browsers load them from there, not through the app.

App Runner was the first plan, but AWS takes no new App Runner customers since
30 April 2026, so this account could not use it. Express Mode is the AWS
replacement: one call makes the service, its load balancer, HTTPS address,
security groups and auto scaling.

How it fits together:

```
push to main ──► GitHub Actions (.github/workflows/deploy-aws.yml)
                   builds web/Dockerfile, pushes to ECR as :latest and :<commit>,
                   then update-service --force-new-deployment
                                   │
                                   ▼
                 ECS service sectionary-web (cluster sectionary)
                 https://se-6cd7c961d8014e758b83164a633faec5.ecs.eu-west-1.on.aws
```

Vercel keeps deploying `main` until the switch, so both run side by side and
nothing changes for users while AWS is tested.

## What exists (account 944851228389, eu-west-1)

| Thing | Name | Notes |
|---|---|---|
| ECR repository | `sectionary-web` | scan on push, keep the last 20 images |
| GitHub deploy role | `sectionary-github-deploy` | OIDC, the `production` and `crawler` environments of Blackbird-Developers/sectionary only ([ops/aws/github-deploy-trust-policy.json](../ops/aws/github-deploy-trust-policy.json), GitHub environments below). Inline policies: push to `sectionary-web` in ECR; `deploy-sectionary-web` ([ops/aws/deploy-sectionary-web-policy.json](../ops/aws/deploy-sectionary-web-policy.json)), `ecs:UpdateService`/`DescribeServices` on this one service |
| Secret | `sectionary/web` | the server secrets, below |
| Task execution role | `sectionary-web-execution` | trusts `ecs-tasks`; `AmazonECSTaskExecutionRolePolicy` plus `secretsmanager:GetSecretValue` on `sectionary/web` only |
| Task role | `sectionary-web-task` | what the running app may do itself: `ses:SendEmail` as `@getblimp.ai` only ([ops/aws/sectionary-web-task-policy.json](../ops/aws/sectionary-web-task-policy.json), trust in [sectionary-web-task-trust.json](../ops/aws/sectionary-web-task-trust.json)). For the delete-account emails; with it attached, the service sets `EMAIL_SENDING=ses` ([ACCOUNT-DELETION.md](ACCOUNT-DELETION.md#sending-our-own-emails)). Also `sectionary-web-ab-pictures`: put and read reviewers' pictures in `sectionary-ab-pictures-944851228389/ab-review/` ([ops/aws/ab-pictures-setup.sh](../ops/aws/ab-pictures-setup.sh), [AB-PINNING.md](AB-PINNING.md)) |
| Infrastructure role | `sectionary-web-infrastructure` | trusts `ecs`; `AmazonECSInfrastructureRoleforExpressGatewayServices` |
| Cluster | `sectionary` | |
| Log group | `/ecs/sectionary-web` | 30 days |
| Service | `sectionary-web` | Express Mode, 1 vCPU / 2 GB, port 8080, health check `/api/health`, 1 to 3 tasks at 60% CPU, default VPC |

The setup user `claude-mcp-user` has `sectionary-setup` (inline) and
`sectionary-ecs-setup` (managed, because a user's inline policies share a
2,048-character limit): [ops/aws/](../ops/aws/). They are broad setup rights
(IAM roles and ECS), so treat its access key as an admin key. Setup is
finished: the user is to be deleted, or cut back to Describe and List.

The crawler has pieces of its own too: the `sectionary-crawler` task with its
workflow (Actions → Crawler), an EFS file system for what it keeps, two roles
and a secret. [CRAWLER-AWS.md](CRAWLER-AWS.md) lists them, the policies are in
[ops/aws/](../ops/aws/) (`crawler-*.json`), and `ops/aws/crawler-setup.sh` makes
them.

Blimp's own model has pieces of its own, still to be set up: an S3 bucket, the
role SageMaker trains as, a Postgres database of its own (RDS, `blimp-ai`), and
the `blimp-ai` task that runs `npm run ai`, with its workflow (Actions → Blimp AI),
and for the staff page of versions, a read-only login to that database for this
service. [AI.md, What Ben sets up in AWS](AI.md#what-ben-sets-up-in-aws)
lists them, and the policies are in [ops/aws/](../ops/aws/) (`blimp-*.json`).

### Secrets (Secrets Manager `sectionary/web`)

Keys, values copied from Vercel by whoever has access (never through chat or a
file in the repo): `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
`AUTH_ENCRYPTION_KEY` (**the same value as Vercel**, or every authenticator
stops working), `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`, `PADDLE_API_KEY`,
`PADDLE_CLIENT_TOKEN`, `PADDLE_WEBHOOK_SECRET`. Optional: `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` (Google sign-in on our own address,
AUTH-AND-BILLING.md; the same client as Supabase's Google provider). And one
Vercel never had: `AI_DATABASE_URL`, the model's database as `blimp_ai_reader`,
for the staff page of versions ([AI.md](AI.md#what-ben-sets-up-in-aws), item 7).
Without it that page says the app is not connected, and nothing else changes.
A new key also has to be added to the service's container settings (Plain
settings, below) before tasks see it.

The service reads each one as `arn:...:secret:sectionary/web-0CD2aY:<KEY>::`.
Tasks read secrets only when they start: after changing a value, roll out
again (below).

`DATABASE_URL`: Supabase's **session** pooler address (port 5432), not the
transaction pooler (6543), where the app's connections wedged for minutes
(8 Dec 2026). The session pooler lets one login hold 15 connections (the pool
size, Supabase → Database → Connection pooling); each server opens at most
five (server/db.ts), so three servers fit. A fourth server, or more
connections per server, needs a bigger pool size first. The app turns TLS on
by itself; `sslmode=require` at the end does no harm. Use the `sectionary_app`
user once it has a password (OPS.md, Security).

### Plain settings on the service

Now: `TRUSTED_PROXY_HOPS=1`. Still to add from Vercel (each has a default, so
the site runs without them, but **must be set before the switch**):

| Setting | Without it |
|---|---|
| `PLAN_GATES`, `FREE_DAILY_VIEWS` | no paywall, everything open |
| `PADDLE_PRICE_PRO_MONTH`/`_YEAR`, `PADDLE_PRICE_TEAM_MONTH`/`_YEAR` | checkout cannot sell anything |
| `PADDLE_ENV` | `sandbox` |
| `BRIEF_MODEL`, `BRIEF_DAILY_LIMIT`, `BRIEF_TRIAL_DAILY_LIMIT`, `BRIEF_GLOBAL_DAILY_LIMIT` | Opus, 50, 10, 300 |
| `SEARCH_PER_MINUTE` | 240 search requests per visitor a minute |

To add them, write the full container settings (include `TRUSTED_PROXY_HOPS`
and the secrets again, so nothing is lost) and run
`aws ecs update-express-gateway-service --cli-input-json file://...`.

### GitHub environments

Three workflows sign in to AWS as the deploy role. Each job that does names a
GitHub environment, and the role trusts those environments and nothing else
([ops/aws/github-deploy-trust-policy.json](../ops/aws/github-deploy-trust-policy.json)):

| Environment | Used by | Settings (Settings → Environments) |
|---|---|---|
| `production` | Deploy to AWS (`deploy`), Blimp AI | Deployment branches: `main` only |
| `crawler` | Crawler (`run`) | Deployment branches: `main` only |

Neither has required reviewers: a merge into `main` deploys by itself, and the
scheduled AI runs and the crawler's image build start with nobody there to
approve them.

A job naming an environment gets an OIDC subject ending in
`:environment:<name>` instead of `:ref:refs/heads/main`. GitHub names the
repository with its owner and repository IDs
(`repo:Blackbird-Developers@135847721/sectionary@1375576457:...`), so a new
repository with the same name never matches; copy the subjects exactly. So the
order matters:

1. A GitHub admin creates both environments as above.
2. In IAM, the trust policy of `sectionary-github-deploy` gets both
   environment subjects. Keep the old `ref:refs/heads/main` subject in the list
   for now, so deploys keep working until step 3 is on `main`.
3. Merge the workflow change; check one deploy and one crawler run.
4. Drop the `ref:refs/heads/main` subject, leaving exactly the file above.

### GitHub repository variables

Settings → Secrets and variables → Actions → **Variables** (none is secret;
they end up in the browser's code and are baked in at build time, so a change
needs a new build: Actions → Deploy to AWS → Run workflow).

| Variable | Value |
|---|---|
| `AWS_DEPLOY_ROLE_ARN` | the deploy role. Setting it switches the workflow on |
| `AWS_REGION`, `ECR_REPOSITORY` | `eu-west-1`, `sectionary-web` |
| `NEXT_PUBLIC_SITE_URL` | the service address above (later the real domain) |
| `NEXT_PUBLIC_BLOCKS_SRC` / `_STORES_SRC` / `_SITES_SRC` | `/api/blocks`, `/api/stores`, `/api/sites` |
| `NEXT_PUBLIC_CONTACT_EMAIL` | optional, as on Vercel |
| `NEXT_PUBLIC_ASSET_BASE` | leave unset: the database holds full CloudFront addresses |
| `CLOUDFRONT_DISTRIBUTION_ID` | `E2RNISY36FQFB8` (getblimp.ai). The deploy clears its cache when set (Deploys and old pages, below) |

And one **secret** (Settings → Secrets and variables → Actions → **Secrets**):

| Secret | Value |
|---|---|
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`). Set once and leave it: changing it breaks open pages once, like a deploy without it |

### Day to day

- **Deploy**: merge to `main`. The workflow runs the tests first (web unit,
  sign-in and boards acceptance, platform) and ships nothing if one fails, then
  waits for ECS to finish the rollout (about ten minutes). To roll out again
  without a new build (after a secret change, say):
  `aws ecs update-service --cluster sectionary --service sectionary-web --force-new-deployment`.
- **A pull request with a new migration**: run `npm run db:migrate` in
  `platform/` *before* merging it. If you forget, nothing breaks: a new server
  answers 503 on `/api/health` while the database lacks a migration it was
  built with (`web/src/server/migrations.ts`), ECS rolls back to the old
  version, and the deploy fails. `/api/health` with the `x-health-secret`
  header (`HEALTH_SECRET` on the service) names the migration. Migrate, then run
  Actions → Deploy to AWS → Run workflow.
- **Status**: `aws ecs describe-services --cluster sectionary --services sectionary-web`
  (`runningCount`, `deployments`, `events`).
- **Logs**: CloudWatch → `/ecs/sectionary-web`, or
  `aws logs tail /ecs/sectionary-web --follow`.
- **Roll back**: point the service at an older `:<commit>` image with
  `update-express-gateway-service`.

### Deploys and old pages

A rollout runs the old and new servers side by side for about ten minutes, and
CloudFront can keep a page for up to a day (Next sends `s-maxage` of a year).
So a browser can hold a page from the build before. Without care, its forms
fail with "Server Action ... was not found" (the "This page couldn't load"
screen in the middle of signing in, 2 Dec 2026). Three things stop that:

- **A fixed Server Actions key.** Next salts every form action's ID with
  `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`; without it each build makes a random
  one and every ID changes. The workflow passes the repository secret into the
  build as a Docker build secret (`web/Dockerfile`), so it stays out of the
  image. If the secret is missing the deploy warns and works as before.
  An action whose code changed still gets a new ID; the next point covers that.
- **A deployment ID** (`deploymentId` in `web/next.config.ts`, the commit).
  Next sees a browser on another build and loads the page in full instead of
  asking for pages and scripts the server does not have. If an old action still
  fails, `web/src/app/global-error.tsx` reloads the page once by itself.
- **Clearing CloudFront** after the rollout (last step of the workflow, when
  `CLOUDFRONT_DISTRIBUTION_ID` is set). The deploy role needs
  `cloudfront:CreateInvalidation` on the distribution: the second statement of
  [ops/aws/deploy-sectionary-web-policy.json](../ops/aws/deploy-sectionary-web-policy.json),
  added by someone with IAM access (`claude-mcp-user` cannot change roles).
  Until then the step warns and the deploy still succeeds; clear it by hand:
  `aws cloudfront create-invalidation --distribution-id E2RNISY36FQFB8 --paths "/*"`.

### Only through CloudFront (origin lock)

The service's own address (`*.ecs.eu-west-1.on.aws`) is public. A request sent
straight there skips CloudFront, and the per-IP rate limits cannot tell who
sent it. `web/src/proxy.ts` closes that once `ORIGIN_SECRET` is set. In order:

1. Make a long random value (`openssl rand -base64 32`).
2. CloudFront (the getblimp.ai distribution) → Origins → the ECS origin →
   **Add custom header**: `x-origin-secret` = the value.
3. Same distribution → the behaviours' **origin request policy**: include the
   `CloudFront-Viewer-Address` header.
4. Set `ORIGIN_SECRET` on the service to the same value (a secret, like the
   others) and roll out. From then on the app answers 403 to anything without
   the header, except `/api/health` (the load balancer's check), and rate limits
   read the visitor from `CloudFront-Viewer-Address`. `TRUSTED_PROXY_HOPS` is
   then only a fallback.
5. Check: the site works on getblimp.ai, and
   `curl -I https://<service address>/` answers 403.

To change the value without downtime: set `ORIGIN_SECRET=old,new`, switch the
CloudFront header to the new one, then set `ORIGIN_SECRET=new`.

### Supabase

Authentication → URL Configuration → **Redirect URLs**: add
`https://se-6cd7c961d8014e758b83164a633faec5.ecs.eu-west-1.on.aws/**`. Leave
the Site URL on Vercel until the switch.

## Testing on the AWS address

Vercel still serves users while this runs.

- [ ] The wall loads, scrolls, searches and filters; images come from CloudFront.
- [ ] A site page and a flow open.
- [ ] Sign in by email link and by code; turn two-step on, sign out, sign in with it.
- [ ] Save a block to a board; share the board; open the share link signed out.
- [ ] Copy as brief finishes for a tall block (the load balancer's idle timeout
      is 60 seconds by default; the brief streams, so it should not hit it).
- [ ] `curl -I <address>` shows the security headers.
- [ ] `/ecs/sectionary-web` logs: no errors.

Paddle webhooks still go to Vercel while testing, which is fine: both write the
same database.

## The switch

1. The plain settings above are on the service.
2. Supabase → **Site URL** → the AWS address (or the real domain).
3. Paddle → Notifications → the destination URL → `https://<address>/api/paddle/webhook`;
   Checkout settings → Default payment link → `https://<address>/account`.
   (Paddle approved the website on the old address; check whether it needs to
   see the new one.)
4. Tell the team and Leka the new address.
5. Keep Vercel running for a week. To go back, undo 2 and 3.
6. Then remove the Vercel project, `web/vercel.json`, and the Vercel notes in
   `web/src/server/db.ts` and the docs.

## Images (S3 + CloudFront)

From DigitalOcean Spaces (`sectionary-blocks`, FRA1) to AWS, 3 Nov 2026:

- **Bucket** `sectionary-blocks-eu`, eu-west-1: ACLs off, all public access blocked.
- **CloudFront** `sectionary-blocks` (`E2GU7OCV7AC7N4`),
  `https://d1jstas0718wp8.cloudfront.net`, Free plan: origin access control
  (CloudFront wrote the bucket policy), CachingOptimized, HTTPS only, response
  headers policy CORS-With-Preflight, WAF in monitor mode. Watch the plan's
  usage; move to Pro when traffic needs it (the address stays).
- **Copy**: rclone in CloudShell (eu-west-1), Spaces to S3 directly; `-M` keeps
  content type and cache headers. Running it again copies only what is missing.
  ```bash
  curl -s https://rclone.org/install.sh | sudo bash
  export RCLONE_CONFIG_DO_TYPE=s3 RCLONE_CONFIG_DO_PROVIDER=DigitalOcean RCLONE_CONFIG_DO_ENDPOINT=fra1.digitaloceanspaces.com
  read -p "Spaces key: " RCLONE_CONFIG_DO_ACCESS_KEY_ID; export RCLONE_CONFIG_DO_ACCESS_KEY_ID
  read -sp "Spaces secret: " RCLONE_CONFIG_DO_SECRET_ACCESS_KEY; export RCLONE_CONFIG_DO_SECRET_ACCESS_KEY; echo
  export RCLONE_CONFIG_AWS_TYPE=s3 RCLONE_CONFIG_AWS_PROVIDER=AWS RCLONE_CONFIG_AWS_ENV_AUTH=true RCLONE_CONFIG_AWS_REGION=eu-west-1
  export RCLONE_CONFIG_AWS_NO_CHECK_BUCKET=true RCLONE_CONFIG_AWS_LOCATION_CONSTRAINT=eu-west-1
  rclone copy do:sectionary-blocks aws:sectionary-blocks-eu -M --transfers 32 --checksum -P
  ```
  Without a Spaces key (how it was done on 3 Nov: 153,760 files, 12.5 GiB,
  6½ minutes): the files are public to read, so take the list from the
  database with [ops/aws/image-keys.sql](../ops/aws/image-keys.sql) (export
  as CSV, upload to CloudShell) and fetch each one by its address. Without
  `NO_CHECK_BUCKET`, rclone tries to create the bucket and every upload fails
  with `IllegalLocationConstraintException`.
  ```bash
  tail -n +2 keys.csv | tr -d '"\r' > keys.txt
  export RCLONE_CONFIG_AWS_TYPE=s3 RCLONE_CONFIG_AWS_PROVIDER=AWS RCLONE_CONFIG_AWS_ENV_AUTH=true RCLONE_CONFIG_AWS_REGION=eu-west-1
  export RCLONE_CONFIG_AWS_NO_CHECK_BUCKET=true RCLONE_CONFIG_AWS_LOCATION_CONSTRAINT=eu-west-1
  rclone copy --http-url https://sectionary-blocks.fra1.cdn.digitaloceanspaces.com :http: aws:sectionary-blocks-eu \
    --files-from keys.txt --no-traverse --transfers 64 --checkers 64 -P \
    --header-upload "Cache-Control: public, max-age=86400" --log-file copy.log --log-level NOTICE
  ```
- **Database**: the importer stores full image addresses, so
  [ops/aws/move-images.sql](../ops/aws/move-images.sql) rewrites them (dry run,
  rewrite in one transaction, check). Safe to run again after a late copy.
- **Uploads**: IAM user `sectionary-blocks-writer` (list, get, put on the bucket
  only). On the crawler VPS and Ben's PC: `S3_ENDPOINT=https://s3.eu-west-1.amazonaws.com`,
  `S3_REGION=eu-west-1`, `S3_BUCKET=sectionary-blocks-eu`, the new key,
  `S3_PUBLIC_BASE_URL=https://d1jstas0718wp8.cloudfront.net`, and **no
  `S3_ACL`** (ACLs are off; any ACL fails the upload). Test with `ops/hello-capture.ts`.
- **Custom domain later**: add it to the distribution, then run the SQL again
  with the cloudfront.net address as the old one.
- **Spaces**: delete the bucket and its keys a week after the switch.


## Later

- **A CDN and a real domain.** Vercel's CDN served the wall's first page from
  cache (`PUBLIC_CACHE` in `web/src/server/db.ts`); the load balancer has none,
  so each visit asks the database (about two seconds). CloudFront in front of
  the service brings that back, and the custom domain with it. With
  CloudFront, turn on the origin lock (Only through CloudFront, above).
