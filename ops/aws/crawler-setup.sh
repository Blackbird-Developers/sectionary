#!/usr/bin/env bash
# The crawler in AWS (docs/CRAWLER-AWS.md): everything the sectionary-crawler task needs, in account 944851228389,
# eu-west-1. Made for AWS CloudShell, run by someone who may create IAM roles, security groups and file systems.
#
#   bash crawler-setup.sh --check        says what is there and what it would make; changes nothing and asks nothing
#   bash crawler-setup.sh                makes what is missing
#   bash crawler-setup.sh --claude-key   adds Claude's key to the secret, for ab-describe; asks for it, shows it nowhere,
#                                        and changes nothing else
#
# It may be run again at any time: what exists is left as it is, and only the policies are written again. If the
# secret sectionary/crawler is not there yet, it first asks for what only a person may type: the address of the
# database the importer writes to (DATABASE_URL in platform/.env, the postgres login; the web app's own login may not
# write captures), and the harvester's Firecrawl key, or Enter for none. Neither is shown, and both are kept only in
# that secret. If psql is there, it checks the login may write captures and blocks: a read, nothing more.
#
# It makes:
#   - ECR repository sectionary-crawler, which keeps the last 10 images, and log group /ecs/sectionary-crawler, 30 days;
#   - roles sectionary-crawler-execution (starts the task and reads its secret) and sectionary-crawler-task (what the
#     task runs as: it may upload block images to sectionary-blocks-eu and read what is handed over, and nothing else);
#   - security groups sectionary-crawler-task (no way in) and sectionary-crawler-efs (NFS from the task only);
#   - EFS file system sectionary-crawler: encrypted, files untouched for 30 days on the cheaper class, a mount target in
#     each default subnet, and an access point for the container's user;
#   - S3 bucket sectionary-crawler-handover-944851228389, private, which deletes what is put in it after 7 days: where a
#     person hands the task a file, such as a computer's queue for queue-copy-in (docs/CRAWLER-AWS.md);
#   - the secret sectionary/crawler;
#   - on the deploy role sectionary-github-deploy: the policy sectionary-crawler-github-policy, and sessions of up to
#     six hours, so a GitHub run can follow a long crawl;
#   - instant retakes: role sectionary-retake-dispatch (may start the crawler task, and nothing else) and the always-on
#     ECS service sectionary-retake-dispatch (0.25 vCPU, 1 GB, about $14 a month), which starts a retake run within
#     seconds of a page being sent for a retake. It runs the newest sectionary-crawler image: so the Crawler workflow
#     must have run once since the retake code was merged, and this script runs again to move it to a newer image. That
#     image is tagged dispatch, so ECR, which keeps the last 10, never deletes the one it runs.
# Then it prints the four repository variables the Crawler workflow needs.
set -euo pipefail
export AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1 AWS_PAGER=""
ACCOUNT=944851228389
NAME=sectionary-crawler
SECRET=sectionary/crawler
LOG_GROUP=/ecs/sectionary-crawler
HANDOVER=sectionary-crawler-handover-944851228389
DEPLOY_ROLE=sectionary-github-deploy
DISPATCH=sectionary-retake-dispatch
SESSION=21600
CHECK=no
CLAUDE_KEY=no
case "${1:-}" in
  --check) CHECK=yes ;;
  --claude-key) CLAUDE_KEY=yes ;;
  "") ;;
  *) echo "usage: bash crawler-setup.sh [--check | --claude-key]" >&2; exit 2 ;;
esac
DIR=$(mktemp -d)
chmod 700 "$DIR"
trap 'rm -rf "$DIR"' EXIT

step() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
fail() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
# A pasted value without the spaces and line ends a copy can bring along; done in the shell, so it is on no command line.
trimmed() { local v=${1//$'\r'/}; v=${v#"${v%%[![:space:]]*}"}; printf %s "${v%"${v##*[![:space:]]}"}"; }

# The policies, as they are in ops/aws/ (src/crawler-image.test.ts checks they are the same).
cat > "$DIR/sectionary-crawler-execution-policy.json" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadOnlyTheCrawlersSecret",
      "Effect": "Allow",
      "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:eu-west-1:944851228389:secret:sectionary/crawler-??????"
    }
  ]
}
JSON
cat > "$DIR/sectionary-crawler-task-policy.json" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "UploadTheBlockImages",
      "Effect": "Allow",
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::sectionary-blocks-eu/*"
    },
    {
      "Sid": "ReadWhatIsHandedOver",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::sectionary-crawler-handover-944851228389/*"
    }
  ]
}
JSON
cat > "$DIR/sectionary-crawler-github-policy.json" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "SignInToEcr",
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Sid": "PushTheCrawlerImage",
      "Effect": "Allow",
      "Action": [
        "ecr:DescribeImages", "ecr:BatchGetImage", "ecr:BatchCheckLayerAvailability",
        "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage"
      ],
      "Resource": "arn:aws:ecr:eu-west-1:944851228389:repository/sectionary-crawler"
    },
    {
      "Sid": "FindTheCrawlersSecretsArnButNotItsValue",
      "Effect": "Allow",
      "Action": "secretsmanager:DescribeSecret",
      "Resource": "arn:aws:secretsmanager:eu-west-1:944851228389:secret:sectionary/crawler-??????"
    },
    {
      "Sid": "RegisterTheCrawlerTaskDefinition",
      "Effect": "Allow",
      "Action": "ecs:RegisterTaskDefinition",
      "Resource": "*",
      "Condition": { "StringEquals": { "aws:RequestedRegion": "eu-west-1" } }
    },
    {
      "Sid": "RunTheCrawlerTaskInTheSectionaryCluster",
      "Effect": "Allow",
      "Action": "ecs:RunTask",
      "Resource": "arn:aws:ecs:eu-west-1:944851228389:task-definition/sectionary-crawler:*",
      "Condition": { "ArnEquals": { "ecs:cluster": "arn:aws:ecs:eu-west-1:944851228389:cluster/sectionary" } }
    },
    {
      "Sid": "FollowAndStopIt",
      "Effect": "Allow",
      "Action": ["ecs:DescribeTasks", "ecs:StopTask"],
      "Resource": "arn:aws:ecs:eu-west-1:944851228389:task/sectionary/*"
    },
    {
      "Sid": "PassOnlyTheTwoCrawlerRoles",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::944851228389:role/sectionary-crawler-task",
        "arn:aws:iam::944851228389:role/sectionary-crawler-execution"
      ],
      "Condition": { "StringEquals": { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }
    },
    {
      "Sid": "ReadWhatTheTaskPrints",
      "Effect": "Allow",
      "Action": "logs:GetLogEvents",
      "Resource": [
        "arn:aws:logs:eu-west-1:944851228389:log-group:/ecs/sectionary-crawler",
        "arn:aws:logs:eu-west-1:944851228389:log-group:/ecs/sectionary-crawler:*"
      ]
    }
  ]
}
JSON
cat > "$DIR/sectionary-crawler-dispatch-policy.json" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "StartARetakeRun",
      "Effect": "Allow",
      "Action": "ecs:RunTask",
      "Resource": [
        "arn:aws:ecs:eu-west-1:944851228389:task-definition/sectionary-crawler",
        "arn:aws:ecs:eu-west-1:944851228389:task-definition/sectionary-crawler:*"
      ],
      "Condition": { "ArnEquals": { "ecs:cluster": "arn:aws:ecs:eu-west-1:944851228389:cluster/sectionary" } }
    },
    {
      "Sid": "FollowIt",
      "Effect": "Allow",
      "Action": "ecs:DescribeTasks",
      "Resource": "arn:aws:ecs:eu-west-1:944851228389:task/sectionary/*"
    },
    {
      "Sid": "PassOnlyTheTwoCrawlerRoles",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::944851228389:role/sectionary-crawler-task",
        "arn:aws:iam::944851228389:role/sectionary-crawler-execution"
      ],
      "Condition": { "StringEquals": { "iam:PassedToService": "ecs-tasks.amazonaws.com" } }
    }
  ]
}
JSON

step "Account and region"
[ "$(aws sts get-caller-identity --query Account --output text)" = "$ACCOUNT" ] || fail "this is not account $ACCOUNT"
note "account $ACCOUNT, region $AWS_REGION"

if [ "$CLAUDE_KEY" = yes ]; then
  # ab-describe's key (docs/CRAWLER-AWS.md, "What each A/B test version does"), put in the secret the task reads, beside
  # what is there. The repository variable CRAWLER_ANTHROPIC is set to on only after this: a task that names a key its
  # secret lacks does not start at all.
  step "Claude's key, in the secret $SECRET"
  aws secretsmanager describe-secret --secret-id "$SECRET" >/dev/null 2>&1 || fail "there is no secret $SECRET yet: run bash crawler-setup.sh first"
  note "An Anthropic API key of the Sectionary workspace (console.anthropic.com, docs/OPS.md)."
  read -rsp "   Paste ANTHROPIC_API_KEY (not shown): " CLAUDE; echo
  CLAUDE=$(trimmed "$CLAUDE")
  case $CLAUDE in sk-ant-?*) ;; *) fail "that does not look like an Anthropic key (sk-ant-...); nothing was changed" ;; esac
  # The key reaches jq through its environment, so it is on no command line.
  (umask 077 && aws secretsmanager get-secret-value --secret-id "$SECRET" --query SecretString --output text \
    | KEY=$CLAUDE jq '. + {ANTHROPIC_API_KEY: env.KEY}' > "$DIR/secret.json")
  jq -e 'has("DATABASE_URL") and (.ANTHROPIC_API_KEY | startswith("sk-ant-"))' "$DIR/secret.json" >/dev/null \
    || fail "the secret could not be read as it should be; nothing was changed"
  aws secretsmanager put-secret-value --secret-id "$SECRET" --secret-string "file://$DIR/secret.json" >/dev/null
  rm -f "$DIR/secret.json"
  unset CLAUDE
  note "ANTHROPIC_API_KEY is in $SECRET now (not shown), beside what was there"
  step "Done. Next, in GitHub: the repository variable CRAWLER_ANTHROPIC, set to on (Settings > Secrets and variables > Actions > Variables)."
  exit 0
fi
[ "$(aws ecs describe-clusters --clusters sectionary --query 'clusters[0].status' --output text 2>/dev/null)" = ACTIVE ] \
  || fail "the ECS cluster sectionary is not there"
note "ECS cluster sectionary is there"
aws iam get-role --role-name "$DEPLOY_ROLE" >/dev/null 2>&1 || fail "there is no role $DEPLOY_ROLE"
VPC=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
[ "$VPC" != None ] || fail "eu-west-1 has no default VPC"
SUBNETS=$(aws ec2 describe-subnets --filters Name=vpc-id,Values="$VPC" Name=default-for-az,Values=true \
  --query 'Subnets[].SubnetId' --output text | tr -s '\t ' ',')
[ -n "$SUBNETS" ] || fail "the default VPC $VPC has no default subnets"
note "default VPC $VPC, subnets $SUBNETS"

has_repo=no
aws ecr describe-repositories --repository-names "$NAME" >/dev/null 2>&1 && has_repo=yes
has_logs=no
[ "$(aws logs describe-log-groups --log-group-name-prefix "$LOG_GROUP" --query "length(logGroups[?logGroupName=='$LOG_GROUP'])" --output text)" != 0 ] && has_logs=yes
has_execution=no
aws iam get-role --role-name "$NAME-execution" >/dev/null 2>&1 && has_execution=yes
has_task=no
aws iam get-role --role-name "$NAME-task" >/dev/null 2>&1 && has_task=yes
group_id() { aws ec2 describe-security-groups --filters Name=vpc-id,Values="$VPC" Name=group-name,Values="$1" --query 'SecurityGroups[0].GroupId' --output text; }
TASK_SG=$(group_id "$NAME-task")
EFS_SG=$(group_id "$NAME-efs")
FS=$(aws efs describe-file-systems --query "FileSystems[?Name=='$NAME'] | [0].FileSystemId" --output text)
AP=None
TARGETS=0
if [ "$FS" != None ]; then
  AP=$(aws efs describe-access-points --file-system-id "$FS" --query "AccessPoints[?Name=='$NAME'] | [0].AccessPointId" --output text)
  TARGETS=$(aws efs describe-mount-targets --file-system-id "$FS" --query 'length(MountTargets)' --output text)
fi
has_bucket=no
if out=$(aws s3api head-bucket --bucket "$HANDOVER" 2>&1); then
  has_bucket=yes
elif ! grep -q -e 404 -e 'Not Found' <<<"$out"; then
  fail "the bucket $HANDOVER cannot be checked, or the name is another account's: $out"
fi
has_secret=no
aws secretsmanager describe-secret --secret-id "$SECRET" >/dev/null 2>&1 && has_secret=yes
session=$(aws iam get-role --role-name "$DEPLOY_ROLE" --query Role.MaxSessionDuration --output text)
has_dispatch_role=no
aws iam get-role --role-name "$DISPATCH" >/dev/null 2>&1 && has_dispatch_role=yes
dispatch_service=$(aws ecs describe-services --cluster sectionary --services "$DISPATCH" \
  --query "services[?status=='ACTIVE'] | [0].runningCount" --output text 2>/dev/null || echo None)
crawler_image=$(aws ecs describe-task-definition --task-definition "$NAME" --query 'taskDefinition.containerDefinitions[0].image' --output text 2>/dev/null || echo None)

said() { if [ "$1" = yes ] || { [ "$1" != no ] && [ "$1" != None ]; }; then echo "there${2:+ ($2)}"; else echo "to make"; fi; }
step "What is there"
note "ECR repository $NAME:            $(said $has_repo)"
note "log group $LOG_GROUP:     $(said $has_logs)"
note "role $NAME-execution:          $(said $has_execution)"
note "role $NAME-task:               $(said $has_task)"
note "security group $NAME-task:     $(said "$TASK_SG" "$TASK_SG")"
note "security group $NAME-efs:      $(said "$EFS_SG" "$EFS_SG")"
note "file system $NAME:             $(said "$FS" "$FS, $TARGETS mount targets")"
note "access point $NAME:            $(said "$AP" "$AP")"
note "S3 bucket $HANDOVER: $(said $has_bucket)"
note "secret $SECRET:                $(said $has_secret)"
note "deploy role's longest session:         $((session / 60)) minutes (wanted: $((SESSION / 60)))"
note "role $DISPATCH:         $(said $has_dispatch_role)"
note "service $DISPATCH:      $(said "$dispatch_service" "$dispatch_service running")"
note "newest crawler image:   ${crawler_image##*/}"
note "The policies are written again either way."
if [ "$CHECK" = yes ]; then
  step "Check only: nothing was asked and nothing changed."
  exit 0
