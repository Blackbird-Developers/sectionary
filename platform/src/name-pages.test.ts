// npm test (platform): what a page is called when its address does not say (name-pages.ts, migration 0052), on a
// throwaway Postgres with every migration. Claude is a stand-in: nothing is sent.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { startLocalDb } from "./local-db.ts";
import { CHOICES, claudeAsks, corrections, namePages, pagesToName, parseArgs, promptFor, SYSTEM, type Ask, type PageInput } from "./name-pages.ts";

type Local = Awaited<ReturnType<typeof startLocalDb>>;
let local: Local, sql: postgres.Sql;
before(async () => { local = await startLocalDb(); sql = postgres(local.url, { max: 1, prepare: false, onnotice: () => {} }); });
after(async () => { await sql?.end(); await local?.stop(); });

const quiet = { log: () => {}, model: "stand-in" };
async function site(host: string): Promise<string> {
  return (await sql`INSERT INTO sites (host, origin) VALUES (${host}, ${`https://${host}`}) RETURNING id`)[0].id as string;
}
/** A page with one capture: what the importer writes, the manifest's facts waiting in `incoming`. */
async function page(siteId: string, url: string, o: { type?: string; title?: string; status?: string; blocks?: [string, string | null, string][]; at?: string } = {}) {
  const type = o.type ?? "other";
  const [p] = await sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${siteId}, ${url}, ${type}, ${url.slice(-40)}) RETURNING id, match_key`;
  const [c] = await sql`INSERT INTO captures (page_id, captured_at, review_status, incoming) VALUES (${p.id}, ${o.at ?? "2026-12-15T10:00:00Z"}, 'pending', ${sql.json({ page: { type, title: o.title ?? null } })}) RETURNING id`;
  let i = 0;
  for (const [hint, headline, text] of o.blocks ?? [["hero", "A headline", "Some words"]]) {
    for (const viewport of ["desktop", "mobile"]) await sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, headline, top, height, width, text, text_length, buttons, images, videos, background)
      VALUES (${c.id}, ${`${viewport}${i}`}, ${i}, ${viewport}, ${hint}, ${headline}, ${i * 300}, 300, 1280, ${text}, ${text.length}, 1, 2, 0, '#fff')`;
    i++;
  }
  if (o.status) await sql`SELECT set_capture_status(${c.id}::uuid, ${o.status}::text, 'test', NULL, NULL)`;
  return { id: p.id as string, key: p.match_key as string, capture: c.id as string };
}
const person = (siteId: string, key: string, name: string, was: string | null = null) => sql`INSERT INTO page_names (site_id, match_key, name, source, was, was_source, set_by)
  VALUES (${siteId}, ${key}, ${name}, 'person', ${was}, ${was ? "ai" : null}, 'ben@example.com') ON CONFLICT (site_id, match_key) DO UPDATE SET name = excluded.name, source = 'person', was = excluded.was`;
const named = async (siteId: string) => Object.fromEntries((await sql`SELECT match_key, name || ' ' || source AS said FROM page_names WHERE site_id = ${siteId}`).map((r) => [r.match_key, r.said]));

test("only the pages nothing names yet are asked about, each once, and a person's name is never touched", async () => {
  const id = await site("names.test");
  await page(id, "https://names.test/", { type: "home" });
  await page(id, "https://names.test/about-us");
  await page(id, "https://names.test/pages/x1", { type: "page", title: "Shipping & Returns | Names" });
  const radar = await page(id, "https://names.test/health-radar", { status: "approved" });
  await page(id, "https://names.test/pages/beef", { type: "page" });
  const mine = await page(id, "https://names.test/pages/mine", { type: "page" });
  await page(id, "https://names.test/pages/odd", { type: "page" });
  await page(id, "https://names.test/pages/gone", { type: "page", status: "rejected" });
  await person(id, mine.key, "quiz");

  const asked: string[] = [];
  const ask: Ask = async (p) => {
    asked.push(p.path);
    if (p.path === "/pages/odd") return { name: "other", usage: { input: 10, output: 2 } };
    return { name: p.path === "/health-radar" ? "landing" : "product", usage: { input: 10, output: 2 } };
  };
  const changes = async () => Number((await sql`SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS n FROM content_changes`)[0].n);
  const before = await changes();
  const c = await namePages(sql, { ...quiet, ask });
  assert.deepEqual(asked.sort(), ["/health-radar", "/pages/beef", "/pages/odd"]);
  assert.deepEqual([c.need, c.named, c.unsure, c.failed, c.inputTokens], [3, 2, 1, 0, 30]);
  assert.deepEqual(await named(id), { "/health-radar": "landing ai", "/pages/beef": "product ai", "/pages/odd": "other ai", "/pages/mine": "quiz person" });
  assert.ok(await changes() > before, "a page users see was named: the app's servers drop what they kept");

  // Again: nothing left to ask, until told to ask again, and then still not about the page a person named.
  asked.length = 0;
  assert.equal((await namePages(sql, { ...quiet, ask })).need, 0);
  await namePages(sql, { ...quiet, ask, again: true, hosts: ["names.test"] });
  assert.equal(asked.length, 3);
  assert.ok(!asked.includes("/pages/mine"));
  assert.equal((await pagesToName(sql, { again: true, hosts: ["another.test"] })).length, 0);
  assert.equal(radar.key, "/health-radar");
});

