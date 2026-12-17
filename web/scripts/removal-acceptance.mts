// Store removal requests (migration 47, docs/STORE-REMOVAL.md, RM-02 and RM-03), deterministic:
//
//   npm run removal:acceptance          # from web/
//
// A throwaway Postgres (PGlite, platform/src/local-db.ts) with every migration and the fixture manifests, all
// approved. The server modules and route handlers are called in process:
//
//  1. before: a store shows on the wall, in search, on its store page, in the store lists, in a block's own page, on a
//     board, in Flows and through the MCP;
//  2. a request from the form, written AS THE APP'S ROLE, hides it from every one of those at once, with no staff
//     action, cached answers included; the reply is sent with a confirm link and the robots.txt line;
//  3. confirming from an address at the store's own domain verifies the request; from another address it only
//     confirms the address; a wrong token changes nothing;
//  4. an A/B-only request hides nothing;
//  5. rejecting the request shows the store again everywhere;
//  6. remove-store (migration 48), as the app's role: a failed file delete stops it with the rows kept; then every
//     file goes but one shared with another store, the CDN is told, every table is searched for the host and finds
//     it only on the block list and in the requests and record, boards still open and say what went, the requester
//     is told, and a second run changes nothing;
//  7. the queue: the clock warns once at 24 hours and closes requests unverified after 14 days; staff verify,
//     close, block and lift; the robots.txt check refuses private addresses.
// Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");

const local = await startLocalDb();
Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1" });

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const q = async <T = Record<string, unknown>,>(sql: string, params: unknown[] = []) => (await local.db.query<T>(sql, params)).rows;
// PGlite serves every connection from one session: SET ROLE here is the role the web pool's queries run as.
const asApp = async <T,>(work: () => Promise<T>): Promise<T> => {
  await local.db.query("SET ROLE sectionary_app");
  try { return await work(); } finally { await local.db.query("RESET ROLE"); }
};

type Sent = { to: string; subject: string; text: string; html: string };
const sent: Sent[] = [];
globalThis.blimpEmailTransport = async (e: Sent) => { sent.push(e); };

