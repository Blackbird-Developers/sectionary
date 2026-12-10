// Deleting an account (migration 40, docs/ACCOUNT-DELETION.md), deterministic:
//
//   npm run deletion:acceptance          # from web/
//
// A throwaway Postgres (PGlite, platform/src/local-db.ts) with every migration and the fixture manifests. The
// server modules are called in process (the account page's and staff page's actions are thin wrappers on them):
//
//  1. a user who touches every table (boards, an item on someone else's board, a follow, an API key, two sessions,
//     opened blocks, a waitlist row, a removal request, a billing notice, a rate-limit counter, staff labels, an
//     org) is listed whole by user_data();
//  2. one delete_user() call removes it: a search of every text, uuid and JSON column in public and auth finds
//     neither the id nor the address; the billing notice stays without its body;
//  3. the other member's board keeps the deleted user's item, unnamed; their own data is unchanged;
//  4. a Paddle notice arriving afterwards is stored without its body and makes no account;
//  5. the same address signs up again and gets a fresh account; paying again under the old Paddle customer works;
//  6. a live paid plan is refused until a cancellation is booked; a staff delete is logged as staff's;
//  7. only the web app's role may call the functions;
//  8. the delete code (migration 42): emailed in our own "Confirm deleting" email, stored only as a hash, works
//     once, five wrong tries or 15 minutes end it; the "Your Blimp account is deleted" email follows a delete, and
//     a refused send never fails it. Emails are caught in process (globalThis.blimpEmailTransport).
// What it cannot prove: Supabase's real auth.users (that the migration role may delete from it; check once on the
// real database, docs/ACCOUNT-DELETION.md) and SES itself. Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");

const local = await startLocalDb();
Object.assign(process.env, {
  DATABASE_URL: local.url, AUTH_ENCRYPTION_KEY: "acceptance-key", DATABASE_POOL_MAX: "1",
  PADDLE_PRICE_PRO_MONTH: "pri_pro_m", PADDLE_PRICE_PRO_YEAR: "pri_pro_y", PADDLE_PRICE_TEAM_MONTH: "pri_team_m",
});

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const q = async <T = Record<string, unknown>,>(sql: string, params: unknown[] = []) => (await local.db.query<T>(sql, params)).rows;

