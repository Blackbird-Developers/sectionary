# Blimp's own model

Blimp is getting a model of its own: one that looks at a captured block and says whether something
is wrong with it, learns from what our reviewers decide, and gets better version by version. The idea
is the one behind Amazon's Ergo, which was only the inspiration. Each version has a number, scores
on a fixed test, release notes and a model card, and the version before it can always come back.

It runs in our own AWS account (eu-west-1, where Blimp already runs). It is trained from an open
model, never from Claude: Anthropic's terms do not allow using Claude to train another model, and it
should learn from people anyway. So it trains on **people's decisions only**. When an AI raised a
review, its words and the parts it marked are left out, even if a person then decided it.

**Version 0 is the capture rules**: `ruleFlag` and `RULE_LIMITS` in `web/src/lib/review-rules.ts`,
which spot a blank screenshot, a whole page cut as one block, and an empty strip. Every version has to
beat it on the same test items before it can go live.

What is built so far is the foundation (the record of decisions, the training data, the scores, the
gate and the version history), the trainer, which runs in SageMaker, the commands that start a
training job and follow it, a way to run the commands in AWS, and a page in the app where staff see
the versions (`/review/model`). Nothing of the model is kept on anyone's computer: its files are in
S3, and its versions are in a database of its own in AWS. Shadow checks on new captures and the weekly
loop come next (see the end of this page).

## The parts

| Part | Where |
|---|---|
| Every decision, one row each, labelled; failure counts per week | the app's database (Supabase), migration `0031_ai_foundation.sql`: views `feedback_log`, `failure_weekly` |
| Which stores are for testing | `ai_split(host)` in the same migration |
| Versions, their scores, everything that happened to them | the model's own database in AWS: tables `ai_models`, `ai_benchmarks`, `ai_model_events` (`platform/ai-db/`) |
| Giving the model's database its tables | `npm run ai -- migrate` (`platform/src/ai-db.ts`) |
| Training data export | `platform/src/ai-data.ts` |
| Where the model's files are kept: snapshots, trainers, versions, all in S3 | `platform/src/ai-store.ts` |
| Scoring and the gate | `platform/src/ai-bench.ts` |
| Register, shadow, live, rollback, history, model cards | `platform/src/ai-models.ts` |
| The command | `npm run ai` (`platform/src/ai.ts`) |
| The trainer: fine-tunes the base model on a snapshot, and answers its test items | `platform/trainer/blimp_trainer.py` (Python) |
| The training job in AWS: what SageMaker runs, what we send it, and following it | `platform/trainer/job.py`, `platform/src/ai-train.ts` (`train`, `job`) |
| The calls to SageMaker and CloudWatch Logs, signed as the AWS SDK signs its own | `platform/src/aws-json.ts` |
| Running the commands in AWS | `.github/workflows/blimp-ai.yml`, `platform/Dockerfile`, `ops/aws/blimp-ai-*.json` |
| The page of versions, for staff: each version, its scores and its history | `/review/model` (`web/src/app/(app)/review/model/`), reading through `web/src/server/model-versions.ts` |
| What scores are and how they read, how versions are numbered: shared by the page and the commands | `web/src/lib/model-versions.ts` |
| Tests | `platform/src/ai.test.ts`, `ai-store.test.ts`, `ai-train.test.ts`, `aws-json.test.ts`, `ai-image.test.ts`, `platform/trainer/test_blimp_trainer.py`, `web/src/server/model-versions.test.ts` |

## What a decision teaches (`feedback_log`)

Decisions are made in three places, and the view puts them in one list:

| Source | id | Problem | Fine |
|---|---|---|---|
| Block reviews | `r:<id>` | a block hidden, or sent for a page retake | a block kept: a keep, or a flag or retake turned down |
| Pages decided in Incoming | `c:<id>` | page rejected | page approved |
| Site reviews (verdicts) | `s:<id>` | store found a problem or not valuable | store found valuable |

Some endings teach nothing, and get no label: a flag still waiting, a type correction, an undo, a
withdrawal by the importer, a flag turned into a page retake (the retake carries it), a hide that a
later keep brought back (the keep is its own row), and a verdict taken back. A hide that ended only
because the page was captured again ("No longer in force") stood until then, so it stays a problem.
The tests check each of these.