test("a person who names the page while Claude reads it keeps their name", async () => {
  const id = await site("race.test");
  const p = await page(id, "https://race.test/pages/z", { type: "page" });
  const c = await namePages(sql, { ...quiet, hosts: ["race.test"], ask: async () => { await person(id, p.key, "bundle"); return { name: "landing", usage: { input: 1, output: 1 } }; } });
  assert.deepEqual(await named(id), { "/pages/z": "bundle person" });
  assert.equal(c.named, 0);
});

test("one that fails is asked about next time, and the limit leaves the rest", async () => {
  const id = await site("fails.test");
  for (const x of ["a1", "a2", "a3"]) await page(id, `https://fails.test/pages/${x}`, { type: "page" });
  const c = await namePages(sql, { ...quiet, hosts: ["fails.test"], limit: 2, ask: async () => { throw new Error("busy"); } });
  assert.deepEqual([c.failed, c.left, c.named], [2, 1, 0]);
  assert.equal((await pagesToName(sql, { hosts: ["fails.test"] })).length, 3);
});

test("what is sent: one width, no customer's words, the newest capture, and people's names as examples, corrections first", async () => {
  const id = await site("sent.test");
  await page(id, "https://sent.test/pages/q", { type: "page", title: "Q", blocks: [["hero", "Sleep better", "Try it tonight"], ["product-reviews", "Jane loved it", "Jane D. says it changed her life"]] });
  const known = await page(id, "https://sent.test/pages/k", { type: "page", title: "K page" });
  const fixed = await page(id, "https://sent.test/pages/f", { type: "page", title: "F page" });
  await person(id, fixed.key, "landing", "product");
  await person(id, known.key, "reviews");
  const examples = (await corrections(sql)).filter((x) => x.host === "sent.test");
  assert.deepEqual(examples.map((x) => [x.path, x.name, x.was]), [["/pages/f", "landing", "product"], ["/pages/k", "reviews", null]]);
  const [q] = await pagesToName(sql, { hosts: ["sent.test"] });
  assert.equal(q.blocks.length, 2);
  const sent = promptFor(q, examples);
  assert.match(sent, /"title":"F page","name":"landing","notThis":"product"/);
  assert.match(sent, /1\. hero \| "Sleep better" \| 1 buttons, 2 images, 0 videos \| "Try it tonight"/);
  assert.doesNotMatch(sent, /Jane/);
  assert.ok(SYSTEM.includes("- landing: Landing page, ") && !(CHOICES as string[]).includes("home"));
});

test("claudeAsks reads the answer, takes a refusal as not knowing, and throws on anything else", async () => {
  const input: PageInput = { host: "a.com", path: "/x", title: null, blocks: [] };
  const client = (stop: string, text: string, seen: { body?: Record<string, unknown> } = {}) => ({ messages: { create: async (body: Record<string, unknown>) => {
    seen.body = body;
    return { stop_reason: stop, usage: { input_tokens: 5, output_tokens: 1 }, content: text ? [{ type: "text", text }] : [] };
  } } }) as never;
  const seen: { body?: Record<string, unknown> } = {};
  assert.deepEqual(await claudeAsks(client("end_turn", '{"name":"quiz"}', seen), "claude-sonnet-5-5")(input, []), { name: "quiz", usage: { input: 5, output: 1 } });
  assert.equal(seen.body?.model, "claude-sonnet-5-5");
  assert.equal((await claudeAsks(client("refusal", ""), "m")(input, [])).name, "other");
  await assert.rejects(claudeAsks(client("end_turn", '{"name":"nonsense"}'), "m")(input, []), /no name in the answer/);
  await assert.rejects(claudeAsks(client("max_tokens", "{"), "m")(input, []), /max_tokens/);
});

test("the database keeps only names of the right shape, and they go with their store", async () => {
  const id = await site("shape.test");
  await assert.rejects(person(id, "/x", "Not A Name"), /page_names_name_check/);
  await person(id, "/x", "landing");
  await sql`DELETE FROM sites WHERE id = ${id}`;
  assert.equal((await sql`SELECT count(*)::int AS n FROM page_names WHERE site_id = ${id}`)[0].n, 0);
});

test("parseArgs", () => {
  assert.deepEqual(parseArgs(["--host", "https://Oura.com/x, b.com", "--limit=5", "--dry-run"]), { hosts: ["oura.com", "b.com"], limit: 5, again: false, dryRun: true });
  assert.throws(() => parseArgs(["--hosts"]), /Unknown option/);
  assert.throws(() => parseArgs(["--limit", "x"]), /whole number/);
});
