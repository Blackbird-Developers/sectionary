// Competitor Watch acceptance, deterministic:
//
//   npm run watch:acceptance          # from web/
//
// A throwaway Postgres with every migration and made-up stores (watch-seed.mts). The weekly job runs from its command
// line, and the app's own route handlers are called in process with real Request objects, as two signed-in accounts:
//
//  1. Watch is off unless WATCH_UI is on, the job unless WATCH_SCHEDULE is, and signed out is 401;
//  2. one check a store a week, whoever watches and however often the job runs;
//  3. five places on Pro and one on Free, counted by the server; a swap, refused with the old place kept when the store
//     was paused, lost its funding or was taken off since it was looked up; following stores is untouched;
//  3b. the pilot: an account that is not invited gets a 404 from every customer route, at once when it is taken out;
//  4. the publishing command (npm run watch-publish) freezes the week's list at its cutoff (the Monday after the week,
//     00:00 UTC) and builds the issues: the same finding in two private issues, one correction in both, and a store
//     added after the cutoff left for later;
//  5. changed, quiet, missed, first and pending weeks all read differently, and nothing unreviewed is shown;
//  6. no account reads or answers another's issue, and answers stay private;
//  7. staff alone review: each decision has a reason, reaches both issues, and says nothing about who watches;
//  7b. asking for a store Watch does not check yet: off unless WATCH_REQUESTS is on; saved once however it is written;
//      "requested" is all an account is told until staff's final decline, which carries the reason written for it;
//      the lookup gives nothing away meanwhile; staff see one row a storefront and never who asked;
//  7c. each request keeps its type through a reload ("index" for a store the library does not have, "monitor" for one
//      it has); a blocked store and one an admin removed are "unavailable" at the lookup and again at the save, which
//      writes nothing, also when the removal comes between the two; a removal that only waits changes nothing;
//  8. a store taken off Blimp shows nothing; deleting an account takes its Watch data and leaves the shared checks;
//  9. (W07) the menu entry and a store's Watch action hear of Watch only through the same check as the routes.
// What it cannot prove: two requests at the same instant (platform/src/watch-concurrency.test.ts, a real Postgres).
// Exit 0 when every check passes.
import type { WatchIssue, WatchIssues, WatchList, WatchRequest, WatchRequestQueue, WatchReviewQueue } from "@/contracts/api";
import { seedWatch, WEEKS } from "./watch-seed.mts";

