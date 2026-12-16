// npm test (web): the email about followed stores (lib/follow-email.ts) and its "Stop these emails" links
// (server/unsubscribe.ts), no database and nothing sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { composeFollowEmail, escapeHtml, type FollowEmailInput } from "../lib/follow-email.ts";
import { checkUnsubscribe, unsubscribeConfigured, unsubscribePage, unsubscribeToken } from "./unsubscribe.ts";
import type { AbAlert, AbTestStore, LibraryTestShown } from "../contracts/api.ts";

const ORIGIN = "https://blimp.test";
const USER = "6f1d1f43-0000-4000-8000-0000000000aa";
const sisterly: AbTestStore = { host: "sisterlylab.com", brand: "Sisterly", industry: "health_beauty" };
const zoo: AbTestStore = { host: "myzoobox.com", brand: "MyZooBox", industry: "pets" };

const shown = (over: Partial<LibraryTestShown> = {}): LibraryTestShown => ({
  id: "t1",
  tool: "Intelligems",
  type: "content",
  status: "live",
  title: "Headline test on the home page",
  pages: ["Home page"],
  audience: { countries: [], excludedCountries: [], devices: [], otherRules: 0 },
  firstLiveAt: "2026-12-02T08:00:00Z",
  lastSeenAt: "2026-12-04T08:00:00Z",
  endedAt: null,
  days: 3,
  variations: [
    { name: "Control: Supplement", control: true, share: 50, changes: [], picture: null },
    { name: "Multivitamin", control: false, share: 50, changes: [], picture: null },
  ],
  captured: null,
  outcome: null,
  block: null,
  store: sisterly,
  ...over,
});

const alert = (over: Partial<AbAlert> = {}): AbAlert => ({
  testId: "t1",
  store: sisterly,
  event: { kind: "started", at: "2026-12-02T08:00:00Z" },
  events: [{ kind: "started", at: "2026-12-02T08:00:00Z" }],
  fresh: true,
  test: null,
  ...over,
});

const input = (alerts: AbAlert[], over: Partial<FollowEmailInput> = {}): FollowEmailInput => ({
  email: "weekly",
  alerts,
  total: alerts.length,
  since: "2026-11-27T12:00:00Z",
  origin: ORIGIN,
  unsubscribeUrl: `${ORIGIN}/emails/unsubscribe?u=${USER}&t=abc`,
  ...over,
});

test("no news, no email", () => {
  assert.equal(composeFollowEmail(input([])), null);
});

test("one test: the store and what happened in the subject; links to the store, Following, settings and unsubscribe", () => {
  const m = composeFollowEmail(input([alert({ test: shown() })]))!;
  assert.equal(m.subject, "Sisterly started an A/B test");
  assert.equal(m.preheader, "Since 27 Nov at the stores you follow: 1 went live.");
  assert.match(m.text, /- Went live 2 Dec: Headline test on the home page · 2 versions/);
  for (const link of [`${ORIGIN}/sites/sisterlylab.com?tab=tests`, `${ORIGIN}/tests?view=following`, `${ORIGIN}/account?tab=emails`, `${ORIGIN}/emails/unsubscribe?u=${USER}&amp;t=abc`]) {
    assert.ok(m.html.includes(link), link);
  }
  assert.match(m.text, /Stop these emails: https:\/\/blimp\.test\/emails\/unsubscribe\?u=/);
  assert.match(m.text, /once a week, when there is news/);
  // A plan with A/B tests gets no Pro pitch.
  assert.doesNotMatch(m.text, /come with Pro/);
});

test("several stores and kinds: counted, latest store first, an ended test with what the store kept", () => {
  const ended = shown({
    id: "t2",
    status: "ended",
    endedAt: "2026-12-03T08:00:00Z",
    days: 12,
    store: zoo,
    outcome: { kind: "shipped", variation: 1, block: { blockId: "b1", pageUrl: "https://myzoobox.com/", pageType: "home", viewport: "desktop", capturedAt: "2026-12-04T09:00:00Z" } },
  });
  const kept = shown({ id: "t3", status: "ended", endedAt: "2026-12-01T08:00:00Z", days: 5, outcome: { ...ended.outcome!, kind: "kept", variation: 0 } });
  const alerts = [
    alert({ testId: "t2", store: zoo, event: { kind: "ended", at: "2026-12-03T08:00:00Z" }, events: [{ kind: "started", at: "2026-11-28T08:00:00Z" }, { kind: "ended", at: "2026-12-03T08:00:00Z" }], test: ended }),
    alert({ testId: "t1", test: shown() }),
    alert({ testId: "t3", event: { kind: "ended", at: "2026-12-01T08:00:00Z" }, events: [{ kind: "ended", at: "2026-12-01T08:00:00Z" }], test: kept }),
  ];
  const m = composeFollowEmail(input(alerts, { email: "daily", total: 5 }))!;
  assert.equal(m.subject, "5 A/B tests started or ended at MyZooBox and Sisterly");
  assert.equal(m.preheader, "Since 27 Nov at the stores you follow: 2 went live, 2 ended.");
  assert.ok(m.text.indexOf("MyZooBox") < m.text.indexOf("Sisterly"));
  assert.match(m.text, /- Went live 28 Nov, ended 3 Dec: Headline test on the home page · 2 versions · ran 12 days/);
  assert.match(m.text, /Shipped version B: “Multivitamin” was on the page in our first capture after the test, 4 Dec\./);
  assert.match(m.text, /Kept the original: the page was as before in our first capture after the test, 4 Dec\./);
  assert.match(m.text, /And 2 more tests on Blimp\./);
  assert.match(m.text, /once a day, when there is news/);
  // An observation, never a result.
  assert.doesNotMatch(m.text + m.html, /\bw[oi]n(ner|ning)?\b/i);
});

