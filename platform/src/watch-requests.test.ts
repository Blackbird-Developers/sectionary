// npm test: asking Competitor Watch for a store it does not check yet (migration 66), on a real Postgres (PGlite,
// every migration). Two made-up accounts and one made-up store, mostly. The same-instant cases are in
// watch-concurrency.test.ts.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { blockedHosts, copyBlockList } from "./watch-admit.js";
import { startLocalDb, type LocalDb } from "./local-db.js";
import { queueReport, refusal, report } from "./watch-requests.js";
import { LookError, runWeek, type Look } from "./watch-run.js";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { admitStores, resumeProfile, storefrontOf, syncBlockedHosts } from "../../web/src/server/watch-admit.ts";
import { declineCandidate, requestOf, requestQueue, retryCandidate, saveRequest, WATCH_OPEN_REQUESTS, workRequests } from "../../web/src/server/watch-requests.ts";
import { decideCheck } from "../../web/src/server/watch-review.ts";

let local: LocalDb;
let sql: postgres.Sql;
let ana: string, ben: string, cat: string, staff: string;
const W1 = "2026-11-30", W2 = "2026-12-07", W3 = "2026-12-14", W4 = "2026-12-21";
const STORE = "beanpost.example";

const section = (headline: string, text: string): SeenSection => ({ type: "unknown", headline, text: `${headline} ${text}`, button: null });
const good: Look = async (c) => ({
  url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: `${c.week}T09:00:00.000Z`,
  sections: [section("Coffee by post", "Roasted on Monday, at your door by Thursday, in a box that fits the letterbox."), section("Pick your roast", "Light, medium or dark, whole bean or ground for the way you brew."),
    section("How it works", "Choose a roast, choose how often, and pause or skip whenever you like."), section("What people say", "Four thousand subscribers and a kettle that is never cold.")],
} satisfies Observation);
const blocked: Look = async () => { throw new LookError("blocked", true); };
const run = (week: string, look: Look = good) => runWeek(sql, { week, look, cap: 50, waitMinutes: 0 });
const approve = async (week: string) => {
  for (const c of await sql`SELECT id FROM watch_checks WHERE week = ${week}::date AND state = 'in-review'`) await decideCheck(sql, c.id, null, { approve: true, reason: "Looks right", findings: [] });
};
const at = (week: string) => new Date(`${week}T10:00:00.000Z`);
const work = (week: string, cap = 10, listed?: (h: string) => boolean) => workRequests(sql, { cap, now: at(week), listed });
const ask = async (user: string, typed = STORE) => (await saveRequest(sql, user, typed)).outcome;
const stands = (user: string, typed = STORE) => requestOf(sql, user, (storefrontOf({ store: typed }, "IE") as { storefront: Parameters<typeof requestOf>[2] }).storefront);
const one = async (q: postgres.PendingQuery<postgres.Row[]>) => (await q)[0];
const n = async (table: string) => (await sql.unsafe(`SELECT count(*)::int AS n FROM ${table}`))[0].n as number;
const candidate = () => one(sql`SELECT id, state, hold, profile_id, customer_reason, staff_note FROM watch_candidates WHERE host = ${STORE}`);
const choose = async (user: string, profile: string, slots = 5, replace: string | null = null) =>
  (await sql`SELECT set_watch(${user}, ${profile}, 'increase-paid-subscriptions', ${slots}, ${replace}) AS r`)[0].r as string;

