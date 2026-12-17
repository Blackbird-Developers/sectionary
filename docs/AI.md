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
training job and follow it, a way to run the commands in AWS, a page in the app where staff see the
versions (`/review/model`), and the loop: a **weekly round** that trains the next version on what
people decided and puts it in shadow if it passes the gate, and a **daily check** in which the
versions in shadow and live look at new captures. Nothing of the model is kept on anyone's computer:
its files are in S3, and its versions are in a database of its own in AWS. What is still to come is at
the end of this page.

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
| The weekly round: export, train, score, gate, shadow, in one go | `platform/src/ai-round.ts` (`round`) |
| The daily check: what the versions in shadow and live say of new blocks, and what the live one does about it | `platform/src/ai-check.ts` (`check`); its answers in the model's database, table `ai_checks` (`platform/ai-db/0002_checks.sql`, `0003_check_cursor.sql`) |
| The live version's reviews in the app, as `Blimp <version>`, withdrawn when a page is captured again | `modelReviewer` in `web/src/lib/review-rules.ts`, `withdrawRuleFlags` in `web/src/server/recapture.ts` |
| The calls to SageMaker and CloudWatch Logs, signed as the AWS SDK signs its own | `platform/src/aws-json.ts` |
| Running the commands in AWS | `.github/workflows/blimp-ai.yml`, `platform/Dockerfile`, `ops/aws/blimp-ai-*.json` |
| The page of versions, for staff: each version, its scores and its history | `/review/model` (`web/src/app/(app)/review/model/`), reading through `web/src/server/model-versions.ts` |
| What scores are and how they read, how versions are numbered: shared by the page and the commands | `web/src/lib/model-versions.ts` |
| Tests | `platform/src/ai.test.ts`, `ai-store.test.ts`, `ai-train.test.ts`, `ai-loop.test.ts` (the round and the check), `aws-json.test.ts`, `ai-image.test.ts`, `platform/trainer/test_blimp_trainer.py`, `web/src/server/model-versions.test.ts` |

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
- `about_block`: the review is about that block's own screenshot. It reads `block_reviews.about`
  (migration `0050_review_about.sql`): `block`, `page` or `site`. A retake asked from a block's own
  panel is about that block, though the crawler captures the whole page. A retake sent from Incoming,
  or asked of a page or a site, points at the page's first block only because it needs one, and
  blocks hidden together with their page or their site were not judged one by one.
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
- **shadow**: it passed the gate. In shadow it looks at new captures every day next to the live
  version, and decides nothing (The daily check).
- **live**: after 7 days in shadow, and only if it still passes the gate. It can go sooner with
  `--early "<why>"`, and the reason is kept. The version that was live is retired. Only one
  version per name can be live; the database enforces it.
- **rollback**: the live version is retired, and the version live before it comes back. A version
  whose own time live ended in a rollback is skipped. `--to <v>` picks any version that was live
  once.
- **rejected**: a person turned it down, or the weekly round did, as it did not pass the gate. A live
  version is rolled back instead.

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
jobs/<job>/output/output.tar.gz   blimp-run.json and predictions.jsonl alone; predictions.jsonl alone
                                  for a job that only answers (below)