fi

if [ "$has_secret" = no ]; then
  step "What only you can type"
  note "The database the importer writes to: DATABASE_URL in platform/.env, the postgres login."
  note "The web app's own login (sectionary_app) may not write captures, so its address will not do."
  read -rsp "   Paste the address (not shown): " DB_URL; echo
  DB_URL=$(trimmed "$DB_URL")
  case $DB_URL in postgres://?* | postgresql://?*) ;; *) fail "that does not look like a postgres:// address; nothing was made" ;; esac
  if command -v psql >/dev/null 2>&1; then
    may=$(psql "$DB_URL" -XAtq -c "select has_table_privilege('public.captures', 'INSERT') and has_table_privilege('public.blocks', 'INSERT')" 2>/dev/null || echo "?")
    case $may in
      t) note "checked: that login may write captures and blocks" ;;
      f) fail "that login may not write captures and blocks, so the importer would fail; nothing was made" ;;
      *) note "could not reach the database from here to check that login; carrying on" ;;
    esac
  fi
  read -rsp "   FIRECRAWL_API_KEY, for the harvester's search source, or Enter for none (not shown): " FIRECRAWL; echo
  FIRECRAWL=$(trimmed "$FIRECRAWL")
fi

trust() { printf '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"%s"},"Action":"sts:AssumeRole"}]}' "$1"; }
role() { # name, description
  if aws iam get-role --role-name "$1" >/dev/null 2>&1; then
    note "role $1 was there"
  else
    aws iam create-role --role-name "$1" --assume-role-policy-document "$(trust ecs-tasks.amazonaws.com)" --description "$2" >/dev/null
    note "role $1 made, for ECS tasks"
  fi
}
inline() { # role, policy (its file above, without .json)
  aws iam put-role-policy --role-name "$1" --policy-name "$2" --policy-document "file://$DIR/$2.json"
  note "policy $2 on $1"
}
group() { # name, description: prints the group's id, making it first if need be
  local id
  id=$(group_id "$1")
  if [ "$id" = None ]; then
    id=$(aws ec2 create-security-group --vpc-id "$VPC" --group-name "$1" --description "$2" --query GroupId --output text)
    note "security group $1 made: $id" >&2
  else
    note "security group $1 was there: $id" >&2
  fi
  echo "$id"
}