async function person(email: string, isStaff = false) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan, watch_pilot, is_staff) VALUES (${id}, ${email}, 'pro', true, ${isStaff})`;
  return id;
}
/** Two accounts ask, the run admits the store, and two comparable checks are approved: everything but the publication. */
async function readyToPublish() {
  await ask(ana); await ask(ben, "https://www.beanpost.example/");
  await work(W1);
  await run(W1); await approve(W1); await run(W2); await approve(W2);
  return (await candidate()).profile_id as string;
}

before(async () => {
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => { await sql.end(); await local.stop(); });
beforeEach(async () => {
  for (const t of ["watch_candidates", "watch_admissions", "watch_blocked_hosts", "sites", "takedown_requests", "users", "auth.users"]) await sql.unsafe(`DELETE FROM ${t}`);
  [ana, ben, cat, staff] = [await person("ana@studio.test"), await person("ben@studio.test"), await person("cat@studio.test"), await person("staff@blimp.test", true)];
});

test("two accounts ask for one store in their own words: one candidate, two private requests, and saving again adds nothing", async () => {
  assert.equal(await ask(ana, "beanpost.example"), "requested");
  assert.equal(await ask(ben, "HTTPS://www.Beanpost.example/?ref=friend#top"), "requested");
  for (const again of ["beanpost.example", "www.beanpost.example", "http://beanpost.example/"]) assert.equal(await ask(ana, again), "requested", again);
  assert.deepEqual([await n("watch_candidates"), await n("watch_requests")], [1, 2]);
  const asked = { host: STORE, status: "requested", kind: "index", declineReason: null, profileId: null };
  assert.deepEqual([await stands(ana), await stands(ben, "www.beanpost.example")], [asked, asked]);
  assert.deepEqual(await stands(cat), { ...asked, status: "none", kind: null }, "an account that did not ask is told nothing");
  // A saved request is text: no store row, no profile, no check, no record of an admission.
  assert.deepEqual([await n("sites"), await n("watch_profiles"), await n("watch_checks"), await n("watch_admissions")], [0, 0, 0, 0]);
  const typed = (await sql`SELECT u.email, r.typed FROM watch_requests r JOIN users u ON u.id = r.user_id ORDER BY u.email`).map((r) => [r.email, r.typed]);
  assert.deepEqual(typed, [["ana@studio.test", "beanpost.example"], ["ben@studio.test", "HTTPS://www.Beanpost.example/?ref=friend#top"]], "each keeps what it typed");
});

test("the run admits the storefront once, with one profile and one first check, however often it runs", async () => {
  await ask(ana); await ask(ben, "www.beanpost.example");
  assert.deepEqual(await work(W1), { week: W1, looked: 1, admitted: 1, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  for (let i = 0; i < 3; i++) assert.deepEqual(await work(W1), { week: W1, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  const profiles = await sql`SELECT p.id, p.page_url, p.market, p.viewport, p.status, p.funded FROM watch_profiles p`;
  assert.deepEqual(profiles.map((p) => [p.page_url, p.market, p.viewport, p.status, p.funded]), [["https://beanpost.example/", "IE", "desktop", "new", true]]);
  assert.deepEqual((await sql`SELECT profile_id, week::text AS week, state FROM watch_checks`).map((c) => [c.profile_id, c.week, c.state]), [[profiles[0].id, W1, "queued"]]);
  assert.deepEqual((await sql`SELECT outcome, source, by_user, cap, taken FROM watch_admissions`).map((r) => [r.outcome, r.source, r.by_user, r.cap, r.taken]), [["admitted", "request", null, 10, 0]]);
  const c = await candidate();
  assert.deepEqual([c.state, c.hold, c.profile_id], ["admitted", null, profiles[0].id]);
  assert.equal((await stands(ana)).status, "requested");
  // The weekly job makes the check, and it waits for a person like any other.
  assert.deepEqual(await run(W1), { queued: 0, seen: 1, retried: 0, missed: 0 });
  assert.equal((await sql`SELECT state FROM watch_checks`)[0].state, "in-review");
});

test("both accounts keep the same confirmation through a hold, a failed check, a rejected check and a publication that did not go through", async () => {
  await ask(ana); await ask(ben);
  const asked = { host: STORE, status: "requested", kind: "index", declineReason: null, profileId: null };
  const both = async (step: string) => assert.deepEqual([await stands(ana), await stands(ben)], [asked, asked], step);
  // No place: it waits, and staff can see why.
  assert.deepEqual(await work(W1, 0), { week: W1, looked: 1, admitted: 0, held: 1, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal((await candidate()).hold, "no place: every place is taken, 0 of 0");
  assert.equal(await n("watch_admissions"), 0, "a wait writes no record on every run: the candidate says why");
  await both("no place");
  // A place comes free: the same run admits it. Its first check fails for good: the store refuses us.
  assert.equal((await work(W1, 1)).admitted, 1);
  assert.deepEqual(await run(W1, blocked), { queued: 0, seen: 0, retried: 0, missed: 1 });
  await both("a failed check");
  // The next week is queued by the weekly job with nobody asking. Staff reject what it saw.
  assert.deepEqual(await run(W2), { queued: 1, seen: 1, retried: 0, missed: 0 });
  const [w2] = await sql`SELECT id FROM watch_checks WHERE week = ${W2}::date`;
  await decideCheck(sql, w2.id, staff, { approve: false, reason: "The page was a holding page" });
  await both("a rejected check");
  // Two approved checks, the second comparable with the first.
  await run(W3); await approve(W3);
  assert.equal((await sql`SELECT status FROM watch_profiles`)[0].status, "new", "one approved check is a baseline");
  assert.deepEqual(await work(W3), { week: W3, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  await both("one approved check");
  assert.deepEqual(await run(W4), { queued: 1, seen: 1, retried: 0, missed: 0 }, "after the first approval the next check comes by itself");
  await approve(W4);
  const profile = (await candidate()).profile_id as string;
  assert.equal((await sql`SELECT status FROM watch_profiles`)[0].status, "active");
  // Watchable by its checks, and still not offered: publishing is a step of its own.
  await both("two approved checks, not yet published");
  assert.equal(await choose(ana, profile), "not-available");
  assert.equal((await sql`SELECT watch_offered(${profile}) AS ok`)[0].ok, false);
  // The publication does not go through: the store stopped being paid for meanwhile.
  await sql`UPDATE watch_profiles SET funded = false WHERE id = ${profile}`;
  assert.deepEqual(await work(W4), { week: W4, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 1, ended: 0 });
  assert.deepEqual([(await candidate()).state, (await candidate()).hold], ["admitted", "cannot be published: its weekly check is paused"]);
  await both("a publication that did not go through");
  // Nothing an account was told along the way holds a word of what went on behind it.
  const told = JSON.stringify([await stands(ana), await stands(ben)]);
  for (const word of ["blocked", "place", "hold", "paused", "holding page", "missed"]) assert.ok(!told.includes(word), word);
  // Paid for again: published, and both are told at once.
  await sql`UPDATE watch_profiles SET funded = true WHERE id = ${profile}`;
  assert.deepEqual(await work(W4), { week: W4, looked: 0, admitted: 0, held: 0, published: 1, told: 2, stuck: 0, ended: 0 });
  const done = { host: STORE, status: "published", kind: "index", declineReason: null, profileId: profile };
  assert.deepEqual([await stands(ana), await stands(ben), await stands(cat)], [done, done, { ...done, kind: null }], "published is no secret: an account that never asked is told so too");
  assert.deepEqual(await work(W4), { week: W4, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal(await ask(cat), "published", "there is nothing left to ask for");
  assert.equal(await n("watch_requests"), 2);
});

test("after publication the choice is the account's: places are counted again under the lock, and a switch that fails keeps the old store", async () => {
  const profile = await readyToPublish();
  // Ben already watches another store, and has one place.
  const { rows: [other] } = await admitStores(sql, [{ store: "suds.example", market: "IE" }], { cap: 10, apply: true });
  await sql`UPDATE watch_profiles SET status = 'active' WHERE id = ${other.profileId}`;
  assert.equal(await choose(ben, other.profileId!, 1), "watching");
  assert.equal((await work(W2)).told, 2);
  // Publishing chose nothing for anybody.
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_selections WHERE profile_id = ${profile}`)[0].n, 0);
  assert.equal(await choose(ana, profile), "watching");
  assert.equal(await choose(ben, profile, 1), "full", "a full list is told so, and keeps its store");
  const watched = async (user: string) => (await sql`SELECT profile_id FROM watch_selections WHERE user_id = ${user} AND active`).map((r) => r.profile_id);
  assert.deepEqual(await watched(ben), [other.profileId]);
  // Ben confirms the switch, and the store was paused a moment before: nothing changes for Ben.
  await sql`UPDATE watch_profiles SET status = 'paused' WHERE id = ${profile}`;
  assert.equal(await choose(ben, profile, 1, other.profileId), "not-available");
  assert.deepEqual(await watched(ben), [other.profileId], "the old store is kept");
  assert.deepEqual(await stands(ben), { host: STORE, status: "published", kind: "index", declineReason: null, profileId: null }, "published, and not to be chosen just now");
  await sql`UPDATE watch_profiles SET status = 'active' WHERE id = ${profile}`;
  assert.equal(await choose(ben, profile, 1, other.profileId), "watching");
  assert.deepEqual(await watched(ben), [profile]);
  assert.equal(await choose(cat, profile), "watching", "and anyone may choose it now");
});

