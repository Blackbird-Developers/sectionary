# Deleting an account

**For:** the platform and web team
**Date:** 9 December 2026
**Built from:** the account deletion brief (DEL-01 to DEL-08)

The privacy page promises that anyone can have their account and data deleted. People can now do it themselves from the account page, and staff can do it for anyone who writes in.

## How it works

| Piece | Where |
|---|---|
| Delete rules, the deletion log, `delete_user()`, `user_data()` | `platform/drizzle/0040_account_deletion.sql` |
| Fingerprints, the paid-plan rule, calls into the database | `web/src/server/account-deletion.ts` |
| "Delete account" card | `web/src/components/delete-account-card.tsx`, actions in `web/src/app/(app)/account/actions.ts` |
| Staff page: find by email, export JSON, delete | `/review/accounts` (`web/src/app/(app)/review/accounts/`) |
| Late Paddle notices | `handlePaddleEvent` in `web/src/server/paddle.ts` |
| Test | `npm run deletion:acceptance` in `web/` |

**One call, one transaction.** `delete_user()` does the whole delete. It deletes the `auth.users` row, which removes `users` and everything that cascades from it: sessions, recovery codes, API keys, follows, the person's own boards and their items. Before that, it handles what nothing links to:

- **Removed:** `block_views` (`u:<id>`), the `waitlist` row with the same address, and rate-limit counters keyed by the user id.
- **Kept, unnamed:**
  - Items the person added to someone else's board: `added_by` becomes null.
  - Removal requests: the address becomes `deleted account`.
  - Review rows: the staff address becomes `former staff <6 random characters>`.
- **Kept without content:** `paddle_events` for the account or its Paddle customer. The body is replaced with `{"redacted": true}`; the event id, type, time and outcome stay.
- **Logged:** a row in `account_deletions` with the date, who ran it (self, or the staff member's id), and keyed fingerprints of the address and the Paddle customer. The address itself is never stored. The fingerprints are an HMAC keyed from `AUTH_ENCRYPTION_KEY`, so nothing is deleted without that key set.

**Who may run it.** The web app connects as `sectionary_app`, which may not delete most of these rows. `delete_user()` is `SECURITY DEFINER`, owned by the role that runs migrations, and only `sectionary_app` may call it. No Supabase service key is added to the app.

**Checks before deleting.**
- From the account page: a six-digit code emailed to the account's address in our own "Confirm deleting your account" email (below), plus the authenticator code when two-step is on.
- From the staff page: the staff member types the address again.
- Either way, a live paid plan is refused: active, trialing or past due, with no cancellation booked. The person cancels in Paddle first.

**Late Paddle notices.** A notice for a deleted account matches no one and changes nothing. If it matches no account and its customer is in the deletion log, it is stored without its body. If the same person signs up again and pays under the same Paddle customer, their new notices match the new account and are kept whole.

**Organisations.** Nothing in the app makes orgs, and there is no membership table, so `orgs.owner_id` cascades. A team feature must revisit this rule.

## Sending our own emails

The delete code used to come in Supabase's sign-in email ("Your sign-in code"), which confused people deleting their account. The app now sends two emails of its own through Amazon SES, from **Blimp `<login@getblimp.ai>`**, the same identity Supabase's sign-in emails use:

| Email | When | Code |
|---|---|---|
| "Your code to delete your Blimp account: 123456" | **Email me a code** on the account page | `web/src/server/delete-codes.ts`, template `web/src/lib/account-emails.ts` |
| "Your Blimp account is deleted" | After a delete, from the account page or the staff page | `tellDeleted` in `web/src/server/account-deletion.ts` |

- **The code** (migration 42, `account_delete_codes`) is made by the app. Only a keyed hash is stored. It lasts 15 minutes and works once; five wrong tries end it, and asking again replaces it. It goes with the account when the account is deleted.
- **A refused send never fails a delete.** The account is gone by then, so the error is logged with the address masked.
- **Sending is off until `EMAIL_SENDING=ses` is set on the service.** Until then, the delete flow uses Supabase's sign-in code as before, so the code can deploy before the AWS change below. `EMAIL_FROM` changes the sender.

**Turning it on (AWS, once).** The running app has no AWS rights of its own yet (the service has an execution role, but no task role). Someone with IAM rights:

1. Creates the role `sectionary-web-task` with the trust policy [`ops/aws/sectionary-web-task-trust.json`](../ops/aws/sectionary-web-task-trust.json), and adds the inline policy [`ops/aws/sectionary-web-task-policy.json`](../ops/aws/sectionary-web-task-policy.json): `ses:SendEmail` as `@getblimp.ai`, nothing else.
2. Sets it as the **task role** of the `sectionary-web` service. In the ECS console, open the service and choose **Update**. The task role is under the task settings, next to the execution role. From the CLI it is `aws ecs update-express-gateway-service --service-arn <arn> --task-role-arn arn:aws:iam::944851228389:role/sectionary-web-task --region eu-west-1`.
3. Adds the environment variable `EMAIL_SENDING` = `ses` to the service in the same update, and lets it roll out. Use the console for this. From the CLI, `--primary-container` replaces the whole container definition, environment list and secrets included, so a command with only the new variable would drop all the others.
4. Tests it: delete a throwaway account. The code email should say "Confirm deleting your account", and the "Your Blimp account is deleted" email should follow.

## Before this goes live

1. **Check that the migration role can delete from `auth.users` on Supabase.** The local test database has only a stand-in. In the Supabase SQL editor, as the role that runs migrations, make a throwaway user under Authentication, then run `DELETE FROM auth.users WHERE id = '<its id>'`. If that is refused, `delete_user()` fails and nothing is deleted. The fallback is a server-only service key that calls Supabase's admin API.
2. **Check that prod has no rows in `orgs`.** `SELECT count(*) FROM orgs;` should be 0. If it is not, find out what made them before applying 0040.
3. **Apply 0040** with `npm run db:migrate` in `platform/`. New servers refuse traffic until it is applied (`web/src/server/migrations.ts`), so the order of deploy and migration does not matter.
4. **Try it in production** with a throwaway account: delete it from the account page, and check that the address can sign up again.

## Open decisions

These are built with the safer default and are each a small change:

- **Our copies of Paddle notices: redact or keep?** For the lawyer. Default: redact. To keep them, remove the `UPDATE paddle_events` step in `delete_user()` and the redaction in `handlePaddleEvent`.
- **Paid plans: block or auto-cancel?** Default: block, with a link to cancel in Paddle.
- **A grace period?** Default: none. Deleting is immediate.
- **Backups.** Supabase backups keep deleted data until they expire. The privacy page does not yet say how long; confirm the backup period for the plan we are on, then add one line under "How long we keep it".

## Not covered

- **The AI training database and snapshots** (`platform/ai-db`, S3). These may copy review labels. They hold staff work, not customers'. Check them if a staff member asks to be deleted.
- **Self-serve download** of one's own data. Staff can export it as JSON from `/review/accounts` for now.