try {
  await run("npm", ["run", "-s", "import", "--", resolve(here, "../../fixtures/manifests")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  const blocks = (await q<{ id: string }>("SELECT id FROM blocks ORDER BY id LIMIT 3")).map((r) => r.id);
  const [site] = await q<{ id: string; host: string }>("SELECT id, host FROM sites ORDER BY host LIMIT 1");
  const [capture] = await q<{ id: string }>("SELECT id FROM captures ORDER BY id LIMIT 1");
  check("fixtures imported", blocks.length === 3 && Boolean(site) && Boolean(capture));

  const accounts = await import("@/server/accounts");
  const deletion = await import("@/server/account-deletion");
  const paddle = await import("@/server/paddle");
  const apiKeys = await import("@/server/api-keys");

  async function newUser(email: string) {
    const id = crypto.randomUUID();
    await q("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    return accounts.upsertUser(id, email);
  }
  const board = async (owner: string, name: string, kind = "folder") =>
    (await q<{ id: string }>("INSERT INTO boards (kind, name, share_slug, owner_id, created_by) VALUES ($1, $2, $3, $4, $4) RETURNING id",
      [kind, name, `s-${crypto.randomUUID().slice(0, 8)}`, owner]))[0].id;
  const item = (boardId: string, blockId: string, by: string, note: string | null = null) =>
    q("INSERT INTO board_items (board_id, block_id, added_by, note) VALUES ($1, $2, $3, $4)", [boardId, blockId, by, note]);
  const subEvent = (id: string, customer: string, userId: string, status = "active", type = "subscription.updated") => ({
    event_id: `evt_${crypto.randomUUID()}`, event_type: type, occurred_at: new Date().toISOString(),
    data: { id, status, customer_id: customer, custom_data: { userId }, items: [{ price: { id: "pri_pro_m" }, quantity: 1 }],
      next_billed_at: "2027-01-09T00:00:00Z", billing_details: { email: "in-the-payload@studio.test" } },
  });

  // ------------------------------------------------------------ 1. a user who touches every table
  const ANA = "ana@studio.test";
  const ana = await newUser(ANA);
  const ben = await newUser("ben@studio.test");
  await q("UPDATE users SET is_staff = true, paddle_customer_id = 'ctm_ana', paddle_subscription_id = 'sub_ana_old', plan_status = 'canceled' WHERE id = $1", [ana.id]);

  const anaLibrary = await board(ana.id, "Saved", "library");
  const anaFolder = await board(ana.id, "Heroes");
  await item(anaFolder, blocks[0], ana.id);
  await item(anaLibrary, blocks[1], ana.id);
  const benBoard = await board(ben.id, "Ben's board");
  await item(benBoard, blocks[0], ben.id, "ben's own");
  await item(benBoard, blocks[1], ana.id, "added by ana");
  await q("INSERT INTO store_follows (user_id, site_id) VALUES ($1, $2)", [ana.id, site.id]);
  await apiKeys.createApiKey(ana.id, "Ana's agent");
  await accounts.createSession(ana.id, "Safari on Ana's laptop");
  await accounts.createSession(ana.id, "Chrome on Ana's phone");
  await accounts.createSession(ben.id, "Ben's browser");
  await q("INSERT INTO block_views (viewer, day, block_id) VALUES ($1, current_date, $2), ($1, current_date - 1, $3)", [`u:${ana.id}`, blocks[0], blocks[1]]);
  await q("INSERT INTO block_views (viewer, day, block_id) VALUES ($1, current_date, $2)", [`u:${ben.id}`, blocks[0]]);
  await q("INSERT INTO waitlist (email, source) VALUES ($1, 'landing'), ('ben@studio.test', 'landing')", [ANA.toUpperCase()]);
  await q("INSERT INTO takedown_requests (requester_user_id, email, host, reason) VALUES ($1, $2, $3, 'my store')", [ana.id, ANA, site.host]);
  await q("INSERT INTO rate_limits (key, window_start, hits) VALUES ($1, now(), 1), ($2, now(), 1)", [`two-step:u:${ana.id}`, `two-step:u:${ben.id}`]);
  await q("INSERT INTO orgs (owner_id, name, slug) VALUES ($1, 'Ana Studio', 'ana-studio')", [ana.id]);
  // Staff labels: an approval and a kept recipe carry the reviewer's address as text.
  await q("UPDATE captures SET reviewed_by = $1, reviewed_by_id = $2 WHERE id = $3", [ANA, ana.id, capture.id]);
  await q("INSERT INTO capture_recipes (host, recipe, source, made_by) VALUES ($1, '{}'::jsonb, 'person', $2)", [site.host, ANA]);
  // A past subscription's notice, as handlePaddleEvent stores it: the whole event, which names the customer.
  const past = subEvent("sub_ana_old", "ctm_ana", ana.id, "canceled", "subscription.canceled");
  check("past notice applied to Ana", (await paddle.handlePaddleEvent(past)) === "applied:free");

  const data = await deletion.userData(ana.id);
  const count = (k: string) => (Array.isArray(data?.[k]) ? (data![k] as unknown[]).length : -1);
  check("user_data lists everything", count("boards") === 2 && count("items_on_other_boards") === 1 && count("store_follows") === 1
    && count("api_keys") === 1 && count("sessions") === 2 && count("opened_blocks") === 2 && count("takedown_requests") === 1
    && count("billing_events") === 1 && Boolean(data?.waitlist), JSON.stringify(Object.fromEntries(Object.keys(data ?? {}).map((k) => [k, count(k)]))));
  const exported = JSON.stringify(data);
  check("user_data holds no secrets", !/token_hash|key_hash|totp_secret|code_hash/.test(exported));

  // ------------------------------------------------------------ 2. one call deletes it
  check("delete_user: deleted", (await deletion.deleteAccount(ana, { kind: "self" })) === "deleted");

  // Every text-like column of every table, for the id and the address.
  const columns = await q<{ schema: string; tbl: string; col: string }>(`
    SELECT c.table_schema AS schema, c.table_name AS tbl, c.column_name AS col FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema IN ('public', 'auth') AND c.data_type IN ('text', 'uuid', 'jsonb', 'json', 'character varying', 'ARRAY')`);
  const hits: string[] = [];
  for (const { schema, tbl, col } of columns) {
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM "${schema}"."${tbl}" WHERE "${col}"::text ILIKE $1 OR "${col}"::text ILIKE $2`,
      [`%${ana.id}%`, `%${ANA}%`]);
    if (n) hits.push(`${schema}.${tbl}.${col}: ${n}`);
  }
  check(`nothing of Ana's id or address in ${columns.length} columns`, hits.length === 0, hits.join("; "));
  const [notice] = await q<{ payload: unknown; outcome: string; event_type: string }>("SELECT payload, outcome, event_type FROM paddle_events WHERE event_id = $1", [past.event_id]);
  check("billing notice kept without its body", JSON.stringify(notice?.payload) === '{"redacted":true}' && notice.outcome === "applied:free" && notice.event_type === "subscription.canceled");
  const [logged] = await q<{ email_fingerprint: string; paddle_customer_fingerprint: string; by_kind: string }>("SELECT * FROM account_deletions");
  check("deletion logged with fingerprints only", logged?.by_kind === "self" && logged.email_fingerprint === deletion.fingerprint(ANA)
    && logged.paddle_customer_fingerprint === deletion.fingerprint("ctm_ana"));
  check("staff labels anonymised", (await q<{ reviewed_by: string }>("SELECT reviewed_by FROM captures WHERE id = $1", [capture.id]))[0].reviewed_by.startsWith("former staff ")
    && (await q("SELECT 1 FROM capture_recipes WHERE made_by LIKE 'former staff %'")).length === 1);
  check("removal request kept, unnamed", (await q("SELECT 1 FROM takedown_requests WHERE email = 'deleted account' AND requester_user_id IS NULL AND host = $1", [site.host])).length === 1);
  check("org gone", (await q("SELECT 1 FROM orgs")).length === 0);
  check("staff can see the address was deleted", (await deletion.deletionsOf(ANA)).length === 1);

  // ------------------------------------------------------------ 3. the other member keeps their board
  const benItems = await q<{ note: string; added_by: string | null }>("SELECT note, added_by FROM board_items WHERE board_id = $1 ORDER BY note", [benBoard]);
  check("Ben's board keeps Ana's item, unnamed", benItems.length === 2 && benItems.some((i) => i.note === "added by ana" && i.added_by === null)
    && benItems.some((i) => i.note === "ben's own" && i.added_by === ben.id));
  const benData = await deletion.userData(ben.id);
  check("Ben's own data unchanged", Array.isArray(benData?.sessions) && (benData!.sessions as unknown[]).length === 1
    && (benData!.opened_blocks as unknown[]).length === 1 && Boolean(benData!.waitlist)
    && (await q("SELECT 1 FROM rate_limits WHERE key = $1", [`two-step:u:${ben.id}`])).length === 1);

  // ------------------------------------------------------------ 4. a late Paddle notice
  const late = subEvent("sub_ana_old", "ctm_ana", ana.id, "canceled", "subscription.canceled");
  check("late notice: unmatched", (await paddle.handlePaddleEvent(late)) === "unmatched");
  const [lateRow] = await q<{ payload: unknown; user_id: string | null }>("SELECT payload, user_id FROM paddle_events WHERE event_id = $1", [late.event_id]);
  check("late notice stored without its body", JSON.stringify(lateRow?.payload) === '{"redacted":true}' && lateRow.user_id === null);
  const lateCustomer = { event_id: `evt_${crypto.randomUUID()}`, event_type: "customer.updated", occurred_at: new Date().toISOString(), data: { id: "ctm_ana", email: ANA } };
  check("late customer notice: ignored", (await paddle.handlePaddleEvent(lateCustomer)) === "ignored");
  check("late customer notice stored without its body",
    JSON.stringify((await q<{ payload: unknown }>("SELECT payload FROM paddle_events WHERE event_id = $1", [lateCustomer.event_id]))[0]?.payload) === '{"redacted":true}');
  check("no account came back", (await q("SELECT 1 FROM users WHERE id = $1 OR lower(email) = $2", [ana.id, ANA])).length === 0);

  // ------------------------------------------------------------ 5. signing up again
  const again = await newUser(ANA);
  check("same address, fresh account", again.id !== ana.id && again.plan === "free" && Boolean(again.trialEndsAt) && !again.isStaff);
  check("fresh account starts empty", (await q("SELECT 1 FROM boards WHERE owner_id = $1", [again.id])).length === 0);
  const repaid = subEvent("sub_ana_new", "ctm_ana", again.id);
  check("paying again under the old Paddle customer", (await paddle.handlePaddleEvent(repaid)) === "applied:pro");
  check("that notice kept whole", ((await q<{ payload: { data?: { id?: string } } }>("SELECT payload FROM paddle_events WHERE event_id = $1", [repaid.event_id]))[0]?.payload?.data?.id) === "sub_ana_new");

  // ------------------------------------------------------------ 6. live plans, staff deletes
  const live = (await accounts.userById(again.id))!;
  check("live plan seen by the page", deletion.liveSubscription(live));
  check("live plan refused", (await deletion.deleteAccount(live, { kind: "self" })) === "live_subscription");
  check("refused delete changed nothing", (await q("SELECT 1 FROM users WHERE id = $1", [again.id])).length === 1);
  await q("UPDATE users SET plan_cancel_at = now() + interval '20 days' WHERE id = $1", [again.id]);
  const booked = (await accounts.userById(again.id))!;
  check("booked cancellation is not live", !deletion.liveSubscription(booked));
  check("staff delete after cancellation", (await deletion.deleteAccount(booked, { kind: "staff", staffId: ben.id })) === "deleted");
  const [byStaff] = await q<{ by_kind: string; by_user_id: string }>("SELECT by_kind, by_user_id FROM account_deletions ORDER BY deleted_at DESC LIMIT 1");
  check("staff delete logged as staff's", byStaff?.by_kind === "staff" && byStaff.by_user_id === ben.id);
  check("deleting twice: not_found", (await deletion.deleteAccount(booked, { kind: "self" })) === "not_found");

  // ------------------------------------------------------------ 7. who may call it
  const [grants] = await q<{ app_delete: boolean; app_data: boolean; anon: boolean; authed: boolean }>(`SELECT
    has_function_privilege('sectionary_app', 'delete_user(uuid, text, uuid, text, text)', 'EXECUTE') AS app_delete,
    has_function_privilege('sectionary_app', 'user_data(uuid)', 'EXECUTE') AS app_data,
    has_function_privilege('anon', 'delete_user(uuid, text, uuid, text, text)', 'EXECUTE') AS anon,
    has_function_privilege('authenticated', 'user_data(uuid)', 'EXECUTE') AS authed`);
  check("only the app's role may call them", grants.app_delete && grants.app_data && !grants.anon && !grants.authed, JSON.stringify(grants));

  // ------------------------------------------------------------ 8. the delete code and the emails
  const codes = await import("@/server/delete-codes");
  const email = await import("@/server/email");
  const sent: { to: string; subject: string; html: string; text: string }[] = [];
  globalThis.blimpEmailTransport = async (e) => void sent.push(e);
  check("app email on with a transport", email.emailConfigured());
  const CLEO = "cleo@studio.test";
  const cleo = await newUser(CLEO);
  const codeFrom = (i: number) => sent[i]?.subject.match(/(\d{6})$/)?.[1] ?? "";
  const rejects = async (fn: () => Promise<unknown>, pattern: RegExp) => {
    try { await fn(); return false; } catch (error) { return error instanceof codes.DeleteCodeError && pattern.test(error.message); }
  };

  await codes.sendDeleteCode(cleo.id, CLEO);
  const first = codeFrom(0);
  check("code emailed to the account, as a delete code", sent.length === 1 && sent[0].to === CLEO && /^\d{6}$/.test(first)
    && sent[0].text.includes("Confirm deleting your account") && !/sign-in code/i.test(sent[0].text));
  const [stored] = await q<{ code_hash: string; attempts: number }>("SELECT code_hash, attempts FROM account_delete_codes WHERE user_id = $1", [cleo.id]);
  check("only a hash of the code is stored", Boolean(stored) && !stored.code_hash.includes(first) && stored.code_hash.length > 20);
  const wrongCode = first === "000000" ? "000001" : "000000";
  check("a wrong code is refused", await rejects(() => codes.checkDeleteCode(cleo.id, wrongCode), /didn't match/));
  check("the wrong try is counted", (await q<{ attempts: number }>("SELECT attempts FROM account_delete_codes WHERE user_id = $1", [cleo.id]))[0]?.attempts === 1);
  check("the right code is accepted", !(await rejects(() => codes.checkDeleteCode(cleo.id, ` ${first.slice(0, 3)} ${first.slice(3)} `), /./)));
  check("and works once", await rejects(() => codes.checkDeleteCode(cleo.id, first), /no code waiting/));

  await codes.sendDeleteCode(cleo.id, CLEO);
  const second = codeFrom(1);
  for (let i = 0; i < codes.MAX_TRIES - 1; i++) await rejects(() => codes.checkDeleteCode(cleo.id, second === "000000" ? "000001" : "000000"), /./);
  check("the last allowed wrong try ends the code", await rejects(() => codes.checkDeleteCode(cleo.id, second === "999999" ? "999998" : "999999"), /Too many wrong codes/)
    && (await q("SELECT 1 FROM account_delete_codes WHERE user_id = $1", [cleo.id])).length === 0);
  check("even the right code after that", await rejects(() => codes.checkDeleteCode(cleo.id, second), /no code waiting/));

  await codes.sendDeleteCode(cleo.id, CLEO);
  const third = codeFrom(2);
  await q("UPDATE account_delete_codes SET expires_at = now() - interval '1 second' WHERE user_id = $1", [cleo.id]);
  check("an expired code is refused", await rejects(() => codes.checkDeleteCode(cleo.id, third), /expired/));
  check("a new request replaces the old code", await (async () => {
    await codes.sendDeleteCode(cleo.id, CLEO);
    await codes.sendDeleteCode(cleo.id, CLEO);
    const older = codeFrom(3);
    const newer = codeFrom(4);
    return (older === newer || await rejects(() => codes.checkDeleteCode(cleo.id, older), /didn't match/))
      && !(await rejects(() => codes.checkDeleteCode(cleo.id, newer), /./));
  })());

  await codes.sendDeleteCode(cleo.id, CLEO);
  check("delete with a code waiting", (await deletion.deleteAccount(cleo, { kind: "self" })) === "deleted");
  check("the waiting code goes with the account", (await q("SELECT 1 FROM account_delete_codes")).length === 0);
  const before = sent.length;
  await deletion.tellDeleted(CLEO, "self");
  check("the email after the delete", sent.length === before + 1 && sent.at(-1)?.subject === "Your Blimp account is deleted"
    && sent.at(-1)?.text.includes("You deleted your Blimp account.") === true);
  globalThis.blimpEmailTransport = async () => { throw new Error("SES said no"); };
  check("a refused send never fails the delete", await deletion.tellDeleted(CLEO, "staff").then(() => true, () => false));
  globalThis.blimpEmailTransport = undefined;
} catch (error) {
  console.error(error);
  failed++;
} finally {
  const { resetDatabase } = await import("@/server/db");
  await resetDatabase();
  await local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll account deletion checks passed");
process.exit(failed ? 1 : 0);