test("a plan without A/B tests: only that a test started or ended, and the Pro pitch", () => {
  const m = composeFollowEmail(input([alert(), alert({ testId: "t9", store: zoo, event: { kind: "ended", at: "2026-12-03T08:00:00Z" }, events: [{ kind: "ended", at: "2026-12-03T08:00:00Z" }] })]))!;
  assert.equal(m.subject, "2 A/B tests started or ended at Sisterly and MyZooBox");
  assert.match(m.text, /- Started an A\/B test on 2 Dec/);
  assert.match(m.text, /- Ended an A\/B test on 3 Dec/);
  assert.match(m.text, /come with Pro/);
  assert.match(m.text, /Open Following on Blimp: https:\/\/blimp\.test\/tests\?view=following/);
  assert.match(m.html, /Started an A\/B test on 2 Dec/);
  // Both of a test's events in the window, in one line.
  const both = composeFollowEmail(
    input([alert({ event: { kind: "ended", at: "2026-12-03T08:00:00Z" }, events: [{ kind: "started", at: "2026-11-28T08:00:00Z" }, { kind: "ended", at: "2026-12-03T08:00:00Z" }] })]),
  )!;
  assert.equal(both.subject, "Sisterly ended an A/B test");
  assert.match(both.text, /- Ran an A\/B test from 28 Nov to 3 Dec/);
  assert.doesNotMatch(m.text, /Headline|versions/);
});

test("every value is escaped in the HTML", () => {
  const evil: AbTestStore = { host: "evil.example", brand: `<img src=x onerror="alert(1)">&co`, industry: null };
  const m = composeFollowEmail(input([alert({ store: evil, test: shown({ title: `</p><script>x()</script>`, store: evil }) })]))!;
  assert.doesNotMatch(m.html, /<script>|<img src=x/);
  assert.ok(m.html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;co"));
  assert.ok(m.html.includes("&lt;/p&gt;&lt;script&gt;x()&lt;/script&gt;"));
  assert.equal(escapeHtml(`a&b<c>"d'`), "a&amp;b&lt;c&gt;&quot;d&#39;");
});

test("unsubscribe links: signed with AUTH_ENCRYPTION_KEY, one user's only", () => {
  const before = process.env.AUTH_ENCRYPTION_KEY;
  try {
    delete process.env.AUTH_ENCRYPTION_KEY;
    assert.equal(unsubscribeConfigured(), false);
    assert.throws(() => unsubscribeToken(USER), /AUTH_ENCRYPTION_KEY/);
    assert.equal(checkUnsubscribe(USER, "anything"), false);

    process.env.AUTH_ENCRYPTION_KEY = "test key, not a real one";
    const token = unsubscribeToken(USER);
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(checkUnsubscribe(USER, token), true);
    assert.equal(checkUnsubscribe(USER.toUpperCase(), token), true);
    assert.equal(checkUnsubscribe("6f1d1f43-0000-4000-8000-0000000000ab", token), false);
    assert.equal(checkUnsubscribe(USER, token.slice(0, -1)), false);
    assert.equal(checkUnsubscribe(USER, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`), false);
    assert.equal(checkUnsubscribe("not-a-user", token), false);
    assert.equal(checkUnsubscribe(USER, undefined), false);
    assert.equal(checkUnsubscribe([USER], token), false);
    assert.equal(unsubscribePage(ORIGIN, USER), `${ORIGIN}/emails/unsubscribe?u=${USER}&t=${token}`);

    // Another key: every earlier link stops working.
    process.env.AUTH_ENCRYPTION_KEY = "another key";
    assert.equal(checkUnsubscribe(USER, token), false);
  } finally {
    if (before === undefined) delete process.env.AUTH_ENCRYPTION_KEY;
    else process.env.AUTH_ENCRYPTION_KEY = before;
  }
});