Each row also says:

- `raised_by`: `person`, `rule` (capture rules, retake rules, the importer) or `ai`.
- `by_person`: a person stands behind the decision, either by raising it or by deciding it.
- `about_block`: the review is about that block's own screenshot. A page retake sent from Incoming
  or from a site review points at the page's first block only because it needs one, and a hide of a
  whole site is not about any one block.
- `on_this_capture`: the decision was made on the capture the block belongs to. When a page is
  captured again, a decided review moves to the matching block of the new capture, and that
  screenshot is not the one the person judged.
- `failure_key`: for a problem, `issue|page type|platform|cut|viewport`, with `-` where unknown. For
  example `blank|product|shopify|shopify-sections|desktop`. One key is one kind of failure, so a fix
  shows as its key's weekly count going down (`failure_weekly`, `npm run ai -- failures`).
- `split`: `train` or `test`.

## The training data (a snapshot)

`npm run ai -- export` puts a snapshot straight into S3, under `s3://<AI_BUCKET>/blimp/snapshots/<id>/`.
Nothing is written on the computer it runs on:

- `train.jsonl` and `test.jsonl`: one example per line;
- `manifest.json`: counts per split and per fault. It is put last, so a snapshot with its manifest is whole.

The id is the start of a hash of the examples, so the same decisions always make the same snapshot.
Nothing in the database changes. The other commands take a snapshot by its id and read it from S3.

There are two kinds of example.

**Decisions** (weight 1). A decision only counts when a person stands behind it, it is about the
block's own screenshot, it was made on that block's capture, and the screenshot still exists. When
a block was decided more than once, the newest decision wins.

A problem is taught as one of the faults that show in a screenshot: `blank`, `whole-page`,
`cut-mid-section`, `sliver`, `overlay`, `low-value` or `other`. Three kinds of decision are left
out because the fault is not in the picture: a wrong type, a duplicate, and a review of a whole
site. An AI review's own names are read as the people's: `not-loaded` and `mostly-empty` become
`blank`, and `tiny-fragment` becomes `sliver`. Any other name, or none, becomes `other`.

**Clean blocks** (weight 0.5). These are blocks of live captures that nobody reviewed and that are
on the wall. There are 3 for every problem in the same split (`--clean` changes the ratio), and the
same ones are picked every time. They weigh half: that nobody objected says less than a person
calling a block fine.

**The split is by store.** `ai_split` hashes the host and sends 15 stores in 100 to test, for
good. The model never trains on a test store, so the test shows how it does on a store it has never
seen, as every new store is.

An example:

```json
{
  "id": "r:5f0c…",
  "split": "train",
  "image": "https://…/blocks/d-03-hero.webp",
  "thumb": "https://…/blocks/d-03-hero_thumb.webp",
  "block": { "id": "…", "type": "hero", "viewport": "desktop", "index": 3, "top": 900, "height": 640, "width": 1440,
             "images": 1, "videos": 0, "text": "New season. Shop the collection" },
  "page": { "host": "brand.com", "url": "https://brand.com/", "type": "home", "platform": "shopify",
            "cut": "shopify-sections", "height": 7200 },
  "label": { "verdict": "problem", "issue": "overlay" },
  "why": { "action": "hide", "comment": "A newsletter popup covers the hero.",
           "regions": [{ "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.7, "element": "popup", "issue": "overlay", "note": null }],
           "outcome": null },
  "weight": 1,
  "at": "2026-12-01T10:14:03.000Z"
}
```

`text` starts at the block's first letter or digit and holds at most 400 characters. It is empty
when the block has no words, so the rules read an example the same way they read the block. The
screenshots stay where they are, and a training job reads them from there. A snapshot holds store
text and reviewers' comments, so it stays in our AWS account.

## Scores and the gate

A version is scored on a snapshot's test items (`npm run ai -- rules` for version 0, `bench` for a
model). It is right about an item when it gives the people's verdict and, for a problem, the
people's fault. Every item counts once. An item it says nothing about counts as wrong.