try {
  const env = { ...process.env };
  await run("npm", ["run", "-s", "import", "--", resolve(here, "../../fixtures/manifests")], { cwd: platform, env, shell: true, maxBuffer: 1 << 26 });
  await run("npx", ["tsx", "src/approve.ts", "--all", "--by", "test", "--apply"], { cwd: platform, env, shell: true, maxBuffer: 1 << 26 });

  const { database } = await import("@/server/db");
  const { checkContent } = await import("@/server/content-version");
  const { findBlocks, findStores, getStore, getBlock } = await import("@/server/mcp/data");
  const { searchBlocks } = await import("@/server/search");
  const { findBlockDetail } = await import("@/server/blocks");
  const { siteFlowOrder } = await import("@/server/sites");
  const { getBoard } = await import("@/server/boards");
  const { userById } = await import("@/server/accounts");
  const { submitRemoval, confirmRemoval } = await import("@/server/removal-requests");
  const wallRoute = await import("@/app/api/blocks/route");
  const storesRoute = await import("@/app/api/stores/route");
  const siteRoute = await import("@/app/api/sites/[host]/route");
  const sql = database();

  // The fixture store with the most blocks, and a word from one of its blocks to search for.
  const [{ host }] = await q<{ host: string }>(`SELECT s.host FROM sites s JOIN pages p ON p.site_id = s.id JOIN blocks b ON b.capture_id = p.live_capture_id
    GROUP BY s.host ORDER BY count(*) DESC, s.host LIMIT 1`);
  const [{ id: blockId }] = await q<{ id: string }>(`SELECT b.id FROM blocks b JOIN pages p ON p.live_capture_id = b.capture_id JOIN sites s ON s.id = p.site_id
    WHERE s.host = $1 ORDER BY b.id LIMIT 1`, [host]);
  const [{ word }] = await q<{ word: string }>(`SELECT lower(w) AS word FROM blocks b JOIN pages p ON p.live_capture_id = b.capture_id JOIN sites s ON s.id = p.site_id,
    regexp_split_to_table(b.text, '[^A-Za-z]+') w WHERE s.host = $1 AND length(w) >= 6 GROUP BY lower(w) ORDER BY count(*) DESC LIMIT 1`, [host]);
  const [{ id: userId }] = await q<{ id: string }>("INSERT INTO auth.users (id) VALUES (gen_random_uuid()) RETURNING id");
  await q("INSERT INTO users (id, email) VALUES ($1, 'ana@studio.test')", [userId]);
  const [{ id: boardId }] = await q<{ id: string }>("INSERT INTO boards (kind, name, share_slug, owner_id, created_by) VALUES ('folder', 'Mood', 's-mood', $1, $1) RETURNING id", [userId]);
  await q("INSERT INTO board_items (board_id, site_host, added_by) VALUES ($1, $2, $3)", [boardId, host, userId]);
  check(`fixture store ${host}, a block and the word "${word}"`, Boolean(host && blockId && word));

  const origin = "https://blimp.test";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- route handlers differ in their second argument
  const get = async (route: { GET: (r: Request, c: any) => Promise<Response> }, path: string, params?: Record<string, string>) => {
    const res = await route.GET(new Request(`${origin}${path}`), params ? { params: Promise.resolve(params) } : undefined);
    return { status: res.status, body: res.status === 200 ? await res.json() : null };
  };
  const shows = async () => {
    await checkContent(sql);
    const wall = await get(wallRoute, `/api/blocks?host=${host}&limit=50`);
    const searched = await searchBlocks(word, {}, 200, 0, false);
    const stores = await get(storesRoute, `/api/stores?q=${encodeURIComponent(host)}&limit=200`);
    const page = await get(siteRoute, `/api/sites/${host}`, { host });
    const mcpBlocks = await findBlocks({ filters: { host: [host] }, tags: {}, limit: 50, offset: 0, full: false, origin });
    const mcpStores = await findStores({ query: host, limit: 50, offset: 0 });
    const flows = await siteFlowOrder(sql);
    const board = await getBoard(boardId, { token: "", user: await userById(userId) });
    const [siteId] = (await q<{ id: string }>("SELECT id FROM sites WHERE host = $1", [host])).map((r) => r.id);
    return {
      wall: (wall.body?.items ?? []).length > 0,
      search: searched.items.some((b) => b.host === host),
      storeList: (stores.body?.items ?? []).some((s: { host: string }) => s.host === host),
      storePage: page.status === 200,
      blockPage: (await findBlockDetail(blockId, origin)) !== null,
      mcpBlocks: mcpBlocks.items.length > 0,
      mcpBlock: (await getBlock(blockId, origin)) !== null,
      mcpStores: mcpStores.items.some((s) => s.host === host),
      mcpStore: (await getStore(host, origin)) !== null,
      flows: flows.ids.includes(siteId),
      board: board.items.some((i) => i.kind === "site" && i.site?.host === host),
    };
  };
  const everywhere = (s: Record<string, boolean>) => Object.entries(s).filter(([, v]) => !v).map(([k]) => k);
  const nowhere = (s: Record<string, boolean>) => Object.entries(s).filter(([, v]) => v).map(([k]) => k);

  // ------------------------------------------------------------ 1. before
  const before = await shows();
  check("before: the store shows on every screen, API and MCP answer", everywhere(before).length === 0, `missing from ${everywhere(before).join(", ")}`);

  // ------------------------------------------------------------ 2. a request from the form
  const started = Date.now();
  const { submissionId, rows } = await asApp(() => submitRemoval({ email: "someone@gmail.test", host, others: ["eu-" + host], reason: "please", scope: "store" }, origin));
  const hidden = await shows();
  check("a request hides the store from all of them, with no staff action", nowhere(hidden).length === 0, `still in ${nowhere(hidden).join(", ")}`);
  check("within a minute", Date.now() - started < 60_000, `${Date.now() - started} ms`);
  const requests = await q<{ host: string; source: string; status: string; verify_token: string; email_token: string }>(
    "SELECT host, source, status, verify_token, email_token FROM takedown_requests WHERE submission_id = $1 ORDER BY host", [submissionId]);
  check("one pending row per domain, from the form", requests.length === 2 && requests.every((r) => r.source === "form" && r.status === "pending"));
  check("both domains are blocked", (await q("SELECT 1 FROM blocked_hosts WHERE host = ANY($1) AND lifted_at IS NULL", [[host, `eu-${host}`]])).length === 2);
  const reply = sent.at(-1);
  check("the reply goes to the requester with the confirm link and each robots.txt line",
    reply?.to === "someone@gmail.test" && reply.text.includes(`/bot/confirm?s=${submissionId}&t=`) && rows.every((r) => reply.text.includes(r.line)));

  // ------------------------------------------------------------ 3. confirming
  check("a wrong token changes nothing", (await confirmRemoval(submissionId, "wrong")).status === "invalid"
    && (await q("SELECT 1 FROM takedown_requests WHERE submission_id = $1 AND email_confirmed_at IS NOT NULL", [submissionId])).length === 0);
  const token = requests[0].email_token;
  const fromGmail = await asApp(() => confirmRemoval(submissionId, token));
  check("from another domain, confirming only confirms the address",
    fromGmail.status === "confirmed" && fromGmail.verified.length === 0
    && (await q("SELECT 1 FROM takedown_requests WHERE submission_id = $1 AND email_confirmed_at IS NOT NULL AND status = 'pending'", [submissionId])).length === 2);

  const own = await asApp(() => submitRemoval({ email: `owner@${host}`, host, others: [], reason: "", scope: "store" }, origin));
  const [{ email_token: ownToken }] = await q<{ email_token: string }>("SELECT email_token FROM takedown_requests WHERE submission_id = $1", [own.submissionId]);
  check("the reply to an address at the store's domain says confirming is enough", /confirming is all we need/.test(sent.at(-1)?.text ?? ""));
  const fromOwn = await asApp(() => confirmRemoval(own.submissionId, ownToken));
  check("from the store's own domain, confirming verifies the request",
    fromOwn.status === "confirmed" && fromOwn.verified.join() === host
    && (await q("SELECT 1 FROM takedown_requests WHERE submission_id = $1 AND status = 'verified' AND verified_via = 'email-domain'", [own.submissionId])).length === 1);
  check("confirming twice changes nothing", (await confirmRemoval(own.submissionId, ownToken)).status === "confirmed");

  // ------------------------------------------------------------ 4. A/B only
  const [{ host: other }] = await q<{ host: string }>("SELECT s.host FROM sites s JOIN pages p ON p.site_id = s.id WHERE p.live_capture_id IS NOT NULL AND s.host <> $1 ORDER BY s.host LIMIT 1", [host]);
  await asApp(() => submitRemoval({ email: `owner@${other}`, host: other, others: [], reason: "", scope: "ab" }, origin));
  check("an A/B-only request hides nothing", (await getStore(other, origin)) !== null);

  // ------------------------------------------------------------ 5. rejecting
  await asApp(() => q("UPDATE takedown_requests SET status = 'rejected' WHERE host_key(host) = host_key($1)", [host]));
  const back = await shows();
  check("rejecting every request for the store shows it again everywhere", everywhere(back).length === 0, `missing from ${everywhere(back).join(", ")}`);

  // ------------------------------------------------------------ 6. remove-store (migration 48)
  const { removeStore, previewRemoval, keyOfUrl } = await import("@/server/store-removal");
  const { removalQueue, verifyRequest, rejectRequest, blockHost, liftBlock, privateAddress } = await import("@/server/removal-queue");
  const { removalTick } = await import("@/server/removal-daily");
  const BASE = "https://cdn.blimp.test";

  // The bucket, in memory: every file the rows point at, files only under the store's folder, another store's files,
  // and one key the store shares with another store (written before keys carried the host, 3 Dec 2026).
  const bucket = new Set<string>();
  const invalidated: string[][] = [];
  let failDelete = false;
  globalThis.blimpRemovalStorage = {
    publicBase: BASE,
    async list(prefix) { return [...bucket].filter((k) => k.startsWith(prefix)); },
    async remove(keys) {
      if (failDelete) return { deleted: 0, errors: keys.slice(0, 1).map((key) => ({ key, message: "AccessDenied" })) };
      let deleted = 0;
      for (const k of keys) if (bucket.delete(k)) deleted++;
      return { deleted, errors: [] };
    },
    async invalidate(paths) { invalidated.push(paths); return `I${invalidated.length}`; },
  };
  const keyOf = (u: string) => keyOfUrl(u, BASE)!;
  const [other2] = await q<{ host: string; block: string }>(`SELECT s.host, b.id AS block FROM sites s JOIN pages p ON p.site_id = s.id JOIN blocks b ON b.capture_id = p.live_capture_id
    WHERE s.host NOT IN ($1, $2) ORDER BY s.host, b.id LIMIT 1`, [host, other]);
  await q(`UPDATE blocks SET image_key = $1 || '/' || ltrim(image_key, '/'), thumbnail_key = $1 || '/' || ltrim(thumbnail_key, '/') WHERE image_key NOT LIKE 'http%'`, [BASE]);
  await q(`UPDATE blocks SET image_key = $1 WHERE id = $2`, [`${BASE}/home/blocks/d-00-hero.webp`, blockId]);
  await q(`UPDATE blocks SET image_key = $1 WHERE id = $2`, [`${BASE}/home/blocks/d-00-hero.webp`, other2.block]);
  for (const r of await q<{ url: string }>("SELECT image_key AS url FROM blocks WHERE image_key IS NOT NULL UNION SELECT thumbnail_key FROM blocks WHERE thumbnail_key IS NOT NULL")) bucket.add(keyOf(r.url));
  for (const extra of [`${host}/home/images.json`, `${host}/home/20261208T105250406Z/full-desktop_0.webp`, `www.${host}/old/clip.mp4`]) bucket.add(extra);
  const otherKeys = [...bucket].filter((k) => k.startsWith(`${other2.host}/`));
  check("the bucket holds the store's files, its folder's extras and other stores' files", [...bucket].some((k) => k.startsWith(`${host}/`)) && otherKeys.length > 0);

  // Something in every table that can hold the store.
  const [{ id: anaLibrary }] = await q<{ id: string }>("INSERT INTO boards (kind, name, share_slug, owner_id, created_by) VALUES ('library', 'Saved', 's-lib', $1, $1) RETURNING id", [userId]);
  await q("INSERT INTO board_items (board_id, block_id, added_by) SELECT $1, b.id, $2 FROM blocks b JOIN pages p ON p.live_capture_id = b.capture_id JOIN sites s ON s.id = p.site_id WHERE s.host = $3 LIMIT 1", [anaLibrary, userId, host]);
  await q("INSERT INTO store_follows (user_id, site_id) SELECT $1, id FROM sites WHERE host = $2", [userId, host]);
  await q("INSERT INTO block_views (viewer, day, block_id) VALUES ('u:x', current_date, $1)", [blockId]);
  await q(`INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue) VALUES ($1, $2, 'person', 'staff', 'hide', 'blank')`,
    [blockId, JSON.stringify({ host, url: `https://${host}/`, viewport: "desktop", index: 0, top: 0, height: 10, type: "hero" })]);
  await q("INSERT INTO site_reviews (site_id, host, reviewer_kind, reviewer_label, verdict) SELECT id, host, 'person', 'staff', 'valuable' FROM sites WHERE host = $1", [host]);
  await q("INSERT INTO design_ratings (subject, site_id, host, reviewer_kind, reviewer_label, tier) SELECT 'site', id, host, 'person', 'staff', 3 FROM sites WHERE host = $1", [host]);
  await q("INSERT INTO capture_recipes (host, recipe, source, made_by) VALUES ($1, '{}', 'person', 'staff')", [host]);
  await q("INSERT INTO retake_jobs (host, url) VALUES ($1, $2)", [host, `https://${host}/`]);
  await q(`INSERT INTO ab_observations (host, observed_at, status, run) VALUES ($1, now(), 'no-tool', 'r1')`, [host]);
  await q(`INSERT INTO ab_experiments (host, tool, tool_id, status, first_noted_at, last_noted_at) VALUES ($1, 'intelligems', 'exp-1', 'live', now(), now())`, [host]);
  // A person's answer about that test (/review/ab, migration 43): its link to the test is ON DELETE SET NULL, so it
  // would outlive the test with the host and page address unless remove-store deletes it.
  await q(`INSERT INTO ab_test_reviews (experiment_id, host, tool, experiment_tool_id, verdict, page_url, reviewer_label)
    SELECT id, host, tool, tool_id, 'can', $2, 'staff' FROM ab_experiments WHERE host = $1`, [host, `https://${host}/products/a`]);

  // The request, from the form, then removed from the queue as the app's role.
  await asApp(() => submitRemoval({ email: `owner@${host}`, host, others: [], reason: "remove us", scope: "store" }, origin));
  const preview = await previewRemoval(host);
  check("the preview counts what would go and the shared file", preview.rows.blocks > 0 && preview.rows.board_items === 2 && preview.shared === 1, JSON.stringify(preview));

  failDelete = true;
  let refused = "";
  await asApp(() => removeStore(host, { kind: "staff", userId })).catch((e: Error) => { refused = e.message; });
  failDelete = false;
  check("a file that fails to delete stops the run: rows kept, store still hidden", /failed to delete/.test(refused)
    && (await q("SELECT 1 FROM sites WHERE host = $1 AND blocked_at IS NOT NULL", [host])).length === 1
    && (await q("SELECT 1 FROM store_removals WHERE host = $1 AND outcome = 'failed'", [host])).length === 1, refused);

  const told = sent.length;
  const removed = await asApp(() => removeStore(host, { kind: "staff", userId }));
  check("remove-store deletes every file of the store and keeps the shared one",
    removed.outcome === "done" && ![...bucket].some((k) => k.startsWith(`${host}/`) || k.startsWith(`www.${host}/`))
    && bucket.has("home/blocks/d-00-hero.webp") && removed.objectsKept === 1 && otherKeys.every((k) => bucket.has(k)),
    JSON.stringify({ ...removed, rows: undefined }));
  check("the CDN is told to forget the store's folders", (invalidated.at(-1) ?? []).includes(`/${host}/*`) && removed.cdn === `I${invalidated.length}`);
  check("its rows are counted in the record", removed.rows.sites === 1 && removed.rows.blocks > 0 && removed.rows.board_items === 2 && removed.rows.block_reviews >= 1
    && removed.rows.ab_observations === 1 && removed.rows.ab_experiments === 1 && removed.rows.ab_test_reviews === 1, JSON.stringify(removed.rows));

  const leftovers: string[] = [];
  for (const c of await q<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns c
      JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type IN ('text', 'jsonb', 'json', 'ARRAY', 'character varying')`)) {
    const [hit] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM "${c.table_name}" WHERE "${c.column_name}"::text ILIKE $1`, [`%${host}%`]);
    if (hit.n > 0) leftovers.push(`${c.table_name}.${c.column_name}`);
  }
  const allowed = new Set(["blocked_hosts.host", "takedown_requests.host", "takedown_requests.email", "takedown_requests.reason", "store_removals.host", "store_removals.note", "blocked_hosts.note"]);
  check("a search of every table finds the host only on the block list and in the requests and record",
    leftovers.every((l) => allowed.has(l)) && leftovers.includes("blocked_hosts.host"), leftovers.join(", "));
  check("its image addresses are gone from storage", !bucket.has(keyOf((await q<{ url: string }>("SELECT $1::text AS url", [`${BASE}/${host}/home/images.json`]))[0].url)));
  check("its requests are resolved and the requester told",
    (await q("SELECT 1 FROM takedown_requests WHERE host_key(host) = $1 AND status = 'resolved' AND resolved_at IS NOT NULL", [host])).length >= 1
    && sent.slice(told).some((e) => e.to === `owner@${host}` && e.subject === `${host} is removed from Blimp`));
  check("the store stays blocked for good", (await q("SELECT 1 FROM blocked_hosts WHERE host = $1 AND lifted_at IS NULL", [host])).length === 1);
  const library = await getBoard(anaLibrary, { token: "", user: await userById(userId) });
  const mood = await getBoard(boardId, { token: "", user: await userById(userId) });
  check("a board that held the store still opens, and says what went", library.items.length === 0 && library.removedItems === 1 && mood.removedItems === 1);
  check("its follows are gone", (await q("SELECT 1 FROM store_follows WHERE user_id = $1", [userId])).length === 0);

  const again = await asApp(() => removeStore(host, { kind: "cli" }));
  check("running it twice gives the same result and no error", again.outcome === "done" && again.objectsFound === 0 && again.rows.sites === 0);

  // ------------------------------------------------------------ 7. the queue and its clock
  const [{ id: oldId }] = await q<{ id: string }>(`INSERT INTO takedown_requests (email, host, reason, source, created_at) VALUES ('x@gmail.test', $1, '', 'form', now() - interval '25 hours') RETURNING id`, [other]);
  await q(`INSERT INTO takedown_requests (email, host, reason, source, created_at) VALUES ('y@gmail.test', $1, '', 'form', now() - interval '15 days')`, [other2.host]);
  process.env.REMOVAL_ALERTS_TO = "ops@blimp.test";
  const queue = await removalQueue();
  check("the queue's clock shows the oldest open request and the warning", queue.clock.late && (queue.clock.oldestHours ?? 0) >= 24 * 15);
  const tick = await removalTick();
  check("a request open 24 hours raises the warning, once", tick.warned.includes(other) && sent.some((e) => e.to === "ops@blimp.test" && e.text.includes(other))
    && (await removalTick()).warned.length === 0);
  check("a request unverified after 14 days is closed and the store shown again", tick.closed.includes(other2.host)
    && (await getStore(other2.host, origin)) !== null);
  await verifyRequest(oldId, "staff", userId, "spoke to them");
  check("staff verify a request", (await q("SELECT 1 FROM takedown_requests WHERE id = $1 AND status = 'verified' AND verified_via = 'staff'", [oldId])).length === 1);
  await rejectRequest(oldId, userId, "not theirs");
  check("closing it shows the store again", (await getStore(other, origin)) !== null);
  await blockHost(other, userId, "abuse");
  check("a block by hand hides a store", (await getStore(other, origin)) === null);
  await liftBlock(other, userId, null);
  check("lifting it shows the store again", (await getStore(other, origin)) !== null);
  check("the robots.txt check never fetches a private address",
    ["10.0.0.1", "127.0.0.1", "169.254.169.254", "192.168.1.1", "172.16.0.1", "::1", "fd00::1", "::ffff:10.0.0.1"].every(privateAddress) && !privateAddress("23.227.38.65"));
} catch (error) {
  console.error(error);
  failed++;
} finally {
  await local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
