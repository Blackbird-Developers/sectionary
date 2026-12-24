// npm test: admitting stores to Competitor Watch's weekly check, pausing and resuming (migration 65), on a real
// Postgres (PGlite, every migration). The same-instant cases are in watch-concurrency.test.ts.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { capacityOf, databaseIsHere, listOf, refusal, report, statusReport } from "./watch-admit.js";
import { queueWeek, runWeek, type Look } from "./watch-run.js";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { admissionStatus, admitStores, pauseProfile, resumeProfile, staffId, storefrontOf, syncBlockedHosts } from "../../web/src/server/watch-admit.ts";
import { decideCheck } from "../../web/src/server/watch-review.ts";

let local: LocalDb;
let sql: postgres.Sql;
const W1 = "2026-11-30", W2 = "2026-12-07", W3 = "2026-12-14";

const section = (headline: string, text: string): SeenSection => ({ type: "unknown", headline, text: `${headline} ${text}`, button: null });
const look: Look = async (c) => ({
  url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: `${c.week}T09:00:00.000Z`,
  sections: [section("Good tea, every month", "Loose leaf, sealed the week it ships and posted on the first."), section("Where it comes from", "Small gardens in Assam, Uji and the Azores, named on every tin."),
    section("Give it as a gift", "Three, six or twelve months, with a card in your own words."), section("Questions people ask", "Can I pause? Can I swap? What happens when I am away for a week?")],
} satisfies Observation);
const run = (week: string) => runWeek(sql, { week, look, cap: 50, waitMinutes: 0 });
const approve = async (week: string) => {
  for (const c of await sql`SELECT id FROM watch_checks WHERE week = ${week}::date AND state = 'in-review'`) await decideCheck(sql, c.id, null, { approve: true, reason: "Looks right", findings: [] });
};
const profiles = () => sql`SELECT p.id, s.host, p.page_url, p.market, p.viewport, p.settings_version, p.status, p.funded, p.last_check_id FROM watch_profiles p JOIN sites s ON s.id = p.site_id ORDER BY p.created_at, s.host, p.page_url, p.market, p.viewport`;
const record = () => sql`SELECT host, action, outcome, reason, cap, taken, source, by_user FROM watch_admissions ORDER BY created_at, id`;
const admit = (stores: (string | { store: string; market?: string; viewport?: string; page?: string })[], cap: number, more: { apply?: boolean; listed?: (h: string) => boolean; by?: string | null; local?: boolean } = {}) =>
  admitStores(sql, stores.map((s) => (typeof s === "string" ? { store: s, market: "IE" } : { market: "IE", ...s })), { cap, apply: more.apply ?? true, listed: more.listed, by: more.by, local: more.local });
const said = (r: Awaited<ReturnType<typeof admit>>) => r.rows.map((x) => x.outcome);

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql.end(); await local.stop(); });
beforeEach(async () => { await sql`DELETE FROM watch_admissions`; await sql`DELETE FROM sites`; await sql`DELETE FROM takedown_requests`; await sql`DELETE FROM watch_blocked_hosts`; });

test("an address is read as text: www, the scheme, a query and a trailing slash do not make another store", () => {
  const of = (store: string, more: object = {}) => storefrontOf({ store, market: "ie", ...more });
  const home = { storefront: { host: "beanpost.example", path: "/", market: "IE", viewport: "desktop", settingsVersion: 1 } };
  for (const typed of ["beanpost.example", "https://www.Beanpost.example/", "HTTP://BEANPOST.EXAMPLE/?utm_source=x#top", "  www.beanpost.example  ", "beanpost.example/some/page"]) assert.deepEqual(of(typed), home, typed);
  // A regional page, and a regional host, are their own storefronts.
  assert.deepEqual(of("beanpost.example", { page: "https://www.beanpost.example/en-ie/?x=1" }), { storefront: { ...home.storefront, path: "/en-ie" } });
  assert.deepEqual(of("ie.beanpost.example"), { storefront: { ...home.storefront, host: "ie.beanpost.example" } });
  assert.deepEqual(of("beanpost.example", { viewport: "mobile" }), { storefront: { ...home.storefront, viewport: "mobile" } });
  for (const bad of ["", "not an address", "10.0.0.8", "192.168.10.10", "localhost", "shop.local", "intranet.corp", "https://user:pw@beanpost.example", "beanpost.example:8443", "ftp://beanpost.example", "javascript:alert(1)", "beanpost", `${"a".repeat(300)}.example`]) {
    assert.ok("why" in of(bad), bad);
  }
  assert.ok("why" in of("beanpost.example", { page: "https://other.example/" }), "a page on another host");
  assert.ok("why" in storefrontOf({ store: "beanpost.example", market: "IRL" }) && "why" in storefrontOf({ store: "beanpost.example" }), "the market");
  assert.ok("why" in of("beanpost.example", { viewport: "tablet" }) && "why" in of("beanpost.example", { settingsVersion: 0 }));
});

