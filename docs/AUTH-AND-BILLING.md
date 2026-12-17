# Accounts, plans and billing

SEC-27 (magic-link sign-in, account page) and SEC-28 (Free, Pro and Team on
Paddle). This page is how it works and the one-time setup in Supabase, Paddle
and Vercel. The code is in `web/src/server/` (accounts, auth, supabase-auth,
plans, paddle, views) and `platform/drizzle/0009_accounts_billing.sql`.

## Log in and sign up (the screens)

One flow for both, as on Pixlpin: a new address simply gets an account.

- **Header:** signed out, a **Log in** button; signed in, a round avatar (the
  Google photo, or the first letter of the name or email) that opens a menu:
  name, email and plan, then Boards, Profile, Security, API keys & MCP, Plan &
  billing, Log out (`components/account-menu.tsx`).
- **The account page** (`/account`) is five sections, each its own address
  (`/account?tab=plan`, `security`, `emails`, `api-keys`; Profile is `/account`
  itself; `lib/account-tabs.ts`). Only the one asked for is read and drawn. The
  old anchors (`/account#emails`, in emails already sent) move to their tab.
  Security lists the browsers the account is signed in on
  (`components/sessions-card.tsx`) and can sign another one out.
- **The popup** (`components/sign-in-dialog.tsx`) opens over the page from Log
  in, and from any link to `/account` while signed out, so every "Sign in"
  link in the app opens it in place. It has **Continue with Google** and
  **Continue with GitHub** (each once turned on, below), then email and **Send code**, then six boxes for the code
  with Resend (after 60 s) and Use a different email. "New to Blimp? Join" only
  changes the title. Continuing is agreeing to the Terms and Privacy Policy,
  so there is no checkbox. `/account` shows the same form as a page.
- **After signing in** the page loads in full where the person was, and a new
  account gets two questions once (`components/onboarding-dialog.tsx`):
  "What do you do?" (one role) and "What do you want to see?" (page types and
  industries). Skip and Continue both mark it done (`users.onboarded_at`,
  migration 0020; accounts made before the release count as done, 0021). The answers are stored for picking designs later; nothing
  reads them for access. In development, `?onboarding` in the address shows
  the questions without a database.

Plans, the trial and the gates are unchanged by these screens.

## How sign-in works

1. `/account` asks for an email. The server calls Supabase Auth's `/otp`
   endpoint; Supabase sends one email with a link and a six-digit code.
2. The link goes to our own `/auth/confirm?token_hash=...&type=email`, not to
   Supabase. This is the token-hash pattern from Next Level: a token hash works
   in any browser on any device. The default PKCE link only works in the browser
   that asked for it, which breaks on phones (Mail opens Safari, Gmail opens
   its in-app browser) and across devices.
3. `/auth/confirm` shows one **Continue** button. Pressing it verifies the hash
   with Supabase. It is a button, not an automatic redirect, because mail
   scanners (Outlook Safe Links and others) open links to check them and would
   use up the one-time token before the person gets there.
4. Or the person types the code on the device where they asked, which helps
   when the mail is on a phone and the browser is on a laptop.
5. After Supabase confirms the address, the app upserts `users` (same id as
   `auth.users`) and sets its own session: a random token in an httpOnly,
   SameSite=Lax cookie (`sx_session`, 30 days, renewed on use), stored only as a
   SHA-256 in `sessions`. The app does not keep Supabase's JWT, so there is
   nothing to refresh and nothing for Safari's tracking protection to drop. The
   cookie is `Secure` in production only, because Safari does not store Secure
   cookies on `http://localhost` or on a dev server opened by IP from a phone.

**The email today.** Since 1 Dec 2026 Supabase sends through Amazon SES
(custom SMTP, below) as **Blimp `<login@getblimp.ai>`**, with our template:
the six-digit code only, no link, valid 20 minutes.