checks/<job>/                     test.jsonl, manifest.json: the new blocks a check job answers
```

**A job that only answers** trains nothing: a version that is trained already answers items, for
the daily check (new blocks) and for the weekly round (a new snapshot's test items, when the live
version is a trained one). `job.py --predict_only 1` unpacks the version's `model.tar.gz`, from the
job that trained it, and answers the `test.jsonl` it is given. It is stopped after 3 hours.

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

## The weekly round

`npm run ai -- round` (`platform/src/ai-round.ts`) runs by itself every Monday at 04:00 UTC (Running
the commands in AWS). It does what `export`, `train`, `job`, `rules` or `bench` and `promote` do by
hand (A round), in one go:

1. **It waits while a version is in shadow.** A person decides first whether that one goes live or
   not.
2. **It counts what is new.** It cuts a snapshot, and counts the people's decisions in it that the
   snapshot the newest trained version learned from did not have (before the first version, all of
   them). Under 100 (`--min`), it stops there: no job is started and nothing changes.
3. **It trains the next version** on that snapshot, in SageMaker: 1.0 first, then 1.1, 1.2 …, with
   the trainer's defaults, for at most 4 hours (`--hours`), so that the whole round fits in a GitHub
   run.
4. **It scores both versions** on the snapshot's test items, from stores the new one never trained
   on: the new version registered as a candidate, and the live version on the same items. When the
   capture rules are live, they read the thumbnails, as `rules` does; a trained live version answers
   in a job of its own (above).
5. **The gate** decides. A version that passes goes into shadow, and from the next day it looks at new
   captures (The daily check). One that does not is turned down, with the gate's reasons in its
   history, and the live version stays.

Each step is in the versions' history as done by `weekly round`, and shows on `/review/model`. When the
training job fails, the run fails and no version is registered, so the next round trains on the same
decisions again. When only the live version's job fails, or the run ends before the gate, the new
version stays a candidate, and the next round takes it through the gate before it trains anything new
(`round`, run by hand, does it at once; `reject` gives up on it). `round --dry-run` counts the new
decisions and says what it would do, changing nothing.

**Going live stays a person's decision**, after 7 days in shadow: `promote <v> --to live --by <you>`,
which tries the gate again. Until then the round waits, so there is never more than one version in
shadow.

## The daily check

`npm run ai -- check` (`platform/src/ai-check.ts`) runs by itself every day at 06:30 UTC. Every
trained version in shadow or live, the live one first, looks at the blocks it has not looked at yet:

- **Which blocks**: those with a screenshot, of captures made since the version went into shadow,
  that are their page's live capture or still wait in Incoming. The oldest first, at most 5000 a day
  (`--limit`), so a backlog is worked off over a few days. A version looks at each block once.
- **Where it goes on from**: a day before the newest capture the version has looked at. The blocks it
  has looked at are passed over, by asking the model's database a page of blocks at a time. So a
  capture whose import was still running at the last look, or that came into Incoming late, is still
  looked at. A block older than that, which it never looked at, is not. The app's database is never
  sent the list of blocks a version has looked at, which grows every day: only the blocks it will be
  asked about, at most 5000.
- **How**: the blocks go to S3 as a check set (`checks/<job>/`), and a job that only answers (above)
  has the version say of each one: fine, or a fault and how sure it is.
- **What is kept**: one row per version and block in the model's database, `ai_checks`: its answer,
  how sure it was, and what was done about it. A block whose picture could not be fetched has no
  answer, and is not asked about again.

**A version in shadow** only answers. **The live version** also acts in the app, as the capture rules
do, under the name `Blimp <version>` (for example `Blimp 1.0`):

| It says | It does |
|---|---|
| a fault other than `other`, and it is at least 90% sure (`--hide-at`) | hides the block from the wall, as an applied review, so the Hidden pile shows it and K brings it back. When the fault is the page's (`blank`, `whole-page`, `cut-mid-section`), it also opens a retake of the page, unless one waits already, as a person's hide does |
| any other fault it is at least 60% sure of (`--flag-at`): one it is less than 90% sure of, or `other`, however sure | flags the block, for a person to decide in `/review` |
| fine, or a fault it is less than 60% sure of | nothing |

It touches only blocks still on the wall that nobody has reviewed. A store's last blocks on the wall
are flagged and not hidden, with a note saying why. When it hid anything, the wall is refreshed. A
check that acted on blocks and then could not keep its answers looks at those blocks again the next
day; it does nothing to them twice, and keeps what it did the day before as its own doing. Its flags
are a person's to decide, as the rules' are: an agent on the MCP may keep one, send its page for a
retake or hand it to a person, but never hide it (docs/MCP.md). When
a page is captured again, what it did to the old capture and nobody decided is withdrawn, as the
capture rules' work is: an open flag is closed and a hide is undone, with a note that the model looks
at the new capture in its daily check.

**What it learns from.** What a person decides about the model's work is a decision like any other in
`feedback_log`: a flag a person hides is a problem; a flag turned down, or a hidden block brought back
with K, is fine. The next round learns from those. The model's own flags and hides, as long as no
person decides them, teach it nothing: `feedback_log` counts them as raised by `ai` and decided by no
person, and a snapshot leaves them out.

**The report.** After each version, the check prints how its answers stand beside what people decided
on the same blocks, and beside the capture rules. It starts from the decisions people made since the
version went into shadow, so what it sends either database grows with those decisions, not with the
blocks the version looked at. For example:

```text
Blimp 1.1, in shadow: it has answered for 812 new blocks since 2027-01-11.
  People have decided on 40 of them. Blimp 1.1 agrees with them on 34 (85.0%), the capture rules on 28 (70.0%).
  People found a fault in 12 of them: it found 10 (83.3%), the same fault for 9; the rules found 6.
  People kept 28 of them: it called 2 a problem, the rules 5.
