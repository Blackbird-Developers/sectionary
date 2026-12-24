// Competitor Watch with many requests at the same instant (migration 60). PGlite answers one at a time, so this needs a
// real, empty Postgres on this computer, named in WATCH_TEST_DATABASE_URL; without one it is skipped. CI gives it one,
// in a job of its own that also sets WATCH_TEST_REQUIRED=on: there a missing database fails, as a skip is not a pass.
// So does npm run test:pg (pg-test-run.ts), which runs it before the other real-Postgres tests.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { SUPABASE_STUBS } from "./local-db.js";
import { claim, queueWeek } from "./watch-run.js";
import { admitStores, pauseProfile, resumeProfile } from "../../web/src/server/watch-admit.ts";
import { freezeWeek, publishWeek } from "../../web/src/server/watch-issues.ts";
import { saveRequest, workRequests } from "../../web/src/server/watch-requests.ts";

const url = process.env.WATCH_TEST_DATABASE_URL;
if (!url && process.env.WATCH_TEST_REQUIRED === "on") throw new Error("WATCH_TEST_REQUIRED is on but WATCH_TEST_DATABASE_URL is not set: the concurrency suite cannot run");
const skip = url ? false : "WATCH_TEST_DATABASE_URL is not set: it needs a real Postgres (CI runs it in its own job)";
const AT_ONCE = 8, WEEK = "2026-12-07";
let sql: postgres.Sql;
const profiles: string[] = [], users: string[] = [];
const many = <T,>(n: number, run: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => run(i)));

before(async () => {
  if (!url) return;
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("WATCH_TEST_DATABASE_URL must be a database on this computer");
  sql = postgres(url, { max: AT_ONCE, prepare: false, onnotice: () => {} });
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`;
  if (n) throw new Error("WATCH_TEST_DATABASE_URL must be an empty database");
  await sql.unsafe(SUPABASE_STUBS);
  const dir = resolve(import.meta.dirname, "../drizzle");
  for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) await sql.unsafe(await readFile(resolve(dir, name), "utf8"));
  for (let i = 0; i < 12; i++) {
    const [s] = await sql`INSERT INTO sites (host, origin) VALUES (${`s${i}.example`}, ${`https://s${i}.example`}) RETURNING id`;
    const [p] = await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${s.id}, ${`https://s${i}.example/`}, 'IE', true, 'active') RETURNING id`;
    profiles.push(p.id);
  }
  for (const name of ["a", "b"]) {
    const id = crypto.randomUUID();
    await sql`INSERT INTO auth.users (id) VALUES (${id})`;
    await sql`INSERT INTO users (id, email, plan, watch_pilot) VALUES (${id}, ${`${name}@studio.test`}, 'pro', true)`;
    users.push(id);
  }
});
after(async () => { await sql?.end(); });

const watch = async (user: string, profile: string, replace: string | null = null) =>
  (await sql`SELECT set_watch(${user}, ${profile}, 'increase-paid-subscriptions', 5, ${replace}) AS r`)[0].r as string;
const used = async (user: string) => (await sql`SELECT count(*)::int AS n FROM watch_selections WHERE user_id = ${user} AND active`)[0].n as number;

test("twelve stores asked for at once: five are watched, seven refused", { skip }, async () => {
  const said = await many(12, (i) => watch(users[0], profiles[i]));
  assert.deepEqual([said.filter((r) => r === "watching").length, said.filter((r) => r === "full").length], [5, 7]);
  assert.equal(await used(users[0]), 5);
});

test("swaps at once never leave more than five", { skip }, async () => {
  const mine = (await sql`SELECT profile_id FROM watch_selections WHERE user_id = ${users[0]} AND active`).map((r) => r.profile_id as string);
  const others = profiles.filter((p) => !mine.includes(p));
  await many(others.length, (i) => watch(users[0], others[i], mine[0]));
  assert.equal(await used(users[0]), 5);
});