test("a test page served by this computer is admitted only when that is allowed, through the same decisions as a store", async () => {
  const page = "http://127.0.0.1:4192/";
  // Without the allowance it is what it always was: not a store's address. Nothing is written.
  assert.deepEqual((await admit([page, "127.0.0.1", "http://localhost:3000"], 10)).rows.map((x) => x.outcome), ["invalid", "invalid", "invalid"]);
  assert.equal((await profiles()).length, 0);
  // With it: one profile, kept with its scheme and port, and funded like any other.
  const first = await admit([page, "HTTP://127.0.0.1:4192", "http://127.0.0.1:4192/?week=2#top"], 10, { local: true });
  assert.deepEqual(first.rows.map((x) => [x.outcome, x.pageUrl]), [["admitted", page], ["already", page], ["already", page]]);
  assert.deepEqual((await profiles()).map((p) => [p.host, p.page_url, p.market, p.viewport, p.status, p.funded]), [["127.0.0.1:4192", page, "IE", "desktop", "new", true]]);
  assert.deepEqual((await sql`SELECT host, origin FROM sites`).map((s) => [s.host, s.origin]), [["127.0.0.1:4192", "http://127.0.0.1:4192"]]);
  assert.deepEqual((await record()).map((r) => [r.host, r.action, r.outcome, r.cap, r.taken]), [["127.0.0.1:4192", "admit", "admitted", 10, 0]]);
  // Run again it adds nothing; a page on another port is another store, and takes a place like one.
  assert.deepEqual(said(await admit([page], 10, { local: true })), ["already"]);
  assert.deepEqual(said(await admit(["http://localhost:3000/shop"], 1, { local: true })), ["full"]);
  assert.deepEqual((await admit([{ store: "http://localhost:3000", page: "http://localhost:3000/en-ie/" }], 10, { local: true })).rows.map((x) => [x.outcome, x.pageUrl]), [["admitted", "http://localhost:3000/en-ie"]]);
  // The weekly job gets the address as it is, to hand to the look.
  assert.equal(await queueWeek(sql, W1, 10), 2);
  assert.deepEqual((await sql`SELECT p.page_url FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id ORDER BY p.page_url`).map((c) => c.page_url), [page, "http://localhost:3000/en-ie"]);
  // The allowance is for this computer and nothing else: every other address that is no public store's stays refused.
  const of = (store: string, more: object = {}) => storefrontOf({ store, market: "IE", ...more }, "IE", true);
  for (const bad of ["127.0.0.1:4192", "127.0.0.1", "10.0.0.8", "http://192.168.10.10:4192/", "http://169.254.169.254/", "printer.local", "intranet.corp:8080", "beanpost.example:8443", "http://[::1]:4192/", "http://127.0.0.1.example.com:4192/", "http://user:pw@127.0.0.1:4192/", "ftp://127.0.0.1/"]) {
    assert.ok("why" in of(bad), bad);
  }
  assert.ok("why" in of(page, { page: "http://127.0.0.1:9999/" }), "a page on another port is not this store's");
  assert.deepEqual(of("https://www.Beanpost.example/"), { storefront: { host: "beanpost.example", path: "/", market: "IE", viewport: "desktop", settingsVersion: 1 } }, "a store reads as it always did");
  // A removal approved for it, or the block list, refuses it like any store.
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@studio.test', 'localhost:3000', 'please', 'approved')`;
  assert.deepEqual((await admit(["http://localhost:3000/other"], 10, { local: true })).rows.map((x) => [x.outcome, x.why]), [["excluded", "its removal was approved"]]);
});