- **agreement**: right out of all items.
- **problems**: of the items people called a problem, how many it found (recall); of the items it
  called a problem, how many were one (precision); and F1, which combines the two.
- **per fault**: the same for each fault.
- **wrong**: the ids of the items it got wrong are kept. Two versions are then compared item by
  item: which items it fixed, and which it broke.

**The gate** (`GATE` in `ai-bench.ts`). A new version is compared with the live one, on a snapshot
both were scored on. It has to:

1. agree with people on more of the items;
2. be no worse at finding problems: F1 may drop by at most 0.02;
3. be no worse at any single fault that people found at least 20 times in the test, with the same
   0.02 slack. With fewer items, chance decides the score, so smaller faults don't block it.

## Versions

```
candidate ──gate──▶ shadow ──7 days + gate──▶ live ──▶ retired
     │                 │                        ▲
     └──── rejected ◀──┘          rollback ─────┘ (the version live before comes back)
```

- **candidate**: registered. It was trained from an open model (name and revision) on a snapshot,
  and its weights are at an `s3://` address, kept for good so it can always come back. Its number
  has to come after every earlier version: 1.0, 1.1, 2.0 …
- **shadow**: it passed the gate. In shadow it will check new captures next to the live version
  without deciding anything (to be built).
- **live**: after 7 days in shadow, and only if it still passes the gate. It can go sooner with
  `--early "<why>"`, and the reason is kept. The version that was live is retired. Only one
  version per name can be live; the database enforces it.
- **rollback**: the live version is retired, and the version live before it comes back. A version
  whose own time live ended in a rollback is skipped. `--to <v>` picks any version that was live
  once.
- **rejected**: a person turned it down. A live version is rolled back instead.

Every step is an event in `ai_model_events`, with who did it and why, in the order it happened.
Nothing is deleted. `npm run ai -- card <v>` prints a version's model card: what it is, what it was
trained on, its release notes, its scores on every snapshot, and its history.

Staff see the same in the app, at `/review/model` (linked from `/review`). It lists every version and
where it stands, their scores side by side on one snapshot (the newest, or another from the list), and
what happened lately. Each version has its own page, `/review/model/<name>/<version>`, with its card,
release notes, its whole history, and its scores on every snapshot. Next to each score is the live
version's score on the same items, with how many items it gets right that the live version got wrong,
and the other way round. The page only reads; versions move only through `npm run ai`.

## The model's database

The record of versions (`ai_models`, `ai_benchmarks`, `ai_model_events`) is kept in a database of the
model's own, in our AWS account: Amazon RDS for PostgreSQL in eu-west-1, `blimp-ai`. Only what runs
inside the account reaches it, which today is the `blimp-ai` task; no computer outside AWS does. Its
tables come from the files in `platform/ai-db/`, which `npm run ai -- migrate` applies in name order,
each once. `blimp_ai_reader` may read them and write none. The web app's page of versions reads as
`blimp_ai_reader`, from `AI_DATABASE_URL` in the web app's settings, and only in read-only
transactions, so it could not write even if it were given another login. The database cannot be
reached from outside AWS, so Vercel and laptops have no `AI_DATABASE_URL`, and there the page says the
app is not connected to it.

What people decide stays in the app's database on Supabase, where the web app writes it. The model
reads it two ways: `export` cuts it into a snapshot in S3, and `failures` counts `failure_weekly`. The
tests keep the two databases apart as well, so a query that crossed from one to the other would fail.

## Training in AWS

Nothing of the model is kept on our own computers. The base model, the libraries and the GPU live in
a SageMaker training job, which exists only while it runs.

**The base model** is Qwen3.5-4B from Alibaba's Qwen team (`Qwen/Qwen3.5-4B` on Hugging Face):

- Licence: Apache 2.0, so we can fine-tune it and use our versions commercially.
- It was trained on images and text together from the start, so it reads screenshots natively.
- The same family comes in larger sizes (9B and up) that run with the same code.
- It is pinned to one revision, `851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a` (`BASE_MODEL` in `ai-train.ts`), so every
  version says exactly what it was trained from.

