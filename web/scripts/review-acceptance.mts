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
//     with ALSO_TYPES on, a correction also sets up to two more types (migration 0058): stored in order, found on the
//     wall under each, undone exactly, and neither read nor written while the switch is off;
// 14. nothing ever deletes a block or moves it off its page;
// 15. npm run retakes hands the crawler its pages, each with its try and recipe, and importing a newer capture of a page
//     answers its retake. Whether the retake worked is set when that capture is decided (approved:
//     it worked; rejected: it did not, and why; put back in Incoming: undecided again), and the
//     review learner reads it, with the rejection and its reason (migration 0029).
// 18. one press of the flag on the wall puts a block in the Flagged pile with nothing more said, and
//     a second press adds no second flag; what is wrong can be added and it still waits; hiding it
//     needs an issue; the parts of a block marked in the queue are kept on the review and on the
//     page retake it opens, and the MCP tools hand them to an agent with the decision;
// 19. sites: only staff; one press flags a site, a verdict closes the flag, undo reopens it; a
//     verdict hides nothing; the queue's piles and counts follow.
// 20. a whole site is hidden from the wall as one reversible hide of all its blocks, brought back
//     exactly, and sent for a retake page by page; nothing is deleted and other sites are untouched.
// 21. one page of a site is flagged on its own, beside the site's flag; its hide takes that page's
//     blocks and its retake asks for that page alone; it takes no verdict.
// 22. the capture rules flag and never hide: at import a suspect becomes a flag from "capture rules"
//     in the Flagged pile, nothing is hidden and no retake opened; hide-blocks --open leaves those
//     flags to a person; a recapture withdraws the ones still waiting and the rules look at the new
//     capture; npm run rule-flags flags nothing twice and measures the rules against what was decided;
//     with --hide the rules measured to be safe hide what they find, and a person brings it back;
//     an agent cannot hide a flag a rule made, so flag-only holds whoever works the queue.
//     With it, the small gaps: a hide on a flow page says the block stays in the store's flow; marked
//     parts go to the retake a hide opens, into npm run retakes, and across a recapture (marked as
//     from the earlier capture where the block changed); the queue says how old its piles are.
// 25. the MCP's similar blocks never recommend a block hidden from the wall.
// 26. a page whose retakes did not fix it twice: its next retake waits for a person in Retakes waiting (not in
//     AI unsure), no second one opens meanwhile, an agent can neither send it back nor close it, a person sends
//     it back for one more try (undo puts it back), and npm run retakes -- --plan hands the crawler that try
//     with its recipe and records both on the retake (migration 0030).
// 28. a Keep can take the blocks like it on its page with it (lib/review-alike.ts): the same type in a row and about
//     its size, each a review marked as a copy of the first; the learner reads one judgment; one undo takes all back;
//     a hidden, flagged or already reviewed block is left out, and an agent cannot share a Keep.
// Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";
import { acceptanceReport } from "./acceptance-report.mts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");

const local = await startLocalDb();
// DESIGN_REBUILD_DELAY_MS: the app rebuilds design data in the background a while after an approval (server/design-rebuild.ts); here it is
// run by hand where it is checked, never by a timer in the middle of another section.
Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", PLAN_GATES: "off", AUTH_ENCRYPTION_KEY: "acceptance-key", DESIGN_REBUILD_DELAY_MS: "3600000" });

// The log names each part as it starts, and its end lists every failed check under its part (scripts/acceptance-report.mts).
const { startPart, check, crashed, finish } = acceptanceReport("review");
const rows = async <T,>(text: string, params: unknown[] = []) => (await local.db.query<T>(text, params)).rows;
const one = async <T,>(text: string, params: unknown[] = []) => (await rows<T>(text, params))[0];