/** Another Pro account, for one test; `leave` takes it and what it chose away again. */
async function person(name: string) {
  const id = crypto.randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan) VALUES (${id}, ${`${name}@studio.test`}, 'pro')`;
  return { id, leave: async () => { await sql`DELETE FROM users WHERE id = ${id}`; await sql`DELETE FROM auth.users WHERE id = ${id}`; } };
}
const watched = async (user: string) => (await sql`SELECT profile_id FROM watch_selections WHERE user_id = ${user} AND active`).map((r) => r.profile_id as string);

test("the last place asked for twice at once: one gets it", { skip }, async () => {
  const c = await person("last-place");
  for (const p of profiles.slice(0, 4)) assert.equal(await watch(c.id, p), "watching");
  for (let round = 0; round < 5; round++) {
    const said = await many(2, (i) => watch(c.id, profiles[4 + i]));
    assert.deepEqual([...said].sort(), ["full", "watching"]);
    assert.equal(await used(c.id), 5);
    await sql`DELETE FROM watch_selections WHERE user_id = ${c.id} AND profile_id IN ${sql(profiles.slice(4, 6))}`;
  }
  await c.leave();
});

test("a store paused, or no longer paid for, while a swap to it waits: the swap is refused and the old place is kept", { skip }, async () => {
  const c = await person("swap");
  for (const p of profiles.slice(0, 5)) await watch(c.id, p);
  const old = profiles[0], target = profiles[5];
  for (const change of ["status = 'paused'", "funded = false", "status = 'unavailable'"]) {
    let open!: () => void, holds!: () => void;
    const gate = new Promise<void>((r) => (open = r)), held = new Promise<void>((r) => (holds = r));
    // The change is made and not yet committed: the swap has to wait for it, not read the store as it was.
    const changing = sql.begin(async (tx) => { await tx.unsafe(`UPDATE watch_profiles SET ${change} WHERE id = '${target}'`); holds(); await gate; });
    await held;
    const swap = watch(c.id, target, old);
    assert.equal(await Promise.race([swap, new Promise((r) => setTimeout(() => r("waits"), 400))]), "waits", change);
    open();
    await changing;
    assert.equal(await swap, "not-available", change);
    const mine = await watched(c.id);
    assert.ok(mine.length === 5 && mine.includes(old) && !mine.includes(target), change);
    await sql`UPDATE watch_profiles SET status = 'active', funded = true WHERE id = ${target}`;
  }
  // And the other way round: a swap that got there first is kept, and the pause waits for it.
  assert.equal(await watch(c.id, target, old), "watching");
  assert.deepEqual([(await watched(c.id)).length, (await watched(c.id)).includes(old)], [5, false]);
  await c.leave();
});

test("a removal approved while a swap to the store waits: the swap is refused and the old place is kept; a request that only waits stops nothing", { skip }, async () => {
  const c = await person("removal");
  for (const p of profiles.slice(0, 5)) await watch(c.id, p);
  const old = profiles[0], target = profiles[6];
  const [{ host }] = await sql`SELECT s.host FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE p.id = ${target}`;
  const [request] = await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@studio.test', ${`https://www.${host}/`}, 'please') RETURNING id`;
  // The request waits, then the owner is verified, then an admin says no: the store can be chosen each time.
  for (const status of ["pending", "verified", "rejected"]) {
    await sql`UPDATE takedown_requests SET status = ${status} WHERE id = ${request.id}`;
    assert.equal(await watch(c.id, target, old), "watching", status);
    assert.equal(await watch(c.id, old, target), "watching", `${status}, and back`);
  }
  // An admin approves it, and has not committed yet: the swap waits for the answer instead of reading the store as it was.
  let open!: () => void, holds!: () => void;
  const gate = new Promise<void>((r) => (open = r)), held = new Promise<void>((r) => (holds = r));
  const approving = sql.begin(async (tx) => { await tx`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id}`; holds(); await gate; });
  await held;
  const swap = watch(c.id, target, old);
  assert.equal(await Promise.race([swap, new Promise((r) => setTimeout(() => r("waits"), 400))]), "waits");
  open();
  await approving;
  assert.equal(await swap, "not-available");
  let mine = await watched(c.id);
  assert.ok(mine.length === 5 && mine.includes(old) && !mine.includes(target), "the old place is kept");
  // Asked again, at once and many times: a removed store is never taken, and never put back.
  const said = await many(AT_ONCE, () => watch(c.id, target, old));
  assert.ok(said.every((r) => r === "not-available"), said.join());
  mine = await watched(c.id);
  assert.ok(mine.length === 5 && mine.includes(old) && !mine.includes(target));

  // The other way round: the swap got there first, so the approval waits for it. The store is then removed for
  // everyone, the account still holds the place it chose, and nothing brings the store back.
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE id = ${request.id}`;
  let open2!: () => void, holds2!: () => void;
  const gate2 = new Promise<void>((r) => (open2 = r)), held2 = new Promise<void>((r) => (holds2 = r));
  const swapping = sql.begin(async (tx) => {
    const [r] = await tx`SELECT set_watch(${c.id}, ${target}, 'increase-paid-subscriptions', 5, ${old}) AS r`;
    holds2(); await gate2; return r.r as string;
  });
  await held2;
  const approval = sql`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id} RETURNING id`.then(() => "approved");
  assert.equal(await Promise.race([approval, new Promise((r) => setTimeout(() => r("waits"), 400))]), "waits");
  open2();
  assert.equal(await swapping, "watching");
  assert.equal(await approval, "approved");
  assert.equal((await sql`SELECT watch_allowed(site_id) AS ok FROM watch_profiles WHERE id = ${target}`)[0].ok, false);
  assert.equal(await watch(c.id, old), "full", "the place is still taken by the removed store until the account lets it go");
  await sql`DELETE FROM takedown_requests WHERE id = ${request.id}`;
  await c.leave();
});

test("one store admitted eight times at once is one profile, and the last place asked for by two stores goes to one", { skip }, async () => {
  const taken = async () => (await sql`SELECT count(*)::int AS n FROM watch_profiles WHERE funded AND status IN ('new', 'active')`)[0].n as number;
  const start = await taken();
  // The same store, written eight ways, by eight runs at the same moment, with room for all of them.
  const ways = ["once.example", "www.once.example", "https://once.example/", "HTTPS://WWW.ONCE.EXAMPLE", "http://once.example/?a=1", "once.example/", "https://www.once.example/#top", " once.example "];
  const runs = await many(AT_ONCE, (i) => admitStores(sql, [{ store: ways[i], market: "IE" }], { cap: start + 8, apply: true }));
  assert.deepEqual(runs.map((r) => r.rows[0].outcome).sort(), ["admitted", ...Array(7).fill("already")]);
  assert.equal(new Set(runs.map((r) => r.rows[0].profileId)).size, 1);
  assert.deepEqual([(await sql`SELECT count(*)::int AS n FROM sites WHERE host LIKE '%once.example'`)[0].n, await taken()], [1, start + 1]);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_admissions WHERE host = 'once.example'`)[0].n, 1, "one decision is on record");
  // One place left and eight different stores after it: one gets it, whoever asks.
  for (let round = 0; round < 3; round++) {
    const cap = (await taken()) + 1;
    const said = await many(AT_ONCE, (i) => admitStores(sql, [{ store: `last${round}-${i}.example`, market: "IE" }], { cap, apply: true }));
    assert.deepEqual(said.map((r) => r.rows[0].outcome).sort(), ["admitted", ...Array(7).fill("full")], `round ${round}`);
    assert.equal(await taken(), cap);
  }
  // A paused store and a new one both want the one free place: one of them.
  const [{ id: paused }] = await sql`SELECT p.id FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'once.example'`;
  await pauseProfile(sql, paused, { by: null, reason: "To make room" });
  const cap = (await taken()) + 1;
  const [back, fresh] = await Promise.all([resumeProfile(sql, paused, { cap, by: null, reason: "Back again" }), admitStores(sql, [{ store: "rival.example", market: "IE" }], { cap, apply: true })]);
  assert.ok(["resumed full", "full admitted"].includes(`${back.outcome} ${fresh.rows[0].outcome}`), `${back.outcome} ${fresh.rows[0].outcome}`);
  assert.equal(await taken(), cap);
  // Leave the stores the other tests count as they were.
  await sql`DELETE FROM sites WHERE host LIKE '%once.example' OR host LIKE 'last%' OR host = 'rival.example'`;
  assert.equal(await taken(), start);
});

