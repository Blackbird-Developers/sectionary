// Block review acceptance (migration 22), deterministic:
//
//   npm run review:acceptance          # from web/
//
// A throwaway Postgres (PGlite, platform/src/local-db.ts) with every migration and the fixture
// manifests imported. The app's own route handlers are called in process with real Request objects,
// signed out, signed in as a customer and signed in as staff:
//
//  1. migration 22 applied: users.is_staff, block_reviews;
//  2. signed out, and signed in without is_staff, every review route answers 404 and writes nothing;
//     /api/account says `staff` to staff only; a write from another site is refused;
//  3. a staff hide takes the block off the wall at once, with who, what and why on the record;
//  4. the hidden block still opens by link and from a board it was saved on;
//  5. hiding a "blank" block opens a page retake without being asked, once per page;
//  6. keep brings a hidden block back and closes the hide;
//  7. a flag waits; a decision hides it; undo puts both back;
//  8. bad input is refused (other without a comment, an unknown issue, retag);
//  9. one action hides a section on every page of a store;
// 10. emptying a store's wall needs a confirmation, and the override is written down;
// 11. the queue lists each pile with page context, and My reviews shows the answers;
// 12. npm run hide-blocks shares the table: its answers become rows from an agent, --open applies the
//     flags people left, --status counts people and agents together, --unhide closes what it reverses;
// 13. a type corrected by hand is set, locked against the tagger, recorded with what it replaced,
//     and undone exactly; a suggestion waits for a decision; only types and tags from the taxonomy pass;
// 14. nothing ever deletes a block or moves it off its page;
// 15. npm run retakes hands the crawler its stores, and importing a newer capture of a page
//     answers its retake.
// Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");

const local = await startLocalDb();
Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", PLAN_GATES: "off", AUTH_ENCRYPTION_KEY: "acceptance-key" });

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};
const rows = async <T,>(text: string, params: unknown[] = []) => (await local.db.query<T>(text, params)).rows;
const one = async <T,>(text: string, params: unknown[] = []) => (await rows<T>(text, params))[0];