test("a final decline is told to each account that asked, with the reason written for it; asking again is private too", async () => {
  await ask(ana); await ask(ben);
  await work(W1);
  const id = (await candidate()).id as string;
  const reason = "We can't check this store reliably at the moment.";
  assert.equal(await declineCandidate(sql, id, ana, reason), "not-staff");
  assert.equal(await declineCandidate(sql, id, staff, "No"), "no-reason");
  assert.equal(await declineCandidate(sql, crypto.randomUUID(), staff, reason), "not-found");
  assert.equal((await stands(ana)).status, "requested", "none of those declined anything");
  assert.equal(await declineCandidate(sql, id, staff, `  ${reason} `, "Their firewall has answered 403 since September"), "declined");
  const declined = { host: STORE, status: "declined", kind: "index", declineReason: reason, profileId: null };
  assert.deepEqual([await stands(ana), await stands(ben)], [declined, declined]);
  assert.ok(!JSON.stringify([await stands(ana), await stands(ben)]).includes("403"), "staff's note is never given");
  assert.equal((await stands(cat)).status, "none");
  // The store nobody can watch is no longer checked, and its place is free.
  assert.deepEqual((await sql`SELECT status, funded FROM watch_profiles`).map((p) => [p.status, p.funded]), [["paused", false]]);
  assert.deepEqual((await sql`SELECT action, outcome, source, by_user FROM watch_admissions ORDER BY created_at`).map((r) => [r.action, r.outcome, r.source, r.by_user]),
    [["admit", "admitted", "request", null], ["pause", "paused", "request", staff]]);
  // Ana asks again. Ben is not asked for anything and is told nothing new.
  assert.equal(await ask(ana, "www.beanpost.example"), "requested");
  assert.deepEqual([(await stands(ana)).status, await stands(ben)], ["requested", declined]);
  assert.equal(await n("watch_requests"), 3);
  // A declined storefront is left alone by the run until staff reopen it.
  assert.equal((await work(W2)).looked, 0);
  const [row] = (await requestQueue(sql)).items;
  assert.deepEqual([row.state, row.waiting, row.declined?.reason, row.declined?.note], ["declined", 1, reason, "Their firewall has answered 403 since September"]);
  // Declined again, with other words: Ana gets the new reason, Ben keeps the one he was given.
  assert.equal(await declineCandidate(sql, id, staff, "Still not possible, sorry."), "declined");
  assert.deepEqual([(await stands(ana)).declineReason, (await stands(ben)).declineReason], ["Still not possible, sorry.", reason]);
  // Asked a third time, and staff reopen it: the run goes on from where it stood.
  assert.equal(await ask(ana), "requested");
  assert.equal(await retryCandidate(sql, id, ana), "not-staff");
  assert.equal(await retryCandidate(sql, id, staff), "waiting");
  assert.equal(await retryCandidate(sql, id, staff), "not-declined");
  assert.deepEqual(await work(W2), { week: W2, looked: 1, admitted: 0, held: 1, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal((await candidate()).hold, "its weekly check is paused: resume it to go on");
  assert.equal((await resumeProfile(sql, (await candidate()).profile_id, { cap: 10, by: staff, reason: "The request was reopened" })).outcome, "resumed");
  assert.equal((await work(W2)).admitted, 1);
  assert.deepEqual([(await stands(ana)).status, (await stands(ben)).status, await n("watch_profiles")], ["requested", "declined", 1]);
});

test("a store that can be watched is not declined; a store staff admitted before anyone asked is published in the same pass", async () => {
  const profile = await readyToPublish();
  await work(W2);
  assert.equal(await declineCandidate(sql, (await candidate()).id, staff, "Too late for that"), "published");
  assert.equal((await stands(ana)).status, "published");
  // Staff admitted this one themselves, it has its two checks, and Cat watches it. Then Ana asks for it.
  const { rows: [tea] } = await admitStores(sql, [{ store: "tea.example", market: "IE" }], { cap: 10, apply: true, by: staff });
  await run(W3); await approve(W3); await run(W4); await approve(W4);
  assert.equal(await choose(cat, tea.profileId!), "watching");
  assert.equal(await ask(ana, "tea.example"), "requested");
  assert.deepEqual(await work(W4), { week: W4, looked: 1, admitted: 1, held: 0, published: 1, told: 1, stuck: 0, ended: 0 });
  assert.deepEqual(await stands(ana, "tea.example"), { host: "tea.example", status: "published", kind: "monitor", declineReason: null, profileId: tea.profileId });
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_selections WHERE profile_id = ${tea.profileId} AND active`)[0].n, 1, "Cat's choice was never touched");
  assert.equal(await n("watch_profiles"), 2);
  assert.ok(profile !== tea.profileId);
});

/** A store the library has: a page with one capture, shown (`live`) or never approved, which hides the store. */
async function inLibrary(host: string, live: boolean) {
  const [site] = await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://${host}`}) RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, ${`https://${host}/`}, 'home', 'home') RETURNING id`;
  const [capture] = await sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, '2026-12-01T10:00:00Z') RETURNING id`;
  if (live) await sql`UPDATE pages SET live_capture_id = ${capture.id} WHERE id = ${page.id}`;
  return site.id as string;
}
/** Every row a request could have led to. A refused save leaves each of these as it was. */
const written = async () => [await n("watch_candidates"), await n("watch_requests"), await n("sites"), await n("watch_profiles"), await n("watch_checks"), await n("watch_admissions")];