test("two accounts save one store eight ways at once, and four runs look at it at once: one candidate, one profile, one place, one check", { skip }, async () => {
  const [a, b] = [await person("asks-a"), await person("asks-b")];
  const taken = async () => (await sql`SELECT count(*)::int AS n FROM watch_profiles WHERE funded AND status IN ('new', 'active')`)[0].n as number;
  const start = await taken();
  const ways = ["asked.example", "www.asked.example", "https://asked.example/", "HTTPS://WWW.ASKED.EXAMPLE", "http://asked.example/?a=1", "asked.example/", "https://www.asked.example/#top", " asked.example "];
  const saved = await many(AT_ONCE, (i) => saveRequest(sql, i % 2 ? a.id : b.id, ways[i]));
  assert.ok(saved.every((s) => s.outcome === "requested"), saved.map((s) => s.outcome).join());
  const rows = async (q: string) => (await sql.unsafe(q))[0].n as number;
  assert.deepEqual([await rows("SELECT count(*)::int AS n FROM watch_candidates WHERE host = 'asked.example'"), await rows("SELECT count(*)::int AS n FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE c.host = 'asked.example'")], [1, 2]);
  // Four background runs at the same moment, with one place left for it.
  const now = new Date(`${WEEK}T10:00:00.000Z`);
  const runs = await many(4, () => workRequests(sql, { cap: start + 1, now }));
  assert.deepEqual([runs.reduce((n, r) => n + r.admitted, 0), runs.reduce((n, r) => n + r.held, 0)], [1, 0]);
  const [made] = await sql`SELECT p.id FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'asked.example'`;
  assert.deepEqual([await rows("SELECT count(*)::int AS n FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'asked.example'"), await taken(),
    await rows(`SELECT count(*)::int AS n FROM watch_checks WHERE profile_id = '${made.id}'`), await rows("SELECT count(*)::int AS n FROM watch_admissions WHERE host = 'asked.example'")], [1, start + 1, 1, 1]);
  // Two other storefronts, one place between them, four runs: one is admitted and the other waits.
  await saveRequest(sql, a.id, "second.example"); await saveRequest(sql, b.id, "third.example");
  const more = await many(4, () => workRequests(sql, { cap: start + 2, now }));
  assert.equal(more.reduce((n, r) => n + r.admitted, 0), 1);
  assert.equal(await taken(), start + 2);
  assert.deepEqual((await sql`SELECT state FROM watch_candidates WHERE host IN ('second.example', 'third.example') ORDER BY state`).map((c) => c.state), ["admitted", "waiting"]);
  // Leave the stores and the week's checks the other tests count as they were.
  await sql`DELETE FROM watch_candidates WHERE host IN ('asked.example', 'second.example', 'third.example')`;
  await sql`DELETE FROM sites WHERE host IN ('asked.example', 'second.example', 'third.example')`;
  assert.equal(await taken(), start);
  await a.leave(); await b.leave();
});