**Before custom SMTP (until 1 Dec 2026).** Supabase only lets you edit the email
template once custom SMTP is set up, so until then it sends its default
email: a link to Supabase and no code. That still works for old emails. The app asks Supabase
to send people back to `/auth/callback` (`redirect_to`, allowed by the
`https://sectionary-pink.vercel.app/**` Redirect URL); Supabase verifies the
link and redirects there with an access token in the URL fragment; the page
hands it to the server, which asks Supabase whose it is (`GET /auth/v1/user`)
and starts our own session as above, two-step included. Two limits until SMTP:
the default sender only reaches members of the Supabase organisation, a few
emails an hour; and a mail scanner that opens links can use one up before the
person clicks (our template's Continue button is what prevents that).

**Continue with Google.** Through Supabase, Google's screen said "Sign in to
`<project-ref>.supabase.co`", because it names the site it sends the person
back to. So when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set on the
server, Google sign-in runs on our own address
(`web/src/server/google-sign-in.ts`):

1. `/auth/google` sets a one-time state cookie (`sx_google_state`, 10 minutes,
   path `/auth/google`) and sends the person to Google, which sends them back
   to `/auth/google/callback`.
2. The callback checks the state against the cookie (so nobody can plant a code
   from their own sign-in in someone else's browser), swaps the code for
   Google's ID token, and hands that token to Supabase
   (`/auth/v1/token?grant_type=id_token`). Supabase checks it was made for the
   Google provider's client and returns its session for the **same user** as
   the old flow; the app reads the access token as in the email flow and
   starts our own session, two-step included.
3. Cancel on Google's screen, or any failure, lands on `/account` with a short
   note (`?sign_in=cancelled` / `failed`) and the buttons to try again.

Without the two settings, `/auth/google` goes through Supabase as before and
comes back to `/auth/callback`. GitHub always goes through Supabase.

The app talks to Supabase Auth over plain HTTPS, with no Supabase client library,
like the rest of the code.

The session slides: used after more than an hour, its expiry moves 30 days
ahead in `sessions`, and `GET /api/account` (which every page calls once)
sends the cookie again with a fresh 30 days, so the browser keeps it too.
**Sign out everywhere** on the account page ends every session of the account.

## Two-step sign-in (authenticator app)

Optional, per account, from the account page: after the email code, a
six-digit code from an authenticator app (Google Authenticator, 1Password,
Authy...). Standard TOTP (RFC 6238: SHA-1, 6 digits, 30 seconds), written on
`node:crypto` in `web/src/server/totp.ts`; the database side is
`two-step.ts`.

- **Turning it on:** Turn on shows a QR code and the setup key; a code from the
  app confirms it and shows ten recovery codes once (Copy, Download).
- **Signing in with it on:** the email link or code makes a *pending* session
  (`sx_two_step` cookie, ten minutes, signs nobody in) and goes to
  `/auth/two-step`. The right code swaps it for the real session. Five wrong
  codes end it; the person starts again from the email.
- A code is accepted once (`totp_last_step`), one step of clock drift either
  way. Recovery codes work once each and are stored as SHA-256 only.
- The secret is encrypted with AES-256-GCM before it is stored, with the key
  from `AUTH_ENCRYPTION_KEY`. **Changing that key breaks every enrolled
  authenticator**, so set it once and keep it.
- Turning it off, or making new recovery codes, needs a current code.
- Lost phone and recovery codes: support clears `totp_secret` and
  `totp_enabled_at` on the users row after checking who it is.

## Plans

Every account starts with **Pro free for 7 days**, no card (`users.trial_ends_at`,
set on first sign-in). After that it is Free unless it pays.

| | Signed out | Free (after the trial) | Pro trial, Pro, Team |
|---|---|---|---|
| Wall, search, Sites and Flows | blurred previews | blurred previews | full images |
| Blocks opened in the detail view | none: needs an account | `FREE_DAILY_VIEWS` a day, shown in full (default 3) | unlimited |
| Filters | Store, Block type | Store, Block type | all |
| Copy as brief, time machine | no | no | yes |
| Copy image, source page link | no | no | yes |
| Boards and share links | no | no new boards or additions; the ones you have stay readable, shareable, editable, deletable | yes |
| Blimp MCP (AI tools, docs/MCP.md) | no: needs a key | a key connects and lists the filter values; every library tool answers with how to upgrade, never data | everything (the trial adds when it ends to each answer) |
| Price shown (hypothesis, PLAN.md) | | $0 | $12 a month, $96 a year; Team $20 a seat a month, $192 a year |

Each gate is one call, `can(access, feature)` in `web/src/server/plans.ts`,
and the API enforces it, not only the UI: `/api/brief` and
`/api/blocks/[id]/history` answer 402 (401 signed out), `/api/blocks` drops
filters other than Store and Block type (and then skips the CDN cache),
`/api/views` refuses signed-out viewers and caps Free, and board writes need
Pro. `GET /api/account` returns `gates` and `features` so the UI shows the locks.

- **The gates are off until `PLAN_GATES=on`.** With them off, everyone has
  boards and no cap, as before. That lets auth and billing go live on staging
  without locking the team out. Turn them on at launch.
- The daily cap counts distinct blocks opened per UTC day. Opening the same
  block again that day is free. Signed out, no block opens: the detail view
  asks for an account and offers the trial.
- The model: a week of everything, then the library turns into blurred
  previews. Free still sees how big it is and can open a few blocks a day in
  full; Pro brings the whole thing back. The wall says why it is blurred, next
  to the Web / Mobile switch, with the upgrade link (`PreviewNotice`).
- The thumbnails themselves are public on the CDN; the blur (wall, Sites,
  Flows: `usePreviewOnly` in `web/src/lib/account.ts`) and the locks on copy
  image and the source link are about the product, not secrecy. Shared board
  links (`/b/...`) are not blurred, so a client always sees what was sent.
- After a downgrade, existing boards stay readable, shareable and deletable.
  Only creating boards and adding blocks need Pro.
- Team is Pro billed per seat. Inviting the other seats is not built yet
  (follow-up task); today the buyer's account gets Team and the seat count.
- Boards from before accounts (edit token in the browser) are claimed by the
  first signed-in visit that carries the token. After that the token alone no
  longer opens them.

### Trying the plans locally

No database or sign-in needed. In `web/.env.local`:

```
NEXT_PUBLIC_BLOCKS_SRC=/api/blocks
NEXT_PUBLIC_STORES_SRC=/api/stores
NEXT_PUBLIC_SITES_SRC=/api/sites
DEV_API_PROXY=https://sectionary-pink.vercel.app
```

Run `npm run dev` in `web/` and use the **dev · view as** switch at the bottom
right: Real, Signed out, Trial or Free. It stands in for `/api/account` and
`/api/views` in this browser (Free counts 3 distinct blocks a day, with a
"reset count" button), so every screen shows as it will with `PLAN_GATES=on`.
It only changes the UI: the API answers as it is configured. The switch and
the proxy exist only under `npm run dev`, never in a build.

To test the real thing end to end (sign-in, the server-side cap, the 402s),
use a `DATABASE_URL`, `PLAN_GATES=on` and your own account, and end its trial
with `UPDATE users SET trial_ends_at = now() - interval '1 day' WHERE email = '...'`.

## How billing works

Paddle is the merchant of record (Stripe does not serve Kosovo; Paddle pays
out by Payoneer or IBAN).

- The account page opens Paddle.js checkout (overlay) with the price, the
  person's email and `customData.userId`.
- Paddle sends webhooks to `/api/paddle/webhook`. The handler verifies the
  `Paddle-Signature` header (HMAC-SHA256, rejects signatures older than five
  minutes), stores every event in `paddle_events` and updates the plan on
  `users` in the same transaction. A redelivered event is a no-op; an event
  older than the last one applied is ignored (`stale`); a cancelled old
  subscription does not downgrade a newer one.
- Who an event is for: the account already on that subscription; for a
  subscription not seen before, the account in `customData.userId`, else the
  one holding the Paddle customer. `customData` is set in the browser, so it
  is not trusted further: an account on a live subscription changes only
  through that subscription (`other_subscription` otherwise), and a Paddle
  customer id is stored on one account only, since it opens the billing portal.
- Statuses `active`, `trialing` and `past_due` keep the paid plan (past_due
  while Paddle retries the card); `paused` and `canceled` mean Free.
- A cancellation in Paddle is scheduled for the end of the period. The account
  page shows "Ends <date>, then Free", and the plan drops to Free when Paddle
  sends `subscription.canceled`.
- **Manage billing** and **Cancel plan** open Paddle's customer portal through
  a one-off portal session (invoices, card, plan changes, cancelling).

## One-time setup

### 1. Database

On Ben's PC, with the Session pooler address in `platform/.env`:

```bash
cd platform && npm run db:migrate     # applies 0009 to 0012
```

0011 closes Supabase's Data API to the app's tables and adds `rate_limits`;
0012 makes the `sectionary_app` role. Both need finishing by hand: docs/OPS.md, Security.

### 2. Supabase (project for Sectionary)

- **Authentication → URL Configuration → Site URL**: the site's address (the
  Vercel URL today, the real domain later). The email links are built from it.
- **Authentication → URL Configuration → Redirect URLs**: `https://<site>/**`,
  so Supabase's default link may come back to `/auth/callback`. (For local
  development add `http://localhost:3000/**` too.)