test("a blocked store, a store an admin removed and a store the library hides are unavailable: the save writes nothing, and nobody is told why", async () => {
  // The block list as the commands copy it from the files: a listed host covers its subdomains, and what is not a host is left out.
  assert.deepEqual(await syncBlockedHosts(sql, ["listed.example", "www.Own.example", "not a host", "example", ""]), { listed: 2, added: 2, removed: 0 });
  await sql`INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@gone.example', 'https://www.gone.example/', 'please', 'approved')`;
  await inLibrary("hidden.example", false);
  const before = await written();
  const gone = ["listed.example", "shop.listed.example", "https://www.own.example/", "gone.example", "eu.gone.example", "hidden.example", "www.hidden.example"];
  for (const typed of gone) {
    assert.equal(await ask(ana, typed), "unavailable", typed);
    const said = await stands(ana, typed);
    assert.deepEqual([said.status, said.kind, said.declineReason, said.profileId], ["unavailable", null, null, null], typed);
    assert.equal((await sql`SELECT watch_unavailable(${said.host}) AS gone`)[0].gone, true, `the lookup asks the same rule: ${typed}`);
  }
  assert.deepEqual(await written(), before, "zero writes");
  // The run finds nothing to look at, and nothing was queued for a visit.
  assert.deepEqual(await work(W1), { week: W1, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  // Nothing an account is told says which of the three it is: but for the store's name, every answer is the same.
  const told = new Set((await Promise.all(gone.map((typed) => stands(ana, typed)))).map((r) => JSON.stringify({ ...r, host: "" })));
  assert.deepEqual([...told], [JSON.stringify({ host: "", status: "unavailable", kind: null, declineReason: null, profileId: null })]);
  // A store whose name only looks like a listed one is not listed.
  assert.equal(await ask(ana, "notlisted.example"), "requested");
  // What is not a store's address is not saved at all.
  for (const typed of ["", "10.0.0.8", "localhost", "printer.local", "https://user:pw@beanpost.example", "beanpost.example:8080", "javascript:alert(1)"]) assert.equal(await ask(cat, typed), "invalid", typed);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_requests WHERE user_id = ${cat}`)[0].n, 0);
  // Taken off the files, the host is taken off the copy at the next run that writes, and can be asked for.
  assert.deepEqual(await syncBlockedHosts(sql, ["own.example"]), { listed: 1, added: 0, removed: 1 });
  assert.equal(await ask(ben, "shop.listed.example"), "requested");
});

test("a removal that waits, is verified or was rejected changes nothing; approved between the lookup and the save, the save writes nothing", async () => {
  const [request] = await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@beanpost.example', ${STORE}, 'please') RETURNING id`;
  for (const status of ["pending", "verified", "rejected"]) {
    await sql`UPDATE takedown_requests SET status = ${status} WHERE id = ${request.id}`;
    assert.equal((await stands(ana)).status, status === "pending" ? "none" : "requested", status);
    assert.equal(await ask(ana), "requested", status);
    assert.equal((await sql`SELECT watch_unavailable(${STORE}) AS gone`)[0].gone, false, status);
  }
  assert.equal(await n("watch_requests"), 1, "asked three times, saved once");
  // Ben looks the store up and is told it can be asked for. Then an admin approves the removal, and Ben saves.
  assert.equal((await stands(ben)).status, "none");
  const before = await written();
  await sql`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id}`;
  assert.equal(await ask(ben), "unavailable");
  assert.deepEqual(await written(), before, "zero writes");
  // Ana asked before the removal. She is told the same as Ben from now on, and it is not a decline.
  const unavailable = { host: STORE, status: "unavailable", kind: null, declineReason: null, profileId: null };
  assert.deepEqual([await stands(ana), await stands(ben), await stands(cat)], [unavailable, unavailable, unavailable]);
  assert.equal(await ask(ana), "unavailable", "and her open request is not a way round it");
  // The run ends her request without a word, queues nothing, and does not look again.
  assert.deepEqual(await work(W1), { week: W1, looked: 1, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 1 });
  assert.deepEqual(await work(W1), { week: W1, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.deepEqual((await sql`SELECT state, decline_reason, decided_at IS NOT NULL AS decided FROM watch_requests`).map((r) => [r.state, r.decline_reason, r.decided]), [["unavailable", null, true]]);
  assert.deepEqual([(await candidate()).state, (await candidate()).hold], ["waiting", "unavailable: its removal was approved"]);
  assert.deepEqual([await n("sites"), await n("watch_profiles"), await n("watch_checks")], [0, 0, 0]);
  assert.deepEqual(await stands(ana), unavailable);
  // Her export says how it ended and gives no reason; her open requests no longer count it.
  const [mine] = ((await sql`SELECT watch_data(${ana}) AS d`)[0].d as { watch_requests: Record<string, unknown>[] }).watch_requests;
  assert.deepEqual([mine.status, mine.reason, mine.kind], ["unavailable", null, "index"]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_requests WHERE user_id = ${ana} AND state = 'requested'`)[0].n, 0);
  // Staff see it among what is done with, and why. No account is named.
  const [row] = (await requestQueue(sql)).items;
  assert.deepEqual([row.state, row.waiting, row.hold], ["waiting", 0, "unavailable: its removal was approved"]);
});

test("a store blocked or removed after it was admitted: its requests end, its place is free, and a store the library hides for a while keeps its requests", async () => {
  await ask(ana); await ask(ben); await ask(cat, "suds.example");
  assert.equal((await work(W1)).admitted, 2);
  const taken = async () => (await sql`SELECT count(*)::int AS n FROM watch_profiles WHERE funded AND status IN ('new', 'active')`)[0].n as number;
  assert.equal(await taken(), 2);
  // Staff put beanpost.example on the block list, in the files: the run reads them, and the web app the copy.
  const listed = (h: string) => h === STORE;
  await syncBlockedHosts(sql, [STORE]);
  const unavailable = { host: STORE, status: "unavailable", kind: null, declineReason: null, profileId: null };
  assert.deepEqual([await stands(ana), await stands(ben)], [unavailable, unavailable], "told at once, before any run");
  assert.deepEqual(await work(W1, 10, listed), { week: W1, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 2 });
  assert.deepEqual(await work(W1, 10, listed), { week: W1, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal(await taken(), 1, "the place it held is free");
  assert.deepEqual((await sql`SELECT action, outcome, reason, source, by_user FROM watch_admissions WHERE host = ${STORE} ORDER BY created_at`).map((r) => [r.action, r.outcome, r.reason, r.source, r.by_user]),
    [["admit", "admitted", null, "request", null], ["pause", "paused", "The store may no longer be checked: on the block list", "request", null]]);
  assert.equal((await stands(cat, "suds.example")).status, "requested", "another store's request is untouched");
  // Taken off the block list again: nothing comes back by itself. It can be asked for afresh, and staff resume the store.
  await syncBlockedHosts(sql, []);
  assert.deepEqual([(await stands(ana)).status, (await stands(ben)).status], ["none", "none"]);
  assert.equal(await ask(ana), "requested");
  assert.deepEqual(await work(W1), { week: W1, looked: 1, admitted: 0, held: 1, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal((await candidate()).hold, "its weekly check is paused: resume it to go on");
  assert.deepEqual([(await stands(ana)).status, (await stands(ben)).status, await n("watch_profiles")], ["requested", "none", 2]);

  // A store the library has and stops showing, perhaps for a while: unavailable while it lasts, and the request is kept.
  const site = await inLibrary("tea.example", true);
  assert.equal(await ask(ben, "tea.example"), "requested");
  await sql`UPDATE pages SET live_capture_id = NULL WHERE site_id = ${site}`;
  assert.equal((await stands(ben, "tea.example")).status, "unavailable");
  assert.equal((await work(W1)).ended, 0);
  assert.equal((await one(sql`SELECT hold FROM watch_candidates WHERE host = 'tea.example'`)).hold, "excluded: not shown in the library");
  await sql`UPDATE pages SET live_capture_id = (SELECT id FROM captures c WHERE c.page_id = pages.id LIMIT 1) WHERE site_id = ${site}`;
  assert.deepEqual([(await stands(ben, "tea.example")).status, (await stands(ben, "tea.example")).kind], ["requested", "monitor"]);
  assert.equal((await work(W1)).admitted, 1);
});

test("each request keeps its type: index for a store the library does not have, monitor for one it has; one run takes both", async () => {
  await inLibrary("tea.example", true);
  assert.equal(await ask(ana, "tea.example"), "requested");
  assert.equal(await ask(ana), "requested");
  // Ben asks for beanpost.example after it was admitted for Ana: its store row is only there because someone asked.
  assert.deepEqual(await work(W1), { week: W1, looked: 2, admitted: 2, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  assert.equal(await ask(ben, "www.beanpost.example"), "requested");
  assert.equal(await ask(ben, "https://tea.example/"), "requested");
  const kinds = async (user: string) => [(await stands(user)).kind, (await stands(user, "tea.example")).kind];
  assert.deepEqual([await kinds(ana), await kinds(ben)], [["index", "monitor"], ["index", "monitor"]]);
  assert.deepEqual([(await stands(cat)).kind, (await stands(cat, "tea.example")).kind], [null, null], "an account with no request has no type");
  // Read again and again, as a reload does: the same answer, and nothing more is saved.
  const once = JSON.stringify([await stands(ana), await stands(ana, "tea.example")]);
  for (let i = 0; i < 3; i++) { await ask(ana); await ask(ana, "tea.example"); assert.equal(JSON.stringify([await stands(ana), await stands(ana, "tea.example")]), once); }
  assert.equal(await n("watch_requests"), 4);
  // One profile a store and one first check each, whatever the type.
  assert.deepEqual((await sql`SELECT s.host, count(*)::int AS n FROM watch_profiles p JOIN sites s ON s.id = p.site_id GROUP BY s.host ORDER BY s.host`).map((r) => [r.host, r.n]), [[STORE, 1], ["tea.example", 1]]);
  assert.equal(await n("watch_checks"), 2);
  // The type stays through a failed check, a decline and the publication.
  await run(W1, blocked);
  assert.deepEqual(await kinds(ana), ["index", "monitor"]);
  const tea = await one(sql`SELECT id FROM watch_candidates WHERE host = 'tea.example'`);
  assert.equal(await declineCandidate(sql, tea.id, staff, "We can't check this store weekly yet."), "declined");
  const declined = await stands(ana, "tea.example");
  assert.deepEqual([declined.status, declined.kind, declined.declineReason], ["declined", "monitor", "We can't check this store weekly yet."]);
  await run(W2); await approve(W2); await run(W3); await approve(W3);
  assert.equal((await work(W3)).published, 1);
  assert.deepEqual([(await stands(ana)).status, (await stands(ana)).kind, (await stands(ben)).kind, (await stands(cat)).kind], ["published", "index", "index", null]);
  // The export says which type each request was.
  const mine = ((await sql`SELECT watch_data(${ana}) AS d`)[0].d as { watch_requests: Record<string, unknown>[] }).watch_requests;
  assert.deepEqual(mine.map((r) => [r.store, r.kind, r.status]), [["tea.example", "monitor", "declined"], [STORE, "index", "published"]]);
});

test("one approval publishes nothing, two approved checks that cannot be compared publish nothing, and two valid approvals publish once", async () => {
  await ask(ana); await ask(ben);
  const none = (week: string) => ({ week, looked: 0, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 0 });
  const both = async (step: string) => assert.deepEqual([(await stands(ana)).status, (await stands(ben)).status], ["requested", "requested"], step);
  const offered = async () => (await sql`SELECT watch_offered(${(await candidate()).profile_id}) AS ok`)[0].ok as boolean;
  assert.equal((await work(W1)).admitted, 1);
  // One approved check is a baseline.
  await run(W1); await approve(W1);
  for (let i = 0; i < 2; i++) assert.deepEqual(await work(W1), none(W1));
  await both("one approval");
  // The second week the store shows another page altogether. Staff approve the check as it is: it cannot be compared.
  const other: Look = async (c) => ({ ...(await good(c)), sections: [section("Tea, not coffee", "We have changed what we sell."), section("Loose leaf", "Black, green and herbal, by the hundred grams."),
    section("A new start", "Everything on this page is new this week."), section("Write to us", "We answer within a day.")] });
  await run(W2, other); await approve(W2);
  assert.deepEqual((await sql`SELECT week::text AS week, state, outcome FROM watch_checks ORDER BY week`).map((c) => [c.week, c.state, c.outcome]), [[W1, "approved", "baseline"], [W2, "approved", "not-comparable"]]);
  assert.equal((await sql`SELECT status FROM watch_profiles`)[0].status, "new");
  for (let i = 0; i < 2; i++) assert.deepEqual(await work(W2), none(W2));
  assert.equal(await offered(), false);
  await both("two approvals, the second not comparable");
  // The third week is the same page as the second, and staff approve it: two valid approvals. Nobody approves a third time.
  await run(W3, other); await approve(W3);
  assert.equal((await sql`SELECT status FROM watch_profiles`)[0].status, "active");
  await both("approved, and the run has not come by yet");
  assert.deepEqual(await work(W3), { ...none(W3), published: 1, told: 2 });
  for (let i = 0; i < 3; i++) assert.deepEqual(await work(W3), none(W3), "published once");
  assert.deepEqual([(await stands(ana)).status, (await stands(ben)).status, await offered()], ["published", "published", true]);
  assert.deepEqual((await sql`SELECT state, published_at IS NOT NULL AS at FROM watch_candidates`).map((c) => [c.state, c.at]), [["published", true]]);
  // Publishing put the store on nobody's list, and replaced nothing.
  assert.equal(await n("watch_selections"), 0);
});

test("the export has the account's own requests and nothing of anyone else's or of staff's; deleting one account leaves the other's request", async () => {
  await ask(ana, "www.beanpost.example"); await ask(ben); await ask(ana, "suds.example");
  await work(W1);
  await declineCandidate(sql, (await candidate()).id, staff, "We can't check this store.", "internal: legal asked us not to");
  await ask(ana);
  const data = async (user: string) => (await sql`SELECT watch_data(${user}) AS d`)[0].d as { watch_requests: Record<string, unknown>[] };
  const mine = (await data(ana)).watch_requests;
  assert.deepEqual(mine.map((r) => [r.typed, r.store, r.market, r.viewport, r.status, r.reason]), [
    ["www.beanpost.example", STORE, "IE", "desktop", "declined", "We can't check this store."], ["suds.example", "suds.example", "IE", "desktop", "requested", null], ["beanpost.example", STORE, "IE", "desktop", "requested", null]]);
  assert.deepEqual(Object.keys(mine[0]).sort(), ["asked_at", "decided_at", "goal", "kind", "market", "reason", "status", "store", "typed", "viewport"]);
  assert.ok(!JSON.stringify(await data(ana)).includes("legal") && !JSON.stringify(await data(ana)).includes("ben@"));
  assert.deepEqual((await data(ben)).watch_requests.map((r) => [r.typed, r.status]), [["beanpost.example", "declined"]]);
  assert.deepEqual((await data(cat)).watch_requests, []);
  // Ana's account is deleted: her three requests go, Ben's stays as it was, and the shared rows stay.
  const before = await stands(ben);
  await sql`DELETE FROM users WHERE id = ${ana}`;
  assert.deepEqual([await n("watch_requests"), await n("watch_candidates"), await n("watch_profiles")], [1, 2, 2]);
  assert.deepEqual(await stands(ben), before);
  // A storefront nobody waits for any more is not looked at again.
  assert.equal((await work(W2)).looked, 0);
  // And the staff account that declined is deleted: the decision stays, unnamed.
  await sql`DELETE FROM users WHERE id = ${staff}`;
  const c = await one(sql`SELECT state, decided_by, customer_reason FROM watch_candidates WHERE host = ${STORE}`);
  assert.deepEqual([c.state, c.decided_by, c.customer_reason], ["declined", null, "We can't check this store."]);
});

test("an account has a limit of open requests, and the app's role writes a request only through the one function", async () => {
  for (let i = 0; i < WATCH_OPEN_REQUESTS; i++) assert.equal(await ask(ana, `store${i}.example`), "requested");
  assert.equal(await ask(ana, "onemore.example"), "too-many");
  assert.equal(await ask(ana, "store3.example"), "requested", "one it already asked for is found, not counted again");
  assert.equal(await ask(ben, "onemore.example"), "requested", "the limit is the account's own");
  assert.equal((await saveRequest(sql, crypto.randomUUID(), "x.example")).outcome, "no-account");
  const as = (role: string, q: string) => sql.begin(async (tx) => { await tx.unsafe(`SET LOCAL ROLE ${role}`); await tx.unsafe(q); }).then(() => "allowed", (e: Error) => e.message);
  for (const q of ["INSERT INTO watch_candidates (host, market) VALUES ('x.example', 'IE')", "UPDATE watch_candidates SET state = 'published'", "DELETE FROM watch_candidates",
    `INSERT INTO watch_requests (user_id, candidate_id, typed, goal) SELECT '${ana}', id, 'x', 'increase-paid-subscriptions' FROM watch_candidates LIMIT 1`, "UPDATE watch_requests SET state = 'published'", "DELETE FROM watch_requests",
    "INSERT INTO watch_blocked_hosts (host) VALUES ('x.example')", "DELETE FROM watch_blocked_hosts"]) {
    assert.match(await as("sectionary_app", q), /permission denied/, q);
  }
  assert.equal(await as("sectionary_app", "SELECT * FROM watch_requests"), "allowed");
  assert.equal(await as("sectionary_app", "SELECT * FROM watch_candidates"), "allowed");
  assert.equal(await as("sectionary_app", "SELECT * FROM watch_blocked_hosts"), "allowed");
  assert.equal(await as("sectionary_app", "SELECT watch_unavailable('x.example')"), "allowed");
  assert.equal(await as("sectionary_app", `SELECT request_watch('${cat}', 'viaapp.example', 'viaapp.example', '/', 'IE', 'desktop', 1, 'increase-paid-subscriptions', 20)`), "allowed");
  assert.equal(await as("sectionary_app", `SELECT decline_watch_candidate(gen_random_uuid(), '${staff}', 'Not possible', NULL), retry_watch_candidate(gen_random_uuid(), '${staff}'), watch_offered(gen_random_uuid())`), "allowed");
  for (const role of ["authenticated", "anon"]) {
    for (const q of ["SELECT * FROM watch_requests", "SELECT * FROM watch_candidates", "SELECT * FROM watch_blocked_hosts", "SELECT watch_unavailable('x.example')", `SELECT request_watch('${cat}', 'x.example', 'x.example', '/', 'IE', 'desktop', 1, 'increase-paid-subscriptions', 20)`,
      `SELECT decline_watch_candidate(gen_random_uuid(), '${staff}', 'Not possible', NULL)`, `SELECT retry_watch_candidate(gen_random_uuid(), '${staff}')`]) {
      assert.match(await as(role, q), /permission denied/, `${role}: ${q}`);
    }
  }
});

test("what staff see: one row a storefront, how many wait and never who, what holds it and how its checks stand", async () => {
  await ask(ana); await ask(ben); await ask(cat, "suds.example");
  await work(W1, 1);
  await run(W1, blocked);
  const q = await requestQueue(sql);
  assert.deepEqual(q.items.map((c) => [c.host, c.view.url, c.view.market, c.view.viewport, c.state, c.waiting, c.hold, c.approved, c.lastCheck?.state, c.lastCheck?.problem]), [
    [STORE, "https://beanpost.example/", "IE", "desktop", "admitted", 2, null, 0, "missed", "blocked"],
    ["suds.example", "https://suds.example/", "IE", "desktop", "waiting", 1, "no place: every place is taken, 1 of 1", 0, undefined, undefined]]);
  const text = JSON.stringify(q);
  for (const who of ["ana@", "ben@", "cat@", ana, ben, cat]) assert.ok(!text.includes(who), who);
  const lines = queueReport(q).split("\n");
  assert.match(lines[0], /https:\/\/beanpost\.example\/ {2}IE desktop {2}admitted {2}2 accounts waiting {2}first asked \d{4}-\d\d-\d\d {2}checks approved 0, last 2026-11-30 missed \(blocked\)$/);
  assert.match(lines[1], /suds\.example\/ {2}IE desktop {2}waiting {2}1 account waiting .* hold: no place: every place is taken, 1 of 1$/);
  assert.equal(queueReport({ items: [] }), "No store has been asked for.");
  assert.equal(report({ week: W1, looked: 2, admitted: 1, held: 1, published: 1, told: 2, stuck: 1, ended: 0 }, 5),
    "Week of 2026-11-30, capacity 5: 2 storefronts looked at, 1 admitted with a first check queued, 1 still waiting. 1 store published, 2 requests told. 1 admitted store cannot be published as it stands: see --queue.");
  assert.equal(report({ week: W1, looked: 1, admitted: 0, held: 0, published: 0, told: 0, stuck: 0, ended: 2 }, 5),
    "Week of 2026-11-30, capacity 5: 1 storefront looked at, 0 admitted with a first check queued, 0 still waiting. 0 stores published, 0 requests told. 2 requests ended: their stores may no longer be checked.");
});

test("the block list is copied to the database only when both files can be read: a file that is missing empties nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "watch-blocklist-"));
  try {
    await writeFile(join(dir, "blocklist.txt"), "# stores that asked us not to\nhttps://www.listed.example/shop\nLISTED.example\n");
    assert.equal(await blockedHosts(dir), null, "own-sites.txt is missing");
    await syncBlockedHosts(sql, ["kept.example"]);
    assert.match(await copyBlockList(sql, await blockedHosts(dir)), /could not be read/);
    assert.deepEqual((await sql`SELECT host FROM watch_blocked_hosts`).map((r) => r.host), ["kept.example"], "left as it was");
    await writeFile(join(dir, "own-sites.txt"), "own.example\n");
    assert.deepEqual(await blockedHosts(dir), ["listed.example", "own.example"]);
    assert.equal(await copyBlockList(sql, await blockedHosts(dir)), "Block list copied to the database: 2 hosts, 2 added, 1 taken off.");
    assert.equal(await copyBlockList(sql, await blockedHosts(dir)), "", "nothing to say when nothing changed");
    assert.deepEqual((await sql`SELECT host FROM watch_blocked_hosts ORDER BY host`).map((r) => r.host), ["listed.example", "own.example"]);
    // The files of this checkout can be read, so a real run copies them and does not leave the copy stale.
    assert.ok(Array.isArray(await blockedHosts()));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the command is off unless switched on, and a decline needs a staff address and words for the customer", () => {
  const env = { DATABASE_URL: "postgres://localhost/x" };
  const on = { ...env, WATCH_REQUESTS: "on" };
  const id = crypto.randomUUID();
  assert.match(refusal({}, { queue: true })!, /DATABASE_URL/);
  assert.equal(refusal(env, { queue: true }), null, "reading the queue needs no switch");
  assert.match(refusal(env, { queue: false })!, /WATCH_REQUESTS/);
  assert.match(refusal(env, { queue: false, decline: id, by: "a@b.c", reason: "Not possible" })!, /WATCH_REQUESTS/);
  assert.equal(refusal(on, { queue: false }), null);
  assert.match(refusal(on, { queue: false, cap: "many" })!, /--cap/);
  assert.match(refusal(on, { queue: true, retry: id })!, /at most one/);
  assert.match(refusal(on, { queue: false, decline: "beanpost.example", by: "a@b.c", reason: "Not possible" })!, /candidate's id/);
  assert.match(refusal(on, { queue: false, decline: id, reason: "Not possible" })!, /--by/);
  assert.match(refusal(on, { queue: false, decline: id, by: "a@b.c", reason: "No" })!, /--reason/);
  assert.equal(refusal(on, { queue: false, decline: id, by: "a@b.c", reason: "Not possible" }), null);
  assert.equal(refusal(on, { queue: false, retry: id, by: "a@b.c" }), null);
});