try {
  await run("npm", ["run", "-s", "import", "--", resolve(here, "../../fixtures/manifests")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  const before = await one<{ blocks: number; pages: number }>("SELECT (SELECT count(*)::int FROM blocks) AS blocks, (SELECT count(*)::int FROM pages) AS pages");
  const layout = async () => (await one<{ sum: string }>("SELECT md5(string_agg(id::text || capture_id::text || block_index::text || top::text, ',' ORDER BY id)) AS sum FROM blocks"))!.sum;
  const pageLayout = await layout();
  check("fixtures imported", before!.blocks > 20 && before!.pages > 2, JSON.stringify(before));

  // ------------------------------------------------------------ 1. schema
  const cols = await rows<{ table_name: string; column_name: string }>(
    "SELECT table_name, column_name FROM information_schema.columns WHERE (table_name='users' AND column_name='is_staff') OR table_name='block_reviews'");
  check("migration 22: users.is_staff and block_reviews", cols.some((c) => c.column_name === "is_staff") && ["capture_key", "status", "resolution_note", "applied_blocks", "checks"].every((n) => cols.some((c) => c.column_name === n)));

  const accounts = await import("@/server/accounts");
  const reviewsRoute = await import("@/app/api/reviews/route");
  const reviewRoute = await import("@/app/api/reviews/[id]/route");
  const queueRoute = await import("@/app/api/reviews/queue/route");
  const flagsRoute = await import("@/app/api/reviews/flags/route");
  const accountRoute = await import("@/app/api/account/route");
  const blockRoute = await import("@/app/api/blocks/[id]/route");
  const boardsRoute = await import("@/app/api/boards/route");
  const boardRoute = await import("@/app/api/boards/[id]/route");
  const itemsRoute = await import("@/app/api/boards/[id]/items/route");

  const base = "http://app.test";
  const req = (path: string, init: RequestInit & { cookie?: string; json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return new Request(base + path, { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  };
  const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;
  const signIn = async (id: string, email: string) => {
    await local.db.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);
    const user = await accounts.upsertUser(id, email);
    const session = await accounts.createSession(user.id, "acceptance");
    return `${accounts.SESSION_COOKIE}=${encodeURIComponent(session.token)}`;
  };
  const customer = await signIn("00000000-0000-4000-8000-000000000001", "customer@shop.test");
  const staff = await signIn("00000000-0000-4000-8000-000000000002", "reviewer@blimp.test");
  await local.db.query("UPDATE users SET is_staff=true WHERE email='reviewer@blimp.test'");

  // A store with several pages, and blocks to work on: its first desktop blocks in page order.
  const store = (await one<{ host: string; id: string }>(
    "SELECT s.host, s.id FROM sites s JOIN pages p ON p.site_id=s.id GROUP BY s.id ORDER BY count(*) DESC, s.host LIMIT 1"))!;
  const blocks = await rows<{ id: string; url: string; type: string }>(
    `SELECT b.id, p.url, coalesce(b.block_type, b.type_hint) AS type FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
     WHERE p.site_id=$1 AND b.viewport='desktop' AND b.height < 600 ORDER BY p.url, b.block_index`, [store.id]);
  // The block the wall shows for one of the store's sections, and four others, all different.
  const wallBlock = (await one<{ id: string }>("SELECT w.id FROM wall_shown w JOIN blocks b ON b.id=w.id WHERE w.store_id=$1 AND b.height < 600 ORDER BY w.id LIMIT 1", [store.id]))!.id;
  const [a, b, c] = blocks.filter((x) => x.id !== wallBlock);
  // On another page than c, whose page gets a retake of its own below.
  const d = blocks.find((x) => x.id !== wallBlock && x.url !== c.url && x.id !== a.id && x.id !== b.id)!;
  check("a store with blocks to review, on more than one page", blocks.length >= 6 && Boolean(d), String(blocks.length));
  const hidden = async (id: string) => (await one<{ wall_hidden: boolean }>("SELECT wall_hidden FROM blocks WHERE id=$1", [id]))!.wall_hidden;
  const reviewCount = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews"))!.n;

  // ------------------------------------------------------------ 2. only staff
  const hide = { blockId: a.id, action: "hide", issue: "low-value", comment: "A bare line of text" };
  for (const [who, cookie] of [["signed out", undefined], ["a customer", customer]] as const) {
    const answers = [
      await reviewsRoute.GET(req("/api/reviews?mine=1", { cookie })),
      await reviewsRoute.GET(req(`/api/reviews?block=${a.id}`, { cookie })),
      await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie, json: hide })),
      await reviewRoute.PATCH(req(`/api/reviews/${a.id}`, { method: "PATCH", cookie, json: { decision: "hide" } }), ctx({ id: a.id })),
      await queueRoute.GET(req("/api/reviews/queue?source=unreviewed", { cookie })),
      await flagsRoute.GET(req("/api/reviews/flags", { cookie })),
    ];
    check(`${who}: every review route answers 404`, answers.every((r) => r.status === 404), answers.map((r) => r.status).join(" "));
  }
  check("refused requests wrote nothing", (await reviewCount()) === 0 && !(await hidden(a.id)));
  const accountOf = async (cookie?: string) => (await (await accountRoute.GET(req("/api/account", { cookie }))).json()).account;
  check("/api/account says staff to staff only", (await accountOf(staff))?.staff === true && !("staff" in (await accountOf(customer))) && (await accountOf()) === null);
  let res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: hide, headers: { "sec-fetch-site": "cross-site" } }));
  check("a write from another site is refused, staff cookie or not", res.status === 404 && !(await hidden(a.id)), String(res.status));

  // ------------------------------------------------------------ 3. a hide
  const onWall = async (id: string) => {
    await local.db.query("SELECT refresh_wall_shown()");
    return Boolean(await one("SELECT 1 FROM wall_shown WHERE id=$1", [id]));
  };
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { ...hide, blockId: wallBlock }, headers: { "sec-fetch-site": "same-origin" } }));
  let out = await res.json();
  check("staff hide: 201, applied, and the block is hidden", res.status === 201 && out.review.status === "applied" && out.hidden === true && (await hidden(wallBlock)), `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  check("the record says who, what and why", out.review.reviewer.kind === "person" && out.review.reviewer.label === "reviewer@blimp.test" && out.review.issue === "low-value"
    && out.review.comment === "A bare line of text" && out.review.resolvedBy === "reviewer@blimp.test" && /Hidden from the wall/.test(out.review.resolutionNote) && out.review.key.host === store.host);
  check("the wall no longer shows it", !(await onWall(wallBlock)));
  const reason = (await one<{ wall_hidden_reason: string }>("SELECT wall_hidden_reason FROM blocks WHERE id=$1", [wallBlock]))!.wall_hidden_reason;
  check("the block carries the reason hide-blocks --status reads", reason === "review: low-value: A bare line of text", reason);

  // ------------------------------------------------------------ 4. still opens
  res = await blockRoute.GET(req(`/api/blocks/${wallBlock}`), ctx({ id: wallBlock }));
  check("a hidden block still opens by its link", res.status === 200 && (await res.json()).id === wallBlock, String(res.status));
  const board = await (await boardsRoute.POST(req("/api/boards", { method: "POST", cookie: customer, json: { name: "Saved before the hide" } }))).json();
  await itemsRoute.POST(req(`/api/boards/${board.board.id}/items`, { method: "POST", cookie: customer, json: { blockId: b.id } }), ctx({ id: board.board.id }));
  await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { ...hide, blockId: b.id } }));
  const saved = await (await boardRoute.GET(req(`/api/boards/${board.board.id}`, { cookie: customer }), ctx({ id: board.board.id }))).json();
  check("a block saved on a board is still on it, with its picture, after it is hidden", (await hidden(b.id)) && saved.items?.length === 1 && saved.items[0].block?.id === b.id && Boolean(saved.items[0].block?.src), JSON.stringify(saved).slice(0, 200));

  // ------------------------------------------------------------ 5. a page fault opens a retake
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: c.id, action: "hide", issue: "blank" } }));
  out = await res.json();
  check("hiding a blank block opens a page retake without being asked", res.status === 201 && out.retake?.action === "retake" && out.retake.status === "open" && out.retake.scope === "page"
    && out.retake.parentId === out.review.id && out.review.checks.some((k: { code: string }) => k.code === "page-fault"), JSON.stringify(out).slice(0, 300));
  const samePage = blocks.find((x) => x.url === c.url && ![a.id, b.id, c.id, d.id, wallBlock].includes(x.id));
  if (samePage) {
    const again = await (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: samePage.id, action: "hide", issue: "blank" } }))).json();
    check("a second blank block on the page does not open a second retake", again.retake === null && again.review.status === "applied");
  }

  // ------------------------------------------------------------ 6. bring back
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: wallBlock, action: "keep" } }));
  out = await res.json();
  const closed = await one<{ status: string; resolution_note: string }>("SELECT status, resolution_note FROM block_reviews WHERE action='hide' AND block_id=$1", [wallBlock]);
  check("keep brings a hidden block back", res.status === 201 && out.hidden === false && !(await hidden(wallBlock)) && /Brought back/.test(out.review.resolutionNote));
  check("the hide it reversed is closed, saying who brought it back", closed?.status === "rejected" && /Brought back by reviewer@blimp.test/.test(closed.resolution_note), JSON.stringify(closed));
  check("the wall shows it again", await onWall(wallBlock));

  // ------------------------------------------------------------ 7. flag, decide, undo
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: d.id, action: "hide", issue: "duplicate", apply: false } }));
  const flag = (await res.json()).review;
  check("a flag waits: open, block untouched", res.status === 201 && flag.status === "open" && !(await hidden(d.id)));
  const flagged = (await (await flagsRoute.GET(req("/api/reviews/flags", { cookie: staff }))).json()).ids as string[];
  check("the flagged block is marked for staff", flagged.includes(d.id) && !flagged.includes(wallBlock));
  res = await reviewRoute.PATCH(req(`/api/reviews/${flag.id}`, { method: "PATCH", cookie: staff, json: { decision: "hide", note: "Agreed" } }), ctx({ id: flag.id }));
  out = await res.json();
  check("a decision hides it and answers the reviewer", res.status === 200 && out.review.status === "applied" && (await hidden(d.id)) && /Agreed/.test(out.review.resolutionNote));
  res = await reviewRoute.PATCH(req(`/api/reviews/${flag.id}`, { method: "PATCH", cookie: staff, json: { decision: "keep" } }), ctx({ id: flag.id }));
  check("a decided review cannot be decided twice", res.status === 409);
  res = await reviewRoute.PATCH(req(`/api/reviews/${flag.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "open" } }), ctx({ id: flag.id }));
  out = await res.json();
  check("undo brings the block back and re-opens the flag", res.status === 200 && out.review.status === "open" && out.hidden === false && !(await hidden(d.id)));
  res = await reviewRoute.PATCH(req(`/api/reviews/${flag.id}`, { method: "PATCH", cookie: staff, json: { decision: "retake" } }), ctx({ id: flag.id }));
  out = await res.json();
  check("retake instead: the flag closes with a note and a page retake waits", out.review.status === "rejected" && /retake/.test(out.review.resolutionNote) && out.retake?.status === "open" && !(await hidden(d.id)));
  res = await reviewRoute.PATCH(req(`/api/reviews/${out.retake.id}`, { method: "PATCH", cookie: staff, json: { decision: "needs_person" } }), ctx({ id: out.retake.id }));
  check("needs_person asks for a reason", res.status === 400);

  // ------------------------------------------------------------ 8. bad input
  const bad = async (json: unknown) => (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }))).status;
  check("refused: other without a comment, an unknown issue, no issue, retag, an unknown block",
    (await bad({ blockId: a.id, action: "hide", issue: "other" })) === 400 && (await bad({ blockId: a.id, action: "hide", issue: "ugly" })) === 400
    && (await bad({ blockId: a.id, action: "hide" })) === 400 && (await bad({ blockId: a.id, action: "retag", issue: "wrong-type" })) === 400
    && (await bad({ blockId: "00000000-0000-4000-8000-00000000dead", action: "hide", issue: "sliver" })) === 404 && !(await hidden(a.id)));

  // ------------------------------------------------------------ 9. a section, once
  const repeated = await one<{ id: string; section: string; viewport: string; n: number }>(
    `SELECT (array_agg(b.id ORDER BY b.id))[1] AS id, regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', '') AS section, b.viewport, count(*)::int AS n
     FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
     WHERE p.site_id=$1 AND NOT b.wall_hidden GROUP BY 2, 3 HAVING count(*) > 1 ORDER BY n DESC, 2, 3 LIMIT 1`, [store.id]);
  if (repeated) {
    res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: repeated.id, action: "hide", issue: "overlay", scope: "section" } }));
    out = await res.json();
    const left = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
       WHERE p.site_id=$1 AND b.viewport=$2 AND regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', '')=$3 AND NOT b.wall_hidden`, [store.id, repeated.viewport, repeated.section]);
    check(`one action hides a section on every page (${repeated.n} ${repeated.section} blocks)`, res.status === 201 && out.review.scope === "section" && out.review.hid === repeated.n && left!.n === 0, `${res.status} hid ${out.review?.hid} left ${left?.n}`);
    res = await reviewRoute.PATCH(req(`/api/reviews/${out.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: out.review.id }));
    const back = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
       WHERE p.site_id=$1 AND b.viewport=$2 AND regexp_replace(coalesce(b.block_type, b.type_hint), '-part$', '')=$3 AND NOT b.wall_hidden`, [store.id, repeated.viewport, repeated.section]);
    check("and undo brings every one of them back", res.status === 200 && back!.n === repeated.n, String(back?.n));
  } else check("a store with a repeated section in the fixtures", false);

  // ------------------------------------------------------------ 10. the last block of a store
  const other = (await one<{ id: string; host: string }>("SELECT id, host FROM sites WHERE id<>$1 ORDER BY host LIMIT 1", [store.id]))!;
  const last = (await one<{ id: string }>("SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.site_id=$1 ORDER BY b.id LIMIT 1", [other.id]))!.id;
  await local.db.query("UPDATE blocks SET wall_hidden=true WHERE id<>$1 AND capture_id IN (SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id WHERE p.site_id=$2)", [last, other.id]);
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: last, action: "hide", issue: "sliver" } }));
  out = await res.json();
  check("emptying a store's wall needs a confirmation", res.status === 409 && out.code === "CONFIRM_REQUIRED" && out.checks.some((k: { code: string }) => k.code === "empties-store") && !(await hidden(last)), `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: last, action: "hide", issue: "sliver", confirm: ["empties-store"] } }));
  out = await res.json();
  check("confirmed, it is done and the override is on the record", res.status === 201 && (await hidden(last)) && out.review.checks.some((k: { code: string; overridden?: boolean }) => k.code === "empties-store" && k.overridden === true));

  // ------------------------------------------------------------ 11. the queue and My reviews
  const queue = async (query: string) => (await queueRoute.GET(req(`/api/reviews/queue?${query}`, { cookie: staff }))).json();
  // The numbers on the pills come from their own request.
  const counts = async () => (await queue("counts=1")).counts as Record<string, number>;
  for (const cookie of [undefined, customer]) check(`the pile counts are staff only too (${cookie ? "a customer" : "signed out"})`, (await queueRoute.GET(req("/api/reviews/queue?counts=1", { cookie }))).status === 404);
  await local.db.query("SELECT refresh_wall_shown()");
  const hiddenPile = await queue(`source=hidden&host=${store.host}`);
  check("queue: the hidden pile, with each block's reviews", hiddenPile.items.length > 0 && hiddenPile.items.every((i: { hidden: boolean; reviews: unknown[] }) => i.hidden && i.reviews.length > 0), JSON.stringify(hiddenPile).slice(0, 200));
  const retakes = await queue("source=retakes");
  const piles = await counts();
  // Two were asked for above; a third opens by itself when a block picked for a hide happens to cover most of its page.
  const waitingRetakes = (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND block_id IS NOT NULL"))!.n;
  check("queue: page retakes waiting", waitingRetakes >= 2 && retakes.total === waitingRetakes && piles.retakes === waitingRetakes, `${retakes.total} ${JSON.stringify(piles)}`);
  const hiddenNow = (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks WHERE wall_hidden AND id NOT IN (SELECT id FROM blocks WHERE wall_hidden_reason IS NULL)"))!.n;
  const allHidden = await queue("source=hidden&limit=50");
  check("queue: the hidden count is the blocks hidden by a review, and the pile lists exactly those", piles.hidden === hiddenNow && allHidden.total === hiddenNow
    && allHidden.items.length === Math.min(hiddenNow, 50) && allHidden.items.every((i: { hidden: boolean }) => i.hidden), `${piles.hidden} ${allHidden.total} ${hiddenNow}`);
  const onPage = await queue(`source=hidden&host=${store.host}&vp=desktop&page=home`);
  check("queue: filters narrow a pile by store, viewport and page type", onPage.total > 0 && onPage.total < allHidden.total
    && onPage.items.every((i: { block: { host: string; viewport: string; pageType: string } }) => i.block.host === store.host && i.block.viewport === "desktop" && i.block.pageType === "home"), `${onPage.total} of ${allHidden.total}`);
  const fresh = await queue("source=unreviewed&limit=50");
  const reviewed = new Set((await rows<{ block_id: string }>("SELECT block_id FROM block_reviews WHERE block_id IS NOT NULL")).map((r) => r.block_id));
  check("queue: not yet reviewed leaves out every reviewed block", fresh.items.length > 0 && fresh.items.every((i: { block: { id: string } }) => !reviewed.has(i.block.id)) && piles.unreviewed === fresh.total);
  const oneStore = await queue(`source=unreviewed&host=${store.host}&limit=50`);
  check("queue: not yet reviewed filters by store", oneStore.total > 0 && oneStore.total < fresh.total && oneStore.items.every((i: { block: { host: string } }) => i.block.host === store.host));
  check("queue: each block comes with its place on the page and its neighbours",
    fresh.items.every((i: { page: { at: number; of: number } }) => i.page.at >= 1 && i.page.at <= i.page.of)
    && fresh.items.some((i: { page: { above: unknown; below: unknown } }) => i.page.above || i.page.below));
  const mine = await (await reviewsRoute.GET(req("/api/reviews?mine=1", { cookie: staff }))).json();
  check("My reviews: each with its status and what was done", mine.total >= 8 && mine.items.every((i: { review: { status: string; resolutionNote: string | null } }) => i.review.status === "open" || Boolean(i.review.resolutionNote)), String(mine.total));
  const history = await (await reviewsRoute.GET(req(`/api/reviews?block=${wallBlock}`, { cookie: staff }))).json();
  check("a block's history: hidden, then brought back", history.hidden === false && history.items.length === 2 && history.items[0].review.action === "keep" && history.items[1].review.action === "hide");

  // ------------------------------------------------------------ 12. the script, on the same table
  const third = (await one<{ id: string }>("SELECT id FROM sites WHERE id NOT IN ($1, $2) ORDER BY host LIMIT 1", [store.id, other.id]))!;
  const [x, y, w] = await rows<{ id: string; url: string }>(
    "SELECT b.id, p.url FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.site_id=$1 AND b.viewport='mobile' ORDER BY p.url, b.block_index LIMIT 3", [third.id]);
  // The agent's own retake is for a page of another store, so the one a blank hide opens is not mistaken for it.
  const z = (await one<{ id: string }>("SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.site_id=$1 AND b.viewport='mobile' ORDER BY b.id LIMIT 1", [other.id]))!;
  const dir = await mkdtemp(resolve(tmpdir(), "review-acceptance-"));
  const answers = resolve(dir, "answers.jsonl");
  await writeFile(answers, [
    { id: x.id, action: "hide", issue: "blank", score: 1, reason: "grey card" },
    { id: y.id, action: "keep", score: 3 },
    { id: z.id, action: "retake", issue: "overlay", reason: "cookie banner" },
  ].map((line) => JSON.stringify(line)).join("\n"));
  const script2 = async (name: string, ...args: string[]) => (await run("npm", ["run", "-s", name, "--", ...args], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
  const script = (...args: string[]) => script2("hide-blocks", ...args);
  let said = await script("--from", answers, "--reviewer", "acceptance-agent", "--apply");
  const fromAgent = await rows<{ block_id: string; action: string; status: string; score: number | null; scope: string }>(
    "SELECT block_id, action, status, score, scope FROM block_reviews WHERE reviewer_label='acceptance-agent' ORDER BY created_at, action");
  const of = (id: string, action: string) => fromAgent.find((r) => r.block_id === id && r.action === action);
  check("hide-blocks --from writes each answer as an agent's review", (await hidden(x.id)) && of(x.id, "hide")?.status === "applied" && of(y.id, "keep")?.status === "applied"
    && of(y.id, "keep")?.score === 3 && of(z.id, "retake")?.status === "open", `${said.trim().split("\n").at(-1)} ${JSON.stringify(fromAgent)}`);
  check("and its hide of a blank block opens a page retake too", fromAgent.some((r) => r.block_id === x.id && r.action === "retake" && r.scope === "page" && r.status === "open"));
  await script("--from", answers, "--reviewer", "acceptance-agent", "--apply");
  check("running it again records nothing twice", (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE reviewer_label='acceptance-agent'"))!.n === fromAgent.length);
  const aiHid = await queue("source=hidden&by=agent&limit=50"), peopleHid = await queue("source=hidden&by=person&limit=50");
  const idsOf = (pile: { items: { block: { id: string } }[] }) => pile.items.map((i) => i.block.id);
  check("queue: Hidden narrowed to what the AI hid, or to what people hid", idsOf(aiHid).includes(x.id) && !idsOf(peopleHid).includes(x.id) && peopleHid.total > 0
    && aiHid.total + peopleHid.total === (await queue("source=hidden")).total, `${aiHid.total} + ${peopleHid.total}`);
  const unsure = await queue("source=ai-unsure");
  check("queue: the agent's middle score is in AI unsure", unsure.items.some((i: { block: { id: string } }) => i.block.id === y.id) && (await counts())["ai-unsure"] === unsure.total, String(unsure.total));
  const left = (await (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: w.id, action: "hide", issue: "low-value", apply: false } }))).json()).review;
  said = await script("--open", "--apply");
  const applied = await one<{ status: string; resolved_by: string }>("SELECT status, resolved_by FROM block_reviews WHERE id=$1", [left.id]);
  check("hide-blocks --open applies a flag a person left open", (await hidden(w.id)) && applied?.status === "applied" && applied.resolved_by === "hide-blocks", said.trim());
  said = await script("--status");
  check("hide-blocks --status counts people and agents together", /by people/.test(said) && /by agents/.test(said) && /page retakes waiting/.test(said), said.trim());
  const ticks = resolve(dir, "bring-back.txt");
  await writeFile(ticks, `bring this one back: ${x.id}`);
  await script("--unhide", ticks, "--apply");
  check("hide-blocks --unhide brings a block back and closes its hide review", !(await hidden(x.id))
    && (await one<{ status: string }>("SELECT status FROM block_reviews WHERE reviewer_label='acceptance-agent' AND block_id=$1 AND action='hide'", [x.id]))?.status === "rejected");

  // ------------------------------------------------------------ 13. a type corrected by hand
  const used = new Set([a.id, b.id, c.id, d.id, wallBlock, samePage?.id]);
  const e = blocks.filter((k) => !used.has(k.id)).at(-1)!;
  const tagging = async (id: string) => (await one<{ block_type: string | null; tags: string[]; tag_source: string; locked: boolean }>(
    "SELECT block_type, tags, tag_source, tag_locked_at IS NOT NULL AS locked FROM blocks WHERE id=$1", [id]))!;
  const was = await tagging(e.id);
  const wanted = was.block_type === "hero" ? "footer" : "hero";
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", type: wanted } }));
  out = await res.json();
  let now = await tagging(e.id);
  check("a type correction sets the type and locks it against the tagger", res.status === 201 && out.review.status === "applied" && now.block_type === wanted && now.tag_source === "manual" && now.locked,
    `${res.status} ${JSON.stringify(now)}`);
  check("the record says what was set, what it replaced and why", out.review.action === "retag" && out.review.proposedType === wanted && out.review.issue === "wrong-type"
    && out.review.resolutionNote === `Type set to ${wanted} (was ${e.type}).` && JSON.stringify(now.tags) === JSON.stringify(was.tags), out.review.resolutionNote);
  // The block as every list sends it (toBlock): its label, its "Found in" chip and "similar" read blockType.
  const { findBlock } = await import("@/server/blocks");
  const sent = await findBlock(e.id, "http://localhost");
  const captured = (await one<{ type_hint: string }>("SELECT type_hint FROM blocks WHERE id=$1", [e.id]))!.type_hint;
  check("the block is sent with the corrected type, its capture name untouched", sent?.blockType === wanted && sent.typeHint === captured, JSON.stringify({ blockType: sent?.blockType, typeHint: sent?.typeHint }));
  const shown = await (await reviewsRoute.GET(req(`/api/reviews?block=${e.id}`, { cookie: staff }))).json();
  check("the panel is told the type is now a person's", shown.type === wanted && shown.tagSource === "manual" && shown.items[0].review.proposedType === wanted);
  res = await reviewRoute.PATCH(req(`/api/reviews/${out.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: out.review.id }));
  now = await tagging(e.id);
  check("undo gives the block back exactly what it had, and back to the tagger", res.status === 200 && JSON.stringify(now) === JSON.stringify(was), JSON.stringify(now));
  check("and the block is sent as it was before", ((await findBlock(e.id, "http://localhost"))?.blockType ?? null) === was.block_type);
  check("refused: a type or a style tag outside the taxonomy, or no type",
    (await bad({ blockId: e.id, action: "retag", type: "my-own-type" })) === 400 && (await bad({ blockId: e.id, action: "retag", type: "hero", tags: ["shiny"] })) === 400
    && (await bad({ blockId: e.id, action: "retag" })) === 400 && JSON.stringify(await tagging(e.id)) === JSON.stringify(was));
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", type: "faq", tags: ["minimal", "dark"], apply: false } }));
  const suggestion = (await res.json()).review;
  check("a suggested type waits: open, block untouched", res.status === 201 && suggestion.status === "open" && suggestion.proposedType === "faq" && JSON.stringify(await tagging(e.id)) === JSON.stringify(was));
  res = await reviewRoute.PATCH(req(`/api/reviews/${suggestion.id}`, { method: "PATCH", cookie: staff, json: { decision: "retag" } }), ctx({ id: suggestion.id }));
  out = await res.json();
  now = await tagging(e.id);
  check("a decision sets the suggested type and tags", res.status === 200 && out.review.status === "applied" && now.block_type === "faq" && JSON.stringify(now.tags) === JSON.stringify(["minimal", "dark"]) && now.tag_source === "manual");
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", type: "newsletter" } }));
  const second = (await res.json()).review;
  await reviewRoute.PATCH(req(`/api/reviews/${second.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: second.id }));
  now = await tagging(e.id);
  check("undoing a second correction returns to the first, still locked", now.block_type === "faq" && now.tag_source === "manual" && now.locked, JSON.stringify(now));
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: customer, json: { blockId: e.id, action: "retag", type: "hero" } }));
  check("a customer cannot correct a type", res.status === 404 && (await tagging(e.id)).block_type === "faq");

  // ------------------------------------------------------------ 14. nothing leaves its page
  const after = await one<{ blocks: number; pages: number }>("SELECT (SELECT count(*)::int FROM blocks) AS blocks, (SELECT count(*)::int FROM pages) AS pages");
  check("no block was deleted or moved on its page by any of this", after!.blocks === before!.blocks && after!.pages === before!.pages && (await layout()) === pageLayout);

  // ------------------------------------------------------------ 15. retakes reach the crawler, and a new capture answers them
  said = await script2("retakes");
  const waitingFor = await rows<{ host: string; url: string }>("SELECT DISTINCT capture_key->>'host' AS host, capture_key->>'url' AS url FROM block_reviews WHERE action='retake' AND status='open'");
  check("npm run retakes lists every page waiting, and the crawl that recaptures them", waitingFor.length > 0 && waitingFor.every((r) => said.includes(r.url))
    && /npm run crawl -- --hosts \S+ --recapture/.test(said), said.trim().split("\n").slice(0, 3).join(" | "));
  const hostsOut = (await script2("retakes", "--hosts")).trim().split(",");
  check("npm run retakes -- --hosts gives the stores alone", JSON.stringify([...hostsOut].sort()) === JSON.stringify([...new Set(waitingFor.map((r) => r.host))].sort()), hostsOut.join(","));
  // The page of block c has a retake waiting (section 5). A capture of it made after that, imported:
  const manifests: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(resolve(dir, entry.name));
      else if (entry.name === "manifest.json") manifests.push(resolve(dir, entry.name));
    }
  };
  await walk(resolve(here, "../../fixtures/manifests"));
  let recaptured: { page: { url: string; capturedAt: string } } | null = null;
  for (const file of manifests) {
    const manifest = JSON.parse(await readFile(file, "utf8"));
    if (manifest.page.url === c.url && manifest.site.host.toLowerCase() === store.host) { recaptured = manifest; break; }
  }
  if (recaptured) {
    // Section 6 of the brief: what was decided about this page's blocks must still hold after it is captured again.
    // Five blocks nobody has touched: hidden, typed by hand, kept and flagged ones that the new capture
    // has unchanged, and a hidden one that comes back three times as tall with other words.
    type PageBlock = { id: string; viewport: string; block_index: number };
    const free = await rows<PageBlock>(
      `SELECT b.id, b.viewport, b.block_index FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
       WHERE s.host=$1 AND p.url=$2 AND NOT b.wall_hidden AND b.tag_source='ai'
         AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=b.id OR r.applied_blocks @> ARRAY[b.id]) ORDER BY b.viewport, b.block_index`, [store.host, c.url]);
    const [k1, k2, k3, k4, k5] = free;
    check("a page with five untouched blocks to follow through a recapture", free.length >= 5, String(free.length));
    const post = async (json: Record<string, unknown>) => (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }))).json();
    const hid1 = await post({ blockId: k1.id, action: "hide", issue: "low-value", comment: "Nothing to learn from" });
    const typed = await post({ blockId: k2.id, action: "retag", type: "faq" });
    const hid3 = await post({ blockId: k3.id, action: "hide", issue: "sliver" });
    await post({ blockId: k4.id, action: "keep" });
    const flag5 = await post({ blockId: k5.id, action: "hide", issue: "overlay", apply: false });
    const changed = (recaptured as unknown as { blocks: { viewport: string; index: number; height: number; text: string; textLength: number }[] }).blocks
      .find((m) => m.viewport === k3.viewport && m.index === k3.block_index)!;
    changed.height = changed.height * 3 + 600;
    changed.text = "Entirely different words fill this part of the page now that the store has been redesigned from the top down";
    changed.textLength = changed.text.length;
    const reviewsBefore = await reviewCount();
    // Every hidden block of the page but the one that changes is carried: the ones hidden here and the blank ones hidden earlier.
    const hiddenOnPage = (await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2 AND b.wall_hidden`, [store.host, c.url]))!.n;
    const blocksBefore = (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks"))!.n;

    recaptured.page.capturedAt = new Date(Date.now() + 60_000).toISOString();
    const fresh2 = resolve(dir, "recapture", "page");
    await mkdir(fresh2, { recursive: true });
    await writeFile(resolve(fresh2, "manifest.json"), JSON.stringify(recaptured));
    const imported = (await run("npm", ["run", "-s", "import", "--", resolve(dir, "recapture")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
    const answered = await one<{ status: string; resolved_by: string; resolution_note: string }>(
      "SELECT status, resolved_by, resolution_note FROM block_reviews WHERE action='retake' AND capture_key->>'url'=$1 AND capture_key->>'host'=$2 ORDER BY created_at LIMIT 1", [c.url, store.host]);
    check("importing a newer capture of the page answers its retake", answered?.status === "applied" && answered.resolved_by === "import" && /Captured again on \d{4}-\d\d-\d\d\./.test(answered.resolution_note)
      && /page retakes answered/.test(imported), `${JSON.stringify(answered)} ${imported.trim().split("\n").at(-3)}`);
    const others = await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND capture_key->>'url'<>$1", [c.url]);
    check("and only that page's: the other retakes still wait", others!.n > 0, String(others?.n));

    // ---------------------------------------------------------- 16. reviews survive the recapture
    const fresh = await rows<PageBlock>(
      `SELECT b.id, b.viewport, b.block_index FROM blocks b WHERE b.capture_id=(SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
         WHERE s.host=$1 AND p.url=$2 ORDER BY c.captured_at DESC LIMIT 1)`, [store.host, c.url]);
    const nowOf = (old: PageBlock) => fresh.find((f) => f.viewport === old.viewport && f.block_index === old.block_index)!.id;
    const [n1, n2, n3, n4, n5] = [k1, k2, k3, k4, k5].map(nowOf);
    const review = async (id: string) => (await one<{ block_id: string; status: string; applied_blocks: string[]; resolution_note: string | null; comment: string | null }>(
      "SELECT block_id, status, applied_blocks, resolution_note, comment FROM block_reviews WHERE id=$1", [id]))!;
    const blocksAfter = (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks"))!.n;
    check("the recapture made new blocks and removed none", n1 !== k1.id && blocksAfter === blocksBefore + fresh.length, `${blocksBefore} -> ${blocksAfter}`);

    const reason = async (id: string) => (await one<{ r: string | null }>("SELECT wall_hidden_reason AS r FROM blocks WHERE id=$1", [id]))!.r;
    let moved = await review(hid1.review.id);
    check("a hidden block is still hidden in the new capture, for the same reason", (await hidden(n1)) && (await reason(n1)) === "review: low-value: Nothing to learn from" && !(await onWall(n1)), String(await reason(n1)));
    check("and its review now covers the new block", moved.status === "applied" && moved.block_id === n1 && JSON.stringify(moved.applied_blocks) === JSON.stringify([n1]), JSON.stringify(moved));
    check("the importer says what it carried", imported.includes(`${hiddenOnPage - 1} hides and 1 hand-set type carried to the new captures, 1 review waiting on blocks that changed`), imported.split("\n").find((line) => line.startsWith("Done:")));
    check("a block hidden as blank and captured blank again stays hidden", await hidden(nowOf((await one<PageBlock>("SELECT id, viewport, block_index FROM blocks WHERE id=$1", [c.id]))!)));

    now = await tagging(n2);
    check("a hand-set type is on the new block, still locked against the tagger", now.block_type === "faq" && now.tag_source === "manual" && now.locked, JSON.stringify(now));
    check("and the correction's review follows it", (await review(typed.review.id)).block_id === n2);

    moved = await review(hid3.review.id);
    const asked = await one<{ id: string; status: string; reviewer_label: string; action: string; issue: string; comment: string; parent_id: string }>(
      "SELECT id, status, reviewer_label, action, issue, comment, parent_id FROM block_reviews WHERE block_id=$1 ORDER BY created_at DESC LIMIT 1", [n3]);
    check("a hidden block that came back different is visible, not hidden by guess", !(await hidden(n3)));
    check("its hide is closed saying why, and no longer counts as hidden", moved.status === "rejected" && moved.applied_blocks.length === 0
      && /No longer in force: this page was captured again on \d{4}-\d\d-\d\d and the block came back different/.test(moved.resolution_note ?? ""), JSON.stringify(moved));
    const pileNow = await queue(`source=hidden&host=${store.host}`);
    check("the hidden pile lists the carried block and not the old one", pileNow.items.some((i: { block: { id: string } }) => i.block.id === n1)
      && !pileNow.items.some((i: { block: { id: string } }) => i.block.id === k1.id || i.block.id === k3.id || i.block.id === n3), String(pileNow.items.length));
    check("and a review waits on it for a person, saying what was decided before", asked?.status === "open" && asked.reviewer_label === "import" && asked.action === "hide" && asked.issue === "sliver"
      && asked.parent_id === hid3.review.id && /Hidden from the wall before this page was captured again on \d{4}-\d\d-\d\d \(reviewer@blimp\.test: Sliver\)/.test(asked.comment), JSON.stringify(asked));
    const flaggedNow = (await (await flagsRoute.GET(req("/api/reviews/flags", { cookie: staff }))).json()).ids as string[];
    check("staff see it flagged on the wall", flaggedNow.includes(n3) && flaggedNow.includes(n5) && !flaggedNow.includes(n1));

    check("a block someone kept is not 'not yet reviewed' again", (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE block_id=$1 AND action='keep'", [n4]))!.n === 1);
    check("a flag that was waiting waits on the new block", (await review(flag5.review.id)).block_id === n5 && (await review(flag5.review.id)).status === "open");
    res = await reviewRoute.PATCH(req(`/api/reviews/${flag5.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "hide" } }), ctx({ id: flag5.review.id }));
    check("and deciding it hides the block the wall shows now", res.status === 200 && (await hidden(n5)) && !(await hidden(k5.id)), String(res.status));

    // Bringing the carried block back reaches the new block, closes the hide, and a second import of the same capture leaves it alone.
    out = await post({ blockId: n1, action: "keep" });
    moved = await review(hid1.review.id);
    check("bringing a carried block back works on the new block and closes its hide", out.hidden === false && !(await hidden(n1)) && moved.status === "rejected" && /Brought back/.test(moved.resolution_note ?? ""), JSON.stringify(moved));
    res = await reviewRoute.PATCH(req(`/api/reviews/${typed.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: typed.review.id }));
    now = await tagging(n2);
    check("undoing a carried correction hands the new block back to the tagger", res.status === 200 && now.block_type === null && now.tag_source === "ai" && !now.locked, JSON.stringify(now));
    const reviewsMid = await reviewCount();
    const again2 = (await run("npm", ["run", "-s", "import", "--", resolve(dir, "recapture")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
    check("importing the same capture a second time carries nothing again", !(await hidden(n1)) && (await tagging(n2)).tag_source === "ai" && (await reviewCount()) === reviewsMid && !/carried to the new captures/.test(again2)
      && reviewsMid > reviewsBefore, again2.trim().split("\n").at(-3));
  } else check("a fixture manifest for the page with a retake", false, c.url);
} catch (error) {
  console.error(error);
  failed++;
} finally {
  await local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll review checks passed");
process.exit(failed ? 1 : 0);