- **Authentication → Emails → SMTP**: set up custom SMTP (Resend, Postmark or
  SES). Sender name **Blimp**, sender address e.g. `login@<our domain>` (the
  domain must be verified with the email provider first). Supabase's built-in sender only delivers to members of the Supabase
  organisation and a few emails an hour, so it is fine for testing and not for
  users. **Live setup (1 Dec 2026):** Amazon SES in eu-west-1, domain
  `getblimp.ai` verified with Easy DKIM (three CNAMEs at GoDaddy; GoDaddy's own
  `_dmarc` record stays, never add a second), production access granted;
  host `email-smtp.eu-west-1.amazonaws.com`, port 587, an IAM SMTP user from
  SES → SMTP settings → **IAM SMTP credentials** (not Mail Manager, which is
  paid and for receiving). Sender `login@getblimp.ai` (no mailbox; replies bounce).
- **Authentication → Rate Limits**: emails sent per hour 100 (the default 30
  is too low once real users sign in).
- **Authentication → Sign In / Providers → Email**: email provider on; OTP
  length 6; OTP expiry 1200 seconds (20 minutes, as the email says; also
  `SIGN_IN_EMAIL_SECONDS` in `web/src/server/auth.ts`).
- **Authentication → Emails → Templates** (unlocked by custom SMTP; until then
  Supabase's default email, a link, works): paste `docs/email/sign-in-code.html`
  into both **Magic Link** and **Confirm signup** (a new address gets the
  second), with the subject written at the top of that file. It is the Blimp
  email: the code only, no link. `/auth/confirm` and `/auth/callback` stay, so
  older emails with a link still work.
- **Authentication → Sign In / Providers → Google** (for Continue with Google):
  in Google Cloud Console make an OAuth client (Web application) whose
  Authorized redirect URI is `https://<project-ref>.supabase.co/auth/v1/callback`;
  paste its client ID and secret here and turn the provider on. Then set
  `NEXT_PUBLIC_AUTH_GOOGLE=on` (table below) and rebuild: the button only shows
  with it. Google sign-in comes back to `/auth/callback` like the default email
  link, so the Redirect URLs above already cover it.
  To run it on our own address instead (How sign-in works, above): add
  `https://<site>/auth/google/callback` to the same client's Authorized
  redirect URIs (keep the Supabase one, it is the fallback), then set
  `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server to **that same
  client's** values. A different client fails: Supabase only accepts tokens
  made for the client in its Google provider.
- **Authentication → Sign In / Providers → GitHub** (for Continue with GitHub):
  on GitHub, Settings → Developer settings → OAuth Apps → New OAuth App (under
  the organisation), with Authorization callback URL
  `https://<project-ref>.supabase.co/auth/v1/callback`; paste its client ID and
  a new client secret here and turn the provider on. Then set
  `NEXT_PUBLIC_AUTH_GITHUB=on` and rebuild. Supabase takes the account's
  verified primary email from GitHub, so the address check still holds. Both
  buttons go through `/auth/<provider>` (`app/(app)/auth/[provider]/route.ts`).
- **Project Settings → API Keys**: copy the project URL and the publishable key.

### 3. Paddle

Start in the sandbox (sandbox-vendors.paddle.com); repeat in the live account
once Paddle has approved the website.

- **Catalog → Products**: "Sectionary Pro" with a monthly ($12) and a yearly
  ($96) price; "Sectionary Team" with a monthly ($20) and a yearly ($192)
  price, quantity 2 to 50. Copy the four `pri_...` ids.
- **Checkout → Checkout settings → Default payment link**: `https://<site>/account`.
- **Developer tools → Authentication**: a client-side token (`test_...` in the
  sandbox) and an API key that can create customer portal sessions.
- **Developer tools → Notifications → New destination**: URL
  `https://<site>/api/paddle/webhook`, events `subscription.created`,
  `subscription.updated`, `subscription.activated`, `subscription.canceled`,
  `subscription.past_due`, `subscription.paused`, `subscription.resumed`,
  `subscription.trialing`. Copy its secret key.

### 4. Vercel (Production and Preview)

Server-only, none of them `NEXT_PUBLIC_`. Then redeploy.

| Variable | Value |
|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` (a legacy anon key also works, as `SUPABASE_ANON_KEY`) |
| `PADDLE_ENV` | `sandbox`, later `production` |
| `PADDLE_CLIENT_TOKEN` | client-side token |
| `PADDLE_API_KEY` | API key (portal sessions) |
| `PADDLE_WEBHOOK_SECRET` | the notification destination's secret |
| `PADDLE_PRICE_PRO_MONTH`, `PADDLE_PRICE_PRO_YEAR`, `PADDLE_PRICE_TEAM_MONTH`, `PADDLE_PRICE_TEAM_YEAR` | `pri_...` |
| `PLAN_GATES` | leave unset until launch, then `on` |
| `FREE_DAILY_VIEWS` | optional, default 3 |
| `AUTH_ENCRYPTION_KEY` | a long random string (`openssl rand -base64 32`) for two-step secrets. Set once, never change it |
| `NEXT_PUBLIC_AUTH_GOOGLE` | `on` once the Google provider is on in Supabase (above); unset hides Continue with Google. Build time, like every `NEXT_PUBLIC_` variable |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional: the Google provider's own client ID and secret, for Google sign-in on our address (above). Server only; unset goes through Supabase |
| `NEXT_PUBLIC_AUTH_GITHUB` | `on` once the GitHub provider is on in Supabase (above); unset hides Continue with GitHub. Build time |
| `NEXT_PUBLIC_SITE_URL` | the site's address, as in Supabase's Site URL. Sign-in links are built from it, not from the request |
| `TRUSTED_PROXY_HOPS` | optional, default 1. See `web/.env.example` |
| `ORIGIN_SECRET` | optional: only requests carrying it in `x-origin-secret` (added by CloudFront) reach the app. See `web/.env.example` and docs/AWS.md |
| `BRIEF_DAILY_LIMIT`, `BRIEF_TRIAL_DAILY_LIMIT` | optional, default 50 and 10 briefs a day per account. Briefs need an account, even with the plan gates off |
| `BRIEF_GLOBAL_DAILY_LIMIT` | optional, default 300 briefs a day across all accounts |

### Rate limits

Supabase limits sign-in emails and code checks per IP, but every request
reaches it from our server, so those limits are one quota shared by all users.
The app keeps its own in Postgres (`rate_limits`, `web/src/server/rate-limit.ts`):

| What | Limit |
|---|---|
| Sign-in emails | 5 an hour per address, 20 per IP |
| Email codes typed in | 10 per address in 15 minutes, 30 per IP |
| Email links and authenticator codes at sign-in | 30 per IP in 15 minutes (and 5 wrong codes end a pending sign-in) |
| Turning two-step on or off, new recovery codes | 10 per account in 15 minutes |
| Copy as brief (Claude) | 50 a day on Pro and Team, 10 on the trial |

Turning two-step on or off signs the account out on every other device.

## Checking it

Automated, no accounts needed (throwaway Postgres, a stand-in for Supabase
Auth, Paddle webhooks signed with a test secret; trial, Free gates, two-step and session renewal too):

```bash
cd web && npm run account:acceptance
```

By hand, on the deployed site, for the "done when" of SEC-27 and SEC-28:

- [ ] Safari on a Mac: ask for a link, open it from Mail, Continue, signed in.
- [ ] Chrome on Windows: same, and once with the six-digit code instead.
- [ ] A phone: ask on the laptop, open the link on the phone (signs the phone in),
      and the other way round with the code.
- [ ] Sandbox purchase of Pro with card `4242 4242 4242 4242`, any future date,
      CVC `100`: the account page shows Pro within seconds; boards work.
- [ ] Cancel plan: the account shows the end date. In the Paddle sandbox,
      cancel the subscription "immediately" (or use the webhook simulator for
      `subscription.canceled`): the account drops to Free.
- [ ] `paddle_events` has one row per event, outcome `applied:pro` then `applied:free`.