test("the same list admitted twice makes one profile a store, and ways of writing one address are one store", async () => {
  const list = ["beanpost.example", "https://www.beanpost.example/", "HTTP://BEANPOST.example/?ref=1", "suds.example"];
  const first = await admit(list, 10);
  assert.deepEqual(said(first), ["admitted", "already", "already", "admitted"]);
  assert.deepEqual([first.before, first.after, first.applied], [0, 2, true]);
  const again = await admit(list, 10);
  assert.deepEqual(said(again), ["already", "already", "already", "already"]);
  assert.deepEqual([again.before, again.after], [2, 2]);
  const made = await profiles();
  assert.deepEqual(made.map((p) => [p.host, p.page_url, p.market, p.viewport, p.status, p.funded]), [
    ["beanpost.example", "https://beanpost.example/", "IE", "desktop", "new", true], ["suds.example", "https://suds.example/", "IE", "desktop", "new", true]]);
  assert.equal(first.rows[1].profileId, made[0].id, "the second way of writing it found the first one's profile");
  assert.deepEqual((await record()).map((r) => [r.host, r.action, r.outcome, r.cap, r.taken]), [["beanpost.example", "admit", "admitted", 10, 0], ["suds.example", "admit", "admitted", 10, 1]], "a replay writes no record");
  // A store the library already has under www keeps its row: no second store is made beside it.
  await sql`INSERT INTO sites (host, origin) VALUES ('www.leafclub.example', 'https://www.leafclub.example')`;
  assert.deepEqual(said(await admit(["leafclub.example", "www.leafclub.example"], 10)), ["admitted", "already"]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM sites WHERE host LIKE '%leafclub.example'`)[0].n, 1);
  assert.equal((await profiles()).at(-1)!.page_url, "https://www.leafclub.example/");
});

test("a store that is only there for Watch is marked so, and one the library had keeps what it was", async () => {
  // The site's lists leave the marked one out (STORE_SHOWN in web/src/server/sites.ts): nobody is told that anyone asked.
  await sql`INSERT INTO sites (host, origin, sources) VALUES ('leafclub.example', 'https://leafclub.example', '{tranco}')`;
  assert.deepEqual(said(await admit(["leafclub.example", "beanpost.example"], 10)), ["admitted", "admitted"]);
  assert.deepEqual(said(await admit(["leafclub.example", "beanpost.example"], 10)), ["already", "already"]);
  assert.deepEqual((await sql`SELECT host, sources FROM sites ORDER BY host`).map((s) => [s.host, s.sources]), [["beanpost.example", ["watch"]], ["leafclub.example", ["tranco"]]]);
});

test("a dry run decides the same as the real run and writes nothing", async () => {
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@gone.example', 'gone.example', 'please', 'approved')`;
  const list = ["beanpost.example", "gone.example", "suds.example", "pawplan.example", "10.0.0.8"];
  const dry = await admit(list, 2, { apply: false });
  assert.deepEqual(said(dry), ["admitted", "excluded", "admitted", "full", "invalid"]);
  assert.deepEqual([dry.applied, dry.before, dry.after], [false, 0, 2]);
  assert.deepEqual([(await profiles()).length, (await record()).length, (await sql`SELECT count(*)::int AS n FROM sites`)[0].n], [0, 0, 0]);
  const real = await admit(list, 2);
  assert.deepEqual(said(real), said(dry));
  assert.deepEqual(real.rows.map((r) => r.why), dry.rows.map((r) => r.why));
  assert.equal((await profiles()).length, 2);
  const text = report(dry, "stores.json");
  assert.ok(text.startsWith("Dry run: nothing was written.") && text.includes("2 stores to admit, 0 already in, 0 paused, 1 without a place, 1 excluded, 1 not read.")
    && text.includes("Places taken: 0 of 2 before, 2 of 2 after.") && text.includes("--file stores.json --cap 2 --by <your staff address> --apply"), text);
  assert.ok(report(real).startsWith("Admitted.") && report(real).includes("2 stores admitted") && !report(real).includes("To admit them"), report(real));
  assert.ok(report(await admit(list, 2)).startsWith("Nothing new was admitted."));
});

test("a zero capacity admits none, and the last place goes to one store", async () => {
  assert.deepEqual(said(await admit(["beanpost.example", "suds.example"], 0)), ["full", "full"]);
  assert.equal((await profiles()).length, 0);
  assert.deepEqual(said(await admit(["beanpost.example", "suds.example"], 1)), ["admitted", "full"]);
  assert.deepEqual((await profiles()).map((p) => p.host), ["beanpost.example"]);
  assert.deepEqual((await record()).map((r) => [r.host, r.outcome, r.cap, r.taken]), [["beanpost.example", "full", 0, 0], ["suds.example", "full", 0, 0], ["beanpost.example", "admitted", 1, 0], ["suds.example", "full", 1, 1]]);
  await assert.rejects(admit(["x.example"], -1), /capacity/);
});

test("a store on the block list, with an approved removal, or hidden by the library is refused; a request that only waits refuses nothing", async () => {
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@gone.example', 'https://www.gone.example/', 'please', 'approved'), ('owner@asked.example', 'asked.example', 'please', 'pending')`;
  // The library has this store and hides it: its only capture was never approved.
  const [hidden] = await sql`INSERT INTO sites (host, origin) VALUES ('hidden.example', 'https://hidden.example') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${hidden.id}, 'https://hidden.example/', 'home', 'home') RETURNING id`;
  await sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, '2026-12-01T10:00:00Z')`;
  const r = await admit(["blocked.example", "shop.blocked.example", "gone.example", "eu.gone.example", "asked.example", "hidden.example"], 10, { listed: (h) => h === "blocked.example" || h.endsWith(".blocked.example") });
  assert.deepEqual(r.rows.map((x) => [x.outcome, x.why]), [["excluded", "on the block list"], ["excluded", "on the block list"], ["excluded", "its removal was approved"],
    ["excluded", "its removal was approved"], ["admitted", null], ["excluded", "not shown in the library"]]);
  assert.deepEqual((await profiles()).map((p) => p.host), ["asked.example"]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM sites WHERE host LIKE '%blocked.example' OR host LIKE '%gone.example'`)[0].n, 0, "a refused store gets no row");
  // The removal is approved later: the store that is in stays a profile, and is no longer checked.
  await sql`UPDATE takedown_requests SET status = 'approved' WHERE host = 'asked.example'`;
  assert.equal(await queueWeek(sql, W1, 10), 0);
  assert.deepEqual(said(await admit(["asked.example"], 10)), ["excluded"]);
  assert.equal((await admissionStatus(sql, W1))[0].availability, "removed");
});