**What the model is asked.** It sees the block's thumbnail (what the capture rules read too) and the
facts the picture alone does not show: the page's type, platform and cut, the viewport, the block's
type, size, place on the page, images, videos and text. It answers with one word: `fine`, or one of
the faults in the snapshot, each listed with a short hint (`HINTS` in `blimp_trainer.py`). To answer,
the trainer reads the chance of every answer from the model's first word, so a version never answers
anything else, and keeps the chances with the answer. The prompt has a version number
(`PROMPT_VERSION`), and a test holds its exact words, so a change cannot slip in unnoticed.

**How it learns.** LoRA: small matrices added to the model's language layers, while the base model
and its vision encoder stay as they are. A version is the base model plus its adapter, about 100 MB.
A person's decision weighs 1 and a clean block 0.5, as in the snapshot. By default it trains for 2
passes over the training examples, 8 examples a step, at a learning rate of 1e-4.

**A training job** runs `platform/trainer/job.py` in AWS's PyTorch image (PyTorch 2.10, Python 3.13)
on an `ml.g5.xlarge`, which has one 24 GB GPU. It:

1. installs the trainer's libraries (`platform/trainer/requirements.txt`);
2. fetches the base model from Hugging Face at its revision;
3. trains on `train.jsonl`, fetching each thumbnail from its URL (a failed fetch is tried twice
   more; an example whose picture is missing is left out, and `blimp-run.json` counts it);
4. has the new version answer every item in `test.jsonl`;
5. leaves `model.tar.gz` in S3, with the adapter, `blimp-run.json` and `predictions.jsonl`, and
   `output.tar.gz` beside it with those two files alone, which `bench` reads; then it stops.

It is billed for the time it runs, about 1.4 dollars an hour in us-east-1 and a little more in
Ireland. `blimp-run.json` records the base model, the snapshot, every option, the losses, the GPU, the
library versions and the pictures it could not fetch.

In S3, under `s3://<AI_BUCKET>/blimp/`:

```
snapshots/<id>/                   train.jsonl, test.jsonl, manifest.json
jobs/<job>/code.tar.gz            the trainer as it was when the job started
jobs/<job>/job.json               what train was asked: the version, the snapshot, the options, who and why
jobs/<job>/output/model.tar.gz    what the job made: the adapter, blimp-run.json, predictions.jsonl
jobs/<job>/output/output.tar.gz   blimp-run.json and predictions.jsonl alone
```

The trainer runs only there, in a training job. Its tests need no GPU and no PyTorch:
`npm run test:trainer` in `platform/`.

**Starting and following a job.** `npm run ai -- train <snapshot> --version 1.0 --by <you>` puts the
trainer and what was asked (`job.json`: the version, the snapshot, the options, who and why) beside
the job in S3, starts it, and says its name. `npm run ai -- job <job>` follows it: each step SageMaker
takes and every line the trainer prints, until it ends. When it is done, `job` registers the version
as a candidate, with its weights and how it was trained in its notes, then scores it on the
snapshot's test items and shows the gate. Run again, it finds the version it registered. `--once`
only says how the job stands, and `--stop` stops it.

A first run is best a **trial**: `--limit 40` trains on 40 examples and answers 40 test items, which
takes minutes and tries the whole way through: the image, the libraries, the base model, the
thumbnails, the files in S3. `job` shows a trial's scores, and never registers it.

The options, with their defaults: `--epochs 2`, `--lr 1e-4`, `--rank 16`, `--seed 0`, `--four-bit`
(off), `--instance ml.g5.xlarge`, `--hours 8` (SageMaker stops a job that runs longer).

## Running the commands in AWS

The `npm run ai` commands run in AWS too, as the `blimp-ai` task in the `sectionary` cluster:
**Actions → Blimp AI → Run workflow** on GitHub, then type the command as it goes after
`npm run ai --`, for example `export` or `rules 5f0c1a2b3c4d --by ana`. The workflow
(`.github/workflows/blimp-ai.yml`):

1. builds the image of the commit (`platform/Dockerfile`), unless ECR has it already. The image holds
   the platform's code and the trainer, and no data; a test (`ai-image.test.ts`) checks it holds every
   file `npm run ai` imports;