step "The image's repository and the log"
if [ "$has_repo" = yes ]; then
  note "ECR repository $NAME was there"
else
  aws ecr create-repository --repository-name "$NAME" --image-scanning-configuration scanOnPush=true >/dev/null
  note "ECR repository $NAME made, scanned on push"
fi
aws ecr put-lifecycle-policy --repository-name "$NAME" --lifecycle-policy-text \
  '{"rules":[{"rulePriority":1,"description":"Keep the image the dispatcher runs","selection":{"tagStatus":"tagged","tagPrefixList":["dispatch"],"countType":"imageCountMoreThan","countNumber":1},"action":{"type":"expire"}},{"rulePriority":2,"description":"Keep the last 10 images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}' >/dev/null
note "it keeps the last 10 images, and the one the dispatcher runs"
[ "$has_logs" = yes ] || aws logs create-log-group --log-group-name "$LOG_GROUP"
aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days 30
note "log group $LOG_GROUP, kept 30 days"

step "The task's two roles"
role "$NAME-execution" "The crawler: starts the sectionary-crawler task and reads its secret (docs/CRAWLER-AWS.md)"
aws iam attach-role-policy --role-name "$NAME-execution" --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
note "AmazonECSTaskExecutionRolePolicy on $NAME-execution"
inline "$NAME-execution" "$NAME-execution-policy"
role "$NAME-task" "The crawler: what the sectionary-crawler task runs as; it may upload block images and read hand-overs (docs/CRAWLER-AWS.md)"
inline "$NAME-task" "$NAME-task-policy"

