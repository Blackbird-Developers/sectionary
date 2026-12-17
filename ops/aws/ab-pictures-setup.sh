#!/usr/bin/env bash
# Reviewers' pictures for /review/ab (docs/AB-PINNING.md, "Pictures and the part"): a private bucket, and the rights to
# use it, in account 944851228389, eu-west-1. Made for AWS CloudShell, run by someone who may create S3 buckets and
# write IAM role policies.
#
#   bash ab-pictures-setup.sh --check    says what is there and what it would do; changes nothing
#   bash ab-pictures-setup.sh            makes what is missing, and writes the two policies again
#
# It may be run again at any time. It makes:
#   - S3 bucket sectionary-ab-pictures-944851228389: private (every public access blocked, objects owned by the bucket),
#     encrypted, TLS only, and nothing deleted by itself (unlike the hand-over bucket, which empties after 7 days);
#   - on role sectionary-web-task (the web app's task role, docs/AWS.md): inline policy sectionary-web-ab-pictures, to put
#     and read pictures under ab-review/, and nothing else. The SES policy there is left as it is;
#   - on role sectionary-crawler-task: inline policy sectionary-crawler-ab-pictures, to read them, for ab-capture --asked.
# Nothing else changes: the web app and the crawler already use this bucket's name by default (AB_PICTURES_BUCKET).
set -euo pipefail
export AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1 AWS_PAGER=""
ACCOUNT=944851228389
BUCKET=sectionary-ab-pictures-944851228389
WEB_ROLE=sectionary-web-task
CRAWLER_ROLE=sectionary-crawler-task
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

step() { printf '\n== %s\n' "$*"; }
note() { printf '   %s\n' "$*"; }
fail() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

[ "$(aws sts get-caller-identity --query Account --output text)" = "$ACCOUNT" ] || fail "this is not account $ACCOUNT"

DIR=$(mktemp -d)
trap 'rm -rf "$DIR"' EXIT
cat > "$DIR/sectionary-web-ab-pictures.json" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "KeepAndShowReviewersPictures",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": "arn:aws:s3:::$BUCKET/ab-review/*"
    }
  ]
}
JSON
cat > "$DIR/sectionary-crawler-ab-pictures.json" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadReviewersPictures",
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::$BUCKET/ab-review/*"
    }
  ]
}
JSON
cat > "$DIR/bucket-policy.json" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "TlsOnly",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": ["arn:aws:s3:::$BUCKET", "arn:aws:s3:::$BUCKET/*"],
      "Condition": { "Bool": { "aws:SecureTransport": "false" } }
    }
  ]
}
JSON

step "What is there"
if out=$(aws s3api head-bucket --bucket "$BUCKET" 2>&1); then has_bucket=1; note "bucket $BUCKET: there"
elif printf '%s' "$out" | grep -q -e 404 -e 'Not Found'; then has_bucket=0; note "bucket $BUCKET: not there yet"
else fail "the bucket $BUCKET cannot be checked, or the name is another account's: $out"; fi
for r in "$WEB_ROLE" "$CRAWLER_ROLE"; do
  aws iam get-role --role-name "$r" >/dev/null 2>&1 || fail "role $r is not there (docs/AWS.md, docs/CRAWLER-AWS.md): make it first"
  note "role $r: there"
done
if [ "$CHECK" = 1 ]; then
  step "Would do"
  [ "$has_bucket" = 1 ] || note "make bucket $BUCKET"
  note "block public access, encrypt, TLS only, on $BUCKET"
  note "policy sectionary-web-ab-pictures on $WEB_ROLE: put and read $BUCKET/ab-review/*"
  note "policy sectionary-crawler-ab-pictures on $CRAWLER_ROLE: read $BUCKET/ab-review/*"
  note "The web app reads pictures as $WEB_ROLE: the sectionary-web service must run with it as its task role (docs/ACCOUNT-DELETION.md)."
  exit 0
fi

step "The bucket $BUCKET"
if [ "$has_bucket" = 0 ]; then
  aws s3api create-bucket --bucket "$BUCKET" --create-bucket-configuration LocationConstraint="$AWS_REGION" --object-ownership BucketOwnerEnforced >/dev/null
  note "made"
fi
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
aws s3api put-bucket-policy --bucket "$BUCKET" --policy "file://$DIR/bucket-policy.json"
note "private, encrypted, TLS only"

step "The rights"
aws iam put-role-policy --role-name "$WEB_ROLE" --policy-name sectionary-web-ab-pictures --policy-document "file://$DIR/sectionary-web-ab-pictures.json"
note "policy sectionary-web-ab-pictures on $WEB_ROLE"
aws iam put-role-policy --role-name "$CRAWLER_ROLE" --policy-name sectionary-crawler-ab-pictures --policy-document "file://$DIR/sectionary-crawler-ab-pictures.json"
note "policy sectionary-crawler-ab-pictures on $CRAWLER_ROLE"

step "Done. The web app keeps pictures once it runs as $WEB_ROLE (docs/ACCOUNT-DELETION.md, step 2)."