2. registers the task definition (`ops/aws/blimp-ai-task.json`) with that image and the ARN of the
   secret that holds the databases' addresses;
3. runs the task once, prints its log as it comes (CloudWatch `/ecs/blimp-ai`), and fails when the
   command does. Cancelling the run stops the task.

Only `main`'s code runs: the workflow signs in as the deploy role, which trusts `main` alone. The task
reads two addresses from Secrets Manager (`sectionary/ai`): `DATABASE_URL`, the app's database on
Supabase, and `AI_DATABASE_URL`, the model's own. It reaches S3 and SageMaker through its own role, so
no one needs AWS keys or SageMaker rights on their computer.

`job` follows a training job for as long as it runs, and the workflow with it. GitHub ends a run after
six hours; cancelling or ending the run stops the task, not the training job. `job <job>` again picks
up where the job is, and registers the version if it is done by then.

## What Ben sets up in AWS

All in eu-west-1, in our account (944851228389). The policies are in `ops/aws/`, ready to paste.

1. **An S3 bucket**, `blimp-ai-eu`, for the model's data and versions:
   - versioning on;
   - public access blocked;
   - default encryption (SSE-S3).

   If the name is taken, pick another and put it in place of `blimp-ai-eu` in
   `ops/aws/blimp-ai-task.json`, `blimp-ai-task-policy.json` and `blimp-sagemaker-policy.json`.
2. **The role SageMaker trains as**, `blimp-sagemaker`. It trusts `sagemaker.amazonaws.com`, with
   [`ops/aws/blimp-sagemaker-policy.json`](../ops/aws/blimp-sagemaker-policy.json): the model's files in S3,
   AWS's PyTorch image, and the jobs' logs and metrics.
3. **GPU quota.** In Service Quotas, ask for at least 1 of "ml.g5.xlarge for training job usage"
   under SageMaker. It is often 0 in an account that has not used it.
4. **The model's database**, Amazon RDS for PostgreSQL, `blimp-ai`:
   - PostgreSQL 17, `db.t4g.micro`, 20 GB gp3, one zone. It holds a few small tables, and costs about
     $15 a month;
   - encrypted, 7 days of backups, deletion protection on;
   - in the default VPC, not publicly accessible;
   - a security group `blimp-ai-db` that lets in port 5432 from `AI_SECURITY_GROUP` (item 6), from the
     web app's tasks (item 7), and from nothing else;
   - a database named `blimp`, owned by the master user.
5. **The `blimp-ai` task**, which runs the commands:
   - ECR repository `blimp-ai` (scan on push, keep the last 20 images);
   - log group `/ecs/blimp-ai` (30 days);
   - secret `sectionary/ai` with two keys. The commands encrypt both connections themselves, as the
     web app does:
     - `DATABASE_URL`, the app's database on Supabase. The commands only read it (`export` and
       `failures`), so the web app's address does;
     - `AI_DATABASE_URL`, the model's: `postgres://<user>:<password>@<endpoint>:5432/blimp`;
   - task execution role `blimp-ai-execution`, trusting `ecs-tasks`: `AmazonECSTaskExecutionRolePolicy`
     plus [`ops/aws/blimp-ai-execution-policy.json`](../ops/aws/blimp-ai-execution-policy.json), which reads
     `sectionary/ai` and no other secret;
   - task role `blimp-ai-task`, trusting `ecs-tasks`:
     [`ops/aws/blimp-ai-task-policy.json`](../ops/aws/blimp-ai-task-policy.json). It covers the model's files
     in S3, its training jobs, handing `blimp-sagemaker` to SageMaker, and the jobs' logs.
6. **The workflow.**
   - On the deploy role `sectionary-github-deploy`, the inline policy
     [`ops/aws/blimp-ai-github-policy.json`](../ops/aws/blimp-ai-github-policy.json). It lets the role push
     the image, register and run the task, read its log, and look up the secret's ARN (not its value).
   - The repository variable `AI_SUBNETS`: the default VPC's subnets, separated by commas. Setting it
     switches the workflow on.
   - The repository variable `AI_SECURITY_GROUP`: a security group with no inbound rules. The task only
     calls out, to the two databases, S3 and SageMaker.