```

This, and the gate, is what a person reads before putting a version live.

**What it costs.** A check job is billed like a training job, for the minutes it runs, and is stopped
after 3 hours (`--hours`). Most of a day's job is getting started: the image, the libraries, the base
model. A day should cost well under a dollar. While no trained version is in shadow or live, as
today, the check says so and ends without starting a job, and SageMaker bills nothing.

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

Only `main`'s code runs: the workflow signs in as the deploy role, which trusts GitHub
environments that `main` alone may use ([AWS.md](AWS.md#github-environments)). The task
reads two addresses from Secrets Manager (`sectionary/ai`): `DATABASE_URL`, the app's database on
Supabase, and `AI_DATABASE_URL`, the model's own. It reaches S3 and SageMaker through its own role, so
no one needs AWS keys or SageMaker rights on their computer.

`job` follows a training job for as long as it runs, and the workflow with it. GitHub ends a run after
six hours; cancelling or ending the run stops the task, not the training job. `job <job>` again picks
up where the job is, and registers the version if it is done by then. The run signs in to AWS for six
hours too, which the deploy role allows since the crawler's setup (`ops/aws/crawler-setup.sh`) made
its sessions that long.

**On a schedule.** Once the repository variable `AI_SCHEDULE` is `on`, the workflow also runs by
itself, on `main`: the weekly round (`round`) every Monday at 04:00 UTC, and the daily check (`check`)
every day at 06:30 UTC. Those runs go one at a time, so on a Monday the check waits for the round, and
the two never ask SageMaker for the GPU at once. A run started by hand is not held up by them; when it
needs the GPU while a scheduled job has it, SageMaker refuses the job and the command says so. To pause
the schedule, set `AI_SCHEDULE` to anything else.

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
     - `DATABASE_URL`, the app's database on Supabase. `export`, `failures` and `round` only read it;
       `check` also writes there what the live version flags and hides, as the capture rules do. The
       web app's address does for both;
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
   - The repository variable `AI_SCHEDULE`, set to `on`, when the weekly round and the daily check
     should run by themselves (Running the commands in AWS). Until then they run only by hand. It
     needs nothing new in AWS: the task's role already covers the jobs and files they make.

Then run `migrate` through the workflow, once: it makes the model's tables, version 0, and the
`blimp_ai_reader` role. Run it again whenever `platform/ai-db/` has a new file: `0002_checks.sql` adds
`ai_checks`, where the daily check keeps its answers, and `0003_check_cursor.sql` the time each
block's capture came in, which the check goes on from. Both go before the check first runs; one run
of `migrate` applies every file it has not applied yet.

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

The weekly round does this by itself (The weekly round). Each step is also a command of its own, run
in AWS through Actions → Blimp AI → Run workflow. This is what goes in the box:

```text
migrate                                    the model's tables, once; again after a new file in platform/ai-db/
round --dry-run                            how many new decisions there are, and what the round would do
round                                      the whole round now, as on a Monday
check --dry-run                            how many new blocks each version in shadow or live would look at
check                                      the daily check now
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
  AWS), and `ai_checks` (`0002`, `0003`) from it again, before the daily check first runs. They are
  not in the app's database at all.
- The web app reads the model's database only for its page of versions, once it has `AI_DATABASE_URL`
  (What Ben sets up in AWS, item 7). Nothing in the app waits for it.

## Still to come

1. **AWS, through Ben** (who owns AWS and deploys): `migrate` again for `ai_checks`, the repository
   variable `AI_SCHEDULE`, and an SES sender for the weekly email.
2. **The first version.** The weekly round trains blimp-1.0 by itself once people have made 100
   decisions it can learn from (`round --dry-run` says how many there are); or a person trains it by
   hand, with a trial first, through `train` and `job` (A round).
3. **The daily check on the page of versions.** Today its report is in the workflow's log; next, the
   same on `/review/model`, beside each version's scores (`blimp_ai_reader` may already read
   `ai_checks`).
4. **Weekly reports.** Performance from `failure_weekly` and the scores. A competitor watch: a
   weekly crawl and an email report through SES.
