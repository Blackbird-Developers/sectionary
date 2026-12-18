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
//  5. rejecting the request shows the store again everywhere.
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
} catch (error) {
  console.error(error);
  failed++;
} finally {
  await local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