let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== "" && !ok ? `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
  if (!ok) failed++;
};
const [W1, W2, W3] = WEEKS;
const seed = await seedWatch();
const { q, profiles, job, approve } = seed;

try {
  const list = await import("@/app/api/watch/route");
  const one = await import("@/app/api/watch/[profileId]/route");
  const coverage = await import("@/app/api/watch/coverage/route");
  const issues = await import("@/app/api/watch/issues/route");
  const issue = await import("@/app/api/watch/issues/[id]/route");
  const feedback = await import("@/app/api/watch/issues/[id]/feedback/route");
  const staffQueue = await import("@/app/api/reviews/watch/route");
  const staffCheck = await import("@/app/api/reviews/watch/[checkId]/route");
  const staffFinding = await import("@/app/api/reviews/watch/findings/[id]/route");
  const { database } = await import("@/server/db");
  const { amendFinding } = await import("@/server/watch-review");
  const deletion = await import("@/server/account-deletion");
  const account = await import("@/app/api/account/route");
  const sql = database();

  const req = (path: string, cookie = "", init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}) =>
    new Request(`http://app.test${path}`, { method: init.method, headers: { cookie, ...(init.json !== undefined && { "content-type": "application/json" }), ...init.headers },
      body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
  const ctx = <T,>(params: T) => ({ params: Promise.resolve(params) });
  const answers: Response[] = [];
  const keep = (r: Response) => { answers.push(r); return r; };
  const getList = async (cookie: string) => (await keep(await list.GET(req("/api/watch", cookie))).json()) as WatchList;
  const put = async (cookie: string, profileId: string, json: unknown = {}, headers = {}) => keep(await one.PUT(req(`/api/watch/${profileId}`, cookie, { method: "PUT", json, headers }), ctx({ profileId })));
  const getIssues = async (cookie: string) => ((await keep(await issues.GET(req("/api/watch/issues", cookie))).json()) as WatchIssues).items;
  const getIssue = async (cookie: string, id: string) => keep(await issue.GET(req(`/api/watch/issues/${id}`, cookie), ctx({ id })));
  const answer = async (cookie: string, id: string, json: unknown) => keep(await feedback.POST(req(`/api/watch/issues/${id}/feedback`, cookie, { method: "POST", json }), ctx({ id })));
  const look = async (cookie: string, store: string) => keep(await coverage.GET(req(`/api/watch/coverage?store=${encodeURIComponent(store)}`, cookie)));

  // ------------------------------------------------------------ 1. switches
  const ana = await seed.account("ana@studio.test", true);
  const ben = await seed.account("ben@studio.test", true);
  const free = await seed.account("free@studio.test", false);
  for (const value of ["", "true"]) {
    process.env.WATCH_UI = value;
    const off = [await list.GET(req("/api/watch", ana.cookie)), await issues.GET(req("/api/watch/issues", ana.cookie)), await look(ana.cookie, "beanpost.example"), await put(ana.cookie, profiles["beanpost.example"])];
    check(`WATCH_UI "${value}": every route is a 404, signed in too`, off.every((r) => r.status === 404), off.map((r) => r.status));
  }
  // ------------------------------------------------------------ 9. (W07) what the menu and a store's page are told
  const watchFlag = async (cookie = "") => ((await (await account.GET(req("/api/account", cookie))).json()) as { account: { watch?: boolean } | null }).account?.watch;
  check("Watch off: the account is not told of Watch, so no menu entry or store action", (await watchFlag(ana.cookie)) === undefined);
  process.env.WATCH_UI = "on";
  check("Watch on: an account that may use it is told so", (await watchFlag(ana.cookie)) === true);
  check("signed out: no account, so nothing to show", (await watchFlag()) === undefined);
  check("signed out: 401", (await list.GET(req("/api/watch"))).status === 401);
  check("WATCH_SCHEDULE unset: the job does nothing", (await job(W1, {})).includes("off") && (await q("SELECT 1 FROM watch_checks")).length === 0);

  // ------------------------------------------------------------ 2. one check a store a week
  await job(W1); await approve(W1);
  await job(W2);
  const firstRun = await q("SELECT profile_id, week FROM watch_checks");
  await job(W2); await job(W2);
  check("running the job again makes no further check", (await q("SELECT 1 FROM watch_checks")).length === firstRun.length, firstRun.length);
  await approve(W2);

  // ------------------------------------------------------------ 3. places
  check("a store with one approved check cannot be watched yet", (await put(ana.cookie, profiles["pawplan.example"])).status === 404);
  await seed.admit();
  const found = await (await look(ana.cookie, "https://www.Beanpost.example/shop?x=1")).json();
  check("a typed address finds the store, with how it is checked", found.status === "weekly" && found.profileId === profiles["beanpost.example"] && found.view.market === "IE", found);
  check("a store in the library only, and an unknown one, say so", (await (await look(ana.cookie, "shelfonly.example")).json()).status === "library" && (await (await look(ana.cookie, "nobody.example")).json()).status === "unknown");
  check("something that is no address is a 400", (await look(ana.cookie, "not a store")).status === 400);

  const sites = await q<{ id: string; host: string }>("SELECT id, host FROM sites ORDER BY host");
  await q("INSERT INTO store_follows (user_id, site_id) SELECT $1, id FROM sites", [ana.id]);
  const extra: string[] = [];
  for (const host of ["extra1.example", "extra2.example"]) {
    const [s] = await q<{ id: string }>("INSERT INTO sites (host, origin) VALUES ($1, $2) RETURNING id", [host, `https://${host}`]);
    extra.push((await q<{ id: string }>("INSERT INTO watch_profiles (site_id, page_url, market, status, funded) VALUES ($1, $2, 'IE', 'active', true) RETURNING id", [s.id, `https://${host}/`]))[0].id);
  }
  for (const host of ["beanpost.example", "leafclub.example", "suds.example", "pawplan.example"]) await put(ana.cookie, profiles[host]);
  check("four of five watched", (await getList(ana.cookie)).used === 4 && (await getList(ana.cookie)).limit === 5);
  await put(ana.cookie, extra[0]);
  let res = await put(ana.cookie, extra[1]);
  check("the sixth store is refused by the server", res.status === 409 && (await res.json()).code === "WATCH_FULL" && (await getList(ana.cookie)).used === 5, res.status);
  // The store is looked up, and then changes before the swap is sent: the swap is refused and the old place is kept.
  const offered = await (await look(ana.cookie, "extra2.example")).json();
  check("the lookup offers the store to swap to", offered.status === "weekly" && offered.profileId === extra[1], offered);
  const oldKept = async () => { const l = await getList(ana.cookie); return l.used === 5 && l.stores.some((x) => x.profileId === extra[0]) && !l.stores.some((x) => x.profileId === extra[1]); };
  for (const [what, change, undo] of [
    ["paused", "UPDATE watch_profiles SET status = 'paused' WHERE id = $1", "UPDATE watch_profiles SET status = 'active' WHERE id = $1"],
    ["no longer paid for", "UPDATE watch_profiles SET funded = false WHERE id = $1", "UPDATE watch_profiles SET funded = true WHERE id = $1"],
    ["no longer checked", "UPDATE watch_profiles SET status = 'unavailable' WHERE id = $1", "UPDATE watch_profiles SET status = 'active' WHERE id = $1"],
  ]) {
    await q(change, [extra[1]]);
    res = await put(ana.cookie, extra[1], { replace: extra[0] });
    check(`a swap to a store ${what} since the lookup is refused, and the old place is kept`, res.status === 404 && (await oldKept()), res.status);
    if (what === "no longer paid for") {
      const unpaid = await (await look(ana.cookie, "extra2.example")).json();
      check("the lookup and the choice agree: a store not paid for is offered by neither", unpaid.status === "paused" && unpaid.profileId === null, unpaid);
    }
    await q(undo, [extra[1]]);
  }
  await q("INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@extra2.example', 'extra2.example', 'please')");
  res = await put(ana.cookie, extra[1], { replace: extra[0] });
  check("a store whose removal was asked for, and not yet decided, can still be chosen", res.status === 200 && ((await res.json()) as WatchList).stores.some((s) => s.profileId === extra[1]), res.status);
  await put(ana.cookie, extra[0], { replace: extra[1] });
  await q("UPDATE takedown_requests SET status = 'approved' WHERE host = 'extra2.example'");
  res = await put(ana.cookie, extra[1], { replace: extra[0] });
  check("a swap to a store whose removal was approved since the lookup is refused, and the old place is kept", res.status === 404 && (await oldKept()), res.status);
  await q("DELETE FROM takedown_requests WHERE host = 'extra2.example'");
  res = await put(ana.cookie, extra[1], { replace: extra[0] });
  check("a swap works when every place is taken", res.status === 200 && ((await res.json()) as WatchList).stores.some((s) => s.profileId === extra[1]));
  check("a change sent by another site's page is refused", (await put(ana.cookie, extra[0], {}, { "sec-fetch-site": "cross-site" })).status === 401);
  check("a goal Watch does not have is a 400", (await put(ana.cookie, extra[1], { goal: "spy" })).status === 400);
  const gone = await one.DELETE(req(`/api/watch/${extra[1]}`, ana.cookie, { method: "DELETE" }), ctx({ profileId: extra[1] }));
  check("stopping frees the place", gone.status === 200 && (await getList(ana.cookie)).used === 4);
  check("following stores is untouched by all of it", (await q("SELECT 1 FROM store_follows WHERE user_id = $1", [ana.id])).length === sites.length);
  await put(free.cookie, profiles["leafclub.example"]);
  check("Free has one place, with PLAN_GATES off too", (await put(free.cookie, profiles["beanpost.example"])).status === 409 && (await getList(free.cookie)).limit === 1);
  // ------------------------------------------------------------ 3b. the pilot
  const out = await seed.account("out@studio.test", true, false);
  const beanId = profiles["beanpost.example"];
  const everyRoute = async (cookie: string) => [
    keep(await list.GET(req("/api/watch", cookie))), keep(await issues.GET(req("/api/watch/issues", cookie))), await look(cookie, "beanpost.example"), await put(cookie, beanId),
    keep(await one.DELETE(req(`/api/watch/${beanId}`, cookie, { method: "DELETE" }), ctx({ profileId: beanId }))),
    await getIssue(cookie, crypto.randomUUID()), await answer(cookie, crypto.randomUUID(), { findingId: crypto.randomUUID(), answer: "save" }),
  ];
  const shut = await everyRoute(out.cookie);
  const said = await Promise.all(shut.map((r) => r.clone().json()));
  check("signed in, on Pro and not invited: every customer route is a 404, the same as when Watch is off", shut.every((r) => r.status === 404) && said.every((b) => b.code === "NOT_FOUND"), shut.map((r) => r.status));
  check("and nothing was written for that account", (await q("SELECT 1 FROM watch_selections WHERE user_id = $1", [out.id])).length === 0);
  check("(W07) not invited: the account is not told of Watch, so no menu entry or store action", (await watchFlag(out.cookie)) === undefined);
  await q("UPDATE users SET watch_pilot = true WHERE id = $1", [out.id]);
  check("(W07) once invited, it is told at once", (await watchFlag(out.cookie)) === true);
  check("once invited, the same account watches a store", (await put(out.cookie, beanId)).status === 200 && (await getList(out.cookie)).used === 1);
  await q("UPDATE users SET watch_pilot = false WHERE id = $1", [out.id]);
  check("(W07) taken out: no longer told, so the menu entry goes on its next page", (await watchFlag(out.cookie)) === undefined);
  const again = await everyRoute(out.cookie);
  check("taken out of the pilot: a 404 at once, with what it had chosen kept and unchanged", again.every((r) => r.status === 404) && (await q("SELECT 1 FROM watch_selections WHERE user_id = $1 AND active", [out.id])).length === 1, again.map((r) => r.status));
  await q("DELETE FROM watch_selections WHERE user_id = $1", [out.id]);

  await put(ben.cookie, profiles["beanpost.example"]);
  await seed.backdate();
  const joined = (await getList(ben.cookie)).stores[0];
  check("a store just added already shows its last reviewed change", joined.latest?.kind === "headline" && joined.status === "checked-weekly", joined);
  check("and says its first check is pending, as it has been in no issue of this account's yet", joined.firstPending === true && joined.lastChecked !== null, joined);

  // ------------------------------------------------------------ 4. one finding, two private issues
  check("WATCH_PUBLISH unset: the publishing command does nothing", (await seed.publish(W2, {})).includes("off") && (await q("SELECT 1 FROM watch_issues")).length === 0);
  const published = await seed.publish(W2), publishedAgain = await seed.publish(W2);
  check("the publishing command freezes the week's list and gives one issue an account", /list frozen now \(3 accounts, \d+ stores\)\. 3 issues made, 3 in all\./.test(published), published);
  check("run again it freezes nothing and adds nothing", /list was frozen before \(3 accounts, \d+ stores\)\. 0 issues made, 3 in all\./.test(publishedAgain), publishedAgain);
  const anaIssue = (await getIssues(ana.cookie))[0], benIssue = (await getIssues(ben.cookie))[0];
  const a = (await (await getIssue(ana.cookie, anaIssue.id)).json()) as WatchIssue;
  const b = (await (await getIssue(ben.cookie, benIssue.id)).json()) as WatchIssue;
  check("once a store has been in the account's issue, its first check is no longer pending", (await getList(ben.cookie)).stores[0].firstPending === false);
  const store = (i: WatchIssue, host: string) => i.items.find((s) => s.host === host)!;
  const bean = store(a, "beanpost.example"), beanB = store(b, "beanpost.example");
  check("the changed store has its headline and its offer", bean.state === "changed" && bean.findings.map((f) => f.kind).join() === "headline,offer", bean.findings);
  check("the same two findings are in both issues", bean.findings.length === 2 && JSON.stringify(bean.findings) === JSON.stringify(beanB.findings));
  check("each has its fact, its reading, its source and both dates", bean.findings.every((f) => f.fact && f.interpretation && f.source === "https://beanpost.example/" && f.beforeAt?.startsWith("2026-12-01") && f.afterAt.startsWith("2026-12-08")), bean.findings[0]);
  check("each issue has its own account's stores only", a.items.length === 4 && b.items.length === 1);
  await amendFinding(sql as never, bean.findings[0].id, null, { fact: "The main headline now says customers can skip or cancel.", reason: "Plainer" });
  const texts = await Promise.all([[ana, anaIssue], [ben, benIssue]].map(async ([who, i]) => store((await (await getIssue((who as typeof ana).cookie, (i as typeof anaIssue).id)).json()) as WatchIssue, "beanpost.example").findings[0]));
  check("one correction reaches both issues, and is marked", texts.every((f) => f.corrected && f.fact === "The main headline now says customers can skip or cancel."));

  // ------------------------------------------------------------ 5. every kind of week in its own words
  check("quiet, missed and first checks each say what they are",
    store(a, "leafclub.example").state === "quiet" && store(a, "suds.example").state === "missed" && store(a, "pawplan.example").state === "baseline", a.items.map((s) => [s.host, s.state]));
  check("a missed store says why, and when a check last worked", /did not finish loading.*1 Dec 2026/.test(store(a, "suds.example").note) && store(a, "suds.example").checkedAt === null, store(a, "suds.example").note);
  await job(W3); await approve(W3, ["beanpost.example"]);
  // Added today, after that week's cutoff (Monday 21 December 2026, 00:00 UTC): it counts from a later week's issue.
  await put(ben.cookie, profiles["leafclub.example"]);
  await seed.publish(W3);
  const next = (await (await getIssue(ben.cookie, (await getIssues(ben.cookie))[0].id)).json()) as WatchIssue;
  check("a store added after the cutoff is not in that week's issue", next.items.length === 1 && next.items[0].host === "beanpost.example" && (await getList(ben.cookie)).used === 2, next.items.map((i) => i.host));
  await one.DELETE(req(`/api/watch/${profiles["leafclub.example"]}`, ben.cookie, { method: "DELETE" }), ctx({ profileId: profiles["leafclub.example"] }));
  check("a check nobody has reviewed says so, and shows nothing it saw", next.week === W3 && next.items[0].state === "pending" && next.items[0].findings.length === 0 && next.items[0].checkedAt === null, next.items[0]);
  const notes = [...a.items.map((s) => s.note), next.items[0].note];
  check("no two of these read the same", new Set(notes).size === notes.length && a.title !== next.title, notes);
  // ------------------------------------------------------------ 7. staff
  const staff = await seed.account("staff@blimp.test", false, false);
  await seed.makeStaff(staff.id);
  const queue = (cookie: string) => staffQueue.GET(req("/api/reviews/watch", cookie));
  const decide = (cookie: string, checkId: string, json: unknown, headers = {}) => staffCheck.POST(req(`/api/reviews/watch/${checkId}`, cookie, { method: "POST", json, headers }), ctx({ checkId }));
  const amend = (cookie: string, id: string, json: unknown) => staffFinding.POST(req(`/api/reviews/watch/findings/${id}`, cookie, { method: "POST", json }), ctx({ id }));
  const waiting = (await (await queue(staff.cookie)).json()) as WatchReviewQueue;
  const card = waiting.waiting.find((c) => c.host === "beanpost.example")!;
  check("staff see the check that waits, with both pages as they were read", waiting.waiting.length === 1 && card.before.length > 4 && card.after.length > 4 && card.previousAt?.startsWith("2026-12-08"), waiting.waiting.length);
  check("the queue names no customer and no watcher", ![ana.id, ben.id, free.id, "studio.test", "watchers"].some((t) => JSON.stringify(waiting).includes(t)));
  check("reviewing and the pilot are apart: a reviewer who is not invited has no customer Watch, and still has the queue",
    keep(await list.GET(req("/api/watch", staff.cookie))).status === 404 && (await queue(staff.cookie)).status === 200);
  const yes = { approve: true, reason: "Both pages loaded in full", findings: [] };
  const refused = [await queue(ben.cookie), await queue(""), await decide(ben.cookie, card.id, yes), await amend(ben.cookie, bean.findings[0].id, { withdraw: true, reason: "Not mine to say" }), await decide(staff.cookie, card.id, yes, { "sec-fetch-site": "cross-site" })];
  process.env.WATCH_REVIEW = "";
  refused.push(await queue(staff.cookie), await decide(staff.cookie, card.id, yes));
  process.env.WATCH_REVIEW = "on";
  check("a customer, someone signed out, another site's page, and staff while WATCH_REVIEW is off all get a 404", refused.every((r) => r.status === 404), refused.map((r) => r.status));
  check("a decision without a reason is refused", (await decide(staff.cookie, card.id, { ...yes, reason: " " })).status === 400);
  const done = await decide(staff.cookie, card.id, yes);
  check("an approval takes the check off the queue, and cannot be given twice", done.status === 200 && ((await done.json()) as WatchReviewQueue).waiting.length === 0 && (await decide(staff.cookie, card.id, yes)).status === 409);
  check("the decision keeps its reason and the reviewer's id", (await q("SELECT 1 FROM watch_reviews WHERE check_id = $1 AND reason = $2 AND reviewer_id = $3", [card.id, yes.reason, staff.id])).length === 1);
  const offer = bean.findings[1].id;
  const withdrawn = await amend(staff.cookie, offer, { withdraw: true, reason: "The store showed two offers" });
  const left = await Promise.all([[ana.cookie, anaIssue.id], [ben.cookie, benIssue.id]].map(async ([cookie, id]) => store((await (await getIssue(cookie, id)).json()) as WatchIssue, "beanpost.example").findings.map((f) => f.kind).join()));
  check("a change withdrawn by staff leaves both issues", withdrawn.status === 200 && left.join(" ") === "headline headline", left);
  const after = (await (await getIssue(ben.cookie, next.id)).json()) as WatchIssue;
  check("once approved, the same issue shows it: a quiet week", after.items[0].state === "quiet" && after.title === "A quiet week", after.title);

  // ------------------------------------------------------------ 6. privacy
  const findingId = bean.findings[0].id;
  check("another account's issue is a 404, like one that does not exist", (await getIssue(ben.cookie, anaIssue.id)).status === 404 && (await getIssue(ben.cookie, crypto.randomUUID())).status === 404 && (await getIssue(ben.cookie, "1")).status === 404);
  check("and it cannot be answered", (await answer(ben.cookie, anaIssue.id, { findingId, answer: "save" })).status === 404);
  // Taken out of the pilot after its issue was written: the issue stays in the database, and no route gives it.
  await q("UPDATE users SET watch_pilot = false WHERE id = $1", [ben.id]);
  const shutOut = [await getIssue(ben.cookie, benIssue.id), keep(await issues.GET(req("/api/watch/issues", ben.cookie))), await answer(ben.cookie, benIssue.id, { findingId, answer: "save" })];
  await q("UPDATE users SET watch_pilot = true WHERE id = $1", [ben.id]);
  check("taken out of the pilot, an account cannot open, list or answer the issue it had; back in, it can",
    shutOut.every((r) => r.status === 404) && (await getIssue(ben.cookie, benIssue.id)).status === 200, shutOut.map((r) => r.status));
  await answer(ana.cookie, anaIssue.id, { findingId, answer: "tested", note: "Private result" });
  const mine = (await (await getIssue(ana.cookie, anaIssue.id)).json()) as WatchIssue, theirs = (await (await getIssue(ben.cookie, benIssue.id)).json()) as WatchIssue;
  check("an answer shows to the account that gave it alone", mine.answers[findingId] === "tested" && Object.keys(theirs.answers).length === 0);
  check("a finding that is not in the issue, or an unknown answer, is refused", (await answer(ana.cookie, anaIssue.id, { findingId: crypto.randomUUID(), answer: "save" })).status === 404 && (await answer(ana.cookie, anaIssue.id, { findingId, answer: "like" })).status === 400);
  await answer(ana.cookie, anaIssue.id, { findingId, answer: null });
  check("an answer can be taken back", Object.keys(((await (await getIssue(ana.cookie, anaIssue.id)).json()) as WatchIssue).answers).length === 0);
  await answer(ana.cookie, anaIssue.id, { findingId, answer: "save", note: "Private result" });
  check("no answer may be kept by a browser or a CDN", answers.every((r) => r.headers.get("cache-control") === "private, no-store"));
  const [learns] = await q<{ def: string }>("SELECT pg_get_viewdef('feedback_log'::regclass) AS def");
  check("what the review learner reads has no Watch table in it", !learns.def.includes("watch_"));

  // ------------------------------------------------------------ 7b. asking for a store that is not checked yet
  const requests = await import("@/app/api/watch/requests/route");
  const staffRequests = await import("@/app/api/reviews/watch/requests/route");
  const staffRequest = await import("@/app/api/reviews/watch/requests/[id]/route");
  const NEW = "newstore.example";
  const told: Response[] = [];
  const askFor = async (cookie: string, storeTyped: string, headers = {}) => { const r = await requests.POST(req("/api/watch/requests", cookie, { method: "POST", json: { store: storeTyped }, headers })); told.push(r); return r; };
  const standing = async (cookie: string, storeTyped = NEW) => { const r = await requests.GET(req(`/api/watch/requests?store=${encodeURIComponent(storeTyped)}`, cookie)); told.push(r); return (await r.clone().json()) as WatchRequest; };
  const asked = async (cookie: string) => (await staffRequests.GET(req("/api/reviews/watch/requests", cookie)));
  const settle = async (cookie: string, id: string, json: unknown) => staffRequest.POST(req(`/api/reviews/watch/requests/${id}`, cookie, { method: "POST", json }), ctx({ id }));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const count = async (table: string) => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`))[0].n;
  const off = [await askFor(ana.cookie, NEW), await requests.GET(req(`/api/watch/requests?store=${NEW}`, ana.cookie)), await asked(staff.cookie), await settle(staff.cookie, crypto.randomUUID(), { retry: true })];
  check("asking for a store is off unless WATCH_REQUESTS is on: a 404 for accounts and for staff", off.every((r) => r.status === 404) && (await count("watch_requests")) === 0, off.map((r) => r.status));
  check("and so is the background run", (await seed.requests(10, {})).includes("WATCH_REQUESTS is not \"on\""));
  process.env.WATCH_REQUESTS = "on";
  const outside = [await askFor("", NEW), await askFor(staff.cookie, NEW), await askFor(ana.cookie, NEW, { "sec-fetch-site": "cross-site" })];
  check("signed out is a 401, an account outside the pilot a 404, a request sent by another site's page a 401", same(outside.map((r) => r.status), [401, 404, 401]) && (await count("watch_requests")) === 0, outside.map((r) => r.status));
  const bad = [await askFor(ana.cookie, ""), await askFor(ana.cookie, "10.0.0.8"), await askFor(ana.cookie, "localhost"), await askFor(ana.cookie, "https://user:pw@newstore.example"), await requests.GET(req("/api/watch/requests?store=", ana.cookie))];
  check("what is not a public store's address is a 400 and nothing is saved", bad.every((r) => r.status === 400) && (await count("watch_candidates")) === 0, bad.map((r) => r.status));
  const requested = { host: NEW, status: "requested", kind: "index", declineReason: null, profileId: null };
  check("before anything is asked the account is told \"none\"", same(await standing(ana.cookie), { ...requested, status: "none", kind: null }));
  const first = await askFor(ana.cookie, "https://www.NewStore.example/?ref=friend");
  check("a saved request answers \"requested\" and nothing more", first.status === 200 && same(await first.json(), requested));
  await askFor(ana.cookie, NEW); await askFor(ana.cookie, "www.newstore.example"); await askFor(ben.cookie, "NEWSTORE.example/");
  check("sent again, and by a second account in its own words: one storefront, one request an account", (await count("watch_candidates")) === 1 && (await count("watch_requests")) === 2);
  const { openRequests } = await import("@/server/watch-requests");
  const waitsFor = async (id: string) => (await openRequests(database(), id)).map((r) => r.host);
  check("the Watch page lists it as asked for, to the accounts that asked and to nobody else", same([await waitsFor(ana.id), await waitsFor(ben.id), await waitsFor(free.id)], [[NEW], [NEW], []]));
  check("a saved request made no store, no profile and no check", (await q("SELECT 1 FROM sites WHERE host = $1", [NEW])).length === 0);
  const checksBefore = await count("watch_checks");
  const ran = await seed.requests();
  const ranAgain = await seed.requests();
  check("the background run admits the storefront once, and queues one first check", ran.includes("1 storefront looked at, 1 admitted with a first check queued") && ranAgain.includes("0 storefronts looked at, 0 admitted")
    && (await count("watch_checks")) === checksBefore + 1 && (await q("SELECT 1 FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = $1", [NEW])).length === 1, [ran, ranAgain]);
  const unknown = [(await (await look(ana.cookie, NEW)).json()).status, (await (await look(free.cookie, NEW)).json()).status];
  check("admitted and not published: both accounts read \"requested\", and the lookup gives nothing away to anyone", same(await standing(ana.cookie), requested) && same(await standing(ben.cookie, "www.newstore.example"), requested) && same(unknown, ["unknown", "unknown"]), unknown);
  check("an account that did not ask is told nothing", same(await standing(free.cookie), { ...requested, status: "none", kind: null }));
  const queueNow = (await (await asked(staff.cookie)).json()) as WatchRequestQueue;
  const row = queueNow.items.find((c) => c.host === NEW)!;
  check("staff see one row for the storefront, with how many wait and not who", queueNow.items.length === 1 && row.state === "admitted" && row.waiting === 2 && row.view.market === "IE"
    && ![ana.id, ben.id, "ana@", "ben@"].some((who) => JSON.stringify(queueNow).includes(who)), row);
  const notStaff = [await asked(ana.cookie), await asked(""), await settle(ana.cookie, row.id, { decline: true, customerReason: "Not mine to say" })];
  process.env.WATCH_REVIEW = "";
  notStaff.push(await asked(staff.cookie));
  process.env.WATCH_REVIEW = "on";
  notStaff.push(await staffRequest.POST(req(`/api/reviews/watch/requests/${row.id}`, staff.cookie, { method: "POST", json: { decline: true, customerReason: "Sent from elsewhere" }, headers: { "sec-fetch-site": "cross-site" } }), ctx({ id: row.id })));
  check("a customer, someone signed out, another site's page, and staff while WATCH_REVIEW is off get a 404, and nothing is declined", notStaff.every((r) => r.status === 404) && same(await standing(ana.cookie), requested), notStaff.map((r) => r.status));
  check("a decline without words for the customer is refused", (await settle(staff.cookie, row.id, { decline: true, customerReason: " " })).status === 400 && (await settle(staff.cookie, row.id, {})).status === 400);
  const reason = "We can't check this store at the moment.";
  const declinedNow = await settle(staff.cookie, row.id, { decline: true, customerReason: reason, note: "staff only: their firewall refuses us" });
  const declined = { host: NEW, status: "declined", kind: "index", declineReason: reason, profileId: null };
  check("staff's final decline reaches both accounts with the reason written for them, and never staff's own note", declinedNow.status === 200 && same(await standing(ana.cookie), declined) && same(await standing(ben.cookie), declined)
    && !JSON.stringify([await standing(ana.cookie), await standing(ben.cookie)]).includes("firewall"), declinedNow.status);
  check("a declined request is no longer listed as waiting", same([await waitsFor(ana.id), await waitsFor(ben.id)], [[], []]));
  check("the declined store is no longer checked", (await q("SELECT 1 FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = $1 AND p.status = 'paused' AND NOT p.funded", [NEW])).length === 1);
  const afresh = await askFor(ana.cookie, NEW);
  check("asking again after a decline is a new request, and the other account is told nothing new", afresh.status === 200 && same(await afresh.json(), requested) && same(await standing(ben.cookie), declined) && (await count("watch_requests")) === 3);
  check("only a declined store can be reopened, once", (await settle(staff.cookie, row.id, { retry: true })).status === 200 && (await settle(staff.cookie, row.id, { retry: true })).status === 409);
  check("no answer about a request may be kept by a browser or a CDN", told.every((r) => r.headers.get("cache-control") === "private, no-store"));
  const myRequests = ((await deletion.userData(ana.id))!.watch_requests as { typed: string; status: string; reason: string | null }[]).map((r) => [r.typed, r.status, r.reason]);
  check("the account's export has its own requests, as it typed them", same(myRequests, [["https://www.NewStore.example/?ref=friend", "declined", reason], [NEW, "requested", null]]), myRequests);

  // ------------------------------------------------------------ 7c. the type of a request, and stores that are unavailable
  const rowsNow = async () => [await count("watch_candidates"), await count("watch_requests"), await count("sites"), await count("watch_profiles"), await count("watch_checks")];
  const coverageOf = async (cookie: string, storeTyped: string) => ((await (await look(cookie, storeTyped)).json()) as { status: string }).status;
  // A store the library has and shows, without a weekly check.
  const [lib] = await q<{ id: string }>("INSERT INTO sites (host, origin) VALUES ('libstore.example', 'https://libstore.example') RETURNING id");
  const [libPage] = await q<{ id: string }>("INSERT INTO pages (site_id, url, type, slug) VALUES ($1, 'https://libstore.example/', 'home', 'home') RETURNING id", [lib.id]);
  const [libCapture] = await q<{ id: string }>("INSERT INTO captures (page_id, captured_at) VALUES ($1, '2026-12-01T10:00:00Z') RETURNING id", [libPage.id]);
  await q("UPDATE pages SET live_capture_id = $1 WHERE id = $2", [libCapture.id, libPage.id]);
  const monitor = { host: "libstore.example", status: "requested", kind: "monitor", declineReason: null, profileId: null };
  const index = { host: "fresh.example", status: "requested", kind: "index", declineReason: null, profileId: null };
  check("the lookup says which form to offer: \"library\" for a store the library has, \"unknown\" for one it does not", same([await coverageOf(ben.cookie, "libstore.example"), await coverageOf(ben.cookie, "fresh.example")], ["library", "unknown"]));
  const savedTypes = [await (await askFor(ben.cookie, "https://www.libstore.example/")).json(), await (await askFor(ben.cookie, "fresh.example")).json()];
  check("a saved request answers with its type: \"monitor\" for the library store, \"index\" for the missing one", same(savedTypes, [monitor, index]), savedTypes);
  const reloaded = [await standing(ben.cookie, "libstore.example"), await standing(ben.cookie, "fresh.example"), await standing(ben.cookie, "www.libstore.example"), await standing(ben.cookie, "https://fresh.example/?utm=1")];
  check("read again after a reload, each request still says its type", same(reloaded, [monitor, index, monitor, index]), reloaded);
  check("an account with no request for those stores has no type", same([await standing(free.cookie, "libstore.example"), await standing(free.cookie, "fresh.example")],
    [{ ...monitor, status: "none", kind: null }, { ...index, status: "none", kind: null }]));
  const ranTypes = await seed.requests(50);
  check("one background run takes both types through the same door", ranTypes.includes(" 2 admitted with a first check queued") && same([await standing(ben.cookie, "libstore.example"), await standing(ben.cookie, "fresh.example")], [monitor, index]), ranTypes);

  // Blocked: on the block list, as the commands copy it into the database.
  await q("INSERT INTO watch_blocked_hosts (host) VALUES ('blockedstore.example')");
  const unavailable = (host: string) => ({ host, status: "unavailable", kind: null, declineReason: null, profileId: null });
  const refusedRows = await rowsNow();
  check("a blocked store is \"unavailable\" at the lookup, also on a subdomain", same([await coverageOf(ben.cookie, "blockedstore.example"), await coverageOf(free.cookie, "https://shop.blockedstore.example/")], ["unavailable", "unavailable"]));
  const blockedSave = await askFor(ben.cookie, "www.blockedstore.example");
  const blockedSaid = (await blockedSave.clone().json()) as { error: string; code: string };
  check("saving it is a 409 that says \"This store is currently unavailable.\" and nothing more", blockedSave.status === 409 && same(blockedSaid, { error: "This store is currently unavailable.", code: "WATCH_UNAVAILABLE" }), [blockedSave.status, blockedSaid]);
  check("and nothing was written: no request, no storefront, no store row, no profile, no check", same(await rowsNow(), refusedRows), await rowsNow());
  check("the request route says the same after a reload, with no type and no reason", same(await standing(ben.cookie, "blockedstore.example"), unavailable("blockedstore.example")));

  // Removed by an admin between the lookup and the save. A request that only waits, or was rejected, changes nothing.
  await q("INSERT INTO takedown_requests (email, host, reason) VALUES ('owner@leaving.example', 'leaving.example', 'please')");
  check("a removal request that waits leaves the store as it was at the lookup", (await coverageOf(ben.cookie, "leaving.example")) === "unknown" && same(await standing(ben.cookie, "leaving.example"), { ...unavailable("leaving.example"), status: "none" }));
  await q("UPDATE takedown_requests SET status = 'rejected' WHERE host = 'leaving.example'");
  check("and so does one an admin rejected", (await coverageOf(ben.cookie, "leaving.example")) === "unknown");
  const leavingRows = await rowsNow();
  await q("UPDATE takedown_requests SET status = 'approved' WHERE host = 'leaving.example'");
  const leavingSave = await askFor(ben.cookie, "leaving.example");
  check("approved after the page looked the store up: the save is refused as unavailable and writes nothing", leavingSave.status === 409 && ((await leavingSave.clone().json()) as { code: string }).code === "WATCH_UNAVAILABLE" && same(await rowsNow(), leavingRows), leavingSave.status);
  check("and the lookup now says so too", (await coverageOf(free.cookie, "leaving.example")) === "unavailable");

  // Removed after it was asked for: the confirmation gives way to "unavailable", and the run ends the request without a word.
  await q("INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@fresh.example', 'fresh.example', 'please', 'approved')");
  check("a store removed after it was asked for reads \"unavailable\" at once, and a second save is refused", same(await standing(ben.cookie, "fresh.example"), unavailable("fresh.example")) && (await askFor(ben.cookie, "fresh.example")).status === 409);
  check("and the Watch page no longer lists it", !(await waitsFor(ben.id)).includes("fresh.example"));
  const ranEnded = await seed.requests(50);
  const endedRow = await q<{ state: string; decline_reason: string | null }>("SELECT r.state, r.decline_reason FROM watch_requests r JOIN watch_candidates c ON c.id = r.candidate_id WHERE c.host = 'fresh.example'");
  check("the run ends that request with no reason kept, and stops paying for the store nobody can watch", ranEnded.includes("1 request ended: its store may no longer be checked.") && same(endedRow, [{ state: "unavailable", decline_reason: null }])
    && (await q("SELECT 1 FROM watch_profiles p JOIN sites s ON s.id = p.site_id WHERE s.host = 'fresh.example' AND p.status = 'paused' AND NOT p.funded")).length === 1, [ranEnded, endedRow]);
  // Added by staff by hand while it is asked for, under its www address: it can be watched before the background run closes the request.
  await askFor(ben.cookie, "byhand.example");
  const byHand = async () => (await openRequests(database(), ben.id)).find((r) => r.host === "byhand.example")?.ready;
  const notYet = await byHand();
  const [handSite] = await q<{ id: string }>("INSERT INTO sites (host, origin) VALUES ('www.byhand.example', 'https://www.byhand.example') RETURNING id");
  await q("INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES ($1, 'https://www.byhand.example/', 'IE', true, 'active')", [handSite.id]);
  check("a store staff added by hand is told apart from one still waiting", notYet === false && (await byHand()) === true && (await coverageOf(ben.cookie, "byhand.example")) === "weekly", [notYet, await byHand()]);
  check("no answer about an unavailable store may be kept by a browser or a CDN", told.every((r) => r.headers.get("cache-control") === "private, no-store"));

  // ------------------------------------------------------------ 8. removals
  await q("INSERT INTO takedown_requests (email, host, reason, status) VALUES ('owner@beanpost.example', 'beanpost.example', 'please', 'approved')");
  const removed = store((await (await getIssue(ana.cookie, anaIssue.id)).json()) as WatchIssue, "beanpost.example");
  check("a store whose removal was approved shows nothing, in past issues too", removed.state === "unavailable" && removed.findings.length === 0 && (await getList(ana.cookie)).stores[0].latest === null, removed);
  check("and the lookup calls it unavailable, to anyone", (await (await look(free.cookie, "beanpost.example")).json()).status === "unavailable" && (await (await look(ben.cookie, "www.beanpost.example")).json()).status === "unavailable");
  const exported = (await deletion.userData(ana.id))!;
  check("the account's export has its stores, issues and answers, and that it is in the pilot", exported.watch_pilot === true && (exported.watched_stores as unknown[]).length === 6 && JSON.stringify(exported.watch_issues).includes("Private result") && Array.isArray(exported.boards), exported.watched_stores);
  const before = (await q("SELECT 1 FROM watch_checks")).length;
  const storefronts = await count("watch_candidates");
  await q("UPDATE users SET plan = 'free' WHERE id = $1", [ana.id]);
  const [{ outcome }] = await q<{ outcome: string }>("SELECT delete_user($1, 'self', NULL, 'print', NULL) AS outcome", [ana.id]);
  const [{ n }] = await q<{ n: number }>("SELECT ((SELECT count(*) FROM watch_selections WHERE user_id = $1) + (SELECT count(*) FROM watch_issues WHERE user_id = $1) + (SELECT count(*) FROM watch_feedback))::int AS n", [ana.id]);
  check("deleting the account takes its Watch data and leaves the shared checks", outcome === "deleted" && n === 0 && (await q("SELECT 1 FROM watch_checks")).length === before && (await getIssues(ben.cookie)).length === 2, { outcome, n });
  check("and its requests, leaving the other account's request and the shared storefronts as they were", (await q("SELECT 1 FROM watch_requests WHERE user_id = $1", [ana.id])).length === 0
    && same(await standing(ben.cookie), declined) && (await count("watch_candidates")) === storefronts);
} catch (error) {
  console.error(error);
  failed++;
} finally {
  await seed.local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll Watch checks passed");
process.exit(failed ? 1 : 0);