test("a removal approved while saves of the store wait: each save answers unavailable and writes nothing; a save that got there first is kept, and the approval waits for it", { skip }, async () => {
  const [a, b] = [await person("leaving-a"), await person("leaving-b")];
  const rows = async () => (await sql`SELECT (SELECT count(*)::int FROM watch_candidates WHERE host LIKE '%leaving.example') AS candidates,
    (SELECT count(*)::int FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE c.host LIKE '%leaving.example') AS requests,
    (SELECT count(*)::int FROM sites WHERE host LIKE '%leaving.example') AS sites`)[0];
  const [request] = await sql`INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@studio.test', 'https://www.leaving.example/', 'please') RETURNING id`;
  // While the request only waits, the store can be asked for, and the lookup says nothing against it.
  assert.equal((await sql`SELECT watch_unavailable('leaving.example') AS gone`)[0].gone, false);
  // An admin approves it, and has not committed yet. Six saves arrive at that instant, for the store and for a shop
  // on a subdomain of it: they wait for the answer instead of reading the store as it was.
  let open!: () => void, holds!: () => void;
  const gate = new Promise<void>((r) => (open = r)), held = new Promise<void>((r) => (holds = r));
  const approving = sql.begin(async (tx) => { await tx`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id}`; holds(); await gate; });
  await held;
  const saves = many(6, (i) => saveRequest(sql, i % 2 ? a.id : b.id, i % 3 ? "leaving.example" : "https://shop.leaving.example/"));
  assert.equal(await Promise.race([saves.then(() => "answered"), new Promise((r) => setTimeout(() => r("waits"), 400))]), "waits");
  open();
  await approving;
  const said = await saves;
  assert.ok(said.every((s) => s.outcome === "unavailable"), said.map((s) => s.outcome).join());
  assert.deepEqual({ ...(await rows()) }, { candidates: 0, requests: 0, sites: 0 }, "zero writes");
  // Asked again, at once and many times: nothing is ever written for a removed store.
  const again = await many(AT_ONCE, (i) => saveRequest(sql, i % 2 ? a.id : b.id, "www.leaving.example"));
  assert.ok(again.every((s) => s.outcome === "unavailable"), again.map((s) => s.outcome).join());
  assert.deepEqual({ ...(await rows()) }, { candidates: 0, requests: 0, sites: 0 });

  // The other way round: the save got there first, so the approval waits for it. The request is then one for a
  // removed store: the account reads unavailable, and the next run ends it once, however many runs there are.
  await sql`UPDATE takedown_requests SET status = 'rejected' WHERE id = ${request.id}`;
  let open2!: () => void, holds2!: () => void;
  const gate2 = new Promise<void>((r) => (open2 = r)), held2 = new Promise<void>((r) => (holds2 = r));
  const saving = sql.begin(async (tx) => {
    const [r] = await tx`SELECT request_watch(${a.id}, 'leaving.example', 'leaving.example', '/', 'IE', 'desktop', 1, 'increase-paid-subscriptions', 20) AS r`;
    holds2(); await gate2; return r.r as string;
  });
  await held2;
  const approval = sql`UPDATE takedown_requests SET status = 'approved' WHERE id = ${request.id} RETURNING id`.then(() => "approved");
  assert.equal(await Promise.race([approval, new Promise((r) => setTimeout(() => r("waits"), 400))]), "waits");
  open2();
  assert.equal(await saving, "requested");
  assert.equal(await approval, "approved");
  assert.deepEqual({ ...(await rows()) }, { candidates: 1, requests: 1, sites: 0 });
  assert.equal((await sql`SELECT watch_unavailable('leaving.example') AS gone`)[0].gone, true);
  const runs = await many(4, () => workRequests(sql, { cap: 0, now: new Date(`${WEEK}T10:00:00.000Z`) }));
  assert.equal(runs.reduce((n, r) => n + r.ended, 0), 1);
  assert.deepEqual((await sql`SELECT r.state, r.decline_reason FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE c.host = 'leaving.example'`).map((r) => [r.state, r.decline_reason]), [["unavailable", null]]);
  assert.equal((await rows()).sites, 0, "nothing was queued for a visit");
  await sql`DELETE FROM watch_candidates WHERE host = 'leaving.example'`;
  await sql`DELETE FROM takedown_requests WHERE id = ${request.id}`;
  await a.leave(); await b.leave();
});