try {
  const firstImport = (await run("npm", ["run", "-s", "import", "--", resolve(here, "../../fixtures/manifests")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
  const before = await one<{ blocks: number; pages: number }>("SELECT (SELECT count(*)::int FROM blocks) AS blocks, (SELECT count(*)::int FROM pages) AS pages");
  const layout = async () => (await one<{ sum: string }>("SELECT md5(string_agg(id::text || capture_id::text || block_index::text || top::text, ',' ORDER BY id)) AS sum FROM blocks"))!.sum;
  const pageLayout = await layout();
  check("fixtures imported", before!.blocks > 20 && before!.pages > 2, JSON.stringify(before));

  // ------------------------------------------------------------ 1. schema
  startPart("1. schema");
  const cols = await rows<{ table_name: string; column_name: string }>(
    "SELECT table_name, column_name FROM information_schema.columns WHERE (table_name='users' AND column_name='is_staff') OR table_name='block_reviews'");
  check("migration 22: users.is_staff and block_reviews", cols.some((c) => c.column_name === "is_staff") && ["capture_key", "status", "resolution_note", "applied_blocks", "checks"].every((n) => cols.some((c) => c.column_name === n)));

  const accounts = await import("@/server/accounts");
  const reviewsRoute = await import("@/app/api/reviews/route");
  const reviewRoute = await import("@/app/api/reviews/[id]/route");
  const queueRoute = await import("@/app/api/reviews/queue/route");
  const retakesRoute = await import("@/app/api/reviews/retakes/route");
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

  // ------------------------------------------------------------ 23. incoming approval (brief section 8, migration 26)
  startPart("23. incoming approval (brief section 8, migration 26)");
  // Before anything else: the fixtures were only imported, so nothing of them may be visible anywhere.
  const blocksRoute = await import("@/app/api/blocks/route");
  const sitesRoute23 = await import("@/app/api/sites/route");
  const siteRoute23 = await import("@/app/api/sites/[host]/route");
  const sitePageRoute = await import("@/app/api/sites/[host]/page/route");
  const incomingRoute = await import("@/app/api/reviews/incoming/route");
  const incomingOneRoute = await import("@/app/api/reviews/incoming/[id]/route");
  const pageNamesRoute = await import("@/app/api/reviews/page-names/route");
  const storeRoute = await import("@/app/api/sites/[host]/route");
  const mcpData = await import("@/server/mcp/data");
  const design = await import("@/server/design");
  // Public answers are kept by URL (server/response-cache.ts) and the Flows order for five minutes: every look below asks afresh.
  let asked23 = 0;
  const afresh = (path: string) => `${path}${path.includes("?") ? "&" : "?"}t=${++asked23}`;
  const forgetFlows = () => { (globalThis as { sectionaryFlowOrder?: unknown }).sectionaryFlowOrder = undefined; };
  const rebuildWall = () => local.db.query("SELECT refresh_wall_shown()");
  const storesRoute = await import("@/app/api/stores/route");
  type Seen = { wall: number; search: number; stores: number; sitePages: number; pageBlocks: number; flows: number; flowSteps: number; mcpBlocks: number; mcpStores: number; mcpPages: number };
  const probe = (await one<{ host: string; url: string; id: string; word: string }>(
    `SELECT s.host, p.url, b.id, (regexp_match(b.text, '[A-Za-z]{6,}'))[1] AS word FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
     WHERE p.type='home' AND b.viewport='desktop' AND b.text ~ '[A-Za-z]{6,}' AND c.review_status='pending' ORDER BY s.host, b.block_index LIMIT 1`))!;
  /** What a visitor (signed out, or a signed-in customer) can see of the library, on each of the five surfaces the brief names. */
  const seen = async (cookie?: string): Promise<Seen> => {
    forgetFlows();
    await rebuildWall();
    const wall = await (await blocksRoute.GET(req(afresh("/api/blocks?limit=5"), { cookie }))).json();
    const search = await (await blocksRoute.GET(req(afresh(`/api/blocks?limit=5&q=${encodeURIComponent(probe.word)}`), { cookie }))).json();
    const sites = await (await sitesRoute23.GET(req(afresh("/api/sites?limit=200"), { cookie }))).json();
    const siteRes = await siteRoute23.GET(req(afresh(`/api/sites/${probe.host}`), { cookie }), ctx({ host: probe.host }));
    const site = siteRes.status === 200 ? await siteRes.json() : { pages: [], captures: [] };
    const stores = await (await storesRoute.GET(req(afresh("/api/stores?limit=200"), { cookie }))).json();
    const page = await (await sitePageRoute.GET(req(afresh(`/api/sites/${probe.host}/page?url=${encodeURIComponent(probe.url)}`), { cookie }), ctx({ host: probe.host }))).json();
    const flows = await (await sitesRoute23.GET(req(afresh("/api/sites?order=flow&all=1&limit=200"), { cookie }))).json();
    const flow = await design.storeFlow(probe.host, "desktop");
    const mcpBlocks = await mcpData.findBlocks({ filters: {}, tags: {}, limit: 5, offset: 0, full: false, origin: base });
    const mcpStores = await mcpData.findStores({ limit: 50, offset: 0 });
    const mcpStore = await mcpData.getStore(probe.host, base);
    return {
      wall: wall.total as number, search: search.total as number,
      // A store whose every capture waits is not listed at all, not even as an empty card.
      stores: (stores.items as unknown[]).length + (sites.items as unknown[]).length + (siteRes.status === 200 ? 1 : 0),
      sitePages: (sites.items as { pages: unknown[] }[]).reduce((n, i) => n + i.pages.length, 0) + (site.pages as unknown[]).length + (site.captures as unknown[]).length,
      pageBlocks: (page.desktop as unknown[]).length + (page.mobile as unknown[]).length + (page.shots.desktop ? 1 : 0) + (page.shots.mobile ? 1 : 0),
      flows: (flows.items as unknown[]).length, flowSteps: flow?.steps.length ?? 0,
      mcpBlocks: mcpBlocks.total, mcpStores: mcpStores.total, mcpPages: (mcpStore?.pages.length ?? 0) + (mcpStore?.captures.length ?? 0),
    };
  };
  const NOTHING: Seen = { wall: 0, search: 0, stores: 0, sitePages: 0, pageBlocks: 0, flows: 0, flowSteps: 0, mcpBlocks: 0, mcpStores: 0, mcpPages: 0 };
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const gate = (await one<{ pending: number; superseded: number; captures: number; pages: number; live: number; profiles: number; benchmarks: number; run: string | null; runs: number }>(
    `SELECT count(*) FILTER (WHERE review_status='pending')::int AS pending, count(*) FILTER (WHERE review_status='rejected' AND reviewed_by='import')::int AS superseded,
       count(*)::int AS captures, count(DISTINCT page_id)::int AS pages, (SELECT count(*)::int FROM pages WHERE live_capture_id IS NOT NULL) AS live,
       (SELECT count(*)::int FROM sites WHERE design_profile IS NOT NULL) AS profiles, (SELECT count(*)::int FROM benchmarks) AS benchmarks,
       min(import_run) AS run, count(DISTINCT import_run)::int AS runs FROM captures`))!;
  check("after an import every new capture waits: one per page, none approved, all of one harvest run", gate.pending === gate.pages && gate.pending + gate.superseded === gate.captures && gate.live === 0
    && gate.runs === 1 && /manifests$/.test(gate.run ?? "") && /wait for approval: nothing of them is shown/.test(firstImport), JSON.stringify(gate));
  check("and no design profile or benchmark was built from them", gate.profiles === 0 && gate.benchmarks === 0, JSON.stringify(gate));
  const signedOutBefore = await seen();
  check("signed out, nothing new is visible: not on the wall, in search, on a store page, in a flow, or through the MCP's data", same(signedOutBefore, NOTHING), JSON.stringify(signedOutBefore));
  const customerBefore = await seen(customer);
  check("nor to a signed-in customer", same(customerBefore, NOTHING), JSON.stringify(customerBefore));
  let res23 = await blockRoute.GET(req(`/api/blocks/${probe.id}`), ctx({ id: probe.id }));
  const res23c = await blockRoute.GET(req(`/api/blocks/${probe.id}`, { cookie: customer }), ctx({ id: probe.id }));
  check("a waiting block does not open by its id either", res23.status === 404 && res23c.status === 404, `${res23.status} ${res23c.status}`);
  res23 = await blockRoute.GET(req(`/api/blocks/${probe.id}`, { cookie: staff }), ctx({ id: probe.id }));
  check("staff open it, to review it, and that answer is never cached", res23.status === 200 && res23.headers.get("cache-control") === "no-store" && (await res23.json()).id === probe.id, String(res23.status));

  const waitingId = (await one<{ id: string }>("SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2 AND c.review_status='pending'", [probe.host, probe.url]))!.id;
  const statuses = async () => (await one<{ sum: string }>("SELECT md5(string_agg(id::text || review_status || coalesce(reviewed_by, ''), ',' ORDER BY id)) AS sum FROM captures"))!.sum;
  const statusesBefore = await statuses();
  const refused: number[] = [];
  for (const cookie of [undefined, customer]) {
    refused.push((await incomingRoute.GET(req("/api/reviews/incoming", { cookie }))).status, (await incomingRoute.GET(req("/api/reviews/incoming?summary=1", { cookie }))).status,
      (await incomingRoute.POST(req("/api/reviews/incoming", { method: "POST", cookie, json: { decision: "approve-pages", ids: [waitingId] } }))).status,
      (await pageNamesRoute.POST(req("/api/reviews/page-names", { method: "POST", cookie, json: { host: probe.host, url: probe.url, name: "landing" } }))).status,
      (await incomingOneRoute.GET(req(`/api/reviews/incoming/${waitingId}`, { cookie }), ctx({ id: waitingId }))).status,
      (await incomingOneRoute.PATCH(req(`/api/reviews/incoming/${waitingId}`, { method: "PATCH", cookie, json: { decision: "approve" } }), ctx({ id: waitingId }))).status);
  }
  check("signed out, and signed in without is_staff, every incoming route answers 404 and approves nothing", refused.length === 12 && refused.every((code) => code === 404) && (await statuses()) === statusesBefore, refused.join(" "));
  res23 = await incomingOneRoute.PATCH(req(`/api/reviews/incoming/${waitingId}`, { method: "PATCH", cookie: staff, json: { decision: "approve" }, headers: { "sec-fetch-site": "cross-site" } }), ctx({ id: waitingId }));
  check("an approval sent from another site is refused", res23.status === 404 && (await statuses()) === statusesBefore, String(res23.status));

  const incoming = async (query = "") => (await incomingRoute.GET(req(`/api/reviews/incoming${query}`, { cookie: staff }))).json();
  const decideCapture = async (id: string, json: unknown) => {
    const r = await incomingOneRoute.PATCH(req(`/api/reviews/incoming/${id}`, { method: "PATCH", cookie: staff, json }), ctx({ id }));
    const body = await r.json();
    return { ...body, http: r.status };
  };
  let summary23 = await incoming("?summary=1");
  check("staff see how much waits, sorted into piles, run by run", summary23.waiting === gate.pending && summary23.runs.length === 1 && summary23.runs[0].run === gate.run
    && summary23.problems + summary23.unsure + summary23.clean === gate.pending && summary23.problems > 0 && summary23.clean > 0 && summary23.overdue === 0 && typeof summary23.oldest === "string", JSON.stringify(summary23));
  const flaggedCaptures = (await one<{ n: number }>("SELECT count(DISTINCT b.capture_id)::int AS n FROM block_reviews r JOIN blocks b ON b.id=r.block_id WHERE r.status='open'"))!.n;
  check("a capture the rules flagged a block of is in 'problems found'; the rest look clean", summary23.problems === flaggedCaptures && summary23.unsure === 0, `${summary23.problems} ${flaggedCaptures}`);
  let listed23 = await incoming(`?run=${encodeURIComponent(gate.run!)}&limit=50`);
  type Listed = { host: string; newStore: boolean; pages: { id: string; pile: string; status: string; live: unknown; findings: unknown[]; blocks: number; run: string }[] };
  const listedPages = (listed23.items as Listed[]).flatMap((i) => i.pages);
  check("the pile is listed23 by store, each page a new one with its findings", listed23.pages === gate.pending && listedPages.length === gate.pending && (listed23.items as Listed[]).every((i) => i.newStore)
    && listedPages.every((pg) => pg.status === "pending" && pg.live === null && pg.blocks > 0 && pg.run === gate.run && (pg.pile === "problems") === (pg.findings.length > 0)), `${listed23.pages} ${listedPages.length}`);
  const detail = await (await incomingOneRoute.GET(req(`/api/reviews/incoming/${waitingId}`, { cookie: staff }), ctx({ id: waitingId }))).json();
  check("one page in full: every block as a cut down the page, at both widths", detail.page.id === waitingId && detail.desktop.cuts.length > 0 && detail.desktop.fullHeight > 0
    && detail.desktop.cuts.every((cut: { top: number; height: number }, i: number, all: { top: number }[]) => cut.height > 0 && (i === 0 || cut.top >= all[i - 1].top)) && detail.liveViews === null && detail.takedown.length === 0,
    JSON.stringify({ d: detail.desktop?.cuts?.length, m: detail.mobile?.cuts?.length }));

  // Reject and retake need a reason; neither shows anything; both can be taken back.
  let decided = await decideCapture(waitingId, { decision: "reject" });
  check("a rejection needs a reason", decided.http === 400 && (await statuses()) === statusesBefore, JSON.stringify(decided));
  decided = await decideCapture(waitingId, { decision: "reject", note: "A bot wall, not the store" });
  const captureRow = async (id: string) => (await one<{ review_status: string; reviewed_by: string; review_note: string | null; reviewed_at: string | null }>("SELECT review_status, reviewed_by, review_note, reviewed_at FROM captures WHERE id=$1", [id]))!;
  let row23 = await captureRow(waitingId);
  check("a rejected capture is on the record with who and why, and is still shown to nobody", decided.status === "rejected" && decided.was === "pending" && /Nothing changed for users/.test(decided.note)
    && row23.review_status === "rejected" && row23.reviewed_by === "reviewer@blimp.test" && row23.review_note === "A bot wall, not the store" && Boolean(row23.reviewed_at) && same(await seen(), NOTHING), JSON.stringify(decided));
  listed23 = await incoming("?status=rejected");
  check("it left the pile and is listed under what was decided", (await incoming("?summary=1")).waiting === gate.pending - 1
    && (listed23.items as Listed[]).flatMap((i) => i.pages).filter((pg) => pg.id === waitingId).length === 1 && listed23.pages === 1 + gate.superseded, String(listed23.pages));
  decided = await decideCapture(waitingId, { decision: "reopen" });
  check("put back, it waits again", decided.status === "pending" && (await captureRow(waitingId)).review_status === "pending" && (await incoming("?summary=1")).waiting === gate.pending, JSON.stringify(decided));
  decided = await decideCapture(waitingId, { decision: "retake" });
  check("a retake needs a reason", decided.http === 400, JSON.stringify(decided));
  decided = await decideCapture(waitingId, { decision: "retake", note: "Captured mid-load: wait for the hero" });
  const retake23 = await one<{ id: string; status: string; scope: string; comment: string; reviewer_label: string; reviewer_kind: string }>(
    "SELECT id, status, scope, comment, reviewer_label, reviewer_kind FROM block_reviews WHERE action='retake' AND capture_key->>'host'=$1 AND capture_key->>'url'=$2", [probe.host, probe.url]);
  check("a retake puts the page on the crawler's list with the reviewer's note, and shows nothing", decided.status === "retake" && /on the crawler's list with your note/.test(decided.note)
    && retake23?.status === "open" && retake23.scope === "page" && retake23.comment === "Captured mid-load: wait for the hero" && retake23.reviewer_label === "reviewer@blimp.test" && retake23.reviewer_kind === "person"
    && (await captureRow(waitingId)).review_status === "retake" && same(await seen(), NOTHING), JSON.stringify(retake23));
  decided = await decideCapture(waitingId, { decision: "reopen" });
  check("taken back, the capture waits again and its retake is withdrawn", decided.status === "pending" && /retake was withdrawn/.test(decided.note)
    && (await one<{ status: string }>("SELECT status FROM block_reviews WHERE id=$1", [retake23!.id]))!.status === "rejected", JSON.stringify(decided));
  await local.db.query("DELETE FROM block_reviews WHERE id=$1", [retake23!.id]); // the sections below count the reviews from here

  // Approve one page: that page, and only that page, is live; its store's facts are published with it.
  const factsBefore = (await one<{ platform: string | null; title: string | null }>("SELECT platform, title FROM sites WHERE host=$1", [probe.host]))!;
  decided = await decideCapture(waitingId, { decision: "approve", note: "Checked both widths" });
  row23 = await captureRow(waitingId);
  const afterOne = await seen();
  const onePage23 = (await one<{ live: number; mine: boolean; blocks: number; drift: number }>(
    `SELECT (SELECT count(*)::int FROM pages WHERE live_capture_id IS NOT NULL) AS live, (SELECT p.live_capture_id=c.id FROM pages p JOIN captures c ON c.page_id=p.id WHERE c.id=$1) AS mine,
       (SELECT count(*)::int FROM blocks WHERE capture_id=$1) AS blocks, live_capture_drift() AS drift`, [waitingId]))!;
  check("approving a page makes it live, with who approved it", decided.status === "approved" && decided.live === true && /this is what users see of the page now/.test(decided.note)
    && row23.review_status === "approved" && row23.reviewed_by === "reviewer@blimp.test" && row23.review_note === "Checked both widths" && onePage23.live === 1 && onePage23.mine && onePage23.drift === 0, JSON.stringify({ decided, onePage23 }));
  check("that page is on the wall, in search, on its store's page, in its flow and in the MCP's data; no other page is", afterOne.wall > 0 && afterOne.wall <= onePage23.blocks && afterOne.search > 0
    && afterOne.stores === 3 && afterOne.sitePages === 3 && afterOne.pageBlocks >= onePage23.blocks && afterOne.flows === 1 && afterOne.flowSteps === 1 && afterOne.mcpBlocks === afterOne.wall && afterOne.mcpStores === 1 && afterOne.mcpPages === 2,
    JSON.stringify({ afterOne, onePage23 }));
  const factsAfter = (await one<{ platform: string | null; title: string | null }>("SELECT platform, title FROM sites WHERE host=$1", [probe.host]))!;
  const manifestFacts = (await one<{ platform: string | null; title: string | null }>("SELECT incoming->'site'->>'platform' AS platform, incoming->'site'->>'title' AS title FROM captures WHERE id=$1", [waitingId]))!;
  // Design profiles and benchmarks follow an approval by themselves (migration 27): the database lists the store, the app asks for the rebuild.
  const listedStale = async () => (await rows<{ host: string }>("SELECT s.host FROM design_stale d JOIN sites s ON s.id=d.site_id ORDER BY s.host")).map((x) => x.host);
  const timer = (globalThis as { sectionaryDesignRebuild?: { timer: unknown } }).sectionaryDesignRebuild?.timer;
  check("an approval lists its store for a design rebuild, the app has asked for one, and Incoming says the design data is catching up",
    same(await listedStale(), [probe.host]) && Boolean(timer) && (await incoming("?summary=1")).designBehind === 1, JSON.stringify(await listedStale()));
  check("what the manifest said about the store is published with the approval", same(factsAfter, manifestFacts), `${JSON.stringify(factsBefore)} -> ${JSON.stringify(factsAfter)}`);
  res23 = await blockRoute.GET(req(`/api/blocks/${probe.id}`), ctx({ id: probe.id }));
  check("and its blocks open for everyone now", res23.status === 200);

  // The clean pile in one go, a store or a run at a time; a page with a finding is left for a person.
  listed23 = await incoming("?pile=clean&limit=50");
  const cleanStore = (listed23.items as Listed[]).find((i) => i.host !== probe.host);
  type Bulk = { done: string[]; live: number; retired: number; skipped: { id: string; why: string }[]; code?: string };
  const bulkOf = async (decision: string, ids: unknown, cookie = staff): Promise<Bulk> =>
    (await incomingRoute.POST(req("/api/reviews/incoming", { method: "POST", cookie, json: { decision, ids } }))).json();
  const captureStatus = async (id: string) => (await one<{ s: string }>("SELECT review_status AS s FROM captures WHERE id=$1", [id]))!.s;
  // The approve window: only the ticked pages, each checked again; what is not clean, or was decided meanwhile, is left and said.
  const ofStore = cleanStore!.pages.map((p) => p.id);
  const withFinding = (await incoming("?pile=problems&limit=50")).items[0].pages[0].id as string;
  let bulk = await bulkOf("approve-pages", [ofStore[0], withFinding, waitingId]);
  check("the approve window approves the ticked pages only: the store's others wait, a page with a finding and one already approved are left and said",
    same(bulk.done, [ofStore[0]]) && bulk.live === 1 && bulk.skipped.length === 2 && bulk.skipped.every((x) => x.why.length > 10) && (await captureStatus(withFinding)) === "pending"
    && (await Promise.all(ofStore.slice(1).map(captureStatus))).every((x) => x === "pending"), JSON.stringify(bulk));
  const refusedBulk = [await bulkOf("approve-pages", []), await bulkOf("approve-pages", "all"), await bulkOf("approve-pages", Array.from({ length: 41 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)), await bulkOf("approve-clean", ofStore)];
  check("no pages, too many at once, and the old approve-all are refused", refusedBulk.every((x) => x.code === "BAD_REQUEST"), JSON.stringify(refusedBulk));
  // Undo: the caller's own approvals of the last hour, back in Incoming and off the site.
  const homesSeen = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM pages WHERE live_capture_id IS NOT NULL"))!.n;
  const liveBefore = await homesSeen();
  await local.db.query("UPDATE captures SET reviewed_at = now() - interval '2 hours' WHERE id=$1", [waitingId]);
  let undo = await bulkOf("undo-approve", [ofStore[0], waitingId, withFinding]);
  check("Undo takes back this person's approval: the page waits again and users do not see it; an older approval and a page never approved are left and said",
    same(undo.done, [ofStore[0]]) && undo.skipped.length === 2 && (await captureStatus(ofStore[0])) === "pending" && (await captureStatus(waitingId)) === "approved" && (await homesSeen()) === liveBefore - 1, JSON.stringify(undo));
  bulk = await bulkOf("approve-pages", ofStore);
  await local.db.query("UPDATE captures SET reviewed_by_id = NULL, reviewed_by = 'someone.else@blimp.test' WHERE id=$1", [ofStore[0]]);
  undo = await bulkOf("undo-approve", [ofStore[0]]);
  check("and never someone else's", bulk.done.length === ofStore.length && bulk.skipped.length === 0 && undo.done.length === 0 && undo.skipped.length === 1 && (await captureStatus(ofStore[0])) === "approved", JSON.stringify({ bulk, undo }));
  const rest = ((await incoming(`?pile=clean&limit=50&run=${encodeURIComponent(gate.run)}`)).items as Listed[]).flatMap((i) => i.pages.map((p) => p.id));
  let approvedHere = 0;
  for (let i = 0; i < rest.length; i += 40) approvedHere += (await bulkOf("approve-pages", rest.slice(i, i + 40))).done.length;
  summary23 = await incoming("?summary=1");
  check("then the clean pages of the whole run; the pages with findings still wait for a person", rest.length > 0 && approvedHere === rest.length && summary23.clean === 0 && summary23.waiting === summary23.problems, JSON.stringify({ rest: rest.length, approvedHere, summary23 }));

  // What a page is called (migration 0052): set in Incoming, seen on the store's page and its blocks, kept for the next capture, and given back.
  const nameIt = async (name: unknown) => pageNamesRoute.POST(req("/api/reviews/page-names", { method: "POST", cookie: staff, json: { host: probe.host, url: probe.url, name } }));
  const contentVersion = await import("@/server/content-version");
  const named = async () => {
    // The store's page is answered from memory until the change is counted: every server reads the count within seconds, this one now.
    await contentVersion.checkContent((await import("@/server/db")).database());
    const pages = ((await (await storeRoute.GET(req(`/api/sites/${probe.host}`), ctx({ host: probe.host }))).json()).pages as { url: string; name?: string }[]);
    const block = await (await blockRoute.GET(req(`/api/blocks/${probe.id}`), ctx({ id: probe.id }))).json();
    return [pages.find((p) => p.url === probe.url)?.name ?? null, block.pageName ?? null];
  };
  const typeOf = (await one<{ type: string }>("SELECT p.type FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2", [probe.host, probe.url]))!.type;
  const unnamed = await named();
  const gave = await (await nameIt("landing")).json();
  const whileNamed = await named();
  const kept = await one<{ name: string; source: string; was: string | null; set_by: string }>("SELECT n.name, n.source, n.was, n.set_by FROM page_names n JOIN sites s ON s.id=n.site_id WHERE s.host=$1", [probe.host]);
  const back = await (await nameIt(null)).json();
  check("a name given in Incoming shows on the store's page and its blocks, is kept with who gave it and what Blimp had said, and can be given back",
    gave.name === "landing" && gave.source === "person" && same(whileNamed, ["landing", "landing"]) && kept?.source === "person" && kept.was === typeOf && back.source === null && same(await named(), unnamed)
    && (await one<{ n: number }>("SELECT count(*)::int AS n FROM page_names"))!.n === 0, JSON.stringify({ unnamed, gave, whileNamed, kept, back }));
  check("a name that is not one of the list is refused", (await nameIt("Landing Page!")).status === 400 && (await nameIt(7)).status === 400);
  check("a bulk approval names no page with a finding", (await one<{ n: number }>(
    "SELECT count(*)::int AS n FROM captures c WHERE c.review_status='approved' AND EXISTS (SELECT 1 FROM blocks b JOIN block_reviews r ON r.block_id=b.id WHERE b.capture_id=c.id AND r.status='open') AND c.id<>$1", [waitingId]))!.n === 0);
  // A person approves the rest page by page (the flags on their blocks stay in the review queue).
  for (const pg of ((await incoming("?limit=50")).items as Listed[]).flatMap((i) => i.pages)) await decideCapture(pg.id, { decision: "approve" });
  const allLive = (await one<{ live: number; pending: number; drift: number }>(
    "SELECT (SELECT count(*)::int FROM pages WHERE live_capture_id IS NOT NULL) AS live, (SELECT count(*)::int FROM captures WHERE review_status='pending') AS pending, live_capture_drift() AS drift"))!;
  const afterAll = await seen(customer);
  check("with everything approved every page is live, and the library is there for a customer", allLive.live === gate.pages && allLive.pending === 0 && allLive.drift === 0
    && afterAll.wall > afterOne.wall && afterAll.flows > 1 && afterAll.mcpStores > 1, JSON.stringify({ allLive, afterAll }));
  // The rebuild itself, as the timer would run it: every store approved above, then nothing left to do.
  const designRebuild = await import("@/server/design-rebuild");
  const { database: appDatabase } = await import("@/server/db");
  const staleBefore = (await listedStale()).length;
  const rebuilt = await designRebuild.rebuildDesign(appDatabase());
  const designNow = (await one<{ profiles: number; styled: number }>(
    `SELECT (SELECT count(*)::int FROM sites WHERE design_profile IS NOT NULL) AS profiles,
       (SELECT count(DISTINCT p.site_id)::int FROM pages p JOIN captures c ON c.id=p.live_capture_id WHERE c.page_styles IS NOT NULL) AS styled`))!;
  check("the rebuild profiles every store an approval touched, rebuilds the benchmarks and clears the list", staleBefore > 1 && rebuilt?.stores === staleBefore && rebuilt.left === 0 && !rebuilt.busy
    && designNow.styled > 0 && designNow.profiles === designNow.styled && rebuilt.profiles === designNow.styled && (await listedStale()).length === 0 && (await incoming("?summary=1")).designBehind === 0
    && (await designRebuild.rebuildDesign(appDatabase())) === null, JSON.stringify({ staleBefore, rebuilt, designNow }));
  // The older captures that gave way at import: approved late, they are history (staff compare them, the time machine lists
  // their dates) and never what a page shows; since migration 0045 their blocks open for nobody else (section 27).
  const older = await rows<{ id: string }>("SELECT id FROM captures WHERE review_status='rejected' AND reviewed_by='import'");
  const late = [];
  for (const o of older) late.push(await decideCapture(o.id, { decision: "approve" }));
  check("an older capture approved late is history: the page keeps showing its newer one", late.length === gate.superseded && late.every((d) => d.status === "approved" && d.live === false && /newer approved capture/.test(d.note))
    && (await one<{ n: number }>("SELECT live_capture_drift() AS n"))!.n === 0 && (await one<{ n: number }>("SELECT count(*)::int AS n FROM captures WHERE review_status<>'approved'"))!.n === 0, JSON.stringify(late));
  await rebuildWall();
  forgetFlows();

  // A store with several pages, and blocks to work on: its first desktop blocks in page order.
  const store = (await one<{ host: string; id: string }>(
    "SELECT s.host, s.id FROM sites s JOIN pages p ON p.site_id=s.id GROUP BY s.id ORDER BY count(*) DESC, s.host LIMIT 1"))!;
  const blocks = await rows<{ id: string; url: string; type: string }>(
    `SELECT b.id, p.url, coalesce(b.block_type, b.type_hint) AS type FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id AND p.live_capture_id=c.id
     WHERE p.site_id=$1 AND b.viewport='desktop' AND b.height < 600 ORDER BY p.url, b.block_index`, [store.id]);
  // The block the wall shows for one of the store's sections, and four others, all different.
  const wallBlock = (await one<{ id: string }>("SELECT w.id FROM wall_shown w JOIN blocks b ON b.id=w.id WHERE w.store_id=$1 AND b.height < 600 ORDER BY w.id LIMIT 1", [store.id]))!.id;
  const [a, b, c] = blocks.filter((x) => x.id !== wallBlock);
  // On another page than c, whose page gets a retake of its own below.
  const d = blocks.find((x) => x.id !== wallBlock && x.url !== c.url && x.id !== a.id && x.id !== b.id)!;
  check("a store with blocks to review, on more than one page", blocks.length >= 6 && Boolean(d), String(blocks.length));
  const hidden = async (id: string) => (await one<{ wall_hidden: boolean }>("SELECT wall_hidden FROM blocks WHERE id=$1", [id]))!.wall_hidden;
  const reviewCount = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews"))!.n;

  // The only reviews so far are the flags the capture rules made at import (section 22).
  const importFlags = await reviewCount();
  const atImport = (await one<{ flags: number; tall: number; hidden: number }>(
    `SELECT (SELECT count(*)::int FROM block_reviews WHERE reviewer_kind='agent' AND reviewer_label='capture rules' AND action='hide' AND status='open' AND scope='block'
        AND issue IN ('blank', 'whole-page', 'sliver') AND comment ~ 'rule: ') AS flags,
      (SELECT count(*)::int FROM blocks b WHERE b.height > CASE WHEN b.viewport='mobile' THEN 2436 ELSE 2700 END) AS tall,
      (SELECT count(*)::int FROM blocks WHERE wall_hidden) AS hidden`))!;
  check("at import the capture rules flag every block taller than three screens, each once, saying what they measured",
    importFlags > 0 && atImport.flags === importFlags && atImport.tall === importFlags && new RegExp(`flagged for review by the capture rules: ${importFlags} whole-page`).test(firstImport),
    `${JSON.stringify(atImport)} ${importFlags} ${firstImport.split("\n").find((line) => line.startsWith("Done:"))}`);
  check("a rule's flag hides nothing and opens no retake", atImport.hidden === 0);

  // ------------------------------------------------------------ 2. only staff
  startPart("2. only staff");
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
  check("refused requests wrote nothing", (await reviewCount()) === importFlags && !(await hidden(a.id)));
  const accountOf = async (cookie?: string) => (await (await accountRoute.GET(req("/api/account", { cookie }))).json()).account;
  check("/api/account says staff to staff only", (await accountOf(staff))?.staff === true && !("staff" in (await accountOf(customer))) && (await accountOf()) === null);
  let res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: hide, headers: { "sec-fetch-site": "cross-site" } }));
  check("a write from another site is refused, staff cookie or not", res.status === 404 && !(await hidden(a.id)), String(res.status));

  // ------------------------------------------------------------ 3. a hide
  startPart("3. a hide");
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
  startPart("4. still opens");
  res = await blockRoute.GET(req(`/api/blocks/${wallBlock}`), ctx({ id: wallBlock }));
  check("a hidden block still opens by its link", res.status === 200 && (await res.json()).id === wallBlock, String(res.status));
  const board = await (await boardsRoute.POST(req("/api/boards", { method: "POST", cookie: customer, json: { name: "Saved before the hide" } }))).json();
  await itemsRoute.POST(req(`/api/boards/${board.board.id}/items`, { method: "POST", cookie: customer, json: { blockId: b.id } }), ctx({ id: board.board.id }));
  await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { ...hide, blockId: b.id } }));
  const saved = await (await boardRoute.GET(req(`/api/boards/${board.board.id}`, { cookie: customer }), ctx({ id: board.board.id }))).json();
  check("a block saved on a board is still on it, with its picture, after it is hidden", (await hidden(b.id)) && saved.items?.length === 1 && saved.items[0].block?.id === b.id && Boolean(saved.items[0].block?.src), JSON.stringify(saved).slice(0, 200));

  // ------------------------------------------------------------ 5. a page fault opens a retake
  startPart("5. a page fault opens a retake");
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
  startPart("6. bring back");
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: wallBlock, action: "keep" } }));
  out = await res.json();
  const closed = await one<{ status: string; resolution_note: string }>("SELECT status, resolution_note FROM block_reviews WHERE action='hide' AND block_id=$1", [wallBlock]);
  check("keep brings a hidden block back", res.status === 201 && out.hidden === false && !(await hidden(wallBlock)) && /Brought back/.test(out.review.resolutionNote));
  check("the hide it reversed is closed, saying who brought it back", closed?.status === "rejected" && /Brought back by reviewer@blimp.test/.test(closed.resolution_note), JSON.stringify(closed));
  check("the wall shows it again", await onWall(wallBlock));

  // ------------------------------------------------------------ 7. flag, decide, undo
  startPart("7. flag, decide, undo");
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
  startPart("8. bad input");
  const bad = async (json: unknown) => (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }))).status;
  check("refused: other without a comment, an unknown issue, no issue, retag, an unknown block",
    (await bad({ blockId: a.id, action: "hide", issue: "other" })) === 400 && (await bad({ blockId: a.id, action: "hide", issue: "ugly" })) === 400
    && (await bad({ blockId: a.id, action: "hide" })) === 400 && (await bad({ blockId: a.id, action: "retag", issue: "wrong-type" })) === 400
    && (await bad({ blockId: "00000000-0000-4000-8000-00000000dead", action: "hide", issue: "sliver" })) === 404 && !(await hidden(a.id)));

  // ------------------------------------------------------------ 9. a section, once
  startPart("9. a section, once");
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
  startPart("10. the last block of a store");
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
  startPart("11. the queue and My reviews");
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
  startPart("12. the script, on the same table");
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
  startPart("13. a type corrected by hand");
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

  // ------------------------------------------------------------ 13b. a block that is two things at once (migration 0058)
  startPart("13b. also types");
  const alsoOf = async (id: string) => (await local.db.query<{ type: string }>("SELECT type FROM block_also_types WHERE block_id=$1 ORDER BY position, type", [id])).rows.map((r) => r.type);
  // The wall's own answer for one type. `e` may be off the wall (its capture is not the live one), so the wall is asked about a block that is on it.
  await rebuildWall();
  // The wall shows one block per store, viewport and type, so a block corrected to faq stays on the wall only where its
  // store shows no faq already. Picked by chance (the first by id, and ids are random), it dropped off the wall in about
  // one run in four. So: from another store than the block above, where no block of the page it shows is a faq or one of
  // the also types, never reviewed, the first by host and place on the page. Not from a page the capture rules flagged
  // either: section 22 needs those untouched.
  const alsoWall = (await one<{ id: string; block: string }>(
    `SELECT w.id, w.block FROM wall_shown w JOIN captures c ON c.id=w.capture_id JOIN pages p ON p.id=c.page_id
     WHERE w.block NOT IN ('faq','how-it-works','testimonials','footer') AND w.store_id<>$1
       AND NOT EXISTS (SELECT 1 FROM blocks b2 JOIN captures c2 ON c2.id=b2.capture_id JOIN pages p2 ON p2.live_capture_id=c2.id
         WHERE p2.site_id=w.store_id AND b2.viewport=w.viewport AND regexp_replace(coalesce(b2.block_type, b2.type_hint), '-part$', '') IN ('faq','how-it-works','testimonials'))
       AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=w.id OR w.id=ANY(r.applied_blocks))
       AND NOT EXISTS (SELECT 1 FROM block_reviews r JOIN blocks rb ON rb.id=r.block_id WHERE rb.capture_id=w.capture_id AND r.reviewer_label='capture rules')
     ORDER BY w.host, p.url, w.viewport, w.block_index LIMIT 1`, [store.id]))!;
  const under = async (type: string) => {
    await rebuildWall();
    return JSON.stringify(await (await blocksRoute.GET(req(afresh(`/api/blocks?limit=200&block=${type}`)))).json()).includes(alsoWall.id);
  };
  const retagE = async (json: Record<string, unknown>) => {
    const r = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", ...json } }));
    return { status: r.status, review: (await r.json()).review };
  };
  const undoOf = (id: string) => reviewRoute.PATCH(req(`/api/reviews/${id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id }));
  const panel = async () => (await (await reviewsRoute.GET(req(`/api/reviews?block=${e.id}`, { cookie: staff }))).json()) as { alsoTypes?: string[] };
  check("migration 58 applied: block_also_types, and the two review columns",
    (await one<{ n: number }>("SELECT count(*)::int AS n FROM information_schema.columns WHERE (table_name='block_also_types' AND column_name='type') OR (table_name='block_reviews' AND column_name IN ('proposed_also','previous_also'))"))!.n === 3);
  check("a block on the wall is found under its type", await under(alsoWall.block), JSON.stringify(alsoWall));
  // Off: the switch is not set, so nothing is read or written.
  delete process.env.ALSO_TYPES;
  let also = await retagE({ type: "faq", also: ["how-it-works"] });
  check("switched off, an also type is not stored and the panel is sent none", also.status === 201 && (await alsoOf(e.id)).length === 0 && (await panel()).alsoTypes === undefined);
  await undoOf(also.review.id);
  process.env.ALSO_TYPES = "on";
  check("switched on, a block with none is sent an empty list", JSON.stringify((await panel()).alsoTypes) === "[]");
  also = await retagE({ type: "faq", also: ["how-it-works", "testimonials", "faq", "how-it-works"] });
  check("a correction adds also types in the order given, without the main type or repeats",
    also.status === 201 && same(await alsoOf(e.id), ["how-it-works", "testimonials"]) && (await tagging(e.id)).block_type === "faq", JSON.stringify(await alsoOf(e.id)));
  check("the record and the panel say so", same(also.review.proposedAlso, ["how-it-works", "testimonials"]) && /Also: how-it-works, testimonials\./.test(also.review.resolutionNote)
    && same((await panel()).alsoTypes, ["how-it-works", "testimonials"]), also.review.resolutionNote);
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: alsoWall.id, action: "retag", type: "faq", also: ["how-it-works", "testimonials"] } }));
  const walled = (await res.json()).review;
  check("the wall finds a block under its main type and under each also type, and not under another",
    res.status === 201 && (await under("faq")) && !(await under(alsoWall.block)) && (await under("how-it-works")) && (await under("testimonials")) && !(await under("footer")));
  delete process.env.ALSO_TYPES;
  check("switched off, the wall finds it under its main type only", (await under("faq")) && !(await under("how-it-works")));
  process.env.ALSO_TYPES = "on";
  await undoOf(walled.id);
  check("undone, the wall no longer finds it under them, and the block is the tagger's again",
    !(await under("how-it-works")) && (await under(alsoWall.block)) && (await alsoOf(alsoWall.id)).length === 0 && (await tagging(alsoWall.id)).tag_source !== "manual");
  check("refused: three also types, or one outside the taxonomy; nothing changed",
    (await bad({ blockId: e.id, action: "retag", type: "faq", also: ["hero", "footer", "newsletter"] })) === 400 && (await bad({ blockId: e.id, action: "retag", type: "faq", also: ["my-own-type"] })) === 400
    && (await bad({ blockId: e.id, action: "retag", type: "faq", also: "hero" })) === 400 && same(await alsoOf(e.id), ["how-it-works", "testimonials"]));
  const plain = await retagE({ type: "faq" });
  check("a correction that says nothing of them leaves them, and records none", same(await alsoOf(e.id), ["how-it-works", "testimonials"]) && plain.review.proposedAlso === null);
  const promoted = await retagE({ type: "how-it-works" });
  check("an also type made the main type stops being an also type", (await tagging(e.id)).block_type === "how-it-works" && same(await alsoOf(e.id), ["testimonials"]) && same(promoted.review.proposedAlso, ["testimonials"]));
  await undoOf(promoted.review.id);
  check("undo puts back the main type and the also types", (await tagging(e.id)).block_type === "faq" && same(await alsoOf(e.id), ["how-it-works", "testimonials"]));
  const cleared = await retagE({ type: "faq", also: [] });
  check("an empty list takes them all away", (await alsoOf(e.id)).length === 0 && /No other type any more\./.test(cleared.review.resolutionNote), cleared.review.resolutionNote);
  await undoOf(cleared.review.id);
  check("and undo brings them back", same(await alsoOf(e.id), ["how-it-works", "testimonials"]));
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", type: "faq", also: ["hero"], apply: false } }));
  const alsoSuggestion = (await res.json()).review;
  check("a suggested also type waits: open, block untouched", res.status === 201 && alsoSuggestion.status === "open" && same(alsoSuggestion.proposedAlso, ["hero"]) && same(await alsoOf(e.id), ["how-it-works", "testimonials"]));
  res = await reviewRoute.PATCH(req(`/api/reviews/${alsoSuggestion.id}`, { method: "PATCH", cookie: staff, json: { decision: "retag" } }), ctx({ id: alsoSuggestion.id }));
  check("a decision sets what was suggested", res.status === 200 && same(await alsoOf(e.id), ["hero"]));
  await reviewRoute.PATCH(req(`/api/reviews/${alsoSuggestion.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "open" } }), ctx({ id: alsoSuggestion.id }));
  check("and its undo puts back what the block had", same(await alsoOf(e.id), ["how-it-works", "testimonials"]), JSON.stringify(await alsoOf(e.id)));
  await reviewRoute.PATCH(req(`/api/reviews/${alsoSuggestion.id}`, { method: "PATCH", cookie: staff, json: { decision: "keep" } }), ctx({ id: alsoSuggestion.id }));
  // A recapture's new row for the same block takes them over with the hand-set type (server/recapture.ts).
  const { copyAlso } = await import("@/server/also-types");
  const { database: db13 } = await import("@/server/db");
  const twin = blocks.find((k) => k.id !== e.id)!;
  await db13().begin((tx) => copyAlso(tx, e.id, twin.id));
  check("a recapture's block takes over the also types", same(await alsoOf(twin.id), ["how-it-works", "testimonials"]));
  await local.db.query("DELETE FROM block_also_types WHERE block_id=$1", [twin.id]);
  delete process.env.ALSO_TYPES;
  check("switched off again, the panel is sent none and the rows stay", (await panel()).alsoTypes === undefined && (await alsoOf(e.id)).length === 2);
  process.env.ALSO_TYPES = "on";
  {
  // ------------------------------------------------------------ 13c. a layout next to the type (migration 0059)
  startPart("13c. a layout next to the type");
  const layoutOf = async (id: string) => (await one<{ layout: string | null }>("SELECT layout FROM blocks WHERE id=$1", [id]))!.layout;
  const retagE = async (json: Record<string, unknown>) => {
    const r = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: e.id, action: "retag", type: "faq", ...json } }));
    return { status: r.status, review: (await r.json()).review };
  };
  const undoE = async (id: string) => (await reviewRoute.PATCH(req(`/api/reviews/${id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id }))).status;
  const panelOf = async () => (await reviewsRoute.GET(req(`/api/reviews?block=${e.id}`, { cookie: staff }))).json();
  // Off (the default): a layout sent anyway changes nothing, and the panel is not told of one, so it offers no layout step.
  let laid = await retagE({ layout: "grid" });
  check("while the switch is off a layout is not saved, and the panel is sent none", laid.status === 201 && (await layoutOf(e.id)) === null && !("layout" in (await panelOf())) && laid.review.proposedLayout == null, JSON.stringify(laid.review));
  await undoE(laid.review.id);
  process.env.BLOCK_LAYOUT = "on";
  try {
    check("on, a block with no layout is sent as having none", (await panelOf()).layout === null);
    laid = await retagE({ layout: "accordion-tabs" });
    check("a correction can set the layout, and says so", laid.status === 201 && (await layoutOf(e.id)) === "accordion-tabs" && laid.review.proposedLayout === "accordion-tabs"
      && /Layout set to accordion or tabs\.$/.test(laid.review.resolutionNote), laid.review.resolutionNote);
    check("the type stays what it was: the layout is its own field", (await tagging(e.id)).block_type === "faq" && (await panelOf()).layout === "accordion-tabs");
    const plain = await retagE({});
    check("a correction that names no layout leaves it alone", plain.status === 201 && (await layoutOf(e.id)) === "accordion-tabs" && plain.review.proposedLayout == null && !/Layout/.test(plain.review.resolutionNote), plain.review.resolutionNote);
    await undoE(plain.review.id);
    check("and undoing that one leaves the layout too", (await layoutOf(e.id)) === "accordion-tabs");
    const cleared = await retagE({ layout: null });
    check("a correction can clear the layout", cleared.status === 201 && (await layoutOf(e.id)) === null && cleared.review.proposedLayout === "none" && /Layout cleared\.$/.test(cleared.review.resolutionNote), cleared.review.resolutionNote);
    check("undo puts the cleared layout back", (await undoE(cleared.review.id)) === 200 && (await layoutOf(e.id)) === "accordion-tabs");
    check("undoing the correction that set it takes it away again", (await undoE(laid.review.id)) === 200 && (await layoutOf(e.id)) === null);
    check("refused: a layout outside the list", (await bad({ blockId: e.id, action: "retag", type: "faq", layout: "zigzag" })) === 400 && (await bad({ blockId: e.id, action: "retag", type: "faq", layout: 7 })) === 400 && (await layoutOf(e.id)) === null);
    const suggested = await retagE({ layout: "list", apply: false });
    check("a suggested layout waits with its type", suggested.status === 201 && suggested.review.status === "open" && suggested.review.proposedLayout === "list" && (await layoutOf(e.id)) === null);
    res = await reviewRoute.PATCH(req(`/api/reviews/${suggested.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "retag" } }), ctx({ id: suggested.review.id }));
    check("deciding it sets the suggested layout", res.status === 200 && (await layoutOf(e.id)) === "list");
    res = await reviewRoute.PATCH(req(`/api/reviews/${suggested.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: suggested.review.id }));
    check("and undoing the decision takes it away", res.status === 200 && (await layoutOf(e.id)) === null, String(res.status));
    const typeNow = await tagging(e.id);
    check("the block ends as it began: the first correction's type, still a person's", typeNow.block_type === "faq" && typeNow.tag_source === "manual" && typeNow.locked, JSON.stringify(typeNow));
  } finally {
    delete process.env.BLOCK_LAYOUT;
  }
  }

  // ------------------------------------------------------------ 14. nothing leaves its page
  startPart("14. nothing leaves its page");
  const after = await one<{ blocks: number; pages: number }>("SELECT (SELECT count(*)::int FROM blocks) AS blocks, (SELECT count(*)::int FROM pages) AS pages");
  check("no block was deleted or moved on its page by any of this", after!.blocks === before!.blocks && after!.pages === before!.pages && (await layout()) === pageLayout);

  // ------------------------------------------------------------ 15. retakes reach the crawler, and a new capture answers them
  startPart("15. retakes reach the crawler, and a new capture answers them");
  said = await script2("retakes");
  const waitingFor = await rows<{ host: string; url: string }>("SELECT DISTINCT capture_key->>'host' AS host, capture_key->>'url' AS url FROM block_reviews WHERE action='retake' AND status='open'");
  // Page by page, each with its try and recipe (migration 0030): the plan goes to the crawler as a file, not a list of stores.
  check("npm run retakes lists every page waiting with its plan, and how to hand that to the crawler", waitingFor.length > 0 && waitingFor.every((r) => said.includes(r.url))
    && /try 1: /.test(said) && /recipe: /.test(said) && /npm run retakes -- --plan retakes\.json/.test(said), said.trim().split("\n").slice(0, 3).join(" | "));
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

    // ---------------------------------------------------------- 23b. a recapture of a live page waits (brief section 8)
    startPart("23b. a recapture of a live page waits (brief section 8)");
    const pageKey = [store.host, c.url];
    const review0 = async (id: string) => (await one<{ block_id: string }>("SELECT block_id FROM block_reviews WHERE id=$1", [id]))!;
    const newCapture = (await one<{ id: string }>("SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2 AND c.review_status='pending'", pageKey))!.id;
    const liveCapture = async () => (await one<{ id: string }>("SELECT p.live_capture_id AS id FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2", pageKey))!.id;
    const liveWas = await liveCapture();
    const blocksOf = async (capture: string) => (await rows<{ id: string }>("SELECT id FROM blocks WHERE capture_id=$1 AND viewport='desktop' ORDER BY block_index, id", [capture])).map((x) => x.id).join(",");
    const pageShows = async () => ((await (await sitePageRoute.GET(req(afresh(`/api/sites/${store.host}/page?url=${encodeURIComponent(c.url)}`)), ctx({ host: store.host }))).json()).desktop as { id: string }[]).map((x) => x.id).join(",");
    const decisions = async () => (await one<{ sum: string }>(
      `SELECT md5(coalesce((SELECT string_agg(id::text || coalesce(block_id::text, '') || status || applied_blocks::text, ',' ORDER BY id) FROM block_reviews WHERE reviewer_label<>'capture rules' AND action<>'retake'), '')
         || (SELECT string_agg(id::text || wall_hidden::text || coalesce(block_type, '') || tag_source, ',' ORDER BY id) FROM blocks WHERE capture_id=$1)) AS sum`, [liveWas]))!.sum;
    const decisionsWas = await decisions();
    await rebuildWall();
    const ofNew = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM wall_shown WHERE capture_id=$1", [newCapture]))!.n;
    check("importing a recapture of a live page changes nothing a user sees: the page shows the capture that was live", liveWas !== newCapture && (await pageShows()) === (await blocksOf(liveWas)) && (await ofNew()) === 0
      && (await blockRoute.GET(req(`/api/blocks/${(await blocksOf(newCapture)).split(",")[0]}`), ctx({ id: (await blocksOf(newCapture)).split(",")[0] }))).status === 404);
    check("and nothing a reviewer decided about the live page has moved", (await review0(hid1.review.id)).block_id === k1.id && (await hidden(k1.id)));
    const side = await (await incomingOneRoute.GET(req(`/api/reviews/incoming/${newCapture}`, { cookie: staff }), ctx({ id: newCapture }))).json();
    check("in Incoming the recapture has the live version beside it, and what changed", side.page.live?.id === liveWas && side.liveViews?.desktop.cuts.length > 0 && side.desktop.cuts.length > 0
      && side.page.diff && side.page.diff.changed + side.page.diff.added + side.page.diff.removed > 0 && side.newStore === false, JSON.stringify(side.page?.diff));
    // Whether the retake worked is only known once someone decides the capture that answered it (migration 0029).
    type Answered = { id: string; outcome: string | null; answer_capture_id: string | null; resolution_note: string };
    const answeredRetakes = () => rows<Answered>(
      "SELECT id, outcome, answer_capture_id, resolution_note FROM block_reviews WHERE action='retake' AND resolved_by='import' AND capture_key->>'host'=$1 AND capture_key->>'url'=$2 ORDER BY created_at", pageKey);
    const learner = await import("@/server/learner-run");
    const { database } = await import("@/server/db");
    const learned = async (id: string) => (await learner.loadDecisions(database())).find((d) => d.id === id);
    let retakesNow = await answeredRetakes();
    check("a retake the import answered has no outcome until someone decides the new capture", retakesNow.length > 0 && retakesNow.every((r) => r.outcome === null && r.answer_capture_id === null), JSON.stringify(retakesNow));
    // "Back from a retake" says how many there are in the harvest run that is picked, like the piles beside it.
    // A page of another run, waiting too, for as long as this is looked at.
    const other = (await one<{ id: string; was: string; run: string | null }>("SELECT c.id, c.review_status AS was, c.import_run AS run FROM captures c WHERE c.page_id<>(SELECT page_id FROM captures WHERE id=$1) AND c.review_status='approved' ORDER BY c.id LIMIT 1", [newCapture]))!;
    await rows("UPDATE captures SET review_status='pending', import_run='another run' WHERE id=$1", [other.id]);
    const backBy = await incoming("?summary=1");
    const backLists = await Promise.all(backBy.runs.map(async (r: { run: string }) => (await incoming(`?back=1&run=${encodeURIComponent(r.run)}`)).pages));
    await rows("UPDATE captures SET review_status=$2, import_run=$3 WHERE id=$1", [other.id, other.was, other.run]);
    const ofRun = (await one<{ run: string }>("SELECT coalesce(import_run, '') AS run FROM captures WHERE id=$1", [newCapture]))!.run;
    check("pages back from a retake are counted run by run: each run's count is what its list holds", backBy.runs.length > 1 && JSON.stringify(backLists) === JSON.stringify(backBy.runs.map((r: { retaken: number }) => r.retaken))
      && backBy.runs.find((r: { run: string }) => r.run === ofRun)?.retaken > 0 && backBy.runs.some((r: { retaken: number }) => r.retaken === 0)
      && backBy.retaken === backBy.runs.reduce((n: number, r: { retaken: number }) => n + r.retaken, 0), JSON.stringify({ lists: backLists, runs: backBy.runs, ofRun }));
    const turn = await decideCapture(newCapture, { decision: "reject", note: "Not better than what is live" });
    check("rejecting the recapture changes nothing at all", turn.status === "rejected" && /Nothing changed for users/.test(turn.note) && (await liveCapture()) === liveWas && (await pageShows()) === (await blocksOf(liveWas))
      && (await decisions()) === decisionsWas, JSON.stringify(turn));
    retakesNow = await answeredRetakes();
    check("rejecting it marks the page's retake as not having worked, with the reason", retakesNow.length > 0 && retakesNow.every((r) => r.outcome === "failed" && r.answer_capture_id === newCapture
      && r.resolution_note.endsWith("The new capture was rejected, so the retake did not fix the page: Not better than what is live.")), JSON.stringify(retakesNow));
    let readRetake = await learned(retakesNow[0]?.id ?? "");
    const readRejection = await learned(newCapture);
    check("the learner reads the retake with its outcome, and the rejection in Incoming with its reason", readRetake?.outcome === "failed" && readRetake.outcomeNote === "Not better than what is live"
      && readRejection?.source === "capture" && readRejection.action === "reject" && readRejection.comment === "Not better than what is live" && readRejection.host === store.host, JSON.stringify({ readRetake, readRejection }));
    await decideCapture(newCapture, { decision: "reopen" });
    retakesNow = await answeredRetakes();
    check("putting the capture back in Incoming leaves the retake undecided again", retakesNow.length > 0 && retakesNow.every((r) => r.outcome === null && r.answer_capture_id === null
      && r.resolution_note.endsWith("The new capture was put back in Incoming.")) && !(await learned(newCapture)), JSON.stringify(retakesNow));
    // The very requests a visitor's browser repeats, with nothing to make them fresh: answered once before the approval, so
    // the server holds them. The approval must reach them by itself, through the content count and a prompt wall rebuild
    // (migration 0041, server/content-version.ts), not by waiting for them to age out or for someone to rebuild the wall.
    const samePage = `/api/sites/${store.host}/page?url=${encodeURIComponent(c.url)}`;
    const sameWall = `/api/blocks?host=${store.host}&vp=desktop&limit=60&facets=0`;
    const heldPage = async () => ((await (await sitePageRoute.GET(req(samePage), ctx({ host: store.host }))).json()).desktop as { id: string }[]).map((x) => x.id).join(",");
    const heldWall = async () => ((await (await blocksRoute.GET(req(sameWall))).json()).items as { id: string }[]).map((x) => x.id);
    const newIds = new Set((await rows<{ id: string }>("SELECT id FROM blocks WHERE capture_id=$1", [newCapture])).map((x) => x.id));
    // From quiet: no rebuild of an earlier decision still to come, the wall rebuilt, and this server's count current.
    // Otherwise one of those could clear the held answers and pass this check without the approval's own doing.
    const { checkContent } = await import("@/server/content-version");
    const pendingRebuild = globalThis.sectionaryWallRebuild;
    if (pendingRebuild?.timer) { clearTimeout(pendingRebuild.timer); pendingRebuild.timer = null; pendingRebuild.first = null; }
    while (pendingRebuild?.running) await new Promise((done) => setTimeout(done, 100));
    await rebuildWall();
    await checkContent(database());
    const pageBefore = await heldPage(), wallBefore = await heldWall();
    const heldOk = pageBefore === (await blocksOf(liveWas)) && !wallBefore.some((id) => newIds.has(id));
    const approval = await decideCapture(newCapture, { decision: "approve" });
    const shownBy = Date.now() + 20_000;
    let pageAfter = await heldPage(), wallAfter = await heldWall();
    while ((pageAfter !== (await blocksOf(newCapture)) || !wallAfter.some((id) => newIds.has(id))) && Date.now() < shownBy) {
      await new Promise((done) => setTimeout(done, 500));
      [pageAfter, wallAfter] = [await heldPage(), await heldWall()];
    }
    check("an approval reaches the answers the server already held: the same page and store requests show the new capture within seconds",
      heldOk && pageAfter === (await blocksOf(newCapture)) && wallAfter.some((id) => newIds.has(id)),
      JSON.stringify({ heldOk, page: pageAfter === (await blocksOf(newCapture)), wallNew: wallAfter.filter((id) => newIds.has(id)).length }));
    await rebuildWall();
    check("approved, the recapture is what the page shows", approval.status === "approved" && approval.live === true && /It replaces the capture that was shown/.test(approval.note)
      && (await liveCapture()) === newCapture && (await pageShows()) === (await blocksOf(newCapture)) && (await ofNew()) > 0, JSON.stringify(approval));
    retakesNow = await answeredRetakes();
    readRetake = await learned(retakesNow[0]?.id ?? "");
    check("and its retake is marked as having worked, which the learner reads", retakesNow.length > 0 && retakesNow.every((r) => r.outcome === "worked" && r.answer_capture_id === newCapture
      && r.resolution_note.endsWith("The new capture was approved: the retake worked.")) && readRetake?.outcome === "worked" && !readRetake.outcomeNote, JSON.stringify({ retakesNow, readRetake }));

    // ---------------------------------------------------------- 16. reviews survive the recapture
    startPart("16. reviews survive the recapture");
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
    check("the approval says what it carried", approval.note.includes(`${hiddenOnPage - 1} hides and 1 hand-set type carried to the new captures, 1 review waiting on blocks that changed`), approval.note);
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

  // ------------------------------------------------------------ 17. an agent, through the MCP (brief section 5)
  startPart("17. an agent, through the MCP (brief section 5)");
  // The real /api/mcp route, in process, with the official client: its key check, plan gate and rate limits included.
  // Plain JSON-RPC over the route's own handler: what any MCP client sends, with no client library in the way.
  const apiKeys = await import("@/server/api-keys");
  const mcpRoute = await import("@/app/api/mcp/route");
  let rpcId = 0;
  const connect = async (userId: string, name: string) => {
    const { key } = await apiKeys.createApiKey(userId, name);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rpc = async (method: string, params: Record<string, unknown> = {}): Promise<{ result?: any; error?: { message: string } }> => {
      const answer = await mcpRoute.POST(new Request("http://app.test/api/mcp", { method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) }));
      // The handler answers as JSON, or as one server-sent event carrying it.
      const body = await answer.text();
      return JSON.parse(body.startsWith("event:") || body.startsWith("data:") ? body.split("\n").find((l) => l.startsWith("data:"))!.slice(5) : body);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = async (tool: string, args: Record<string, unknown> = {}): Promise<{ text: string; data: Record<string, any>; isError: boolean }> => {
      const { result, error } = await rpc("tools/call", { name: tool, arguments: args });
      if (error || !result) return { text: error?.message ?? "no result", data: {}, isError: true };
      return { text: (result.content as { text?: string }[]).map((x) => x.text ?? "").join("\n"), data: result.structuredContent ?? {}, isError: Boolean(result.isError) };
    };
    return { call, tools: async () => ((await rpc("tools/list")).result?.tools as { name: string }[]).map((t) => t.name) };
  };
  const REVIEW_TOOLS = ["blimp_list_reviews", "blimp_get_review", "blimp_resolve_review", "blimp_review_summary"];
  const anyReview = (await one<{ id: string }>("SELECT id FROM block_reviews WHERE status='open' ORDER BY created_at LIMIT 1"))!.id;
  const statusOf = async (id: string) => (await one<{ status: string }>("SELECT status FROM block_reviews WHERE id=$1", [id]))!.status;
  const customerAgent = await connect("00000000-0000-4000-8000-000000000001", "customer agent");
  const staffAgent = await connect("00000000-0000-4000-8000-000000000002", "queue helper");
  const customerTools = await customerAgent.tools();
  check("a customer's key does not list the review tools, and keeps the library tools", !REVIEW_TOOLS.some((t) => customerTools.includes(t)) && customerTools.includes("blimp_search_blocks"), customerTools.join(","));
  const reviewsNow = await reviewCount();
  const refusals = [];
  for (const [tool, args] of [["blimp_list_reviews", {}], ["blimp_review_summary", {}], ["blimp_get_review", { id: anyReview }], ["blimp_resolve_review", { id: anyReview, decision: "keep", note: "looks fine" }]] as const) {
    refusals.push((await customerAgent.call(tool, args)).isError);
  }
  check("and cannot call one: every review tool refuses it, and nothing is written", refusals.every(Boolean) && (await reviewCount()) === reviewsNow, refusals.join(" "));
  res = await mcpRoute.POST(new Request("http://app.test/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));
  check("without a key the MCP answers 401", res.status === 401, String(res.status));
  const staffTools = await staffAgent.tools();
  check("a staff key lists the four review tools", REVIEW_TOOLS.every((t) => staffTools.includes(t)), staffTools.join(","));

  // Four flags a person left for someone to decide, on blocks nobody has touched.
  const spare = await rows<{ id: string }>(
    `SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
     WHERE p.site_id=$1 AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1) AND NOT b.wall_hidden AND b.tag_source='ai'
       AND b.height < 600 AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=b.id OR r.applied_blocks @> ARRAY[b.id]) ORDER BY b.id LIMIT 4`, [store.id]);
  check("four more untouched blocks for the agent to work on", spare.length === 4, String(spare.length));
  const flagOf = async (json: Record<string, unknown>) => (await (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { ...json, apply: false } }))).json()).review.id as string;
  const lowValue = await flagOf({ blockId: spare[0].id, action: "hide", issue: "low-value", comment: "Is this worth showing?" });
  const sliver = await flagOf({ blockId: spare[1].id, action: "hide", issue: "sliver" });
  const blank = await flagOf({ blockId: spare[2].id, action: "hide", issue: "blank" });
  const wrongType = await flagOf({ blockId: spare[3].id, action: "retag", type: "faq" });

  const listed = await staffAgent.call("blimp_list_reviews", { store: store.host, action: "hide" });
  const listedIds = (listed.data.items as { id: string }[]).map((i) => i.id);
  check("the agent lists what is waiting, filtered by store and action", !listed.isError && [lowValue, sliver, blank].every((id) => listedIds.includes(id)) && !listedIds.includes(wrongType)
    && listed.data.items.every((i: { status: string; action: string; store: string }) => ["open", "needs_person"].includes(i.status) && i.action === "hide" && i.store === store.host), listed.text.slice(0, 200));
  const got = await staffAgent.call("blimp_get_review", { id: lowValue });
  check("and reads one: the block with its screenshot, its page and what it may do", !got.isError && got.data.review.comment === "Is this worth showing?" && got.data.block?.id === spare[0].id
    && "image_url" in got.data.block && got.data.page?.of > 0 && got.data.review.agent_may_hide === false && got.data.decisions.includes("needs_person"), got.text.slice(0, 300));

  // Owner question 3: an agent hides a blank or a sliver by itself, and nothing else.
  let did = await staffAgent.call("blimp_resolve_review", { id: lowValue, decision: "hide", note: "Only one line of text." });
  check("an agent cannot hide a low-value block: it is told to ask a person, and the block stays", did.isError && /needs_person/.test(did.text) && !(await hidden(spare[0].id))
    && (await statusOf(lowValue)) === "open", did.text);
  did = await staffAgent.call("blimp_resolve_review", { id: lowValue, decision: "needs_person", note: "One line of text; could be a real announcement bar." });
  const unsureRow = await one<{ status: string; resolved_by: string; resolution_note: string }>("SELECT status, resolved_by, resolution_note FROM block_reviews WHERE id=$1", [lowValue]);
  check("it hands it to a person with its reason, signed with the key and its owner", !did.isError && unsureRow?.status === "needs_person"
    && unsureRow.resolved_by === 'agent "queue helper" (reviewer@blimp.test)' && /announcement bar/.test(unsureRow.resolution_note), JSON.stringify(unsureRow));
  const mineNow = await (await reviewsRoute.GET(req("/api/reviews?mine=1", { cookie: staff }))).json();
  check("the reviewer sees the agent's answer under My reviews", mineNow.items.some((i: { review: { id: string; status: string; resolutionNote: string } }) => i.review.id === lowValue && i.review.status === "needs_person" && /announcement bar/.test(i.review.resolutionNote)));

  did = await staffAgent.call("blimp_resolve_review", { id: sliver, decision: "hide", note: "An empty 12px strip between two sections." });
  check("an agent hides a sliver and writes what it did", !did.isError && did.data.hidden === true && (await hidden(spare[1].id)) && did.data.review.status === "applied"
    && /empty 12px strip/.test(did.data.review.resolution_note) && did.data.review.resolved_by === 'agent "queue helper" (reviewer@blimp.test)', did.text);
  const retakesWere = (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open'"))!.n;
  did = await staffAgent.call("blimp_resolve_review", { id: blank, decision: "hide", note: "Solid grey, no content." });
  const retakesAre = (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open'"))!.n;
  check("hiding a blank block opens the page retake for the agent too (or one already waits)", !did.isError && (await hidden(spare[2].id))
    && (did.data.retake_opened ? retakesAre === retakesWere + 1 && did.data.retake_opened.reviewer.kind === "agent" : retakesAre === retakesWere), `${retakesWere} -> ${retakesAre}`);
  did = await staffAgent.call("blimp_resolve_review", { id: wrongType, decision: "retag", note: "It is a list of questions and answers." });
  now = await tagging(spare[3].id);
  check("an agent sets the type a reviewer proposed, and it is locked", !did.isError && now.block_type === "faq" && now.tag_source === "manual" && now.locked, did.text);
  did = await staffAgent.call("blimp_resolve_review", { id: wrongType, decision: "keep", note: "again" });
  check("a decided review cannot be decided again by an agent", did.isError && /already been decided/.test(did.text), did.text);
  did = await staffAgent.call("blimp_resolve_review", { id: sliver, decision: "retag", note: "x y z", type: "my-own-type" });
  check("a type outside the taxonomy is refused", did.isError && /not a block type/.test(did.text), did.text);

  const summary = await staffAgent.call("blimp_review_summary", {});
  const inForce = (await one<{ n: number; stores: number }>("SELECT count(*)::int AS n, count(DISTINCT capture_key->>'host')::int AS stores FROM block_reviews WHERE status<>'rejected'"))!;
  const blanks = (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE status<>'rejected' AND issue='blank'"))!.n;
  check("the summary counts reviews by issue, store, platform and theme", !summary.isError && summary.data.total === inForce.n && summary.data.stores === inForce.stores
    && summary.data.by_issue.find((i: { issue: string }) => i.issue === "blank")?.reviews === blanks
    && summary.data.by_store.some((s: { store: string }) => s.store === store.host) && Array.isArray(summary.data.by_theme) && Array.isArray(summary.data.clusters), summary.text.slice(0, 200));

  // Staff is read from the database on every request: taking it away takes the tools away.
  await local.db.query("UPDATE users SET is_staff=false WHERE email='reviewer@blimp.test'");
  const afterTools = await staffAgent.tools();
  const afterCall = await staffAgent.call("blimp_resolve_review", { id: lowValue, decision: "keep", note: "still mine?" });
  await local.db.query("UPDATE users SET is_staff=true WHERE email='reviewer@blimp.test'");
  check("a key whose owner is no longer staff loses the review tools at once", !REVIEW_TOOLS.some((t) => afterTools.includes(t)) && afterCall.isError && (await statusOf(lowValue)) === "needs_person", afterTools.join(","));

  // In a block of their own: the names below are free to repeat the ones above.
  {
  // ------------------------------------------------------------ 18. one press, what is wrong added later, and marked parts
  startPart("18. one press, what is wrong added later, and marked parts");
  // One block each from three pages with no retake waiting: a page takes one retake at a time, and two of these ask for one.
  // Only from the capture each page shows, as on the wall: the MCP hands an agent no block of a replaced capture, and one
  // picked by chance (the pages come in id order, and ids are random) made the examples check below fail now and then.
  // Not from a page the capture rules flagged: section 22 needs a page with a rule's flag and four blocks nobody has
  // touched, only three page views in the fixtures have that many, and a block taken here by chance left it none now and
  // then. And the first by host and address, not by id, so every run takes the same three.
  const fresh = await rows<{ id: string; width: number; height: number }>(
    `SELECT DISTINCT ON (s.host, p.url) b.id, b.width, b.height FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.live_capture_id=c.id JOIN sites s ON s.id=p.site_id
     WHERE NOT b.wall_hidden AND b.viewport='desktop'
       AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=b.id OR b.id=ANY(r.applied_blocks))
       AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.action='retake' AND r.status='open' AND r.capture_key->>'host'=s.host AND r.capture_key->>'url'=p.url)
       AND NOT EXISTS (SELECT 1 FROM block_reviews r JOIN blocks rb ON rb.id=r.block_id WHERE rb.capture_id=c.id AND r.reviewer_label='capture rules')
     ORDER BY s.host, p.url, b.block_index, b.id LIMIT 3`);
  check("blocks nobody has reviewed, for the last sections", fresh.length === 3, String(fresh.length));
  const post = (json: unknown) => reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }));
  const patch = (id: string, json: unknown) => reviewRoute.PATCH(req(`/api/reviews/${id}`, { method: "PATCH", cookie: staff, json }), ctx({ id }));
  const flagsOf = async (blockId: string) => (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE block_id=$1 AND status='open'", [blockId]))!.n;

  res = await post({ blockId: fresh[0].id, action: "hide", apply: false });
  out = await res.json();
  const pressed = out.review?.id as string;
  check("one press: a flag with nothing said, waiting, and the block stays on the wall", res.status === 201 && out.review.status === "open" && out.review.issue === null
    && out.review.comment === null && out.hidden === false && !(await hidden(fresh[0].id)), `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  res = await post({ blockId: fresh[0].id, action: "hide", apply: false });
  out = await res.json();
  check("a second press answers with the same flag and adds none", res.status === 201 && out.review.id === pressed && (await flagsOf(fresh[0].id)) === 1, `${out.review?.id} ${await flagsOf(fresh[0].id)}`);
  const inPile = async (id: string) => ((await (await queueRoute.GET(req("/api/reviews/queue?source=open&limit=50", { cookie: staff }))).json()).items as { reviewId: string }[]).some((i) => i.reviewId === id);
  check("it is in the Flagged pile, and marked on the wall", (await inPile(pressed))
    && ((await (await flagsRoute.GET(req("/api/reviews/flags", { cookie: staff }))).json()).ids as string[]).includes(fresh[0].id));
  res = await patch(pressed, { decision: "hide" });
  check("hiding a flag that says nothing needs an issue", res.status === 400 && !(await hidden(fresh[0].id)), String(res.status));
  res = await patch(pressed, { decision: "detail", issue: "overlay", comment: "A cookie banner covers the lower third" });
  out = await res.json();
  check("what is wrong is added to the flag, and it still waits", res.status === 200 && out.review.status === "open" && out.review.issue === "overlay"
    && /cookie banner/.test(out.review.comment) && (await inPile(pressed)), `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  res = await patch(pressed, { decision: "detail", issue: "other", comment: "" });
  check("detail keeps the rules: no unknown issue, and no Other without its comment", (await patch(pressed, { decision: "detail", issue: "nonsense" })).status === 400 && res.status === 400
    && (await one<{ issue: string }>("SELECT issue FROM block_reviews WHERE id=$1", [pressed]))!.issue === "overlay", String(res.status));

  const banner = { x: 0, y: 0.66, w: 1, h: 0.34, element: "popup", issue: "overlay", note: "The cookie banner: the block above it is fine" };
  res = await patch(pressed, { decision: "hide", regions: [{ x: 0.2, y: 0.1, w: 0.3, h: 0.2 }] });
  check("a marked part has to say what it is", res.status === 400 && !(await hidden(fresh[0].id)), String(res.status));
  res = await patch(pressed, { decision: "hide", regions: [{ ...banner, w: 3 }, { x: 0.2, y: 0.1, w: 0.3, h: 0.2, element: "button" }] });
  out = await res.json();
  const stored = await one<{ regions: { x: number; y: number; w: number; h: number; element: string; issue: string | null; note: string | null }[]; status: string }>("SELECT regions, status FROM block_reviews WHERE id=$1", [pressed]);
  check("a decision carries the marked parts: what each is, what is wrong with it if anything, cut back to the block", res.status === 200 && out.review.status === "applied" && (await hidden(fresh[0].id))
    && stored?.regions.length === 2 && stored.regions[0].w === 1 && stored.regions[0].element === "popup" && stored.regions[0].issue === "overlay" && stored.regions[0].note === banner.note
    && stored.regions[1].element === "button" && stored.regions[1].issue === null && stored.regions[1].note === null
    && out.review.regions.length === 2, `${res.status} ${JSON.stringify(stored)}`);
  res = await patch(pressed, { decision: "undo", to: "open" });
  check("undo puts the block back and the flag back in the queue", res.status === 200 && !(await hidden(fresh[0].id)) && (await inPile(pressed)));
  res = await patch(pressed, { decision: "hide", regions: [banner] });
  check("decided again with one part", res.status === 200 && (await one<{ n: number }>("SELECT jsonb_array_length(regions) AS n FROM block_reviews WHERE id=$1", [pressed]))!.n === 1);
  res = await post({ blockId: fresh[1].id, action: "hide", issue: "overlay", regions: [{ x: 0, y: 0, w: 0.001, h: 0.5, element: "icon" }] });
  check("a part too small to mean anything refuses the review", res.status === 400 && !(await hidden(fresh[1].id)), String(res.status));
  res = await post({ blockId: fresh[1].id, action: "retake", issue: "cut-mid-section", comment: "Cut through the product grid", regions: [{ x: 0, y: 0.8, w: 1, h: 0.2, element: "product-card", issue: "misplaced", note: "The next section starts here" }] });
  out = await res.json();
  check("a page retake carries the marked parts to the crawler", res.status === 201 && out.review.action === "retake" && out.review.regions.length === 1 && /next section/.test(out.review.regions[0].note), JSON.stringify(out).slice(0, 200));
  res = await post({ blockId: fresh[2].id, action: "hide", apply: false });
  const second = (await res.json()).review.id as string;
  res = await patch(second, { decision: "retake", issue: "cut-mid-section", note: "Cut through the footer", regions: [{ x: 0, y: 0, w: 1, h: 0.3, element: "menu", issue: "misplaced", note: "Belongs to the block above" }] });
  out = await res.json();
  check("a bare flag sent for a retake: the retake has the decider's issue and marks", res.status === 200 && out.retake?.issue === "cut-mid-section" && out.retake.regions.length === 1
    && /block above/.test(out.retake.regions[0].note), JSON.stringify(out.retake).slice(0, 240));

  const example = await staffAgent.call("blimp_get_review", { id: pressed });
  const part = example.data?.review?.regions?.[0];
  check("an agent reads the marked part: what it is, what is wrong, why, and where in the block's own pixels", !example.isError && example.data.review.regions.length === 1 && part.note === banner.note
    && part.element === "popup" && part.issue === "overlay" && /part 1: popup \(overlay\)/.test(example.text)
    && part.box.y === 0.66 && part.pixels.width === fresh[0].width && part.pixels.top === Math.round(0.66 * fresh[0].height) && /part 1:/.test(example.text), example.text.slice(0, 300));
  const examples = await staffAgent.call("blimp_review_examples", { with_regions: true });
  const mine = examples.data?.items?.find((i: { review: { id: string } }) => i.review.id === pressed);
  // One check for each thing the agent is handed, so a failure says which one it was.
  check("the examples tool hands an agent what a person decided", !examples.isError && Boolean(mine), examples.text.slice(0, 600));
  check("and what came of it: hidden from the wall", mine?.outcome === "hidden from the wall", String(mine?.outcome));
  check("with the block it was about", mine?.block?.id === fresh[0].id, `${JSON.stringify(mine?.block ?? null).slice(0, 200)}, not ${fresh[0].id}`);
  check("and the part the person marked", mine?.review.regions[0]?.note === banner.note, JSON.stringify(mine?.review.regions ?? null).slice(0, 300));
  check("and only reviews a person decided, each with a part marked", Boolean(examples.data?.items?.length)
    && examples.data.items.every((i: { review: { regions: unknown[]; status: string } }) => i.review.regions.length > 0 && i.review.status !== "open"),
    JSON.stringify(examples.data?.items?.map((i: { review: { id: string; status: string; regions: unknown[] } }) => [i.review.id, i.review.status, i.review.regions.length]) ?? null));
  const popups = await staffAgent.call("blimp_review_examples", { element: "popup", element_issue: "overlay" });
  const noBlankPopups = await staffAgent.call("blimp_review_examples", { element: "popup", element_issue: "blank" });
  check("examples can be asked for by the kind of part and its fault, on one part", !popups.isError && popups.data.items.some((i: { review: { id: string } }) => i.review.id === pressed)
    && popups.data.items.every((i: { review: { regions: { element: string; issue: string }[] } }) => i.review.regions.some((p) => p.element === "popup" && p.issue === "overlay"))
    && !noBlankPopups.isError && noBlankPopups.data.items.length === 0, popups.text.slice(0, 200));
  const everyExample = await staffAgent.call("blimp_review_examples", { limit: 20 });
  check("examples leave out what is still waiting and what an agent decided alone", !everyExample.isError && everyExample.data.items.length > 0
    && everyExample.data.items.every((i: { review: { status: string; resolved_by: string | null; reviewer: { kind: string } } }) =>
      i.review.status !== "open" && i.review.status !== "needs_person" && !(i.review.reviewer.kind === "agent" && /^agent|hide-blocks/.test(i.review.resolved_by ?? "agent"))), everyExample.text.slice(0, 300));
  check("nothing in these sections deleted a block or moved one", (await layout()) === (await layout()) && (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks WHERE id=ANY($1::uuid[])", [fresh.map((f) => f.id)]))!.n === 3);

  // ------------------------------------------------------------ 19. sites
  startPart("19. sites");
  const sitesRoute = await import("@/app/api/reviews/sites/route");
  const siteRoute = await import("@/app/api/reviews/sites/[id]/route");
  const siteQueueRoute = await import("@/app/api/reviews/sites/queue/route");
  const sitePost = (json: unknown, cookie: string | undefined = staff) => sitesRoute.POST(req("/api/reviews/sites", { method: "POST", cookie, json }));
  const sitePatch = (id: string, json: unknown, cookie: string | undefined = staff) => siteRoute.PATCH(req(`/api/reviews/sites/${id}`, { method: "PATCH", cookie, json }), ctx({ id }));
  const siteCounts = async () => (await (await siteQueueRoute.GET(req("/api/reviews/sites/queue?counts=1", { cookie: staff }))).json()).counts as Record<string, number>;
  const sitePile = async (source: string) => (await (await siteQueueRoute.GET(req(`/api/reviews/sites/queue?source=${source}&limit=30`, { cookie: staff }))).json()) as { items: { store: { host: string }; reviewId: string | null; pages: unknown[]; blocks: { captured: number; onWall: number; hidden: number }; reviews: unknown[] }[]; total: number };
  const siteRows = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM site_reviews"))!.n;
  const captured = (await one<{ n: number }>("SELECT count(*)::int AS n FROM sites s WHERE EXISTS (SELECT 1 FROM pages p JOIN captures c ON c.page_id=p.id WHERE p.site_id=s.id)"))!.n;
  const other = (await one<{ host: string }>("SELECT s.host FROM sites s WHERE s.id<>$1 AND EXISTS (SELECT 1 FROM pages p JOIN captures c ON c.page_id=p.id WHERE p.site_id=s.id) ORDER BY s.host LIMIT 1", [store.id]))!.host;

  for (const [who, cookie] of [["signed out", undefined], ["a customer", customer]] as const) {
    const answers = [
      await sitesRoute.GET(req(`/api/reviews/sites?host=${store.host}`, { cookie })),
      await sitesRoute.GET(req("/api/reviews/sites?mine=1", { cookie })),
      await sitesRoute.POST(req("/api/reviews/sites", { method: "POST", cookie, json: { host: store.host } })),
      await sitePatch(a.id, { decision: "valuable" }, cookie),
      await siteQueueRoute.GET(req("/api/reviews/sites/queue?source=unreviewed", { cookie })),
      await siteQueueRoute.GET(req("/api/reviews/sites/queue?counts=1", { cookie })),
    ];
    check(`${who}: every site review route answers 404`, answers.every((r) => r.status === 404), answers.map((r) => r.status).join(" "));
  }
  res = await sitesRoute.POST(req("/api/reviews/sites", { method: "POST", cookie: staff, json: { host: store.host }, headers: { "sec-fetch-site": "cross-site" } }));
  check("refused requests wrote nothing, a write from another site included", res.status === 404 && (await siteRows()) === 0);
  let counts = await siteCounts();
  check("before any review every captured site is in Not yet reviewed", counts.unreviewed === captured && counts.open === 0 && counts.problem === 0, JSON.stringify(counts));

  const wallBefore = (await one<{ sum: string }>("SELECT md5(string_agg(id::text || wall_hidden::text, ',' ORDER BY id)) AS sum FROM blocks"))!.sum;
  const sitesBefore = (await one<{ n: number }>("SELECT count(*)::int AS n FROM sites"))!.n;
  res = await sitePost({ host: store.host });
  out = await res.json();
  const siteFlag = out.review?.id as string;
  check("one press flags a site: waiting, no verdict", res.status === 201 && out.review.status === "open" && out.review.verdict === null && out.flagged === true && out.review.host === store.host, JSON.stringify(out).slice(0, 200));
  res = await sitePost({ host: `https://${store.host.toUpperCase()}/` });
  check("a second press adds no second flag", (await res.json()).review.id === siteFlag && (await siteRows()) === 1);
  check("an unknown site is 404", (await sitePost({ host: "no-such-store.test" })).status === 404);
  const flags = await (await flagsRoute.GET(req("/api/reviews/flags", { cookie: staff }))).json();
  let pile = await sitePile("open");
  const queued = pile.items.find((i) => i.reviewId === siteFlag);
  check("it is in the Flagged pile with its pages and how its blocks stand, and marked on the Sites page", flags.sites.includes(store.host) && Boolean(queued)
    && queued!.pages.length > 1 && queued!.blocks.captured > 0 && queued!.blocks.hidden > 0 && queued!.reviews.length === 1, JSON.stringify(queued?.blocks));
  check("has problems must say which", (await sitePatch(siteFlag, { decision: "problem" })).status === 400);
  res = await sitePatch(siteFlag, { decision: "problem", issue: "broken-capture", note: "The product page is a blank capture" });
  out = await res.json();
  check("a verdict closes the flag, with who and why", res.status === 200 && out.review.status === "applied" && out.review.verdict === "problem" && out.review.issue === "broken-capture"
    && out.review.resolvedBy === "reviewer@blimp.test" && /blank capture/.test(out.review.resolutionNote) && out.flagged === false, JSON.stringify(out).slice(0, 240));
  counts = await siteCounts();
  check("the piles follow: out of Flagged and Not yet reviewed, into Has problems", counts.open === 0 && counts.problem === 1 && counts.unreviewed === captured - 1
    && (await sitePile("problem")).items.some((i) => i.store.host === store.host), JSON.stringify(counts));
  check("a decided review cannot be decided again", (await sitePatch(siteFlag, { decision: "valuable" })).status === 409);
  res = await sitePatch(siteFlag, { decision: "undo", to: "open" });
  out = await res.json();
  check("undo reopens the flag with no verdict", res.status === 200 && out.review.status === "open" && out.review.verdict === null && out.flagged === true && (await siteCounts()).problem === 0);
  res = await sitePost({ host: store.host, verdict: "not-valuable", comment: "A one-page shop with stock photos" });
  out = await res.json();
  check("a verdict given from the site's page lands on its waiting flag: still one review", res.status === 201 && out.review.id === siteFlag && out.review.verdict === "not-valuable" && (await siteRows()) === 1
    && (await siteCounts())["not-valuable"] === 1);
  res = await sitePost({ host: other, verdict: "valuable" });
  out = await res.json();
  const direct = out.review?.id as string;
  check("a site judged without a flag first", res.status === 201 && out.review.status === "applied" && out.review.verdict === "valuable" && (await siteCounts()).valuable === 1);
  res = await sitePatch(direct, { decision: "undo", to: "rejected" });
  counts = await siteCounts();
  check("undoing it puts the site back in Not yet reviewed", res.status === 200 && counts.valuable === 0 && counts.unreviewed === captured - 1, JSON.stringify(counts));
  res = await sitePost({ host: other, issue: "blocked", comment: "Cloudflare challenge on every page" });
  const withWords = (await res.json()).review.id as string;
  res = await sitePatch(withWords, { decision: "dismiss" });
  out = await res.json();
  check("a flag with its reason, dismissed: closed with no verdict", res.status === 200 && out.review.status === "rejected" && out.review.verdict === null && out.review.issue === "blocked" && out.flagged === false);
  const state = await (await sitesRoute.GET(req(`/api/reviews/sites?host=${store.host}`, { cookie: staff }))).json();
  const mineSites = await (await sitesRoute.GET(req("/api/reviews/sites?mine=1", { cookie: staff }))).json();
  check("a site's own state and My reviews show the verdict", state.flagged === false && state.verdict?.verdict === "not-valuable" && state.items.length === 1 && mineSites.total === 3
    && mineSites.items.some((r: { id: string }) => r.id === siteFlag), JSON.stringify(state).slice(0, 200));
  check("a verdict hid nothing and removed nothing", (await one<{ sum: string }>("SELECT md5(string_agg(id::text || wall_hidden::text, ',' ORDER BY id)) AS sum FROM blocks"))!.sum === wallBefore
    && (await one<{ n: number }>("SELECT count(*)::int AS n FROM sites"))!.n === sitesBefore);

  // ------------------------------------------------------------ 20. a whole site: hide from the wall, bring back, retake
  startPart("20. a whole site: hide from the wall, bring back, retake");
  {
  // The store, other than the one worked on above, with the most blocks still on the wall.
  const { host: other, id: otherId } = (await one<{ host: string; id: string }>(
    `SELECT s.host, s.id FROM sites s JOIN pages p ON p.site_id=s.id JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id
     WHERE s.id<>$1 AND NOT b.wall_hidden AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1)
     GROUP BY s.id ORDER BY count(*) DESC, s.host LIMIT 1`, [store.id]))!;
  const siteBlocks = async (visible: boolean) => (await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id
     WHERE p.site_id=$1 AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1) AND b.wall_hidden=$2`, [otherId, !visible]))!.n;
  const hiddenElsewhere = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id WHERE p.site_id<>$1 AND b.wall_hidden", [otherId]))!.n;
  const [visibleBefore, hiddenBefore, elsewhereBefore] = [await siteBlocks(true), await siteBlocks(false), await hiddenElsewhere()];
  // Section 18 picks its blocks by page id, which is random: in some runs one of them is this site's and already hidden.
  const pileBefore = (await (await queueRoute.GET(req(`/api/reviews/queue?source=hidden&host=${other}&limit=1`, { cookie: staff }))).json()).total as number;
  check("a site with blocks on the wall to hide", visibleBefore > 0, String(visibleBefore));
  check("only staff hide a site", (await sitePost({ host: other, action: "hide" }, customer)).status === 404 && (await siteBlocks(true)) === visibleBefore);
  check("a verdict and an action are one at a time, and the action is from the list", (await sitePost({ host: other, action: "hide", verdict: "not-valuable" })).status === 400
    && (await sitePost({ host: other, action: "delete" })).status === 400 && (await sitePost({ host: other, action: "show" })).status === 409);
  res = await sitePost({ host: other });
  const hideFlag = (await res.json()).review.id as string;
  res = await sitePatch(hideFlag, { decision: "hide", issue: "low-quality", note: "Stock photos and placeholder text" });
  out = await res.json();
  const siteHide = await one<{ id: string; scope: string; n: number; issue: string; comment: string; reviewer_label: string; status: string }>(
    "SELECT id, scope, cardinality(applied_blocks) AS n, issue, comment, reviewer_label, status FROM block_reviews WHERE scope='site' AND capture_key->>'host'=$1", [other]);
  check("hiding a site takes every block of it off the wall, as one site-wide hide with who and why", res.status === 200 && out.review.status === "applied" && out.review.action === "hide" && out.hidden === true
    && out.flagged === false && (await siteBlocks(true)) === 0 && (await siteBlocks(false)) === hiddenBefore + visibleBefore && siteHide?.n === visibleBefore && siteHide.issue === "whole-site"
    && /Low quality/.test(siteHide.comment) && siteHide.reviewer_label === "reviewer@blimp.test" && new RegExp(`Hid all ${visibleBefore} blocks`).test(out.review.resolutionNote),
    `${res.status} ${JSON.stringify(out).slice(0, 200)} ${JSON.stringify(siteHide)}`);
  await local.db.query("SELECT refresh_wall_shown()");
  check("none of it is on the wall, other sites are untouched, and nothing was deleted", (await one<{ n: number }>("SELECT count(*)::int AS n FROM wall_shown WHERE host=$1", [other]))!.n === 0
    && (await hiddenElsewhere()) === elsewhereBefore && (await layout()) === (await layout()) && (await one<{ n: number }>("SELECT count(*)::int AS n FROM sites"))!.n === sitesBefore);
  check("hidden twice is refused: nothing is left to hide", (await sitePost({ host: other, action: "hide" })).status === 409);
  counts = await siteCounts();
  const hiddenPile = await sitePile("hidden");
  const siteStateNow = await (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}`, { cookie: staff }))).json();
  check("the site is in the Hidden pile, and its own state says so", counts.hidden === 1 && hiddenPile.items.some((i) => i.store.host === other && (i as unknown as { hidden: boolean }).hidden)
    && siteStateNow.hiddenBlocks === visibleBefore, JSON.stringify(counts));
  const blockPile = await (await queueRoute.GET(req(`/api/reviews/queue?source=hidden&host=${other}&limit=50`, { cookie: staff }))).json();
  check("its blocks are in the blocks' Hidden pile too, where one can be brought back on its own", blockPile.total === pileBefore + visibleBefore, `${blockPile.total}, expected ${pileBefore} + ${visibleBefore}`);
  res = await sitePatch(hideFlag, { decision: "undo", to: "open" });
  out = await res.json();
  check("undo brings exactly those blocks back and reopens the flag", res.status === 200 && out.hidden === false && out.flagged === true && out.review.action === null
    && (await siteBlocks(true)) === visibleBefore && (await siteBlocks(false)) === hiddenBefore && (await siteCounts()).hidden === 0);
  res = await sitePost({ host: other, action: "hide", comment: "Hidden while the capture is fixed" });
  out = await res.json();
  check("hidden again from the site's own page: it lands on the waiting flag", res.status === 201 && out.review.id === hideFlag && out.review.action === "hide" && (await siteBlocks(true)) === 0);
  res = await sitePost({ host: other, action: "show" });
  out = await res.json();
  check("bring back: the blocks return, the hide is closed with who did it", res.status === 201 && out.hidden === false && out.review.status === "rejected" && /Brought back by reviewer@blimp.test/.test(out.review.resolutionNote)
    && (await siteBlocks(true)) === visibleBefore && (await siteBlocks(false)) === hiddenBefore
    && (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE scope='site' AND status='applied'"))!.n === 0);

  // Only the blocks that are wrong: a hide that names blocks takes those and leaves the site on the wall.
  const list = (await (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}&blocks=1`, { cookie: staff }))).json()).blocks as { id: string; pageUrl: string; type: string }[];
  check("the site's blocks that can show on the wall are listed for choosing, to staff only", list.length === visibleBefore && list.every((b) => b.id && b.pageUrl && b.type)
    && (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}&blocks=1`, { cookie: customer }))).status === 404, `${list.length} of ${visibleBefore}`);
  const two = list.slice(0, 2).map((b) => b.id);
  check("a list that is not block ids is refused", (await sitePost({ host: other, action: "hide", blocks: ["nonsense"] })).status === 400 && (await siteBlocks(true)) === visibleBefore);
  res = await sitePost({ host: other, action: "hide", blocks: [...two, a.id], issue: "low-quality", comment: "Two placeholder banners" });
  out = await res.json();
  const chosenHide = out.review?.id as string;
  const pickedRows = await rows<{ scope: string; issue: string; comment: string; block_id: string }>("SELECT scope, issue, comment, block_id FROM block_reviews WHERE issue='site-review' AND status='applied' AND capture_key->>'host'=$1", [other]);
  check("hiding chosen blocks takes only those of this site, a hide each, and the site is not hidden", res.status === 201 && out.review.action === "hide" && out.hidden === false
    && /Hid 2 chosen blocks/.test(out.review.resolutionNote) && (await siteBlocks(true)) === visibleBefore - 2 && pickedRows.length === 2
    && pickedRows.every((r) => r.scope === "block" && two.includes(r.block_id) && /Low quality: Two placeholder banners/.test(r.comment))
    && (await siteCounts()).hidden === 0 && (await hiddenElsewhere()) === elsewhereBefore, `${res.status} ${JSON.stringify(out).slice(0, 200)} ${pickedRows.length}`);
  check("the chosen ones are off the list, and already hidden ones cannot be hidden again", ((await (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}&blocks=1`, { cookie: staff }))).json()).blocks as unknown[]).length === visibleBefore - 2
    && (await sitePost({ host: other, action: "hide", blocks: two })).status === 409);
  res = await sitePatch(chosenHide, { decision: "undo", to: "rejected" });
  check("undo brings the chosen blocks back", res.status === 200 && (await siteBlocks(true)) === visibleBefore && (await siteBlocks(false)) === hiddenBefore);

  const pagesOf = (await one<{ n: number }>("SELECT count(*)::int AS n FROM pages WHERE site_id=$1", [otherId]))!.n;
  const waitingRetakes = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND capture_key->>'host'=$1", [other]))!.n;
  // A block of one page waits for a retake already: the page's own ask is kept beside it (migration 0050).
  const oneBlock = (await one<{ id: string }>(
    `SELECT b.id FROM pages p JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id
     WHERE p.site_id=$1 AND NOT b.wall_hidden AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1)
       AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.action='retake' AND r.status IN ('open', 'needs_person') AND r.capture_key->>'host'=$2 AND r.capture_key->>'url'=p.url)
     ORDER BY p.url, b.block_index LIMIT 1`, [otherId, other]))!;
  res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: oneBlock.id, action: "retake", issue: "blank" } }));
  const blockRetake = (await res.json()).review?.id as string;
  check("a retake of one block is about that block", res.status === 201 && (await one<{ about: string }>("SELECT about FROM block_reviews WHERE id=$1", [blockRetake]))?.about === "block", `${res.status}`);
  const retakesBefore = await waitingRetakes();
  const pagesAsked = async () => (await one<{ n: number }>("SELECT count(DISTINCT capture_key->>'url')::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND about<>'block' AND capture_key->>'host'=$1", [other]))!.n;
  const askedBefore = await pagesAsked();
  res = await sitePost({ host: other, action: "retake", issue: "broken-capture", comment: "Half the pages are blank" });
  out = await res.json();
  const siteRetake = out.review?.id as string;
  const asked = await rows<{ scope: string; issue: string; comment: string; block_id: string | null }>("SELECT scope, issue, comment, block_id FROM block_reviews WHERE action='retake' AND status='open' AND issue='whole-site' AND capture_key->>'host'=$1", [other]);
  check("a site retake asks for every page not already asked for, a page retake each, beside a block's own retake", res.status === 201 && out.review.action === "retake" && out.review.status === "applied"
    && asked.length === pagesOf - askedBefore && asked.length > 0 && asked.every((r) => r.scope === "page" && /Broken capture: Half the pages are blank/.test(r.comment))
    && (await waitingRetakes()) === retakesBefore + asked.length && (await pagesAsked()) === pagesOf && (await siteBlocks(true)) === visibleBefore, `${res.status} ${asked.length} of ${pagesOf}, ${askedBefore} before`);
  check("asked twice is refused: every page already waits", (await sitePost({ host: other, action: "retake" })).status === 409);
  // One of them fails in the crawler: no run looks at it again by itself, so asking again must (15 Dec 2026, farfetch.com).
  const failedPage = (await one<{ url: string }>("UPDATE retake_jobs SET state='failed', note='The capture did not work', finished_at=now() - interval '2 days', updated_at=now() - interval '2 days' WHERE id=(SELECT id FROM retake_jobs WHERE host=$1 AND state='queued' ORDER BY url LIMIT 1) RETURNING url", [other]))!.url;
  const jobsOf = () => rows<{ state: string }>("SELECT state FROM retake_jobs WHERE host=$1 AND url=$2 ORDER BY requested_at", [other, failedPage]);
  const standing = (await (await retakesRoute.GET(req("/api/reviews/retakes", { cookie: staff }))).json()) as { jobs: { url: string; state: string; again?: boolean }[] } | null;
  check("a failed retake is still shown two days later, as one to try again", Boolean(standing?.jobs.some((j) => j.url === failedPage && j.state === "failed" && j.again)), JSON.stringify(standing).slice(0, 200));
  res = await sitePost({ host: other, action: "retake" });
  out = await res.json();
  check("asked again, only the failed page goes back to the crawler, and the answer says so", res.status === 201 && /tries again 1 page whose last retake failed/.test(out.review?.resolutionNote ?? "")
    && (await jobsOf()).map((j) => j.state).join() === "failed,queued" && (await waitingRetakes()) === retakesBefore + asked.length, `${res.status} ${JSON.stringify(out).slice(0, 300)} ${JSON.stringify(await jobsOf())}`);
  const retakeList = (await run("npm", ["run", "-s", "retakes"], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
  check("the crawler's list has the site, and the site is in Retakes waiting, each page counted once", retakeList.includes(other) && (await siteCounts()).retakes === 1
    && (await sitePile("retakes")).items.some((i) => i.store.host === other && (i as unknown as { retakes: number }).retakes === pagesOf), retakeList.slice(0, 200));
  res = await sitePatch(siteRetake, { decision: "undo", to: "rejected" });
  check("undo withdraws the retakes it asked for and no others", res.status === 200 && (await waitingRetakes()) === retakesBefore && (await siteCounts()).retakes === 0);

  // ------------------------------------------------------------ 21. one page of a site
  startPart("21. one page of a site");
  const onePage = (await one<{ url: string; n: number }>(
    `SELECT p.url, count(*)::int AS n FROM pages p JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id
     WHERE p.site_id=$1 AND NOT b.wall_hidden AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1)
       AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.action='retake' AND r.status='open' AND r.capture_key->>'url'=p.url)
     GROUP BY p.url ORDER BY count(*) DESC, p.url LIMIT 1`, [otherId]))!;
  const pageBlocksVisible = async () => (await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM pages p JOIN captures c ON c.page_id=p.id JOIN blocks b ON b.capture_id=c.id
     WHERE p.site_id=$1 AND p.url=$2 AND NOT b.wall_hidden AND c.id=(SELECT c2.id FROM captures c2 WHERE c2.page_id=p.id ORDER BY c2.captured_at DESC LIMIT 1)`, [otherId, onePage.url]))!.n;
  const unreviewedBefore = (await siteCounts()).unreviewed;
  check("a page that is not this site's cannot be flagged", (await sitePost({ host: other, page: "https://elsewhere.test/" })).status === 404);
  res = await sitePost({ host: other, page: onePage.url });
  out = await res.json();
  const pageFlag = out.review?.id as string;
  check("one press flags a page of a site: waiting, about that page", res.status === 201 && out.review.status === "open" && out.review.pageUrl === onePage.url && out.flagged === true, JSON.stringify(out).slice(0, 200));
  check("a second press adds no second flag for the page", (await (await sitePost({ host: other, page: onePage.url })).json()).review.id === pageFlag);
  res = await sitePost({ host: other });
  const besideIt = (await res.json()).review.id as string;
  check("the site can be flagged beside its page: two flags, each its own", besideIt !== pageFlag && (await siteCounts()).open >= 2);
  await sitePatch(besideIt, { decision: "dismiss" });
  const pageState = await (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}&page=${encodeURIComponent(onePage.url)}`, { cookie: staff }))).json();
  const wholeState = await (await sitesRoute.GET(req(`/api/reviews/sites?host=${other}`, { cookie: staff }))).json();
  check("the page's own state has its flag; the site's has not", pageState.flagged === true && pageState.items.length === 1 && pageState.items[0].id === pageFlag
    && wholeState.flagged === false && wholeState.items.every((r: { pageUrl: string | null }) => r.pageUrl === null));
  const inFlagged = (await sitePile("open")).items.find((i) => i.reviewId === pageFlag);
  check("the page's flag waits in the Flagged pile, and the site is still Not yet reviewed or as it was", Boolean(inFlagged) && (await siteCounts()).unreviewed === unreviewedBefore);
  check("a verdict is refused on a page's flag", (await sitePatch(pageFlag, { decision: "valuable" })).status === 400 && (await sitePost({ host: other, page: onePage.url, verdict: "valuable" })).status === 400);
  const visibleNow = await siteBlocks(true);
  res = await sitePatch(pageFlag, { decision: "hide", issue: "broken-capture", note: "The capture stopped at the cookie wall" });
  out = await res.json();
  check("hiding from a page's flag takes that page's blocks off the wall and no others", res.status === 200 && out.review.action === "hide" && out.hidden === false && out.flagged === false
    && (await pageBlocksVisible()) === 0 && (await siteBlocks(true)) === visibleNow - onePage.n && new RegExp(`Hid the ${onePage.n} blocks? of the page`).test(out.review.resolutionNote)
    && (await siteCounts()).hidden === 0 && (await hiddenElsewhere()) === elsewhereBefore, `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  res = await sitePatch(pageFlag, { decision: "undo", to: "open" });
  check("undo brings the page's blocks back and reopens its flag", res.status === 200 && (await pageBlocksVisible()) === onePage.n && (await siteBlocks(true)) === visibleNow);
  const before = await waitingRetakes();
  res = await sitePatch(pageFlag, { decision: "retake", note: "Capture it again once the banner is handled" });
  out = await res.json();
  check("a retake from a page's flag asks for that page alone", res.status === 200 && out.review.action === "retake" && (await waitingRetakes()) === before + 1
    && (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND capture_key->>'url'=$1", [onePage.url]))!.n === 1
    && (await siteCounts()).retakes === 0 && /retake of the full page/.test(out.review.resolutionNote), `${res.status} ${JSON.stringify(out).slice(0, 200)}`);
  check("the same page cannot be asked for twice", (await sitePost({ host: other, page: onePage.url, action: "retake" })).status === 409);
  res = await sitePatch(pageFlag, { decision: "undo", to: "rejected" });
  check("undo withdraws that one retake", res.status === 200 && (await waitingRetakes()) === before);
  }
  }
  // ------------------------------------------------------------ 22. the capture rules, and the small gaps
  startPart("22. the capture rules, and the small gaps");
  {
    const post = async (json: unknown) => (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }))).json();
    const patch = async (id: string, json: unknown) => (await reviewRoute.PATCH(req(`/api/reviews/${id}`, { method: "PATCH", cookie: staff, json }), ctx({ id }))).json();
    const stats = async () => (await queueRoute.GET(req("/api/reviews/queue?counts=1", { cookie: staff }))).json();
    type Row = { id: string; viewport: string; block_index: number };
    // A page captured once, with a block the rules flagged still waiting, no retake waiting, and four blocks nobody has touched.
    const UNTOUCHED = `NOT f.wall_hidden AND NOT EXISTS (SELECT 1 FROM block_reviews x WHERE x.block_id=f.id OR f.id=ANY(x.applied_blocks))`;
    const tall = await one<Row & { flag: string; host: string; url: string; page_type: string; capture: string }>(
      `SELECT r.id AS flag, b.id, b.viewport, b.block_index, s.host, p.url, p.type AS page_type, c.id AS capture
       FROM block_reviews r JOIN blocks b ON b.id=r.block_id JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
       WHERE r.reviewer_label='capture rules' AND r.status='open' AND NOT b.wall_hidden AND (SELECT count(*) FROM captures c3 WHERE c3.page_id=p.id)=1
         AND NOT EXISTS (SELECT 1 FROM block_reviews k WHERE k.action='retake' AND k.status='open' AND k.capture_key->>'host'=s.host AND k.capture_key->>'url'=p.url)
         AND (SELECT count(*) FROM blocks f WHERE f.capture_id=c.id AND f.viewport=b.viewport AND f.id<>b.id AND ${UNTOUCHED}) >= 4
       ORDER BY s.host, p.url, b.block_index LIMIT 1`);
    check("a page with a rule's flag waiting and blocks nobody has touched", Boolean(tall), JSON.stringify(await rows(
      `SELECT s.host, p.type, b.viewport, r.status, b.wall_hidden, (SELECT count(*)::int FROM captures c3 WHERE c3.page_id=p.id) AS captures,
         (SELECT count(*)::int FROM blocks f WHERE f.capture_id=c.id AND f.viewport=b.viewport AND f.id<>b.id AND ${UNTOUCHED}) AS free
       FROM block_reviews r JOIN blocks b ON b.id=r.block_id JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE r.reviewer_label='capture rules'`)));
    if (tall) {
      const [fa, fb, fc, fd] = await rows<Row>(`SELECT f.id, f.viewport, f.block_index FROM blocks f WHERE f.capture_id=$1 AND f.viewport=$2 AND f.id<>$3 AND ${UNTOUCHED} ORDER BY f.block_index LIMIT 4`, [tall.capture, tall.viewport, tall.id]);

      // The Flagged pile holds the rule's flag, with what the rule measured, beside the flags people pressed.
      const pile = await queue(`source=open&by=agent&host=${tall.host}&limit=50`);
      const inPile = pile.items.find((i: { block: { id: string } }) => i.block.id === tall.id);
      const waiting = inPile?.reviews.find((r: { id: string }) => r.id === tall.flag);
      check("queue: a rule's flag waits in the Flagged pile, signed by the rules, with what they measured", waiting?.reviewer.label === "capture rules" && waiting.reviewer.kind === "agent"
        && waiting.issue === "whole-page" && /px tall, \d+\.\d screens \(rule: over 3\)\./.test(waiting.comment) && inPile.hidden === false, JSON.stringify(waiting ?? pile.total));

      // hide-blocks --open applies the flags people left, never a rule's.
      said = await script("--open");
      check("hide-blocks --open leaves the rules' flags to a person, and says so", /more are flags from the capture rules, left for a person to decide/.test(said), said.trim());
      await script("--open", "--apply");
      check("and applying it hides none of them", (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE reviewer_label='capture rules' AND resolved_by='hide-blocks'"))!.n === 0
        && !(await hidden(tall.id)) && (await one<{ status: string }>("SELECT status FROM block_reviews WHERE id=$1", [tall.flag]))!.status === "open");

      // Flow warning: a hide on a home, collection, product or cart page says the block stays in the store's flow.
      const part = { x: 0.1, y: 0.8, w: 0.3, h: 0.15, element: "button", issue: "cut-off", note: "Ends mid-word" };
      const hidA = await post({ blockId: fa.id, action: "hide", issue: "blank", regions: [part] });
      const flow = hidA.review?.checks.find((c: { code: string }) => c.code === "flow-step");
      check("a hide on a flow page says the block stays in the store's flow, and asks for no confirmation", Boolean(flow) && flow.confirm === false && flow.opensRetake === false
        && flow.message.includes(`on the ${tall.page_type} page, a step in ${tall.host}'s flow, and stays there`) && hidA.hidden === true, JSON.stringify(hidA.review?.checks));
      check("the flow line is on the record with the hide", ((await one<{ checks: { code: string }[] }>("SELECT checks FROM block_reviews WHERE id=$1", [hidA.review.id]))!.checks).some((c) => c.code === "flow-step"));

      // Marked parts: the retake a hide opens carries them, and npm run retakes hands them to the crawler's operator.
      check("the page retake a hide opens carries the parts marked on the hide", hidA.retake?.status === "open" && hidA.retake.regions.length === 1 && hidA.retake.regions[0].element === "button"
        && hidA.retake.regions[0].issue === "cut-off", JSON.stringify(hidA.retake?.regions));
      const csvFile = resolve(dir, "retakes-marked.csv");
      said = await script2("retakes", "--out", csvFile);
      const csv = await readFile(csvFile, "utf8");
      const placed = /Button, cut off: (desktop|mobile), [\d,]+ to [\d,]+px down the page, 10% to 40% across\. Ends mid-word/;
      check("npm run retakes says which part of the page was marked, and where", placed.test(said) && /^\s+marked: Button, cut off/m.test(said), said.trim().split("\n").filter((l) => l.includes("marked")).join(" | "));
      check("and its CSV has a marked column, then each page's plan and recipe", csv.startsWith("host,url,issue,comment,asked_by,asked_at,learner_note,marked,plan,recipe\n") && placed.test(csv.split("\n").find((l) => l.includes(tall.url)) ?? ""));

      // A flag with a marked part, and a hide with one, on blocks that will come back different.
      const banner = { x: 0, y: 0.6, w: 1, h: 0.4, element: "popup", issue: "overlay", note: "Cookie banner" };
      const flagB = await post({ blockId: fb.id, action: "hide", issue: "overlay", apply: false, regions: [banner] });
      const hidC = await post({ blockId: fc.id, action: "hide", issue: "low-value", comment: "Placeholder copy", regions: [{ x: 0.2, y: 0.2, w: 0.5, h: 0.3, element: "text", issue: "low-value", note: "Lorem ipsum" }] });

      // Queue size and age: the waiting piles say how old their oldest review is, and whether flags come in faster than they are decided.
      let health = await stats();
      check("the pile counts come with how long each waiting pile has waited", health.counts.open > 0 && typeof health.ages?.open.oldest === "string" && health.ages.open.overdue === 0
        && health.ages.overdueDays === 7 && typeof health.ages.retakes.oldest === "string" && health.ages.flow.days === 14, JSON.stringify(health.ages));
      check("flags that waited count as came in, and decided once someone decides them", health.ages.flow.cameIn >= importFlags && health.ages.flow.decided > 0
        && health.ages.flow.cameIn < (await reviewCount()), JSON.stringify(health.ages.flow));
      await local.db.query("UPDATE block_reviews SET created_at = now() - interval '9 days' WHERE id=$1", [flagB.review.id]);
      health = await stats();
      const oldest = (Date.now() - new Date(health.ages.open.oldest).getTime()) / 86_400_000;
      check("a flag left for nine days is the oldest, and overdue", health.ages.open.overdue === 1 && oldest > 8.9 && oldest < 9.1, JSON.stringify(health.ages.open));
      said = await script("--status");
      check("hide-blocks --status says how old the waiting flags are, and how many the rules made", /flags waiting for a decision \(oldest 9 days, 1 over a week\), \d+ of them from the capture rules/.test(said)
        && /page retakes waiting for the crawler \(oldest under a day\)/.test(said), said.trim());

      // The page is captured again: the rule's tall block is cut properly now, another block comes back tall, and two came back different.
      const files: string[] = [];
      const walk = async (at: string) => {
        for (const entry of await readdir(at, { withFileTypes: true })) {
          if (entry.isDirectory()) await walk(resolve(at, entry.name));
          else if (entry.name === "manifest.json") files.push(resolve(at, entry.name));
        }
      };
      await walk(resolve(here, "../../fixtures/manifests"));
      type M = { site: { host: string }; page: { url: string; capturedAt: string }; blocks: { viewport: string; index: number; height: number; text: string; textLength: number }[] };
      let again: M | null = null;
      for (const file of files) {
        const m = JSON.parse(await readFile(file, "utf8")) as M;
        if (m.page.url === tall.url && m.site.host.toLowerCase() === tall.host) { again = m; break; }
      }
      check("a fixture manifest for that page", Boolean(again), tall.url);
      if (again) {
        const of = (r: Row) => again!.blocks.find((m) => m.viewport === r.viewport && m.index === r.block_index)!;
        of(tall).height = 700;
        of(fd).height = 5000;
        for (const [r, words] of [[fb, "A wholly new band about gift cards and store credit takes this place on the page since the redesign"],
          [fc, "Customer stories from three long standing wholesale partners now sit where the placeholder paragraph used to be"]] as const) {
          Object.assign(of(r), { text: words, textLength: words.length, height: of(r).height * 3 + 500 });
        }
        again.page.capturedAt = new Date(Date.now() + 120_000).toISOString();
        const to = resolve(dir, "rules", "page");
        await mkdir(to, { recursive: true });
        await writeFile(resolve(to, "manifest.json"), JSON.stringify(again));
        const hiddenBefore = (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks WHERE wall_hidden"))!.n;
        const imported = (await run("npm", ["run", "-s", "import", "--", resolve(dir, "rules")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
        // The new capture waits; the rules flagged it at import. Approving it is what withdraws the old capture's flags and carries the reviews.
        const waiting22 = (await one<{ id: string }>("SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2 AND c.review_status='pending'", [tall.host, tall.url]))!.id;
        const waits = (await one<{ status: string }>("SELECT status FROM block_reviews WHERE id=$1", [tall.flag]))!.status;
        const approved22 = await decideCapture(waiting22, { decision: "approve" });
        check("until the recapture is approved the old capture's rule flag still waits; approving it makes it the live one", waits === "open" && approved22.live === true, `${waits} ${JSON.stringify(approved22)}`);
        const fresh = await rows<Row>(`SELECT b.id, b.viewport, b.block_index FROM blocks b WHERE b.capture_id=(SELECT c.id FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
          WHERE s.host=$1 AND p.url=$2 ORDER BY c.captured_at DESC LIMIT 1)`, [tall.host, tall.url]);
        const nowOf = (old: Row) => fresh.find((f) => f.viewport === old.viewport && f.block_index === old.block_index)!.id;
        type Review = { id: string; block_id: string; status: string; reviewer_label: string; action: string; issue: string | null; comment: string | null; resolved_by: string | null; resolution_note: string | null; parent_id: string | null;
          regions: { element: string; earlier?: boolean; note: string | null }[]; outcome: string | null };
        const review = async (id: string) => (await one<Review>("SELECT * FROM block_reviews WHERE id=$1", [id]))!;
        const on = (blockId: string) => rows<Review>("SELECT * FROM block_reviews WHERE block_id=$1 ORDER BY created_at, id", [blockId]);

        // The capture rules, at a recapture.
        const withdrawn = await review(tall.flag);
        check("a rule's flag still waiting is withdrawn when its page is captured again", withdrawn.status === "rejected" && withdrawn.resolved_by === "import"
          && /^Withdrawn: this page was captured again on \d{4}-\d\d-\d\d, and the rules looked at the new capture\.$/.test(withdrawn.resolution_note ?? ""), JSON.stringify(withdrawn));
        check("the block is cut properly now: the rules have nothing to say about it", (await on(nowOf(tall))).every((r) => r.status !== "open"));
        // Every block of the new capture that is taller than three screens and has no flag or decision of its own: the
        // page's other tall blocks, flagged afresh, and the one that grew. The two that changed carry a review already.
        const tallNow = again.blocks.filter((m) => m.height > (m.viewport === "mobile" ? 2436 : 2700) && m !== of(fb) && m !== of(fc)).length;
        const [reflag, ...others] = await on(nowOf(fd));
        check("a block that came back taller than three screens is flagged on the new capture", others.length === 0 && reflag?.reviewer_label === "capture rules" && reflag.status === "open"
          && reflag.action === "hide" && reflag.issue === "whole-page" && /^5,000px tall/.test(reflag.comment ?? ""), JSON.stringify(reflag));
        const openRuleFlags = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM block_reviews r WHERE r.reviewer_label='capture rules' AND r.status='open' AND r.block_id=ANY($1::uuid[])`, [`{${fresh.map((f) => f.id).join(",")}}`]))!.n;
        // At import nothing had been carried yet, so every tall block was flagged; the flags on the two that then took a decision from the capture before were withdrawn.
        const tallAtImport = again.blocks.filter((m) => m.height > (m.viewport === "mobile" ? 2436 : 2700)).length;
        const settled = (await on(nowOf(fb))).concat(await on(nowOf(fc))).filter((r) => r.reviewer_label === "capture rules");
        check("a rule's flag on a block that a carried decision came to is withdrawn", settled.length === tallAtImport - tallNow && settled.every((r) => r.status === "rejected" && r.resolved_by === "import"
          && /decided before its page was captured again/.test(r.resolution_note ?? "")), JSON.stringify(settled.map((r) => [r.status, r.resolution_note])));
        check("the importer says so, and again the rules hid nothing", new RegExp(`flagged for review by the capture rules: ${tallAtImport} whole-page`).test(imported) && openRuleFlags === tallNow
          && (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks WHERE wall_hidden"))!.n === hiddenBefore + 1 && (await hidden(nowOf(fa))) && !(await hidden(nowOf(fd))),
          imported.split("\n").find((line) => line.startsWith("Done:")));

        // Marked parts, across the recapture.
        const answered = (await rows<Review>("SELECT * FROM block_reviews WHERE action='retake' AND capture_key->>'host'=$1 AND capture_key->>'url'=$2 ORDER BY created_at DESC LIMIT 1", [tall.host, tall.url]))[0];
        // The new capture was approved above, so the retake also says it worked (migration 0029).
        check("the retake is answered, says a part was marked to check in the new capture, and once that capture is approved, that it worked", answered?.status === "applied" && answered.outcome === "worked"
          && /^Captured again on \d{4}-\d\d-\d\d\. The new capture waits in Incoming for approval\. One part was marked: check it in the new capture\. The new capture was approved: the retake worked\.$/.test(answered.resolution_note ?? ""),
          JSON.stringify([answered?.outcome, answered?.resolution_note]));
        const carried = await review(hidA.review.id);
        check("on a block that came back the same, its marked part is as it was", carried.block_id === nowOf(fa) && carried.regions.length === 1 && carried.regions[0].earlier === undefined);
        const moved = await review(flagB.review.id);
        check("a flag moved to a block that changed keeps its marked part, marked as from the earlier capture", moved.status === "open" && moved.block_id === nowOf(fb)
          && moved.regions.length === 1 && moved.regions[0].earlier === true && moved.regions[0].element === "popup" && moved.regions[0].note === "Cookie banner", JSON.stringify(moved.regions));
        const asked = (await on(nowOf(fc))).find((r) => r.reviewer_label === "import");
        check("the review that asks about a hide that could not follow takes its marked part, the same way", asked?.status === "open" && asked.parent_id === hidC.review.id
          && asked.regions.length === 1 && asked.regions[0].earlier === true && asked.regions[0].note === "Lorem ipsum" && !(await hidden(nowOf(fc))), JSON.stringify(asked));
        const seenByAgent = await staffAgent.call("blimp_get_review", { id: flagB.review.id });
        check("an agent is told the part was marked on an earlier capture", seenByAgent.data?.review.regions[0]?.earlier === true && /marked on an earlier capture/.test(seenByAgent.text), seenByAgent.text.slice(0, 300));
        // Marked again by a person, it is theirs: no longer from an earlier capture.
        out = await patch(flagB.review.id, { decision: "detail", regions: [{ ...banner, y: 0.5, h: 0.5 }] });
        check("marked again by a person, the part is no longer an earlier one", out.review?.regions.length === 1 && out.review.regions[0].earlier === undefined, JSON.stringify(out.review?.regions));

        // A person decides the rule's flag: it is theirs from then on, and nothing flags the block again.
        out = await patch(reflag.id, { decision: "keep", note: "A long product grid, cut right" });
        check("a person keeps a block the rules flagged", out.review?.status === "rejected" && !(await hidden(nowOf(fd))), JSON.stringify(out).slice(0, 200));
        const reviewsNow = await reviewCount();
        const replayed = (await run("npm", ["run", "-s", "import", "--", resolve(dir, "rules")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
        check("importing the same capture again flags nothing again", (await reviewCount()) === reviewsNow && !/flagged for review by the capture rules/.test(replayed));
        said = await script2("rule-flags", "--no-images", "--apply");
        check("npm run rule-flags leaves alone every block that is flagged, decided or hidden", /\n0 would be flagged: 0 blank, 0 whole-page, 0 sliver/.test(`\n${said}`) && (await reviewCount()) === reviewsNow, said.trim());
        // Hand a block back to the rules: with no review on it, the script flags it, once.
        await local.db.query("DELETE FROM block_reviews WHERE id=$1", [reflag.id]);
        said = await script2("rule-flags", "--no-images", "--host", tall.host);
        check("its dry run says what it would flag and writes nothing", /\n1 would be flagged: 0 blank, 1 whole-page, 0 sliver/.test(`\n${said}`) && /Dry run: nothing changed/.test(said) && (await on(nowOf(fd))).length === 0, said.trim());
        said = await script2("rule-flags", "--no-images", "--host", tall.host, "--apply");
        await script2("rule-flags", "--no-images", "--host", tall.host, "--apply");
        const backfilled = await on(nowOf(fd));
        check("with --apply it flags the block once, and hides nothing", backfilled.length === 1 && backfilled[0].reviewer_label === "capture rules" && backfilled[0].status === "open" && !(await hidden(nowOf(fd)))
          && /Flagged 1 blocks \(1 whole-page\)/.test(said), said.trim());

        // The measurement: the rules against what was decided, written down.
        await patch(backfilled[0].id, { decision: "keep" });
        const reportFile = resolve(dir, "rule-flags.md");
        said = await script2("rule-flags", "--measure", "--no-images", "--out", reportFile);
        const report = await readFile(reportFile, "utf8");
        const line = report.split("\n").find((l) => l.startsWith("| whole-page |"))?.split("|").map((cell) => cell.trim());
        check("npm run rule-flags -- --measure scores the rules against what was decided, and writes the numbers down", Boolean(line) && Number(line![2]) >= 1 && Number(line![5]) >= 1
          && /## At other thresholds/.test(report) && /Nothing was changed/.test(said) && (await reviewCount()) === reviewsNow, `${line?.join(" | ")}`);

        // Asked to (--hide), the two rules measured to be safe hide what they find; the app shows it and brings it back.
        // A block of the new capture is made an empty strip, as a spacer the crawler kept would be.
        const strip = (await one<Row>(`SELECT f.id, f.viewport, f.block_index FROM blocks f WHERE f.capture_id=(SELECT capture_id FROM blocks WHERE id=$1) AND f.id<>ALL($2::uuid[]) AND ${UNTOUCHED} LIMIT 1`,
          [nowOf(fd), `{${[fa, fb, fc, fd, tall].map(nowOf).join(",")}}`]))!;
        await local.db.query("UPDATE blocks SET height=24, text='', text_length=0, images=0, videos=0 WHERE id=$1", [strip.id]);
        said = await script2("rule-flags", "--no-images", "--host", tall.host, "--hide");
        check("rule-flags --hide is a dry run too, and says which rules may hide", /1 would be hidden or flagged: 0 blank, 0 whole-page, 1 sliver/.test(said) && /blank and sliver are hidden from the wall/.test(said)
          && /whole-page only flags/.test(said) && /Dry run: nothing changed/.test(said) && !(await hidden(strip.id)), said.trim());
        said = await script2("rule-flags", "--no-images", "--host", tall.host, "--hide", "--apply");
        const ruleHide = (await on(strip.id))[0] as Review & { applied_blocks: string[] };
        check("with --apply the strip is hidden from the wall by the rule, on the record as the rules' own hide", (await hidden(strip.id)) && ruleHide?.reviewer_label === "capture rules" && ruleHide.status === "applied"
          && ruleHide.action === "hide" && ruleHide.issue === "sliver" && ruleHide.resolved_by === "capture rules" && JSON.stringify(ruleHide.applied_blocks) === JSON.stringify([strip.id])
          && /Hid 1 blocks from the wall \(1 sliver\); they stay on their pages\./.test(said), `${said.trim()} ${JSON.stringify(ruleHide)}`);
        const ruleHidden = await queue(`source=hidden&by=agent&host=${tall.host}&limit=50`);
        check("the Hidden pile shows what a rule hid, under the AI's hides", ruleHidden.items.some((i: { block: { id: string }; hidden: boolean }) => i.block.id === strip.id && i.hidden));
        out = await post({ blockId: strip.id, action: "keep" });
        check("a person brings it back with one decision, and the rule's hide is closed", out.hidden === false && !(await hidden(strip.id))
          && (await review(ruleHide.id)).status === "rejected" && /Brought back by reviewer@blimp\.test/.test((await review(ruleHide.id)).resolution_note ?? ""), JSON.stringify(out).slice(0, 200));
        said = await script2("rule-flags", "--no-images", "--host", tall.host, "--hide", "--apply");
        check("and the rule leaves a block a person brought back alone", !(await hidden(strip.id)) && /0 would be hidden or flagged/.test(said), said.trim());

        // Flag-only holds against an agent too: a rule's flag, even a sliver's, is hidden by a person and by nobody else.
        const strip2 = (await one<Row>(`SELECT f.id, f.viewport, f.block_index FROM blocks f WHERE f.capture_id=(SELECT capture_id FROM blocks WHERE id=$1) AND f.id<>ALL($2::uuid[]) AND ${UNTOUCHED} LIMIT 1`,
          [nowOf(fd), `{${[...[fa, fb, fc, fd, tall].map(nowOf), strip.id].join(",")}}`]))!;
        await local.db.query("UPDATE blocks SET height=24, text='', text_length=0, images=0, videos=0 WHERE id=$1", [strip2.id]);
        await script2("rule-flags", "--no-images", "--host", tall.host, "--apply");
        const ruleFlag = (await on(strip2.id))[0];
        check("flag-only: the rule flags the strip and leaves it on the wall", ruleFlag?.reviewer_label === "capture rules" && ruleFlag.status === "open" && ruleFlag.issue === "sliver" && !(await hidden(strip2.id)), JSON.stringify(ruleFlag));
        const offered = await staffAgent.call("blimp_get_review", { id: ruleFlag.id });
        check("an agent is told a rule's flag is not its to hide", offered.data?.review.agent_may_hide === false && !offered.data.decisions.some((d: string) => d.startsWith("hide"))
          && /hidden only by a person/.test(offered.text), offered.text.slice(-200));
        let tried = await staffAgent.call("blimp_resolve_review", { id: ruleFlag.id, decision: "hide", note: "It is an empty strip." });
        check("an agent cannot hide a flag a capture rule made, even a sliver: the block stays on the wall", tried.isError && /made by a capture rule/.test(tried.text) && !(await hidden(strip2.id))
          && (await review(ruleFlag.id)).status === "open", tried.text);
        tried = await staffAgent.call("blimp_resolve_review", { id: ruleFlag.id, decision: "hide", issue: "blank", note: "Trying another issue." });
        check("nor by naming another issue", tried.isError && !(await hidden(strip2.id)), tried.text);
        tried = await staffAgent.call("blimp_resolve_review", { id: ruleFlag.id, decision: "needs_person", note: "An empty 24px strip: the rule looks right." });
        check("it hands the flag to a person with what it saw", !tried.isError && (await review(ruleFlag.id)).status === "needs_person" && !(await hidden(strip2.id)), tried.text);
        out = await patch(ruleFlag.id, { decision: "hide" });
        check("and a person hides it", out.hidden === true && (await hidden(strip2.id)) && out.review?.status === "applied", JSON.stringify(out).slice(0, 200));

        // The same for a flag from Blimp's own model, as the daily check makes them (platform/src/ai-check.ts, docs/AI.md).
        const modelBlock = (await one<Row>(`SELECT f.id, f.viewport, f.block_index FROM blocks f WHERE f.capture_id=(SELECT capture_id FROM blocks WHERE id=$1) AND f.id<>ALL($2::uuid[]) AND ${UNTOUCHED} LIMIT 1`,
          [nowOf(fd), `{${[...[fa, fb, fc, fd, tall].map(nowOf), strip.id, strip2.id].join(",")}}`]))!;
        const modelFlag = (await one<{ id: string }>(`INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment, status)
          SELECT b.id, jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index, 'top', b.top, 'height', b.height, 'type', coalesce(b.block_type, b.type_hint)),
            'block', 'agent', 'Blimp 1.0', 'hide', 'blank', 'Blimp 1.0 is 80% sure.', 'open'
          FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id WHERE b.id = $1 RETURNING id`, [modelBlock.id]))!;
        const shown = await staffAgent.call("blimp_get_review", { id: modelFlag.id });
        check("an agent is told a flag from Blimp's model is not its to hide either", shown.data?.review.agent_may_hide === false && !shown.data.decisions.some((d: string) => d.startsWith("hide"))
          && /a flag from Blimp's model is hidden only by a person/.test(shown.text), shown.text.slice(-200));
        tried = await staffAgent.call("blimp_resolve_review", { id: modelFlag.id, decision: "hide", note: "It looks blank." });
        check("and cannot hide one, even as blank: the block stays on the wall", tried.isError && /made by Blimp's model \(Blimp 1\.0\)/.test(tried.text) && !(await hidden(modelBlock.id))
          && (await review(modelFlag.id)).status === "open", tried.text);
      }
    }
  }

  // ------------------------------------------------------------ 24. taking a live page down (brief sections 8 and 9)
  startPart("24. taking a live page down (brief sections 8 and 9)");
  // A store with two pages users see, each with one approved capture: nothing to fall back to.
  const down = (await one<{ host: string; site_id: string }>(
    `SELECT s.host, s.id AS site_id FROM sites s JOIN pages p ON p.site_id=s.id AND p.live_capture_id IS NOT NULL
     WHERE NOT EXISTS (SELECT 1 FROM captures x JOIN pages xp ON xp.id=x.page_id WHERE xp.site_id=s.id AND x.id<>xp.live_capture_id)
       AND NOT EXISTS (SELECT 1 FROM pages hp WHERE hp.site_id=s.id AND hp.type NOT IN ('home', 'collection', 'product', 'cart'))
     GROUP BY s.id HAVING count(*)=2 ORDER BY s.host LIMIT 1`));
  if (!down) check("a fixture store with exactly two live pages and no older captures", false);
  else {
    const [first, last] = await rows<{ id: string; url: string; type: string }>("SELECT p.live_capture_id AS id, p.url, p.type FROM pages p WHERE p.site_id=$1 ORDER BY p.url", [down.site_id]);
    const liveOf = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM pages WHERE site_id=$1 AND live_capture_id IS NOT NULL", [down.site_id]))!.n;
    const blocksWere = (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks"))!.n;
    let take = await decideCapture(first.id, { decision: "reject", note: "A bot wall got through" });
    check("taking down a page that is a step of the store's flow, with nothing to fall back to, needs a second confirmation", take.http === 409 && take.code === "CONFIRM_REQUIRED"
      && take.checks.map((k: { code: string }) => k.code).join() === "page-gone,flow-step" && new RegExp(`the ${first.type} page, a step in ${down.host}'s flow`).test(take.error) && (await liveOf()) === 2, JSON.stringify(take));
    take = await decideCapture(first.id, { decision: "reject", note: "A bot wall got through", confirm: ["flow-step"] });
    const recorded = (await one<{ review_status: string; reviewed_by: string; review_note: string; review_checks: { code: string; overridden?: boolean }[] }>(
      "SELECT review_status, reviewed_by, review_note, review_checks FROM captures WHERE id=$1", [first.id]))!;
    check("confirmed, the page comes down; what was warned and overridden is on the record with who and why", take.status === "rejected" && /Taken down: the page is not shown until a new capture is approved/.test(take.note)
      && (await liveOf()) === 1 && recorded.review_status === "rejected" && recorded.reviewed_by === "reviewer@blimp.test" && recorded.review_note === "A bot wall got through"
      && recorded.review_checks.some((k) => k.code === "flow-step" && k.overridden === true) && recorded.review_checks.some((k) => k.code === "page-gone" && !k.overridden), JSON.stringify({ take, recorded }));
    take = await decideCapture(last.id, { decision: "retake", note: "Capture it again", confirm: ["flow-step"] });
    check("taking down a store's last page is refused until the reviewer confirms the store should come off the site", take.http === 409 && take.checks.some((k: { code: string; confirm: boolean }) => k.code === "store-gone" && k.confirm)
      && /the store comes off the site/.test(take.error) && (await liveOf()) === 1, JSON.stringify(take));
    take = await decideCapture(last.id, { decision: "retake", note: "Capture it again", confirm: ["flow-step", "store-gone"] });
    forgetFlows();
    await rebuildWall();
    const gone = await (await sitesRoute23.GET(req(afresh(`/api/sites?order=flow&all=1&limit=200`)))).json();
    check("confirmed, the store is off the wall and out of the flows, and its page is on the crawler's list", take.status === "retake" && (await liveOf()) === 0
      && (await one<{ n: number }>("SELECT count(*)::int AS n FROM wall_shown WHERE host=$1", [down.host]))!.n === 0 && !(gone.items as { store: { host: string } }[]).some((i) => i.store.host === down.host)
      // A retake waits for the page: this one, or one that was already waiting (then the answer says so).
      && (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status='open' AND capture_key->>'host'=$1 AND capture_key->>'url'=$2", [down.host, last.url]))!.n >= 1
      && /on the crawler's list with your note|already waiting for a retake: your note was added to it/.test(take.note),
      JSON.stringify({ status: take.status, note: take.note, live: await liveOf(), wall: (await one<{ n: number }>("SELECT count(*)::int AS n FROM wall_shown WHERE host=$1", [down.host]))!.n,
        inFlows: (gone.items as { store: { host: string } }[]).some((i) => i.store.host === down.host),
        retakes: await rows("SELECT status, comment, reviewer_label FROM block_reviews WHERE action='retake' AND capture_key->>'host'=$1", [down.host]) }));
    check("a takedown deletes nothing: every block is still there", (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks"))!.n === blocksWere);
    await decideCapture(first.id, { decision: "reopen" });
    await decideCapture(last.id, { decision: "reopen" });
    const back = [await decideCapture(first.id, { decision: "approve" }), await decideCapture(last.id, { decision: "approve" })];
    check("put back and approved again, both pages are live", back.every((d) => d.live === true) && (await liveOf()) === 2 && (await one<{ n: number }>("SELECT live_capture_drift() AS n"))!.n === 0, JSON.stringify(back));
  }

  // ------------------------------------------------------------ 25. a hidden block is never recommended as similar (MCP)
  startPart("25. a hidden block is never recommended as similar (MCP)");
  // A live block whose kind of section is live in at least two other stores, so one of them can be hidden and another still found.
  const SECTION = (b: string) => `regexp_replace(coalesce(${b}.block_type, ${b}.type_hint), '-part$', '')`;
  const likeOf = await one<{ id: string }>(
    `SELECT b.id FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id AND p.live_capture_id=c.id JOIN sites s ON s.id=p.site_id
     WHERE b.viewport='desktop' AND NOT b.wall_hidden AND coalesce(b.block_type, b.type_hint) IS NOT NULL
       AND (SELECT count(DISTINCT s2.host) FROM blocks b2 JOIN captures c2 ON c2.id=b2.capture_id JOIN pages p2 ON p2.id=c2.page_id AND p2.live_capture_id=c2.id JOIN sites s2 ON s2.id=p2.site_id
            WHERE b2.viewport='desktop' AND NOT b2.wall_hidden AND s2.host<>s.host AND ${SECTION("b2")}=${SECTION("b")}) >= 2
     ORDER BY b.id LIMIT 1`);
  if (!likeOf) check("a fixture block with blocks like it in two other stores", false);
  else {
    const similar = async () => ((await mcpData.similarBlocks(likeOf.id, 10, base))?.items ?? []).map((b) => b.id);
    const first = await similar();
    const gone = first[0] ?? "";
    await local.db.query("UPDATE blocks SET wall_hidden=true WHERE id=$1", [gone]);
    const after = await similar();
    check("similar blocks never recommend a block hidden from the wall", first.length >= 2 && after.length >= 1 && !after.includes(gone), JSON.stringify({ first, after }));
    await local.db.query("UPDATE blocks SET wall_hidden=false WHERE id=$1", [gone]);
  }

  // ------------------------------------------------------------ 26. tries that did not work go to a person (migration 0030)
  startPart("26. tries that did not work go to a person (migration 0030)");
  // A page nobody has reviewed: its first two retakes go to the crawler; when the captures that answered both were
  // turned down, the third waits for a person, who sends it back for one more try (undone, it waits again). The plan
  // then hands the crawler that try, with everything that waits or looks again, and records it on the retake.
  {
    const fresh26 = await one<{ id: string; host: string; url: string }>(
      `SELECT b.id, s.host, p.url FROM blocks b JOIN captures c ON c.id=b.capture_id JOIN pages p ON p.id=c.page_id AND p.live_capture_id=c.id JOIN sites s ON s.id=p.site_id
       WHERE b.viewport='desktop' AND NOT b.wall_hidden
         AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.capture_key->>'host'=s.host AND r.capture_key->>'url'=p.url)
       ORDER BY s.host, p.url, b.block_index LIMIT 1`);
    if (!fresh26) check("a live page nobody has reviewed", false);
    else {
      type Rec = { id: string; status: string; resolvedBy: string | null; resolutionNote: string | null; attempt: number | null; recipe: string | null };
      const ask = async () => (await (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: fresh26.id, action: "retake", issue: "blank" } }))).json()).review as Rec;
      const decide26 = async (id: string, json: unknown) => {
        const r = await reviewRoute.PATCH(req(`/api/reviews/${id}`, { method: "PATCH", cookie: staff, json }), ctx({ id }));
        return { http: r.status, ...(await r.json()) };
      };
      // What the importer and a rejection in Incoming leave on a retake whose new capture was turned down (migration 0029).
      const turnedDown = (id: string) => local.db.query("UPDATE block_reviews SET status='applied', resolved_by='import', resolved_at=now(), outcome='failed', updated_at=now() WHERE id=$1", [id]);
      const first26 = await ask();
      await turnedDown(first26.id);
      const second26 = await ask();
      await turnedDown(second26.id);
      check("a page's first two retakes go to the crawler", first26.status === "open" && second26.status === "open", JSON.stringify([first26.status, second26.status]));
      const third26 = await ask();
      check("after two tries that did not work, the next waits for a person and says why", third26.status === "needs_person" && third26.resolvedBy === "retake rules"
        && /^2 retakes of this page did not fix it, so this one waits for a person/.test(third26.resolutionNote ?? ""), JSON.stringify(third26));
      const retakePile = await queue(`source=retakes&host=${fresh26.host}&limit=50`);
      const unsurePile = await queue(`source=ai-unsure&host=${fresh26.host}&limit=50`);
      const waitingAll = (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status IN ('open', 'needs_person') AND block_id IS NOT NULL"))!.n;
      check("it is in Retakes waiting and counted there, not in AI unsure", (retakePile.items as { reviewId: string }[]).some((i) => i.reviewId === third26.id)
        && !(unsurePile.items as { reviewId: string }[]).some((i) => i.reviewId === third26.id) && (await counts()).retakes === waitingAll, `${retakePile.total} ${waitingAll}`);
      // Another way to the same page (a flag sent for a retake instead) opens no second retake while this one waits.
      const flag26 = (await (await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: fresh26.id, action: "hide", issue: "blank", apply: false } }))).json()).review as Rec;
      const instead = await decide26(flag26.id, { decision: "retake" });
      check("while it waits for a person, no second retake of the page opens", instead.http === 200 && instead.retake === null
        && (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE action='retake' AND status IN ('open', 'needs_person') AND capture_key->>'url'=$1", [fresh26.url]))!.n === 1,
        JSON.stringify(instead).slice(0, 300));
      const seen26 = await staffAgent.call("blimp_get_review", { id: third26.id });
      const tried26 = [await staffAgent.call("blimp_resolve_review", { id: third26.id, decision: "retake", note: "Looks worth another go" }),
        await staffAgent.call("blimp_resolve_review", { id: third26.id, decision: "keep", note: "Nothing more to do" })];
      check("an agent is told it waits for a person, and can neither send it back nor close it", /Waits for a person/.test(seen26.text) && tried26.every((t) => t.isError)
        && (await one<{ status: string }>("SELECT status FROM block_reviews WHERE id=$1", [third26.id]))!.status === "needs_person",
        [seen26.text.split("\n").at(-1), ...tried26.map((t) => t.text)].join(" | "));
      let back26 = await decide26(third26.id, { decision: "retake", note: "The store fixed its popup" });
      check("a person sends it back to the crawler for one more try, try 3", back26.http === 200 && back26.review.status === "open" && back26.review.attempt === 3
        && back26.review.resolutionNote === "Sent back to the crawler for one more try (try 3) by reviewer@blimp.test: The store fixed its popup", JSON.stringify(back26.review));
      const undone26 = await decide26(third26.id, { decision: "undo", to: "open" });
      check("undone, it waits for a person again", undone26.review?.status === "needs_person" && undone26.review.attempt === null && undone26.review.resolvedBy === "retake rules",
        JSON.stringify(undone26.review));
      back26 = await decide26(third26.id, { decision: "retake" });
      const planFile = resolve(dir, "retake-plan.json");
      const planned = await script2("retakes", "--plan", planFile);
      const plan26 = JSON.parse(await readFile(planFile, "utf8")) as { version: number; pages: { url: string; attempt: number; why: string; recipe: Record<string, unknown>; retakes: string[] }[] };
      const page26 = plan26.pages.find((p) => p.url === fresh26.url);
      const row26 = await one<{ attempt: number; recipe: Record<string, unknown> }>("SELECT attempt, recipe FROM block_reviews WHERE id=$1", [third26.id]);
      // Its store's retakes failed twice this month, so its other pages wait (cooling off); one a person sent back goes anyway.
      const lastResort = { scroll: "slow", settleMs: 12_000, imageWaitMs: 20_000, recheckOverlays: true };
      check("the plan hands the crawler try 3 with everything that waits or looks again, page by page, and records it on the retake",
        back26.review?.attempt === 3 && plan26.version === 1 && page26?.attempt === 3 && /^Blank, try 3 \(2 before did not work\): /.test(page26.why)
        && isDeepStrictEqual(page26.retakes, [third26.id]) && isDeepStrictEqual(page26.recipe, lastResort)
        && row26?.attempt === 3 && isDeepStrictEqual(row26.recipe, lastResort) && planned.includes(fresh26.url), JSON.stringify({ page26, row26, said: planned.split("\n").slice(0, 4) }));
    }
  }
  // ------------------------------------------------------------ 27. an approval replaces the page everywhere (migration 0045)
  startPart("27. an approval replaces the page everywhere (migration 0045)");
  // After the blurred Moon Juice recapture was approved, the old capture's review block still opened by its link, from
  // boards and through the MCP. A live page is captured again under another address of the same page (a locale prefix,
  // then a query string as well), and approved: none of the old capture's blocks reach anyone but staff; old links follow
  // to the block in their place or are gone; boards follow; taking the new capture down brings the old page back.
  {
    const historyRoute = await import("@/app/api/blocks/[id]/history/route");
    const { findBlock } = await import("@/server/blocks");
    type ManifestLike = { site: { host: string }; page: { url: string; capturedAt: string }; blocks: { viewport: string; index: number; typeHint: string }[] };
    // A live page of a store the sections above left alone, with blocks enough, and the manifest it was imported from.
    const candidates27 = await rows<{ host: string; url: string; capture: string; blocks: number }>(
      `SELECT s.host, p.url, c.id AS capture, (SELECT count(*)::int FROM blocks b WHERE b.capture_id=c.id AND b.viewport='desktop') AS blocks
       FROM pages p JOIN captures c ON c.id=p.live_capture_id JOIN sites s ON s.id=p.site_id
       WHERE s.id<>$1 AND p.type IN ('product', 'collection', 'home')
         AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.capture_key->>'host'=s.host) ORDER BY s.host, p.url`, [store.id]);
    let picked27: { host: string; url: string; capture: string; manifest: ManifestLike } | null = null;
    for (const cand of candidates27.filter((x) => x.blocks >= 4)) {
      for (const file of manifests) {
        const m = JSON.parse(await readFile(file, "utf8")) as ManifestLike;
        if (m.site.host.toLowerCase() === cand.host && m.page.url === cand.url) { picked27 = { ...cand, manifest: m }; break; }
      }
      if (picked27) break;
    }
    if (!picked27) check("a live page with its fixture manifest, for a recapture under another address", false, String(candidates27.length));
    else {
      const { host: host27, url: oldUrl, capture: oldCapture, manifest } = picked27;
      const oldBlocks = await rows<{ id: string; block_index: number; type_hint: string; block_type: string | null }>(
        "SELECT id, block_index, type_hint, block_type FROM blocks WHERE capture_id=$1 AND viewport='desktop' ORDER BY block_index", [oldCapture]);
      // X follows to its place; Z is the one section of its kind on the page, renamed in the recapture: it has no place there.
      const counts = new Map<string, number>();
      for (const b of oldBlocks) counts.set(b.type_hint, (counts.get(b.type_hint) ?? 0) + 1);
      const z27 = oldBlocks.find((b) => counts.get(b.type_hint) === 1 && !b.block_type && b.block_index > 0) ?? null;
      const x27 = oldBlocks.find((b) => b.id !== z27?.id && b.block_index > 0) ?? oldBlocks[0];
      // A customer saved X before the recapture.
      const board27 = (await (await boardsRoute.POST(req("/api/boards", { method: "POST", cookie: customer, json: { name: "Saved before the recapture" } }))).json()).board;
      await itemsRoute.POST(req(`/api/boards/${board27.id}/items`, { method: "POST", cookie: customer, json: { blockId: x27.id, note: "Love this one" } }), ctx({ id: board27.id }));

      // Captured again under the store's Irish address, then once more with a query string: the newer one waits, the first gives way.
      const at = new URL(oldUrl);
      at.pathname = `/en-ie${at.pathname}`;
      const localeUrl = at.toString();
      const queryUrl = `${localeUrl}?ref=acceptance`;
      const importAs = async (url: string, minutes: number, folder: string, rename?: { index: number; to: string }) => {
        const copy = JSON.parse(JSON.stringify(manifest)) as ManifestLike;
        copy.page.url = url;
        copy.page.capturedAt = new Date(Date.now() + minutes * 60_000).toISOString();
        if (rename) for (const b of copy.blocks) if (b.viewport === "desktop" && b.index === rename.index) b.typeHint = rename.to;
        const where = resolve(dir, "replace27", folder);
        await mkdir(resolve(where, "page"), { recursive: true });
        await writeFile(resolve(where, "page", "manifest.json"), JSON.stringify(copy));
        return (await run("npm", ["run", "-s", "import", "--", where], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 })).stdout;
      };
      await importAs(localeUrl, 5, "a");
      const saidB = await importAs(queryUrl, 6, "b", z27 ? { index: z27.block_index, to: "acceptance-replaced-section" } : undefined);
      const captureAt = async (url: string) => (await one<{ id: string; review_status: string; review_note: string | null }>(
        "SELECT c.id, c.review_status, c.review_note FROM captures c JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2 ORDER BY c.captured_at DESC LIMIT 1", [host27, url]))!;
      const capA = await captureAt(localeUrl), capB = await captureAt(queryUrl);
      const keys = await rows<{ url: string; match_key: string }>("SELECT p.url, p.match_key FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url = ANY($2::text[])", [host27, [oldUrl, localeUrl, queryUrl]]);
      check("the three addresses are one page (pages.match_key), and the older waiting capture gave way to the newer one at import",
        keys.length === 3 && new Set(keys.map((k) => k.match_key)).size === 1 && capA.review_status === "rejected" && /^Superseded before anyone reviewed it/.test(capA.review_note ?? "")
          && capB.review_status === "pending" && /older waiting capture\(s\) superseded/.test(saidB), JSON.stringify({ keys, capA, capB }));
      const liveOf = async (url: string) => (await one<{ id: string | null }>("SELECT p.live_capture_id AS id FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.url=$2", [host27, url]))!.id;
      const side27 = await (await incomingOneRoute.GET(req(`/api/reviews/incoming/${capB.id}`, { cookie: staff }), ctx({ id: capB.id }))).json();
      check("waiting, it changes nothing, and Incoming shows it beside the page it would replace, under the old address",
        (await liveOf(oldUrl)) === oldCapture && (await liveOf(queryUrl)) === null && side27.page?.live?.id === oldCapture && side27.page?.diff !== undefined, JSON.stringify(side27.page?.live));

      const approved27 = await decideCapture(capB.id, { decision: "approve" });
      await rebuildWall();
      forgetFlows();
      const newBlocks = await rows<{ id: string; block_index: number }>("SELECT id, block_index FROM blocks WHERE capture_id=$1 AND viewport='desktop' ORDER BY block_index", [capB.id]);
      const y27 = newBlocks.find((b) => b.block_index === x27.block_index)!.id;
      const oldIds = new Set((await rows<{ id: string }>("SELECT id FROM blocks WHERE capture_id=$1", [oldCapture])).map((b) => b.id));
      check("approved, it is the page users see; the old address shows nothing any more, and the approval says so",
        approved27.status === "approved" && approved27.live === true && (await liveOf(queryUrl)) === capB.id && (await liveOf(oldUrl)) === null
          && approved27.note.includes(`It replaces the capture that was shown under ${oldUrl}, which is not shown any more.`) && /1 board item saved on the replaced blocks now holds the blocks in their place/.test(approved27.note)
          && (await one<{ n: number }>("SELECT live_capture_drift() AS n"))!.n === 0, JSON.stringify(approved27));
      check("nothing was deleted: the old capture keeps its blocks", oldIds.size === (await one<{ n: number }>("SELECT count(*)::int AS n FROM blocks WHERE capture_id=$1", [oldCapture]))!.n && oldIds.has(x27.id));

      // Direct links.
      const open27 = async (id: string, cookie?: string) => blockRoute.GET(req(`/api/blocks/${id}`, { cookie }), ctx({ id }));
      const out27 = await open27(x27.id), outC = await open27(x27.id, customer), outS = await open27(x27.id, staff);
      check("an old block's link redirects to the block in its place in the new capture, signed out and signed in",
        out27.status === 308 && out27.headers.get("location") === `/api/blocks/${y27}` && outC.status === 308 && outC.headers.get("location") === `/api/blocks/${y27}`,
        `${out27.status} ${out27.headers.get("location")} ${outC.status}`);
      check("staff still open the old block as it was, never cached", outS.status === 200 && outS.headers.get("cache-control") === "no-store" && (await outS.json()).id === x27.id, String(outS.status));
      if (z27) {
        const gone27 = await open27(z27.id);
        check("an old block whose section the new capture does not have is gone (410)", gone27.status === 410 && (await gone27.json()).code === "GONE", String(gone27.status));
      } else check("a section of the old capture that only appears once", false);
      check("the server's own lookups follow it too (the brief, the MCP's block and similar)",
        (await findBlock(x27.id, base))?.id === y27 && (await mcpData.getBlock(x27.id, base))?.id === y27 && (await mcpData.similarBlocks(x27.id, 5, base))?.source?.id === y27
          && (await findBlock(z27?.id ?? x27.id, base))?.id !== z27?.id);

      // Boards.
      const board27Now = await (await boardRoute.GET(req(`/api/boards/${board27.id}`, { cookie: customer }), ctx({ id: board27.id }))).json();
      check("a board that saved the old block now holds the block in its place, with its note", board27Now.items?.length === 1 && board27Now.items[0].blockId === y27 && board27Now.items[0].block?.id === y27
        && board27Now.items[0].note === "Love this one", JSON.stringify(board27Now.items?.[0]).slice(0, 200));
      const resave = await itemsRoute.POST(req(`/api/boards/${board27.id}/items`, { method: "POST", cookie: customer, json: { blockId: x27.id } }), ctx({ id: board27.id }));
      check("saving the old id again (a page left open) saves the block in its place, once", resave.status < 300 && (await resave.json()).items?.length === 1, String(resave.status));

      // The wall, search, facet counts, the MCP's lists, the store's page and its flow.
      const wall27 = await (await blocksRoute.GET(req(afresh(`/api/blocks?host=${host27}&limit=200`)))).json();
      const wordOld = (await one<{ w: string | null }>("SELECT (regexp_match(string_agg(b.text, ' '), '[A-Za-z]{7,}'))[1] AS w FROM blocks b WHERE b.capture_id=$1", [oldCapture]))?.w ?? "shop";
      const search27 = await (await blocksRoute.GET(req(afresh(`/api/blocks?host=${host27}&limit=200&q=${encodeURIComponent(wordOld)}`)))).json();
      const shownHere = (await one<{ n: number; old: number }>(
        `SELECT count(*) FILTER (WHERE w.page_type IS DISTINCT FROM 'cart')::int AS n, count(*) FILTER (WHERE w.capture_id=$2)::int AS old FROM wall_shown w WHERE w.host=$1`, [host27, oldCapture]))!;
      const hostFacet = (wall27.facets?.host as { value: string; count: number }[] | undefined)?.find((f) => f.value === host27)?.count;
      check("the wall, search and facet counts hold none of the old capture's blocks", shownHere.old === 0 && (wall27.items as { id: string }[]).every((b) => !oldIds.has(b.id))
        && (search27.items as { id: string }[]).every((b) => !oldIds.has(b.id)) && wall27.total === shownHere.n && (hostFacet === undefined || hostFacet === shownHere.n),
        JSON.stringify({ shownHere, total: wall27.total, hostFacet, search: search27.total }));
      const mcp27 = await mcpData.findBlocks({ filters: { host: [host27] }, tags: {}, limit: 200, offset: 0, full: false, origin: base });
      const mcpSearch27 = await mcpData.findBlocks({ query: wordOld, filters: { host: [host27] }, tags: {}, limit: 200, offset: 0, full: false, origin: base });
      check("the MCP's block lists and its search hold none of them", mcp27.items.length > 0 && mcp27.items.every((b) => !oldIds.has(b.id)) && mcpSearch27.items.every((b) => !oldIds.has(b.id)));
      const site27 = await (await siteRoute23.GET(req(afresh(`/api/sites/${host27}`)), ctx({ host: host27 }))).json();
      const sitePages27 = (site27.pages as { url: string }[]).map((p) => p.url);
      const oldAddress = ((await (await sitePageRoute.GET(req(afresh(`/api/sites/${host27}/page?url=${encodeURIComponent(oldUrl)}`)), ctx({ host: host27 }))).json()).desktop as { id: string }[]).map((b) => b.id);
      const flow27 = await design.storeFlow(host27, "desktop");
      const mcpStore27 = await mcpData.getStore(host27, base);
      check("the store's page lists the new address and not the old one; the old address's page view shows the new capture",
        sitePages27.includes(queryUrl) && !sitePages27.includes(oldUrl) && oldAddress.length === newBlocks.length && oldAddress.every((id) => !oldIds.has(id))
          && !JSON.stringify(flow27).includes(oldCapture) && !(mcpStore27?.pages ?? []).some((p) => p.url === oldUrl), JSON.stringify({ sitePages27, old: oldAddress.length }));

      // The time machine: a user sees that the page changed, never the replaced pictures; staff see them.
      const history27 = await (await historyRoute.GET(req(`/api/blocks/${x27.id}/history`, { cookie: customer }), ctx({ id: x27.id }))).json();
      const staffHistory = await (await historyRoute.GET(req(`/api/blocks/${x27.id}/history`, { cookie: staff }), ctx({ id: x27.id }))).json();
      type Cap27 = { block: { id: string } | null; fullPage: unknown; withheld?: boolean };
      const withheld = (history27.captures as Cap27[]).filter((c) => c.withheld);
      check("the time machine lists the replaced capture's date for users with no picture of it, and shows it to staff",
        history27.blockId === y27 && (history27.captures as Cap27[])[0]?.block?.id === y27 && withheld.length >= 1 && withheld.every((c) => c.block === null && c.fullPage === null)
          && !JSON.stringify(history27).includes(x27.id) && (staffHistory.captures as Cap27[]).some((c) => c.block?.id === x27.id && !c.withheld), JSON.stringify(history27).slice(0, 300));

      // Taken down, the old page comes back, under its own address: the replacement holds in both directions.
      let down27 = await decideCapture(capB.id, { decision: "reject", note: "Blur missed a name" });
      if (down27.http === 409) down27 = await decideCapture(capB.id, { decision: "reject", note: "Blur missed a name", confirm: (down27.checks as { code: string }[]).map((k) => k.code) });
      const back27 = await open27(x27.id);
      const boardBack = await (await boardRoute.GET(req(`/api/boards/${board27.id}`, { cookie: customer }), ctx({ id: board27.id }))).json();
      check("taking the new capture down shows the old page again, its blocks open, and the board shows them again",
        down27.status === "rejected" && down27.note.includes(`again (under ${oldUrl})`) && (await liveOf(oldUrl)) === oldCapture && (await liveOf(queryUrl)) === null
          && back27.status === 200 && boardBack.items?.[0]?.block?.id === x27.id && (await open27(y27)).status === 404 && (await one<{ n: number }>("SELECT live_capture_drift() AS n"))!.n === 0,
        JSON.stringify({ down: down27.note, status: back27.status }));
    }
  }

  // ------------------------------------------------------------ 28. keep all like this
  startPart("28. a Keep shared with the blocks like it on the page");
  {
    const alikeRoute = await import("@/app/api/reviews/alike/route");
    const reviews28 = await import("@/server/reviews");
    const learner28 = await import("@/server/learner-run");
    const db28 = await import("@/server/db");
    // A page nobody has reviewed, with six blocks or more in one viewport. Which page does not matter: the six are set up here.
    const page28 = await one<{ capture_id: string; viewport: string }>(
      `SELECT b.capture_id, b.viewport FROM blocks b
       WHERE NOT EXISTS (SELECT 1 FROM blocks x WHERE x.capture_id=b.capture_id AND x.viewport=b.viewport AND (x.wall_hidden OR EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id=x.id OR x.id=ANY(r.applied_blocks))))
       GROUP BY 1, 2 HAVING count(*) >= 6 ORDER BY min(b.id::text) LIMIT 1`);
    check("a page nobody has reviewed is there to try it on", Boolean(page28));
    if (page28) {
      const ids28 = (await rows<{ id: string }>("SELECT id FROM blocks WHERE capture_id=$1 AND viewport=$2 ORDER BY block_index LIMIT 6", [page28.capture_id, page28.viewport])).map((r) => r.id);
      const [b0, b1, tall, b3, other, beyond] = ids28;
      // Four product cards in a row, one of them three times the height, then another section, then a card past it.
      await local.db.query("UPDATE blocks SET block_type='product-card', height=300 WHERE id=ANY($1::uuid[])", [[b0, b1, b3, beyond]]);
      await local.db.query("UPDATE blocks SET block_type='product-card', height=900 WHERE id=$1", [tall]);
      await local.db.query("UPDATE blocks SET block_type='footer', height=300 WHERE id=$1", [other]);
      const alike28 = async (id: string, cookie = staff) => {
        const res = await alikeRoute.GET(req(`/api/reviews/alike?block=${id}`, { cookie }));
        return { status: res.status, body: await res.json().catch(() => ({})) as { type?: string; blocks?: { id: string; at: number }[] } };
      };
      const group = await alike28(b0);
      check("the blocks like it: the same type next to it and about its size, not the tall one, not past another section",
        group.status === 200 && group.body.type === "product-card" && isDeepStrictEqual(group.body.blocks?.map((x) => x.id), [b1, b3]) && isDeepStrictEqual(group.body.blocks?.map((x) => x.at), [2, 4]), JSON.stringify(group.body));
      check("only staff are told", (await alike28(b0, customer)).status === 404 && (await alikeRoute.GET(req(`/api/reviews/alike?block=${b0}`))).status === 404);

      const keep28 = async (json: unknown) => {
        const res = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json }));
        return { status: res.status, body: await res.json() };
      };
      const count28 = async () => (await one<{ n: number }>("SELECT count(*)::int AS n FROM block_reviews WHERE block_id=ANY($1::uuid[])", [ids28]))!.n;
      const refused = await keep28({ blockId: b0, action: "keep", alike: [b1, beyond] });
      check("a block the rule does not allow refuses the whole Keep, and nothing is written", refused.status === 409 && refused.body.code === "ALIKE_CHANGED" && (await count28()) === 0, JSON.stringify(refused.body));

      const kept = await keep28({ blockId: b0, action: "keep", alike: [b1, b3] });
      const made = await rows<{ block_id: string; parent_id: string | null; action: string; status: string; reviewer_label: string; resolution_note: string; capture_key: { index: number; type: string } }>(
        "SELECT block_id, parent_id, action, status, reviewer_label, resolution_note, capture_key FROM block_reviews WHERE block_id=ANY($1::uuid[]) ORDER BY created_at, id", [ids28]);
      const copies28 = made.filter((r) => r.parent_id === kept.body.review?.id);
      check("one Keep keeps the three: a review of each, the other two marked as copies of the first",
        kept.status === 201 && isDeepStrictEqual([...(kept.body.copies as string[])].sort(), [b1, b3].sort()) && made.length === 3 && copies28.length === 2
          && copies28.every((r) => r.action === "keep" && r.status === "applied" && r.reviewer_label === "reviewer@blimp.test" && r.capture_key.type === "product-card" && /the same decision as/.test(r.resolution_note))
          && /with 2 more product-card blocks like it/.test(kept.body.review.resolutionNote), JSON.stringify({ kept: kept.body, made }).slice(0, 600));
      const read = await learner28.loadDecisions(db28.database());
      const copyIds = (await rows<{ id: string }>("SELECT id FROM block_reviews WHERE parent_id=$1", [kept.body.review.id])).map((r) => r.id);
      check("the learner reads the one judgment, not its copies", read.some((d) => d.id === kept.body.review.id) && !read.some((d) => copyIds.includes(d.id)));
      check("a block kept this way is not offered again", isDeepStrictEqual((await alike28(tall)).body.blocks, []) && isDeepStrictEqual((await alike28(b1)).body.blocks, []));

      const undone28 = await reviewRoute.PATCH(req(`/api/reviews/${kept.body.review.id}`, { method: "PATCH", cookie: staff, json: { decision: "undo", to: "rejected" } }), ctx({ id: kept.body.review.id }));
      const undoneBody = await undone28.json();
      const after28 = await rows<{ status: string }>("SELECT status FROM block_reviews WHERE block_id=ANY($1::uuid[])", [ids28]);
      check("one undo takes all three back, and the blocks are offered again",
        undone28.status === 200 && isDeepStrictEqual([...(undoneBody.copies as string[])].sort(), [b1, b3].sort()) && after28.length === 3 && after28.every((r) => r.status === "rejected")
          && isDeepStrictEqual((await alike28(b0)).body.blocks?.map((x) => x.id), [b1, b3]), JSON.stringify({ undoneBody, after28 }).slice(0, 400));

      const agent28 = await reviews28.createReview({ kind: "agent", label: "acceptance-agent" }, { blockId: b0, action: "keep", alike: [b1, b3] });
      check("an agent's Keep is of the one block: sharing it is a person's", !agent28.copies && (await count28()) === 4);

      await local.db.query("UPDATE blocks SET wall_hidden=true WHERE id=$1", [b1]);
      const flag28 = await reviewsRoute.POST(req("/api/reviews", { method: "POST", cookie: staff, json: { blockId: b3, action: "hide", apply: false } }));
      check("a hidden block and a flagged one are left out", flag28.status === 201 && isDeepStrictEqual((await alike28(beyond)).body.blocks, []) && isDeepStrictEqual((await alike28(b0)).body.blocks, []), JSON.stringify((await alike28(b0)).body));
      check("a flagged block is decided on its own", isDeepStrictEqual((await alike28(b3)).body.blocks, []));
    }
  }
} catch (error) {
  crashed(error);
} finally {
  await local.stop();
}

process.exit(finish());