Then run `migrate` through the workflow, once: it makes the model's tables, version 0, and the
`blimp_ai_reader` role.

7. **The page of versions in the web app** (`/review/model`), after `migrate`:
   - a login for `blimp_ai_reader`. As the master user, from inside the VPC: AWS CloudShell in a VPC
     environment works, in the default VPC with the `AI_SECURITY_GROUP` group, which `blimp-ai-db`
     already lets in. In `psql`, `\password blimp_ai_reader` (it sends the password hashed, never as
     text), then `ALTER ROLE blimp_ai_reader LOGIN;`;
   - in the web app's secret `sectionary/web`, a key `AI_DATABASE_URL`:
     `postgres://blimp_ai_reader:<password>@<endpoint>:5432/blimp`, added to the service's secrets like
     the other keys (AWS.md, Secrets). Then roll out again;
   - on `blimp-ai-db`, port 5432 from the `sectionary-web` service's security group.

   Until then the page says the app is not connected to the model's database, and nothing else in the
   app is affected.

The training job fetches the base model from Hugging Face and the thumbnails from their URLs, so it
needs to reach the internet. A SageMaker job can by default; it can't only if it is put in a VPC
without a way out. The task gets a public address in the default VPC for the same reason.

## A round

The weekly job will do this by itself later. For now each step is a command, run in AWS through
Actions → Blimp AI → Run workflow. This is what goes in the box:

```text
migrate                                    the model's tables, once; again after a new file in platform/ai-db/
export                                     snapshot <id>, put in S3
rules <id> --by <you>                      version 0's scores on it (reads the thumbnails)
train <id> --version 1.0 --by <you> --limit 40
                                           a trial first: minutes, never registered. It says the job's name, <job>
job <job>                                  follows it, then shows the trial's scores
train <id> --version 1.0 --by <you> --notes "<what changed>"
                                           the real run: it says the job's name, <job>
job <job>                                  follows it; when it is done, registers 1.0 and scores it, with the gate
promote 1.0 --to shadow --by <you>
promote 1.0 --to live --by <you>           7 days later
rollback --by <you> --note "<why>"         if it goes wrong
list                                       every version and where it stands
history                                    everything that happened, oldest first
failures                                   what keeps going wrong, week by week
```

A version made some other way is registered and scored by hand: `register` with its weights' `s3://`
address, then `bench <id> <predictions>`, where the predictions are a job's name, or an `s3://`
address of a predictions file, a line each: `{"id": "r:…", "verdict": "problem", "issue": "overlay", "confidence": 0.93}`.
`--notes-file` and `--card` read files where the command runs, so in AWS the notes go in `--notes`.

## Before it is deployed

Two databases, two steps:

- The app's database gets migration `0031_ai_foundation.sql` (`npm run db:migrate` in `platform/`): the
  `feedback_log` and `failure_weekly` views, which the web app's role can read and the Data API's roles
  cannot. Until it is applied, the web app's `/api/health` reports the missing migration (with the `x-health-secret` header, docs/AWS.md).
- The model's database gets its tables from `migrate`, run through the workflow (What Ben sets up in
  AWS). They are not in the app's database at all.
- The web app reads the model's database only for its page of versions, once it has `AI_DATABASE_URL`
  (What Ben sets up in AWS, item 7). Nothing in the app waits for it.

## Still to come

1. **AWS, through Ben** (who owns AWS and deploys): what is listed under "What Ben sets up in AWS",
   plus an SES sender for the weekly email.
2. **The first version.** A trial, then blimp-1.0, through `train` and `job` (A round).
3. **Shadow and live checks.** At import, the live version looks at new captures the way the rules
   do now, and a version in shadow writes down what it would have said.
4. **The weekly loop.** Export, train, score, register and put in shadow, all by itself. A person
   still decides what goes live.
5. **Weekly reports.** Performance from `failure_weekly` and the scores. A competitor watch: a
   weekly crawl and an email report through SES.
