# Pinning a version of an A/B test (AB-08)

Before the crawler takes a picture of a chosen version of a store's test (AB-09),
the A/B test tracking brief asks two things of each testing tool: how a browser is
held in one version, and whether such a visit is left out of the store's results.
This is the answer for Intelligems, the only tool read so far.

It comes from Intelligems' public docs and from the script two library stores
served on 4 December 2026 (the same build on both: the copies the tests pass
fetched). Nothing was visited for this. Checked on 5 December 2026.

Pinning is not built: whether the crawler may pin a version at all is the owner's
question 4 in the brief. What is built is the block on the tool's reports in
every capture ([Our ordinary captures](#our-ordinary-captures)).

## Intelligems

### Holding a browser in one version

- Open a page the test targets with `?ig-preview=<test id>&igTg=<version id>`.
  Both ids are in the configuration the tests pass already reads.
- `ig-preview` puts the browser in preview mode. The script keeps that in its
  session storage, so it ends with the browser session; every capture opens a new
  browser context, so it never carries over to the next one. `igTg` picks the
  version: the script keeps it too, then takes `igTg` out of the address.
- Intelligems documents these parameters for headless stores
  ([Preview your site](https://headless.intelligems.io/usage/preview-your-site)).
  The script ordinary Shopify stores load reads the same two. Intelligems' own
  Preview button opens the store with a preview widget instead
  ([Content Test QA Checklist](https://docs.intelligems.io/content-testing/content-test-qa-checklist)).
- Only ever the id of a live test. Given the id of a test still in preview, the
  same link shows work the store has not released.

### Is that visit left out of the results?

Yes, by Intelligems' own rules, and one guard of ours is on top.

- In preview mode, every page view the script reports is marked as preview
  (`preview: "true"`, sent to `https://api.intelligems.io/v3/track`).
- Intelligems' default filters are always on, and one of them is: "Visitors who
  open an experiment in Intelligems preview mode are excluded"
  ([Filters](https://docs.intelligems.io/analytics/experiment-analytics/filters)).
  Its order checks also drop an order whose visitor had preview mode open before
  ([Data Reconciliation](https://docs.intelligems.io/analytics/metric-definitions/data-reconciliation),
  a beta page).
- That happens on Intelligems' side, where we cannot see it. So nothing of the
  visit should reach Intelligems at all: every capture now blocks that tracking
  address ([below](#our-ordinary-captures)), a pinned one would too, and the
  preview mark is a second guard.

### What does not work, or must not be used

- `igTg` alone. It forces the version too, but the visit is not marked as
  preview, so it would count as an ordinary visitor in that version.
- Getting round the test's audience. In preview mode the audience rules
  (countries, devices) still apply, unless the store's team switches preview to
  "all traffic", which the script reads from its own storage and never from the
  address. A test aimed at Ireland and the UK stays out of reach of a crawler
  elsewhere: as the brief says, record the rule, do not pretend to be elsewhere.

### For AB-09, if question 4 is yes

- Hide the preview widget the script adds in preview mode before any picture.
- Before each use, check that the script still reads `ig-preview` and `igTg` and
  still marks page views as preview: it changes with every build.
- Other live tests on the same page are dealt a version as usual. Only the blocks
  the pinned test changes are pictured.

## Our ordinary captures

Intelligems' script has its own bot check, and it knows only Google's crawlers
(Googlebot, AdsBot-Google, Storebot-Google): for them the script switches itself
off. Our crawler says it is SectionaryBot, which is not on that list. So when it
captures a page with a live Intelligems test, the script deals its browser a
version and, unless stopped, reports the page view like any visitor's: one
visitor per width, per page, per capture, the cart photo included (the cart's list of blocked hosts,
`config/analytics-hosts.txt`, does not have Intelligems). Intelligems says bots
are left out on its side but not how it recognises one
([Filters](https://docs.intelligems.io/analytics/experiment-analytics/filters)),
so we cannot count on that.

One page view without a purchase moves a test's numbers very little, but the
brief treats skewing a store's test as a real harm. So since 5 December 2026
every capture blocks those reports (`src/ab-guard.ts`, on the browser of the
capture, of the clips try-out and of the infrastructure smoke test; the address
is in `src/ab-tools.ts`). The script still loads and still deals the browser a
version, so the pictures show what a visitor sees; only its reports of the visit
never leave the browser. Two layers do it:

- Chromium's own list of blocked addresses, put on every page as it opens. Once
  a page has it, the browser stops a report before any route sees it, also as
  the page navigates away. Intelligems' real script (the saved copy, run on a
  local page behind a proxy that refuses everything) tried to report three page
  views; this list stopped all three, whether the capture went on to another page or
  just closed. Without the guard, all three left the browser.
- A route on the whole context, for what a page sends before its list is in
  place, in its first moments. A route alone is not enough: a beacon sent as the
  page navigates away (a redirect test's page can do that) got past it 4 times
  in 15, and never past both.

`npm run ab-versions-check` checks both layers, with no network. The bot page
says so (`docs/bot-page.md`). Another tool's report address joins the list when
its reader is written (AB-13).

## Still open, for Intelligems to answer

- Whether its bot filter recognises SectionaryBot.
- Whether a preview visitor is left out of visitor counts as well as of
  conversions and orders. The docs say "excluded" and no more.
- Whether it minds an outside party using the preview parameters on a store's
  site. Preview is meant for the store's own team: Intelligems reads a preview
  visitor as probably one of the store's employees. This belongs with the
  owner's question 4.

## Other tools

Not checked. Each needs the same two answers before AB-09 uses it (AB-13 picks
the next tools).
