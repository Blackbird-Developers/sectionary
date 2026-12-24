// Competitor Watch never writes to the library or to Incoming (BLIMP-92): three weeks of the schedule, with a first
// check, a change staff approve, a look that fails all three tries, and the publishing at each cutoff, leave every
// table that is not Watch's exactly as it was, row for row. The library here is one store's home page with an
// approved capture and a block, and a newer capture of it that still waits in Incoming.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { startLocalDb, type LocalDb } from "./local-db.ts";
import { LookError, type Claimed, type Look } from "./watch-run.ts";
import { publishRun, wakeup, weeklyRun, type Alert, type AlertLog } from "./watch-schedule.ts";
import type { Observation, SeenSection } from "../../web/src/server/watch-compare.ts";
import { decideCheck } from "../../web/src/server/watch-review.ts";

const ENV = { WATCH_SCHEDULE: "on", WATCH_PUBLISH: "on" };
const WEEKS = ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"];
const section = (headline: string, button: string): SeenSection => ({ type: "image-banner", headline, text: `${headline} Loose leaf, sealed the week it ships. ${button}`, button });

let local: LocalDb, sql: postgres.Sql;
const realNow = Date.now;
let t = Date.parse(`${WEEKS[0]}T00:00:00Z`);
before(async () => {
  Date.now = () => t;
  local = await startLocalDb();
  sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} });
});
after(async () => {
  Date.now = realNow;
  await sql?.end();
  await local?.stop();
});

/** Every row of every table outside Watch, as text, one digest a table. */
async function outsideWatch(): Promise<Record<string, string>> {
  const tables = await sql`SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT LIKE 'watch\\_%' ORDER BY table_name`;
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    const [r] = await sql.unsafe(`SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS digest FROM public."${name}" t`);
    out[name as string] = `${r.n} rows ${r.digest}`;
  }
  return out;
}

test("three weeks of Watch leave the library and Incoming as they were, row for row", async () => {
  // The library: a store's home page, its approved capture with a block, and a newer capture waiting in Incoming.
  const [site] = await sql`INSERT INTO sites (host, origin, brand) VALUES ('tea.example', 'https://tea.example', 'Tea') RETURNING id`;
  const [page] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${site.id}, 'https://tea.example/', 'home', 'home') RETURNING id`;
  const [shown] = await sql`INSERT INTO captures (page_id, captured_at, review_status, desktop, mobile)
    VALUES (${page.id}, now() - interval '20 days', 'approved', ${sql.json({ fullHeight: 4000 })}, ${sql.json({ fullHeight: 6000 })}) RETURNING id`;
  await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, element_id, top, height, width, text, text_length, buttons, images, videos, background)
    VALUES (${shown.id}, 'b0', 0, 'desktop', 'hero', 'hero', 0, 520, 1440, 'Good tea, every month', 21, 1, 1, 0, '#fff')`;
  const [waiting] = await sql`INSERT INTO captures (page_id, captured_at, review_status) VALUES (${page.id}, now() - interval '2 days', 'pending') RETURNING id`;
  // Watch: the same store, checked weekly, and an account in the pilot watching it.
  await sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${site.id}, 'https://tea.example/', 'IE', true, 'active')`;
  const id = randomUUID();
  await sql`INSERT INTO auth.users (id) VALUES (${id})`;
  await sql`INSERT INTO users (id, email, plan, trial_ends_at, watch_pilot) VALUES (${id}, 'ana@studio.test', 'pro', now() - interval '1 day', true)`;
  const [{ r }] = await sql`SELECT set_watch(${id}, p.id, 'increase-paid-subscriptions', 5) AS r FROM watch_profiles p WHERE p.site_id = ${site.id}`;
  assert.equal(r, "watching");

  const before = await outsideWatch();

  // The look: week 1 the page, week 2 its button reworded, week 3 a page that never answers.
  let answer: SeenSection[] | "timeout" = [section("Good tea, every month", "Start a box")];
  const look: Look = async (c: Claimed) => {
    if (answer === "timeout") throw new LookError("timeout");
    return { url: c.url, market: c.market, viewport: c.viewport, settingsVersion: c.settingsVersion, observedAt: new Date(Date.now()).toISOString(), sections: answer } satisfies Observation;
  };
  const raised: Alert[] = [];
  const alerts: AlertLog = {
    raise: async (a: Alert) => { if (raised.some((x) => x.key === a.key)) return false; raised.push(a); return true; },
    read: async () => raised,
  };
  const at = (iso: string) => { t = Date.parse(iso); };
  const deps = () => ({ sql, look, alerts, env: ENV, now: () => new Date(t), log: () => {} });
  const pending = async (week: string) => sql`SELECT c.id, coalesce(array_agg(f.id) FILTER (WHERE f.id IS NOT NULL), '{}') AS findings
    FROM watch_checks c LEFT JOIN watch_findings f ON f.check_id = c.id WHERE c.week = ${week}::date AND c.state = 'in-review' GROUP BY c.id`;
  const approveWeek = async (week: string) => {
    for (const c of await pending(week)) {
      await decideCheck(sql, c.id as string, null, { approve: true, reason: "Seen", findings: (c.findings as string[]).map((f) => ({ id: f, decision: "approve" as const, reason: "Seen on both pages" })) });
    }
  };

  at(`${WEEKS[0]}T06:00:00Z`); await weeklyRun(deps());
  await approveWeek(WEEKS[0]);
  answer = [section("Good tea, every month", "Choose your tea")];
  at(`${WEEKS[1]}T00:00:00Z`); await publishRun(deps());
  at(`${WEEKS[1]}T06:00:00Z`); await weeklyRun(deps());
  const week2 = await pending(WEEKS[1]);
  assert.equal(week2.length, 1);
  assert.equal((week2[0].findings as string[]).length, 1, "the reworded button is one change");
  await approveWeek(WEEKS[1]);
  answer = "timeout";
  at(`${WEEKS[2]}T00:00:00Z`); await publishRun(deps());
  for (const time of ["06:00", "06:35", "07:10"]) { at(`${WEEKS[2]}T${time}:00Z`); await (time === "06:00" ? weeklyRun(deps()) : wakeup(deps())); }
  at(`${WEEKS[3]}T00:00:00Z`); await publishRun(deps());

  // Watch did its work...
  const states = (await sql`SELECT week::text AS week, state FROM watch_checks ORDER BY week`).map((c) => `${c.week} ${c.state}`);
  assert.deepEqual(states, [`${WEEKS[0]} approved`, `${WEEKS[1]} approved`, `${WEEKS[2]} missed`]);
  const [{ n: issues }] = await sql`SELECT count(*)::int AS n FROM watch_issues WHERE user_id = ${id}`;
  assert.equal(issues, 3, "one issue a week");
  // ...and wrote nothing outside its own tables: the library, Incoming and everything else are as they were.
  assert.deepEqual(await outsideWatch(), before);
  const captures = (await sql`SELECT id, review_status FROM captures ORDER BY captured_at`).map((c) => `${c.id === shown.id ? "shown" : c.id === waiting.id ? "waiting" : c.id} ${c.review_status}`);
  assert.deepEqual(captures, ["shown approved", "waiting pending"], "the capture in Incoming still waits");
});