step "The network: a group for the task and one for its files"
TASK_SG=$(group "$NAME-task" "Crawler task - no way in, it only calls out (docs/CRAWLER-AWS.md)")
EFS_SG=$(group "$NAME-efs" "Crawler files - NFS from the crawler task only (docs/CRAWLER-AWS.md)")
out=$(aws ec2 authorize-security-group-ingress --group-id "$EFS_SG" --ip-permissions \
  "$(jq -nc --arg g "$TASK_SG" '[{IpProtocol:"tcp",FromPort:2049,ToPort:2049,UserIdGroupPairs:[{GroupId:$g,Description:"the crawler task"}]}]')" 2>&1) \
  || grep -q InvalidPermission.Duplicate <<<"$out" || fail "$out"
note "$NAME-efs lets in NFS (port 2049) from $NAME-task only"

step "The crawler's files: EFS $NAME"
if [ "$FS" = None ]; then
  FS=$(aws efs create-file-system --creation-token "$NAME" --encrypted --performance-mode generalPurpose --throughput-mode elastic \
    --tags Key=Name,Value="$NAME" Key=project,Value="$NAME" --query FileSystemId --output text)
  note "file system $FS made: encrypted, elastic throughput"
else
  note "file system $FS was there"
fi
until [ "$(aws efs describe-file-systems --file-system-id "$FS" --query 'FileSystems[0].LifeCycleState' --output text)" = available ]; do sleep 5; done
aws efs put-lifecycle-configuration --file-system-id "$FS" \
  --lifecycle-policies '[{"TransitionToIA":"AFTER_30_DAYS"},{"TransitionToPrimaryStorageClass":"AFTER_1_ACCESS"}]' >/dev/null
