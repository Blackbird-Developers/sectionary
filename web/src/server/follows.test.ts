// npm test (web): following stores (lib/follows.ts), no database. What an account hears about the tests of the
// stores it follows, and when its email about them is due.
import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsFrom, alertsSince, ALERT_DAYS, emailDue, eventsOf, followEmailOf, hostKey } from "../lib/follows.ts";
import type { LibraryRow, ShownTest } from "../lib/ab-tests.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-04T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let n = 0;
const lib = (over: Partial<ShownTest>, store: Partial<LibraryRow["store"]> = {}): LibraryRow => ({
  test: {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    tool: "intelligems",
    type: "content",
    status: "live",
    pages: [{ on: "path", match: "equals", value: "/" }],
    audience: { countries: [], excludedCountries: [], devices: [], rules: [] },
    firstLiveAt: ago(2),
    lastSeenAt: ago(0),
    endedAt: null,
    variations: [],
    ...over,
  },
  store: { siteId: "site-1", host: "sisterlylab.com", brand: "Sisterly", industry: "health_beauty", ...store },
});

test("hostKey keys a store as its tests are keyed: lower case, less www.", () => {
  assert.equal(hostKey(" WWW.SisterlyLab.com "), "sisterlylab.com");
  assert.equal(hostKey("shop.example.com"), "shop.example.com");
  assert.equal(hostKey("wwwexample.com"), "wwwexample.com");
});

test("eventsOf: a live test went live; an ended one also ended", () => {
  const live = lib({}).test;
  assert.deepEqual(eventsOf(live).map((e) => e.kind), ["started"]);
  const ended = lib({ status: "ended", firstLiveAt: ago(20), endedAt: ago(3) }).test;
  assert.deepEqual(eventsOf(ended), [{ kind: "started", at: ago(20) }, { kind: "ended", at: ago(3) }]);
  // Marked ended with no time (never so in the data): only that it went live.
  assert.deepEqual(eventsOf({ ...ended, endedAt: null }).map((e) => e.kind), ["started"]);
});

test("alertsFrom: each test once, by what last happened to it in the window, the latest first", () => {
  const since = alertsSince(NOW);
  const started = lib({ firstLiveAt: ago(2) });
  const endedLately = lib({ status: "ended", firstLiveAt: ago(10), endedAt: ago(1) }, { host: "myzoobox.com", brand: "MyZooBox" });
  const startedBefore = lib({ status: "ended", firstLiveAt: ago(60), endedAt: ago(5) });
  const old = lib({ status: "ended", firstLiveAt: ago(90), endedAt: ago(ALERT_DAYS + 1) });
  const liveLong = lib({ firstLiveAt: ago(ALERT_DAYS + 5) });
  const alerts = alertsFrom([started, endedLately, startedBefore, old, liveLong], since, null);

  assert.deepEqual(alerts.map((a) => a.testId), [endedLately.test.id, started.test.id, startedBefore.test.id]);
  assert.deepEqual(alerts.map((a) => a.event.kind), ["ended", "started", "ended"]);
  // Both of a test's events in the window are kept, in order; one from before the window is not.
  assert.deepEqual(alerts[0].events.map((e) => e.kind), ["started", "ended"]);
  assert.deepEqual(alerts[2].events.map((e) => e.kind), ["ended"]);
  assert.equal(alerts[0].event.at, ago(1).toISOString());
  assert.deepEqual(alerts[0].store, { host: "myzoobox.com", brand: "MyZooBox", industry: "health_beauty" });
  // No test yet (the server adds it for a plan with A/B tests); never the store's row id.
  assert.ok(alerts.every((a) => a.test === null && !("siteId" in a.store)));
  // Before the account first looks, every alert is new.
  assert.ok(alerts.every((a) => a.fresh));
});

test("alertsFrom: new only when it happened after the account last looked", () => {
  const seen = ago(3);
  const before = lib({ firstLiveAt: ago(4) });
  const after = lib({ firstLiveAt: ago(2) });
  // Went live before the look, ended after it: new again.
  const endedAfter = lib({ status: "ended", firstLiveAt: ago(6), endedAt: ago(1) });
  const fresh = new Map(alertsFrom([before, after, endedAfter], alertsSince(NOW), seen).map((a) => [a.testId, a.fresh]));
  assert.equal(fresh.get(before.test.id), false);
  assert.equal(fresh.get(after.test.id), true);
  assert.equal(fresh.get(endedAfter.test.id), true);
});

test("alertsFrom: ties keep one order (brand, then test)", () => {
  const at = ago(2);
  const b = lib({ firstLiveAt: at }, { brand: "Beta" });
  const a2 = lib({ firstLiveAt: at }, { brand: "Alpha" });
  const a1 = lib({ firstLiveAt: at }, { brand: "Alpha" });
  const order = alertsFrom([b, a2, a1], alertsSince(NOW), null).map((x) => x.testId);
  assert.deepEqual(order, [a2.test.id, a1.test.id].sort().concat(b.test.id));
});

test("emailDue: weekly and daily, from the last one sent", () => {
  // Never sent: due now, reaching one period back.
  assert.deepEqual(emailDue("weekly", null, NOW), { since: ago(7) });
  assert.deepEqual(emailDue("daily", null, NOW), { since: ago(1) });
  // Sent lately: not yet. A run up to two hours early still sends.
  assert.equal(emailDue("weekly", ago(6), NOW), null);
  assert.deepEqual(emailDue("weekly", new Date(ago(7).getTime() + 3_600_000), NOW), { since: new Date(ago(7).getTime() + 3_600_000) });
  assert.equal(emailDue("weekly", new Date(ago(7).getTime() + 3 * 3_600_000), NOW), null);
  assert.equal(emailDue("daily", new Date(NOW.getTime() - 12 * 3_600_000), NOW), null);
  assert.deepEqual(emailDue("daily", ago(3), NOW), { since: ago(3) });
  // Off: never.
  assert.equal(emailDue("off", null, NOW), null);
  assert.equal(emailDue("off", ago(100), NOW), null);
  // Back on after months: no further back than the alerts reach.
  assert.deepEqual(emailDue("weekly", ago(120), NOW), { since: alertsSince(NOW) });
});

test("followEmailOf: the stored choice, anything else the default", () => {
  assert.equal(followEmailOf("daily"), "daily");
  assert.equal(followEmailOf("off"), "off");
  assert.equal(followEmailOf("weekly"), "weekly");
  assert.equal(followEmailOf("hourly"), "weekly");
  assert.equal(followEmailOf(null), "weekly");
  assert.equal(followEmailOf(undefined), "weekly");
});