test("the database's copy of the block list refuses a store too, with or without the files", async () => {
  await syncBlockedHosts(sql, ["copied.example"]);
  const r = await admit(["copied.example", "shop.copied.example", "notcopied.example"], 10);
  assert.deepEqual(r.rows.map((x) => [x.outcome, x.why]), [["excluded", "on the block list"], ["excluded", "on the block list"], ["admitted", null]]);
  assert.deepEqual((await profiles()).map((p) => p.host), ["notcopied.example"]);
});

test("another market, viewport or page is another profile with a baseline of its own", async () => {
  await admit(["tea.example"], 10);
  await run(W1); await approve(W1); await run(W2); await approve(W2);
  const r = await admit([{ store: "tea.example", market: "US" }, { store: "tea.example", viewport: "mobile" }, { store: "tea.example", page: "https://tea.example/en-ie/" }, "tea.example"], 10);
  assert.deepEqual(said(r), ["admitted", "admitted", "admitted", "already"]);
  const all = await profiles();
  assert.deepEqual(all.map((p) => [p.page_url, p.market, p.viewport, p.status, p.last_check_id !== null]), [
    ["https://tea.example/", "IE", "desktop", "active", true], ["https://tea.example/", "IE", "mobile", "new", false],
    ["https://tea.example/", "US", "desktop", "new", false], ["https://tea.example/en-ie", "IE", "desktop", "new", false]]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM sites`)[0].n, 1, "one store, four ways of seeing it");
  await run(W3);
  const first = await sql`SELECT c.outcome FROM watch_checks c JOIN watch_profiles p ON p.id = c.profile_id WHERE c.week = ${W3}::date AND p.market = 'US'`;
  assert.equal(first[0].outcome, "baseline", "the new market is not compared with the old one");
});

test("only a second comparable approved check makes an admitted store watchable", async () => {
  const [{ profileId }] = (await admit(["tea.example"], 10)).rows;
  const user = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${user})`;
  await sql`INSERT INTO users (id, email, plan, watch_pilot) VALUES (${user}, 'ana@studio.test', 'pro', true)`;
  const choose = async () => (await sql`SELECT set_watch(${user}, ${profileId}, 'increase-paid-subscriptions', 5) AS r`)[0].r as string;
  const now = async (week: string) => (await admissionStatus(sql, week))[0];
  assert.deepEqual([(await now(W1)).availability, (await now(W1)).nextDue, (await now(W1)).lastApproved, await choose()], ["new", W1, null, "not-available"]);
  await run(W1);
  assert.deepEqual([(await now(W1)).availability, (await now(W1)).nextDue, await choose()], ["new", W2, "not-available"], "seen once, not yet approved");
  await approve(W1);
  assert.deepEqual([(await now(W2)).availability, (await now(W2)).lastApproved?.outcome, await choose()], ["new", "baseline", "not-available"], "one approved check is a baseline");
  await run(W2); await approve(W2);
  const then = await now(W3);
  assert.deepEqual([then.availability, then.lastApproved?.week, then.lastApproved?.outcome, then.nextDue, then.lastAttempt !== null], ["active", W2, "unchanged", W3, true]);
  assert.equal(await choose(), "watching");
  await sql`DELETE FROM users WHERE id = ${user}`; await sql`DELETE FROM auth.users WHERE id = ${user}`;
});

test("a paused store is not checked, frees its place, and comes back only when a place is free and it may be checked", async () => {
  const r = await admit(["tea.example", "suds.example"], 2);
  const [tea, suds] = r.rows.map((x) => x.profileId!);
  await queueWeek(sql, W1, 10);
  assert.equal(await pauseProfile(sql, tea, { by: null, reason: "The store is being redesigned" }), "paused");
  assert.equal(await pauseProfile(sql, tea, { by: null, reason: "Again" }), "already-paused");
  assert.deepEqual(await run(W1), { queued: 0, seen: 1, retried: 0, missed: 0 });
  await approve(W1);
  assert.deepEqual((await sql`SELECT state, problem FROM watch_checks WHERE profile_id = ${tea}`).map((c) => [c.state, c.problem]), [["missed", "paused"]], "the check that waited was not made");
  assert.equal(await queueWeek(sql, W2, 10), 1, "and no new one is queued");
  const paused = (await admissionStatus(sql, W2)).find((p) => p.profileId === tea)!;
  assert.deepEqual([paused.availability, paused.nextDue], ["paused", null]);
  // Its place is free: a third store takes it, and then there is none to come back to.
  assert.deepEqual(said(await admit(["pawplan.example", "tea.example"], 2)), ["admitted", "paused"]);
  assert.deepEqual(await resumeProfile(sql, tea, { cap: 2, by: null, reason: "Redesign done" }), { outcome: "full", why: "every place is taken, 2 of 2", status: null });
  assert.equal((await profiles()).find((p) => p.id === tea)!.status, "paused");
  assert.deepEqual(await resumeProfile(sql, tea, { cap: 3, by: null, reason: "Redesign done" }), { outcome: "resumed", why: null, status: "new" });
  assert.deepEqual(await resumeProfile(sql, tea, { cap: 3, by: null, reason: "Redesign done" }), { outcome: "not-paused", why: null, status: null });
  assert.deepEqual(await resumeProfile(sql, suds, { cap: 3, by: null, reason: "It was never paused" }), { outcome: "not-paused", why: null, status: null });
  assert.equal((await resumeProfile(sql, crypto.randomUUID(), { cap: 3, by: null, reason: "Nobody" })).outcome, "not-found");
  assert.equal(await pauseProfile(sql, crypto.randomUUID(), { by: null, reason: "Nobody" }), "not-found");
  // A store that could be watched comes back as it was; one whose removal was approved meanwhile does not come back.
  await run(W2); await approve(W2); await run(W3); await approve(W3);
  assert.equal((await profiles()).find((p) => p.id === suds)!.status, "active");
  await pauseProfile(sql, suds, { by: null, reason: "A week off" });
  assert.deepEqual(await resumeProfile(sql, suds, { cap: 3, by: null, reason: "Back" }), { outcome: "resumed", why: null, status: "active" });
  await pauseProfile(sql, suds, { by: null, reason: "A week off" });
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@suds.example', 'suds.example', 'please', 'approved')`;
  assert.deepEqual(await resumeProfile(sql, suds, { cap: 3, by: null, reason: "Back" }), { outcome: "excluded", why: "its removal was approved", status: null });
  assert.deepEqual(await resumeProfile(sql, suds, { cap: 3, by: null, reason: "Back", listed: () => true }), { outcome: "excluded", why: "on the block list", status: null });
  await assert.rejects(pauseProfile(sql, tea, { by: null, reason: "x" }), /Say why/);
  const kept = (await record()).filter((x) => x.action !== "admit").map((x) => [x.host, x.action, x.outcome]);
  assert.deepEqual(kept, [["tea.example", "pause", "paused"], ["tea.example", "resume", "full"], ["tea.example", "resume", "resumed"], ["suds.example", "pause", "paused"],
    ["suds.example", "resume", "resumed"], ["suds.example", "pause", "paused"], ["suds.example", "resume", "excluded"], ["suds.example", "resume", "excluded"]]);
});

test("a profile that is not paid for reads as paused, is not checked, cannot be chosen and takes no place", async () => {
  const [{ profileId }] = (await admit(["tea.example"], 1)).rows;
  await run(W1); await approve(W1); await run(W2); await approve(W2);
  await sql`UPDATE watch_profiles SET funded = false WHERE id = ${profileId}`;
  const [now] = await admissionStatus(sql, W3);
  assert.deepEqual([now.availability, now.nextDue], ["paused", null]);
  assert.equal(await queueWeek(sql, W3, 10), 0);
  const user = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${user})`;
  await sql`INSERT INTO users (id, email, plan, watch_pilot) VALUES (${user}, 'ben@studio.test', 'pro', true)`;
  assert.equal((await sql`SELECT set_watch(${user}, ${profileId}, 'increase-paid-subscriptions', 5) AS r`)[0].r, "not-available");
  assert.deepEqual(said(await admit(["suds.example"], 1)), ["admitted"], "its place is free");
  // Asked for again, it is paid for again when there is a place, and keeps what it has seen.
  assert.deepEqual(said(await admit(["tea.example"], 1)), ["full"]);
  assert.deepEqual(said(await admit(["tea.example"], 2)), ["admitted"]);
  const tea = (await profiles()).find((p) => p.id === profileId)!;
  assert.deepEqual([tea.status, tea.funded, tea.last_check_id !== null], ["active", true, true]);
  await sql`DELETE FROM users WHERE id = ${user}`; await sql`DELETE FROM auth.users WHERE id = ${user}`;
});

test("only staff admit, and the record says who; the web app's role sees none of it", async () => {
  const [staff, other] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [id, email, is] of [[staff, "Staff@studio.test", true], [other, "customer@studio.test", false]] as const) {
    await sql`INSERT INTO auth.users (id) VALUES (${id})`;
    await sql`INSERT INTO users (id, email, plan, is_staff) VALUES (${id}, ${email}, 'pro', ${is})`;
  }
  assert.deepEqual([await staffId(sql, " staff@STUDIO.test "), await staffId(sql, "customer@studio.test"), await staffId(sql, "nobody@studio.test")], [staff, null, null]);
  await admit(["tea.example"], 5, { by: staff });
  assert.deepEqual((await record()).map((r) => [r.outcome, r.source, r.by_user]), [["admitted", "staff", staff]]);
  const as = (role: string, q: string) => sql.begin(async (tx) => { await tx.unsafe(`SET LOCAL ROLE ${role}`); await tx.unsafe(q); }).then(() => "allowed", (e: Error) => e.message);
  for (const role of ["sectionary_app", "authenticated", "anon"]) {
    for (const q of ["SELECT * FROM watch_admissions", "INSERT INTO watch_admissions (host, page_url, market, viewport, settings_version, action, outcome) VALUES ('x.example', 'https://x.example/', 'IE', 'desktop', 1, 'admit', 'admitted')", "DELETE FROM watch_admissions"]) {
      assert.match(await as(role, q), /permission denied/, `${role}: ${q}`);
    }
  }
  assert.match(await as("sectionary_app", "INSERT INTO watch_profiles (site_id, page_url, market, funded) SELECT id, 'https://tea.example/x', 'IE', true FROM sites"), /permission denied/, "the app cannot admit a store itself");
  for (const id of [staff, other]) { await sql`DELETE FROM users WHERE id = ${id}`; await sql`DELETE FROM auth.users WHERE id = ${id}`; }
  assert.deepEqual((await record()).map((r) => r.by_user), [null], "the record outlives the account");
});

test("the command: a dry run needs no switch, everything that writes needs it and a staff address", () => {
  const env = { DATABASE_URL: "postgres://localhost/x" };
  const on = { ...env, WATCH_ADMIT: "on" };
  const base = { apply: false, status: false };
  assert.equal(refusal(env, { ...base, file: "s.json" }), null);
  assert.equal(refusal(env, { ...base, status: true }), null);
  assert.match(refusal({}, { ...base, status: true })!, /DATABASE_URL/);
  assert.match(refusal(env, base)!, /Give one of/);
  assert.match(refusal(env, { ...base, status: true, file: "s.json" })!, /Give one of/);
  assert.match(refusal(env, { ...base, file: "s.json", cap: "ten" })!, /--cap/);
  assert.match(refusal(env, { ...base, file: "s.json", apply: true, by: "a@b.c" })!, /WATCH_ADMIT/);
  assert.match(refusal(env, { ...base, pause: crypto.randomUUID(), reason: "Why not", by: "a@b.c" })!, /WATCH_ADMIT/);
  assert.match(refusal(on, { ...base, file: "s.json", apply: true })!, /--by/);
  assert.match(refusal(on, { apply: true, status: true })!, /--apply goes with --file/);
  assert.match(refusal(on, { ...base, pause: "tea.example", reason: "Why not", by: "a@b.c" })!, /profile's id/);
  assert.match(refusal(on, { ...base, resume: crypto.randomUUID(), by: "a@b.c" })!, /--reason/);
  assert.equal(refusal(on, { ...base, file: "s.json", apply: true, by: "a@b.c" }), null);
  assert.equal(refusal(on, { ...base, resume: crypto.randomUUID(), reason: "Back again", by: "a@b.c" }), null);
  // Test pages served by this computer: only on a database on this computer, for a dry run as for a real one.
  const elsewhere = { DATABASE_URL: "postgres://db.example.com:5432/blimp", WATCH_ADMIT_LOCAL: "on" };
  assert.match(refusal(elsewhere, { ...base, file: "s.json" })!, /only runs on a database on this computer/);
  assert.match(refusal({ ...elsewhere, WATCH_ADMIT: "on" }, { ...base, file: "s.json", apply: true, by: "a@b.c" })!, /only runs on a database on this computer/);
  assert.equal(refusal({ DATABASE_URL: "postgres://db.example.com:5432/blimp" }, { ...base, file: "s.json" }), null, "without the allowance, any database, as before");
  for (const here of ["postgres://localhost/x", "postgres://127.0.0.1:5433/x", "postgres://[::1]:5432/x"]) assert.equal(refusal({ DATABASE_URL: here, WATCH_ADMIT_LOCAL: "on" }, { ...base, file: "s.json" }), null, here);
  assert.deepEqual([databaseIsHere("postgres://localhost/x"), databaseIsHere("postgres://10.0.0.8/x"), databaseIsHere("not a url"), databaseIsHere(undefined)], [true, false, false, false]);
  assert.deepEqual([capacityOf(undefined, undefined), capacityOf(undefined, "7"), capacityOf("3", "7"), capacityOf("0", "7"), capacityOf("-1", undefined), capacityOf("1.5", undefined)], [0, 7, 3, 0, null, null]);
  assert.deepEqual(listOf('[{"store":"tea.example","market":"IE"}]'), [{ store: "tea.example", market: "IE" }]);
  for (const bad of ["", "{}", "[]", '[{"market":"IE"}]', '["tea.example"]']) assert.equal(typeof listOf(bad), "string", bad);
  assert.equal(statusReport([], W1), "No store has been admitted.");
});

test("the status list says, for every profile, whether it is checked, its last attempt, its last approved check and when it is next due", async () => {
  await admit(["tea.example", "suds.example"], 5);
  await run(W1); await approve(W1);
  await pauseProfile(sql, (await profiles()).find((p) => p.host === "suds.example")!.id, { by: null, reason: "A week off" });
  const text = statusReport(await admissionStatus(sql, W2), W2);
  const lines = text.split("\n");
  assert.equal(lines[0], `Week of ${W2}: 2 profiles, 1 checked weekly.`);
  assert.match(lines[1], /https:\/\/suds\.example\/ {2}IE desktop v1 {2}paused {2}last attempt \d{4}-\d\d-\d\d {2}last approved 2026-11-30 \(baseline\) {2}next due not due$/);
  assert.match(lines[2], /https:\/\/tea\.example\/ {2}IE desktop v1 {2}new {2}last attempt \d{4}-\d\d-\d\d {2}last approved 2026-11-30 \(baseline\) {2}next due 2026-12-07$/);
});