note "files untouched for 30 days move to Infrequent Access, and come back on their first use"
for subnet in ${SUBNETS//,/ }; do
  if [ "$(aws efs describe-mount-targets --file-system-id "$FS" --query "length(MountTargets[?SubnetId=='$subnet'])" --output text)" = 0 ]; then
    aws efs create-mount-target --file-system-id "$FS" --subnet-id "$subnet" --security-groups "$EFS_SG" >/dev/null
    note "mount target made in $subnet"
  fi
done
note "waiting for the mount targets, a few minutes..."
until [ "$(aws efs describe-mount-targets --file-system-id "$FS" --query "length(MountTargets[?LifeCycleState!='available'])" --output text)" = 0 ]; do sleep 10; done
note "mount targets ready: $(aws efs describe-mount-targets --file-system-id "$FS" --query 'length(MountTargets)' --output text)"
if [ "$AP" = None ]; then
  AP=$(aws efs create-access-point --file-system-id "$FS" --client-token "$NAME" \
    --posix-user Uid=1000,Gid=1000 --root-directory 'Path=/crawler,CreationInfo={OwnerUid=1000,OwnerGid=1000,Permissions=755}' \
    --tags Key=Name,Value="$NAME" --query AccessPointId --output text)
  note "access point $AP made: the folder /crawler, as the container's user (node, 1000)"
else
  note "access point $AP was there"
fi

step "The hand-over bucket $HANDOVER: where a person hands the task a file"
if [ "$has_bucket" = yes ]; then
  note "bucket $HANDOVER was there"
else
  aws s3api create-bucket --bucket "$HANDOVER" --create-bucket-configuration LocationConstraint="$AWS_REGION" >/dev/null
  note "bucket $HANDOVER made"
fi
aws s3api put-public-access-block --bucket "$HANDOVER" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-lifecycle-configuration --bucket "$HANDOVER" --lifecycle-configuration \
  '{"Rules":[{"ID":"Gone after 7 days","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":7}}]}' >/dev/null
note "private, and what is put in it is deleted after 7 days; the task ($NAME-task) may read it"

step "The secret $SECRET"
if [ "$has_secret" = yes ]; then
  note "$SECRET was there: left as it is"
else
  (umask 077 && jq -n --arg db "$DB_URL" --arg fc "$FIRECRAWL" '{DATABASE_URL: $db, FIRECRAWL_API_KEY: $fc}' > "$DIR/secret.json")
  aws secretsmanager create-secret --name "$SECRET" \
    --description "The crawler: the database the importer writes to, and the harvester's Firecrawl key (docs/CRAWLER-AWS.md)" \
    --secret-string "file://$DIR/secret.json" >/dev/null
  rm -f "$DIR/secret.json"
  unset DB_URL FIRECRAWL
  note "secret $SECRET made, with DATABASE_URL and FIRECRAWL_API_KEY (not shown)"
fi

step "The deploy role $DEPLOY_ROLE may build, register, run and follow the task"
inline "$DEPLOY_ROLE" "$NAME-github-policy"
if [ "$session" -lt "$SESSION" ]; then
  aws iam update-role --role-name "$DEPLOY_ROLE" --max-session-duration "$SESSION"
  note "its sessions may now last $((SESSION / 3600)) hours (it was $((session / 60)) minutes), so a run can follow a long crawl"
else
  note "its sessions may last $((session / 60)) minutes already"
fi

step "Instant retakes: the dispatcher $DISPATCH starts a retake run when a page is sent for a retake"
role "$DISPATCH" "Instant retakes: starts the sectionary-crawler task when a page is sent for a retake (docs/CRAWLER-AWS.md)"
inline "$DISPATCH" "$NAME-dispatch-policy"
if [ "$crawler_image" = None ] || [ -z "$crawler_image" ]; then
  note "there is no $NAME task yet: run the Crawler workflow once (crawl --report), then this again, to start the dispatcher"
else
  # Every merge that changes the crawler builds an image, and ECR keeps the last 10. ECS pulls the dispatcher's image
  # again whenever it restarts the service, so that one is tagged dispatch, which the first lifecycle rule above keeps.
  keep_image() {
    aws ecr batch-get-image --repository-name "$NAME" --image-ids imageTag="${crawler_image##*:}" --query 'images[0]' --output json > "$DIR/image.json" &&
      jq -j .imageManifest "$DIR/image.json" > "$DIR/image-manifest" &&
      aws ecr put-image --repository-name "$NAME" --image-tag dispatch --image-manifest "file://$DIR/image-manifest" \
        --image-manifest-media-type "$(jq -r .imageManifestMediaType "$DIR/image.json")" \
        --image-digest "$(jq -r .imageId.imageDigest "$DIR/image.json")" >/dev/null
  }
  if kept=$(keep_image 2>&1) || grep -q ImageAlreadyExistsException <<<"$kept"; then
    note "image ${crawler_image##*:} tagged dispatch: ECR keeps it for as long as the dispatcher runs it"
  else
    note "WARNING: that image could not be tagged dispatch, so ECR deletes it after 10 newer ones: $kept"
  fi
  secret_arn=$(aws secretsmanager describe-secret --secret-id "$SECRET" --query ARN --output text)
  # The crawler's image and execution role, its own role, and no file system: CRAWLER_STATE points at a scratch
  # folder, not /mnt/crawler. A new IAM role can take a few seconds to be usable, hence the retries.
  jq -n --arg family "$DISPATCH" --arg image "$crawler_image" --arg secret "$secret_arn:DATABASE_URL::" \
    --arg subnets "$SUBNETS" --arg sg "$TASK_SG" --arg logs "$LOG_GROUP" --arg account "$ACCOUNT" '{
      family: $family,
      taskRoleArn: "arn:aws:iam::\($account):role/\($family)",
      executionRoleArn: "arn:aws:iam::\($account):role/sectionary-crawler-execution",
      networkMode: "awsvpc", requiresCompatibilities: ["FARGATE"],
      runtimePlatform: { cpuArchitecture: "X86_64", operatingSystemFamily: "LINUX" },
      cpu: "256", memory: "1024",
      containerDefinitions: [{
        name: "dispatch", image: $image, essential: true, stopTimeout: 30,
        command: ["retake-dispatch"],
        environment: [
          { name: "AWS_REGION", value: "eu-west-1" },
          { name: "CRAWLER_STATE", value: "/tmp/crawler-state" },
          { name: "CRAWLER_SUBNETS", value: $subnets },
          { name: "CRAWLER_SECURITY_GROUP", value: $sg },
          { name: "RETAKE_CLUSTER", value: "sectionary" },
          { name: "RETAKE_TASK_FAMILY", value: "sectionary-crawler" }
        ],
        secrets: [{ name: "DATABASE_URL", valueFrom: $secret }],
        logConfiguration: { logDriver: "awslogs", options: { "awslogs-group": $logs, "awslogs-region": "eu-west-1", "awslogs-stream-prefix": "dispatch" } }
      }]
    }' > "$DIR/dispatch-task.json"
  for try in 1 2 3 4 5 6; do
    revision=$(aws ecs register-task-definition --cli-input-json "file://$DIR/dispatch-task.json" --query taskDefinition.taskDefinitionArn --output text 2>"$DIR/err") && break
    [ "$try" = 6 ] && fail "could not register the $DISPATCH task: $(cat "$DIR/err")"
    sleep 10
  done
  note "task ${revision##*/} registered, on the image ${crawler_image##*/}"
  network="awsvpcConfiguration={subnets=[$SUBNETS],securityGroups=[$TASK_SG],assignPublicIp=ENABLED}"
  if [ "$dispatch_service" != None ] && [ -n "$dispatch_service" ]; then
    aws ecs update-service --cluster sectionary --service "$DISPATCH" --task-definition "$revision" --desired-count 1 \
      --network-configuration "$network" --force-new-deployment >/dev/null
    note "service $DISPATCH moved to it"
  else
    aws ecs create-service --cluster sectionary --service-name "$DISPATCH" --task-definition "$revision" --desired-count 1 \
      --launch-type FARGATE --network-configuration "$network" \
      --deployment-configuration "minimumHealthyPercent=0,maximumPercent=100" >/dev/null
    note "service $DISPATCH made: one small task, always on; its log is in $LOG_GROUP under dispatch/"
  fi
fi

step "For GitHub, the repository's variables"
note "CRAWLER_SUBNETS           $SUBNETS"
note "CRAWLER_SECURITY_GROUP    $TASK_SG"
note "CRAWLER_EFS               $FS"
note "CRAWLER_EFS_ACCESS_POINT  $AP"

step "Done. Next: those four variables, then the Crawler workflow with hello-capture (docs/CRAWLER-AWS.md)."
note "To carry a computer's queue over: upload it as s3://$HANDOVER/queue.sqlite, then run queue-copy-in."