test("eight runs at once make one check a store, and no two take the same one", { skip }, async () => {
  const queued = await many(AT_ONCE, () => queueWeek(sql, WEEK, 100));
  assert.equal(queued.reduce((a, b) => a + b, 0), profiles.length);
  const taken = (await many(profiles.length + 4, () => claim(sql, WEEK))).filter((c) => c !== null);
  assert.ok(taken.length > 0);
  assert.equal(new Set(taken.map((c) => c.id)).size, taken.length);
  const [{ n, twice }] = await sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE attempts > 1)::int AS twice FROM watch_checks`;
  assert.deepEqual([n, twice], [profiles.length, 0]);
});

test("the week published four times at once: its list is frozen once, and there is one issue an account", { skip }, async () => {
  await watch(users[1], profiles[0]);
  await sql`UPDATE watch_selections SET started_at = '2026-12-01'`;
  const runs = await many(4, () => publishWeek(sql, WEEK, new Date("2026-12-16T10:00:00Z")));
  assert.equal(runs.filter((r) => r.frozen).length, 1, "one run froze the list");
  assert.equal(runs.reduce((a, r) => a + r.made, 0), 2);
  assert.ok(runs.every((r) => r.accounts === 2));
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_issues`)[0].n, 2);
  assert.equal((await sql`SELECT count(*)::int AS n FROM watch_weeks`)[0].n, 1);
});

test("a watch and a stop for one store at the same moment: the new stretch starts where the last one ended, and a cutoff in between freezes the store once (migration 70)", { skip }, async () => {
  const c = await person("watch-and-stop");
  await sql`UPDATE users SET watch_pilot = true WHERE id = ${c.id}`;
  const p = profiles[11];
  try {
    assert.equal(await watch(c.id, p), "watching");
    // The watch begins first, so its now() is the earlier one, and waits; the stop begins after it and commits first.
    let go!: () => void, began!: () => void;
    const gate = new Promise<void>((r) => (go = r)), inside = new Promise<void>((r) => (began = r));
    const again = sql.begin(async (tx) => {
      await tx`SELECT now()`;
      began();
      await gate;
      return (await tx`SELECT set_watch(${c.id}, ${p}, 'increase-paid-subscriptions', 5, NULL) AS r`)[0].r as string;
    });
    await inside;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal((await sql`SELECT stop_watch(${c.id}, ${p}) AS r`)[0].r, true);
    go();
    assert.equal(await again, "watching");
    const spans = await sql`SELECT started_at, ended_at FROM watch_selection_spans WHERE user_id = ${c.id} AND profile_id = ${p} ORDER BY started_at, ended_at NULLS LAST`;
    assert.equal(spans.length, 2);
    const [{ since }] = await sql`SELECT started_at AS since FROM watch_selections WHERE user_id = ${c.id} AND profile_id = ${p}`;

    // Moved together, so a cutoff falls on the instant the stop ended the first stretch: the store is in that week once.
    // With an overlap it is in it twice, and freezing the week stops with a duplicate key.
    const week = "2030-01-07", cutoff = "2030-01-14T00:00:00Z";
    await sql`UPDATE watch_selection_spans h SET started_at = h.started_at - d.shift, ended_at = h.ended_at - d.shift, watched_since = h.watched_since - d.shift
      FROM (SELECT max(ended_at) - ${cutoff}::timestamptz AS shift FROM watch_selection_spans WHERE user_id = ${c.id} AND profile_id = ${p}) d
      WHERE h.user_id = ${c.id} AND h.profile_id = ${p}`;
    await freezeWeek(sql, week, new Date("2030-01-15T00:00:00Z"));
    assert.equal((await sql`SELECT count(*)::int AS n FROM watch_week_selections WHERE week = ${week}::date AND user_id = ${c.id} AND profile_id = ${p}`)[0].n, 1);
    assert.ok(spans[1].started_at >= spans[0].ended_at, `the new stretch starts at ${spans[1].started_at.toISOString()}, before the last one ended at ${spans[0].ended_at.toISOString()}`);
    assert.ok(since >= spans[0].ended_at, "and the selection says the same, for the export");
  } finally { await c.leave(); }
});
