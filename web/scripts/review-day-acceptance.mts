// npm run review-day:acceptance (from web/): My day from start to finish, through the app's own routes, as the app's own
// database role, on a throwaway database. One store: Alex says it is worth having and rates it, Sam rates it without seeing
// Alex's rating, Jo settles it. Then timing, the task board going down, taking a decision back, and the switch being off.
import { isDeepStrictEqual as same } from "node:util";
import { seedDay, standInBoard } from "./review-day-seed.mts";
import type { DayHistory, MyDay, TeamDay } from "../src/lib/review-day.ts";
import type { WizardPlan } from "../src/lib/review-wizard.ts";

const { local, q, alex, sam, jo, lead } = await seedDay();
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
  if (!ok) failed++;
};
type Who = { cookie: string; id: string };
// Every email the app sends is caught here instead.
const mail: { to: string; subject: string; text: string; html: string }[] = [];
let mailDown = false;
globalThis.blimpEmailTransport = async (email) => { if (mailDown) throw new Error("down"); mail.push(email); };
/** The emails since the last look. They go out after the answer, so it waits a moment. */
const told = async () => { await new Promise((r) => setTimeout(r, 150)); return mail.splice(0); };
try {
  const day = await import("@/app/api/reviews/day/route");
  const design = await import("@/app/api/reviews/design/route");
  const report = await import("@/app/api/reviews/design/report/route");
  const queue = await import("@/app/api/reviews/design/queue/route");
  const sites = await import("@/app/api/reviews/sites/route");
  const site = await import("@/app/api/reviews/sites/[id]/route");
  const wizard = await import("@/app/api/reviews/day/wizard/route");
  const blocks = await import("@/app/api/reviews/route");
  const block = await import("@/app/api/reviews/[id]/route");
  const { database } = await import("@/server/db");
  const { atWork, forgetTimes, planDay } = await import("@/server/review-day-store");
  const { runReviewDay } = await import("@/server/review-day-daily");
  const { sendDays } = await import("@/server/review-day-board");
  const sql = database();
  const req = (who: Who | null, path: string, json?: unknown, method = json ? "POST" : "GET") =>
    new Request(`http://app.test${path}`, { method, headers: { ...(who && { cookie: who.cookie }), ...(json ? { "content-type": "application/json" } : {}) }, body: json ? JSON.stringify(json) : undefined });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are checked field by field
  const read = async (r: Response): Promise<{ status: number; body: any; text: string }> => { const text = await r.text(); return { status: r.status, text, body: text ? JSON.parse(text) : null }; };
  const mine = async (who: Who) => (await read(await day.GET(req(who, "/api/reviews/day")))).body as MyDay;
  const team = async () => (await read(await day.GET(req(lead, "/api/reviews/day?team=1")))).body as TeamDay;
  const earlier = async (who: Who) => (await read(await day.GET(req(who, "/api/reviews/day?history=1")))).body as DayHistory;
  const act = async (who: Who, id: string, action: string, note?: string) => read(await day.POST(req(who, "/api/reviews/day", { id, action, note })));
  const rate = async (who: Who, host: string, tier: number, more: object = {}) => read(await design.POST(req(who, "/api/reviews/design", { action: "rate", host, tier, strengths: ["typography"], weaknesses: ["mobile"], note: `SECRET-${tier}`, ...more })));
  const undo = async (who: Who, id: string) => read(await design.POST(req(who, "/api/reviews/design", { action: "undo", id })));
  const judge = async (who: Who, host: string, verdict = "valuable", more: object = {}) => read(await sites.POST(req(who, "/api/reviews/sites", { host, verdict, ...more })));
  const open = (d: MyDay, host?: string) => d.tasks.filter((t) => t.status === "open" && (!host || t.host === host));
  const plan = () => sql.begin((tx) => planDay(tx));
  /** Moves a person's running stretch back in time, as if it had started `seconds` ago, its page still open. */
  const ago = (who: Who, seconds: number, seen = 0) => q(`UPDATE review_time SET started_at=now()-make_interval(secs => ${seconds}), seen_at=now()-make_interval(secs => ${seen}) WHERE user_id=$1 AND ended_at IS NULL`, [who.id]);

  // From here on everything runs with the grants the web app has in production.
  await q("SET ROLE sectionary_app");

  // ---------------------------------------------------------------- the list
  const first = await plan();
  check("the day gives Alex two stores", first.given === 2 && open(await mine(alex)).length === 2, first);
  const listed = (await mine(alex)).tasks.map((t) => t.id);
  const again = await plan();
  check("run again, the list is the same", again.given === 0 && again.carried === 0 && same((await mine(alex)).tasks.map((t) => t.id), listed), again);
  const both = await Promise.all([plan(), plan()]);
  check("two runs at once give nothing twice", both.every((b) => b.given === 0));
  check("Sam and Jo have nothing yet, and nothing to send", (await mine(sam)).total === 0 && (await mine(sam)).sync === "none" && (await mine(jo)).total === 0);
  check("only those who may see the team's day can", (await day.GET(req(alex, "/api/reviews/day?team=1"))).status === 404 && (await day.GET(req(null, "/api/reviews/day"))).status === 404);

  // ---------------------------------------------------------------- timing
  const [t1, t2] = (await mine(alex)).tasks;
  const host = t1.host;
  check("a task is only its owner's", (await act(sam, t1.id, "start")).status === 404);
  await act(alex, t1.id, "start");
  await ago(alex, 90);
  await act(alex, t1.id, "pause");
  await act(alex, t1.id, "start");
  await ago(alex, 45);
  await act(alex, t1.id, "pause");
  check("90 seconds, a pause and 45 seconds make 135", Math.abs((await mine(alex)).seconds - 135) <= 1, (await mine(alex)).seconds);
  await act(alex, t1.id, "start");
  await act(alex, t1.id, "start");
  check("Start pressed twice is one stretch", (await q("SELECT 1 FROM review_time WHERE user_id=$1 AND ended_at IS NULL", [alex.id])).length === 1);
  await act(alex, t2.id, "start");
  const running = (await mine(alex)).tasks.filter((t) => t.running);
  check("starting another task stops the first", running.length === 1 && running[0].id === t2.id);
  await ago(alex, 600, 570);
  await act(alex, t2.id, "beat");
  const quiet = (await mine(alex)).tasks.find((t) => t.id === t2.id)!;
  check("a page that went quiet counts only up to when it was last heard from", !quiet.running && Math.abs(quiet.seconds - 30) <= 1, quiet);
  check("blocked needs a reason", (await act(alex, t2.id, "block", "")).status === 400);
  await act(alex, t2.id, "block", "The home page picture is blank");
  check("a blocked task says why", (await mine(alex)).tasks.some((t) => t.id === t2.id && t.status === "blocked" && t.note === "The home page picture is blank"));

  // ---------------------------------------------------------------- one store, three people
  await act(alex, t1.id, "start");
  const verdict = await judge(alex, host);
  const afterVerdict = await mine(alex);
  check("the verdict closes the task and gives Alex the rating", verdict.status === 201 && afterVerdict.tasks.find((t) => t.id === t1.id)?.status === "done" && open(afterVerdict, host)[0]?.label === "Rate the design", afterVerdict.tasks);
  const four = await rate(alex, host, 4);
  check("Alex rates it 4", four.status === 201 && open(await mine(alex), host).length === 0, four.body);
  const samTask = open(await mine(sam), host)[0];
  check("Sam gets it to rate, in the same words as a first rating", samTask?.label === "Rate the design", samTask);

  // Everything Sam can ask for before rating: none of it may say what Alex thought.
  for (const source of ["rate", "second", "settle", "check", "rated", "suggested"]) {
    const r = await read(await queue.GET(req(sam, `/api/reviews/design/queue?source=${source}&host=${host}`)));
    const item = r.body.items?.[0];
    check(`blind: the ${source} pile gives nothing away`, r.status === 200 && !r.text.includes("SECRET") && (!item || (item.state.tier === null && !item.state.strengths.length && item.store.designTier === undefined && !item.others.length)), item?.state);
  }
  const state = await read(await design.GET(req(sam, `/api/reviews/design?host=${host}`)));
  check("blind: nor does the store's own answer", state.body.tier === null && !state.body.strengths.length, state.body);
  check("blind: nor does My day", !/SECRET|\b4\b.*Exceptional/.test(JSON.stringify(await mine(sam))));
  await read(await design.POST(req(alex, "/api/reviews/design", { action: "anchor", host, anchor: true })));
  const anchors = async (who: Who) => (await read(await design.GET(req(who, "/api/reviews/design?anchors=1")))).body.anchors.some((a: { host: string }) => a.host === host);
  check("blind: nor do the examples of each tier, while Alex still sees it there", !(await anchors(sam)) && (await anchors(alex)));

  check("one opinion is no disagreement: nobody is told anything", (await told()).length === 0);
  const tap = await read(await design.POST(req(sam, "/api/reviews/design", { action: "anchor", host, anchor: true })));
  check("blind: nor does asking for it to be an example", tap.status === 409 && !/\b4\b|Exceptional/.test(tap.text), tap.text);
  const two = await rate(sam, host, 2);
  check("Sam rates it 2, and then sees Alex's", two.status === 201 && JSON.stringify(two.body.others).includes("SECRET-4"), two.body);
  check("Jo gets the disagreement, nobody else", open(await mine(jo), host)[0]?.label === "Settle a disagreement" && !open(await mine(alex), host).length && !open(await mine(sam), host).length);
  const heard = await told();
  check("Jo is told by email, once, and nobody else", heard.length === 1 && heard[0].to === "jo@demo.test" && heard[0].text.includes("/review/day"), heard);
  check("the email gives no score, reason or reviewer", !/SECRET|\b[1-4]\b|alex|sam/i.test(heard[0]?.text ?? "SECRET"), heard[0]?.text);
  for (const [name, who] of [["Alex", alex], ["Sam", sam]] as const) {
    const pile = await read(await queue.GET(req(who, `/api/reviews/design/queue?source=settle&host=${host}`)));
    check(`${name} cannot settle their own disagreement`, (await rate(who, host, 3, { settle: true })).status === 403 && (await rate(who, host, 3)).status === 403 && pile.body.items.length === 0);
  }
  const leadPile = await read(await queue.GET(req(lead, `/api/reviews/design/queue?source=settle&host=${host}`)));
  check("a third person not chosen to settle cannot, and is not shown it", (await rate(lead, host, 3, { settle: true })).status === 403 && leadPile.body.items.length === 0);
  const rateable = (await read(await queue.GET(req(jo, "/api/reviews/design/queue?source=rate")))).body.items.length;
  check("whoever settles has the stores to rate like everyone else", rateable > 0, rateable);
  const sees = async (who: Who) => (await report.GET(req(who, "/api/reviews/design/report"))).status;
  check("the calibration report is only for those who see the team", same([await sees(alex), await sees(sam), await sees(jo), await sees(lead)], [404, 404, 404, 200]));
  const settled = await rate(jo, host, 3, { settle: true });
  check("Jo settles it at 3", settled.status === 201 && settled.body.state.tier === 3 && settled.body.state.settle === false, settled.body);
  const t = await team();
  check("one store, one verdict, two ratings, one settlement", same([t.stores, t.verdicts, t.firstRatings, t.secondRatings, t.settled], [1, 1, 1, 1, 1]), t);
  check("nothing is left to do on it", [await mine(alex), await mine(sam), await mine(jo)].every((d) => !open(d, host).length));
  check("a review done without pressing Start says so", t.people.find((p) => p.name === "Jo")?.untimed === 1, t.people);

  // ---------------------------------------------------------------- taking it back
  const before = await mine(jo);
  await undo(jo, settled.body.rating.id);
  check("undone, Jo has it again and it no longer counts", open(await mine(jo), host).length === 1 && (await team()).settled === 0 && before.done === 1);
  const resettled = await rate(jo, host, 3, { settle: true });
  check("settled again, it counts once", resettled.status === 201 && (await team()).settled === 1);
  const trail = (await q<{ event: string }>("SELECT e.event FROM review_task_events e JOIN review_tasks t ON t.id=e.task_id WHERE t.kind='settle' ORDER BY e.id")).map((e) => e.event);
  check("the trail keeps every step", same(trail, ["given", "done", "reopened", "done"]), trail);
  const time = (await mine(alex)).seconds;
  await read(await site.PATCH(req(alex, `/api/reviews/sites/${verdict.body.review.id}`, { decision: "undo" }, "PATCH"), { params: Promise.resolve({ id: verdict.body.review.id }) }));
  check("a verdict taken back opens its task again and keeps the time", open(await mine(alex), host).length === 1 && Math.abs((await mine(alex)).seconds - time) <= 1);
  await judge(alex, host);
  check("judged again, it asks for no rating it already has", open(await mine(alex), host).length === 0 && (await team()).verdicts === 1);

  // ---------------------------------------------------------------- pictures that change, and work done elsewhere
  await act(alex, t2.id, "start");
  await q("RESET ROLE");
  const [page] = await q<{ id: string; live: string }>("SELECT p.id, p.live_capture_id AS live FROM pages p JOIN sites s ON s.id=p.site_id WHERE s.host=$1 AND p.live_capture_id IS NOT NULL LIMIT 1", [t2.host]);
  const [other] = await q<{ id: string }>("SELECT id FROM captures WHERE id<>$1 LIMIT 1", [page.live]);
  await q("UPDATE pages SET live_capture_id=$1 WHERE id=$2", [other.id, page.id]);
  await q("SET ROLE sectionary_app");
  const stale = await judge(alex, t2.host);
  check("a decision on pictures that changed is refused and nothing is saved", stale.status === 409 && (await q("SELECT 1 FROM site_reviews WHERE host=$1", [t2.host])).length === 0, stale);
  await act(alex, t2.id, "start");
  await act(alex, t2.id, "pause");
  await act(alex, t2.id, "start");
  check("started again, it goes through", (await judge(alex, t2.host, "not-valuable", { comment: "Too thin to learn from" })).status === 201 && open(await mine(alex), t2.host).length === 0);
  const [free] = await q<{ host: string }>("SELECT s.host FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id=s.id AND p.live_capture_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM site_reviews r WHERE r.site_id=s.id) ORDER BY s.host LIMIT 1");
  await judge(sam, free.host);
  check("a store judged outside the list counts for whoever did it", (await mine(sam)).tasks.some((x) => x.host === free.host && x.status === "done" && x.seconds === 0));

  // ---------------------------------------------------------------- the task board
  const board = standInBoard();
  const now = () => q("UPDATE review_day_sync SET next_try_at=now()");
  board.mode = "down";
  const down = await sendDays(sql, board);
  check("with the board down nothing is lost and My day says it is waiting", down.sent === 0 && down.waiting > 0 && (await mine(alex)).sync === "waiting", down);
  check("and reviewing goes on", (await rate(sam, free.host, 3)).status === 201);
  board.mode = "lost"; await now();
  await sendDays(sql, board);
  board.mode = "up"; await now();
  await sendDays(sql, board);
  check("a task saved but never confirmed is found, not made twice", board.tasks.size === 3 && board.created === 3 && new Set([...board.tasks.values()].map((d) => d.key)).size === 3, [...board.tasks.values()]);
  const sent = [...board.tasks.values()].find((d) => d.member === "member-alex")!;
  const a = await mine(alex);
  check("the board holds the same totals as Blimp", a.sync === "sent" && sent.done === a.done && sent.total === a.total && Math.abs(sent.seconds - a.seconds) <= 1, { sent, a });
  check("and no store, score, reason or email", !/SECRET|@|"tier"/.test(JSON.stringify([...board.tasks.values()])) && ![host, t2.host, free.host].some((h) => JSON.stringify([...board.tasks.values()]).includes(h)));
  const idle = await sendDays(sql, board);
  check("nothing new, nothing sent", idle.sent === 0 && idle.waiting === 0, idle);
  await undo(jo, resettled.body.rating.id);
  await sendDays(sql, board);
  check("a decision taken back corrects the same task", board.created === 3 && [...board.tasks.values()].find((d) => d.member === "member-jo")?.done === 0);
  await q("RESET ROLE");
  await q("UPDATE review_people SET board_member=NULL WHERE user_id=$1", [jo.id]);
  await q("SET ROLE sectionary_app");
  await rate(jo, host, 3, { settle: true });
  await sendDays(sql, board);
  check("a person nobody matched to the board needs attention, not a guess", (await mine(jo)).sync === "attention");

  // ---------------------------------------------------------------- the next day
  await plan();
  const unfinished = open(await mine(alex)).length;
  const leftToJudge = open(await mine(alex)).filter((x) => x.label === "Is this store worth having?").length;
  await q("UPDATE review_tasks SET work_date=work_date-1, first_date=first_date-1");
  await q("UPDATE review_day_sync SET work_date=work_date-1");
  // A weekend, a day off or early morning: the day's list is not made yet, and what was left is still theirs to do.
  const waiting = await mine(alex);
  const [{ yesterday }] = await q<{ yesterday: string }>("SELECT ((now() AT TIME ZONE 'Europe/Belgrade')::date - 1)::text AS yesterday");
  const leftBy = async (who: Who) => (await earlier(who)).days.find((d) => d.date === yesterday)?.people ?? [];
  const waitingTeam = (await team()).people.reduce((n, p) => n + p.total - p.done, 0);
  check("before the day's list is made, what was left is still on the list, with the day it is from", open(waiting).length === unfinished && open(waiting).every((x) => x.since === yesterday) && waitingTeam >= unfinished, { waiting: waiting.tasks, waitingTeam });
  const [ownBefore, teamBefore] = [await leftBy(alex), await leftBy(lead)];
  check("earlier days show what was left that day: only one's own, or everyone's for those who may see the team", ownBefore.length === 1 && ownBefore[0].unfinished === unfinished
    && teamBefore.length > 1 && teamBefore.some((p) => p.name === ownBefore[0].name && p.unfinished === unfinished), { ownBefore, teamBefore });
  const next = await plan();
  check("and they show the same once it has been carried over", same(await leftBy(alex), ownBefore) && same(await leftBy(lead), teamBefore), { own: await leftBy(alex), team: await leftBy(lead) });
  const carried = (await mine(alex)).tasks.filter((x) => x.since);
  const fresh = (await mine(alex)).tasks.filter((x) => x.label === "Is this store worth having?" && !x.since);
  check("what was left comes first the next day, with the day it is from, and two new stores come on top of it", unfinished > 0 && carried.length === unfinished && next.carried >= unfinished
    && fresh.length === 2 && (await mine(alex)).tasks.filter((x) => x.label === "Is this store worth having?").length === leftToJudge + 2, { unfinished, leftToJudge, next, carried, fresh });
  check("run again the same day, nothing more is given", (await plan()).given === 0);

  // ---------------------------------------------------------------- a store hidden, sent for a retake or flagged
  const toJudge = async () => open(await mine(alex)).filter((x) => x.label === "Is this store worth having?");
  const [again1, hide1] = await toJudge();

  // The guided review a store opens in from My day (lib/review-wizard.ts): what it walks, and how far Alex has got, read from the reviews themselves.
  const walk = async (who: Who | null, id: string) => { const r = await read(await wizard.GET(req(who, `/api/reviews/day/wizard?task=${id}`))); return { status: r.status, plan: r.body as WizardPlan }; };
  const walked = (w: { plan: WizardPlan }) => w.plan.pages.flatMap((p) => p.blocks);
  const review = async (who: Who, body: object) => read(await blocks.POST(req(who, "/api/reviews", body)));
  const takeBack = async (who: Who, id: string) => read(await block.PATCH(req(who, `/api/reviews/${id}`, { decision: "undo", to: "rejected" }, "PATCH"), { params: Promise.resolve({ id }) }));
  const w0 = await walk(alex, again1.id);
  check("the guided review walks the store's pages, the home page first, and their blocks, none reviewed yet", w0.status === 200 && w0.plan.host === again1.host && w0.plan.task.status === "open"
    && walked(w0).length >= 2 && walked(w0).every((b) => !b.done) && w0.plan.pages.every((p) => !p.retake) && w0.plan.pages.findIndex((p) => p.type === "home") <= 0, w0);
  check("it is only for one's own task to judge a store", (await walk(sam, again1.id)).status === 404 && (await walk(null, again1.id)).status === 404 && (await walk(alex, "not-a-task")).status === 404);
  const [b1, b2] = walked(w0);
  const keptBlock = await review(alex, { blockId: b1.id, action: "keep" });
  await review(sam, { blockId: b2.id, action: "keep" });
  const w1 = await walk(alex, again1.id);
  check("a block Alex kept is done, one someone else reviewed is not", keptBlock.status === 201 && walked(w1).find((b) => b.id === b1.id)?.done === true && walked(w1).filter((b) => b.done).length === 1, walked(w1).filter((b) => b.done));
  let hid = await review(alex, { blockId: b2.id, action: "hide", issue: "low-value", retake: "none" });
  if (hid.body?.code === "CONFIRM_REQUIRED") hid = await review(alex, { blockId: b2.id, action: "hide", issue: "low-value", retake: "none", confirm: hid.body.checks.map((c: { code: string }) => c.code) });
  const w2 = await walk(alex, again1.id);
  check("a block Alex hid stays in the walk, done: the count does not shrink", hid.status === 201 && hid.body.hidden === true && walked(w2).length === walked(w0).length && walked(w2).find((b) => b.id === b2.id)?.done === true, hid.body);
  await takeBack(alex, keptBlock.body.review.id);
  await takeBack(alex, hid.body.review.id);
  const w3 = await walk(alex, again1.id);
  check("decisions taken back open their blocks again", walked(w3).length === walked(w0).length && walked(w3).every((b) => !b.done), walked(w3).filter((b) => b.done));
  const onePage = w0.plan.pages[0].url;
  const pageRetake = await read(await sites.POST(req(alex, "/api/reviews/sites", { host: again1.host, page: onePage, action: "retake", retake: "later" })));
  const w4 = await walk(alex, again1.id);
  check("a page sent for a retake says so, and the task stays open: only the verdict finishes it", pageRetake.status === 201 && w4.plan.pages.filter((p) => p.retake).map((p) => p.url).join() === onePage
    && w4.plan.task.status === "open" && (await toJudge()).some((x) => x.id === again1.id), w4.plan.pages.map((p) => [p.url, p.retake]));
  await read(await site.PATCH(req(alex, `/api/reviews/sites/${pageRetake.body.review.id}`, { decision: "undo", to: "rejected" }, "PATCH"), { params: Promise.resolve({ id: pageRetake.body.review.id }) }));
  check("that retake taken back, the page can be asked for again", (await walk(alex, again1.id)).plan.pages.every((p) => !p.retake));
  await act(alex, again1.id, "start");
  const retake = await read(await sites.POST(req(alex, "/api/reviews/sites", { host: again1.host, action: "retake", retake: "later", issue: "broken-capture" })));
  const retaken = (await mine(alex)).tasks.find((x) => x.id === again1.id);
  check("a retake finishes the task and stops its clock", retake.status === 201 && retaken?.status === "done" && !retaken.running, retake.body);
  await read(await site.PATCH(req(alex, `/api/reviews/sites/${retake.body.review.id}`, { decision: "undo" }, "PATCH"), { params: Promise.resolve({ id: retake.body.review.id }) }));
  check("taken back, the task opens again", (await toJudge()).some((x) => x.id === again1.id));
  const hidden = await read(await sites.POST(req(alex, "/api/reviews/sites", { host: hide1.host, action: "hide" })));
  check("so does hiding it", hidden.status === 201 && !(await toJudge()).some((x) => x.id === hide1.id) && (await mine(alex)).tasks.find((x) => x.id === hide1.id)?.status === "done", hidden.body);
  const flagged = await read(await sites.POST(req(sam, "/api/reviews/sites", { host: again1.host, issue: "broken-capture" })));
  await plan();
  const replaced = await toJudge();
  check("a store someone else flagged leaves the list, and another takes its place", flagged.status === 201 && flagged.body.flagged === true && replaced.length === 1 && replaced[0].host !== again1.host, replaced);
  // A store left unjudged does not take the place of a new one: the next day it is there, and two new ones besides.
  await q("RESET ROLE");
  await q("UPDATE review_tasks SET work_date=work_date-1, first_date=first_date-1");
  // Every day moves back one: the oldest first, so no two land on the same day.
  await q("UPDATE review_day_sync SET work_date=work_date-1000");
  await q("UPDATE review_day_sync SET work_date=work_date+999");
  await q("SET ROLE sectionary_app");
  await plan();
  const later = await toJudge();
  check("a store left unjudged stays, and two new ones come on top", later.length === 3 && later.filter((x) => x.since).length === 1 && later.some((x) => x.host === replaced[0].host && x.since), later);
  // Judged before the day's list is made, a task from an earlier day counts for the day it was finished.
  await q("UPDATE review_tasks SET work_date=work_date-1 WHERE id=$1", [later[0].id]);
  const early = await judge(alex, later[0].host);
  const [finished] = await q<{ today: boolean }>("SELECT work_date=(now() AT TIME ZONE 'Europe/Belgrade')::date AS today FROM review_tasks WHERE id=$1", [later[0].id]);
  check("finished before the day's list is made, a task counts for today", early.status === 201 && finished.today && (await mine(alex)).tasks.find((x) => x.id === later[0].id)?.status === "done", early.body);
  check("once the verdict is saved the guided review says the task is done", (await walk(alex, later[0].id)).plan?.task.status === "done");

  // ---------------------------------------------------------------- nobody free to settle
  const active = async (on: boolean) => { await q("RESET ROLE"); await q("UPDATE review_people SET active=$2 WHERE user_id=$1", [jo.id, on]); await q("SET ROLE sectionary_app"); };
  await active(false);
  await told();
  await rate(alex, free.host, 1);
  check("with nobody free to settle, nobody is told", (await told()).length === 0);
  check("with nobody free to settle, the disagreement waits and the team view says so", (await team()).unassigned === 1);
  await active(true);
  await runReviewDay(new Date("2026-12-17T08:00:00Z")); // a Thursday, 09:00 in Belgrade
  const jobs = await told();
  check("and it is given out once someone is", (await team()).unassigned === 0 && open(await mine(jo), free.host).length === 1);

  check("whoever settles is told when the morning run gives it out", jobs.length === 1 && jobs[0].to === "jo@demo.test" && (await team()).unassigned === 0, jobs);

  // ---------------------------------------------------------------- a disagreement never gets stuck
  const clash = async () => (await q<{ design_settle: boolean; design_tier: number }>("SELECT design_settle, design_tier FROM sites WHERE host=$1", [free.host]))[0];
  const inPile = async (who: Who, source: string) => (await read(await queue.GET(req(who, `/api/reviews/design/queue?source=${source}&host=${free.host}`)))).body.items[0];
  check("a third person cannot join a disagreement from another pile", (await rate(lead, free.host, 2)).status === 403 && (await clash()).design_settle);
  check("each pile says who may settle it", (await inPile(jo, "rated")).canSettle === true && (await inPile(alex, "rated")).canSettle === false && (await inPile(lead, "rated")).canSettle === false);
  mailDown = true;
  check("Jo settles it from the Rated pile, where it counts as settled", (await rate(jo, free.host, 2)).body.rating?.settles === true && !(await clash()).design_settle && open(await mine(jo), free.host).length === 0);
  const reopened = await rate(alex, free.host, 4);
  check("with email down a rating is saved all the same", reopened.status === 201 && (await clash()).design_settle);
  await told();
  mailDown = false;
  check("rated far apart again, Jo has it again", open(await mine(jo), free.host).length === 1);
  const settledBefore = (await team()).settled;
  const twice = await rate(jo, free.host, 3);
  check("and settles it again, which closes the task and counts", twice.status === 201 && twice.body.rating.settles && (await clash()).design_tier === 3 && open(await mine(jo), free.host).length === 0 && (await team()).settled === settledBefore + 1, twice.body);

  // Someone chosen to settle after they had rated: Sam, with Jo away.
  const choose = async (settler: Who, other: Who) => { await q("RESET ROLE"); await q("UPDATE review_people SET can_settle=false, can_design=false WHERE user_id=$1", [other.id]); await q("UPDATE review_people SET can_settle=true, can_design=false WHERE user_id=$1", [settler.id]); await q("SET ROLE sectionary_app"); };
  await choose(sam, jo);
  await rate(alex, free.host, 1);
  await told();
  check("someone chosen to settle gets it even if they rated the store before", open(await mine(sam), free.host).length === 1 && (await rate(sam, free.host, 2)).body.rating?.settles === true && !(await clash()).design_settle);
  await choose(jo, sam);
  await q("RESET ROLE"); await q("UPDATE review_people SET can_design=true WHERE user_id=$1", [sam.id]); await q("SET ROLE sectionary_app");

  // ---------------------------------------------------------------- whoever settles rates too, and is one of the two
  const jobOf = async (design: boolean) => { await q("RESET ROLE"); await q("UPDATE review_people SET can_design=$2 WHERE user_id=$1", [jo.id, design]); await q("UPDATE review_people SET can_design=$2 WHERE user_id=$1", [sam.id, !design]); await q("SET ROLE sectionary_app"); };
  await jobOf(true);
  const [own] = await q<{ host: string }>("SELECT s.host FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id=s.id AND p.live_capture_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM site_reviews r WHERE r.site_id=s.id) AND NOT EXISTS (SELECT 1 FROM review_tasks t WHERE t.site_id=s.id AND t.status IN ('open', 'blocked')) ORDER BY s.host LIMIT 1");
  await judge(alex, own.host);
  await rate(alex, own.host, 4);
  await told();
  const ownPile = async (who: Who, source: string) => (await read(await queue.GET(req(who, `/api/reviews/design/queue?source=${source}&host=${own.host}`)))).body.items[0];
  check("a second opinion can go to whoever settles, as blind as anyone's", open(await mine(jo), own.host)[0]?.label === "Rate the design" && (await ownPile(jo, "rated")).state.tier === null && !(await ownPile(jo, "second")).others.length);
  const mineToo = await rate(jo, own.host, 1);
  check("Jo rates it far apart: an ordinary rating, and Jo is told it is theirs to settle", mineToo.status === 201 && !mineToo.body.rating.settles && mineToo.body.state.settle && mineToo.body.canSettle === true, mineToo.body);
  check("it is on Jo's list, with no email for what Jo just did", open(await mine(jo), own.host)[0]?.label === "Settle a disagreement" && (await told()).length === 0);
  check("the other one still cannot settle it, nor can a third", (await rate(alex, own.host, 1)).status === 403 && (await rate(sam, own.host, 2)).status === 403);
  const ownItem = await ownPile(jo, "settle");
  check("Jo's Settle pile has it, with both ratings to read", ownItem.canSettle === true && ownItem.mine?.tier === 1 && ownItem.others[0]?.tier === 4, ownItem);
  const decides = await rate(jo, own.host, 3, { settle: true });
  check("Jo settles it, and Jo's score decides", decides.status === 201 && decides.body.rating.settles && decides.body.state.tier === 3 && !decides.body.state.settle && decides.body.canSettle === false && !open(await mine(jo), own.host).length, decides.body);
  await undo(jo, decides.body.rating.id);
  check("taken back, it waits for Jo again", open(await mine(jo), own.host)[0]?.label === "Settle a disagreement" && (await ownPile(jo, "settle")).canSettle === true);
  await rate(jo, own.host, 3, { settle: true });
  await jobOf(false);

  // ---------------------------------------------------------------- leaving the team, and when it runs
  const byHand = async (text: string, params: unknown[] = []) => { await q("RESET ROLE"); const rows = await q<Record<string, unknown>>(text, params); await q("SET ROLE sectionary_app"); return rows; };
  const atNine = new Date("2026-12-17T08:00:00Z"); // a Thursday, 09:00 in Belgrade
  const events = async () => (await q<{ n: number }>("SELECT count(*)::int AS n FROM review_task_events"))[0].n;
  const held = open(await mine(alex)).filter((x) => x.label === "Is this store worth having?");
  await byHand("UPDATE review_people SET active=false WHERE user_id=$1", [alex.id]);
  await byHand("UPDATE review_people SET can_sites=true WHERE user_id=$1", [sam.id]);
  const before17 = await events();
  for (const off of ["2026-12-19", "2026-12-25", "2026-12-28", "2027-01-01", "2027-01-04"]) await runReviewDay(new Date(`${off}T09:00:00Z`));
  check("on a weekend or a day off no list is made", (await events()) === before17);
  await runReviewDay(atNine);
  check("what someone who left the team had goes to others", held.length > 0 && (await q("SELECT 1 FROM review_tasks WHERE user_id=$1 AND status IN ('open', 'blocked')", [alex.id])).length === 0 && open(await mine(sam)).some((x) => held.some((h) => h.host === x.host)), { held, sam: (await mine(sam)).tasks });
  await byHand("UPDATE review_people SET active=true WHERE user_id=$1", [alex.id]);
  await runReviewDay(atNine);
  const works = (...at: string[]) => at.map((x) => atWork(new Date(x)));
  check("winter: from 06:00 to 20:00 in Belgrade", same(works("2026-12-17T04:59:00Z", "2026-12-17T05:00:00Z", "2026-12-17T18:59:00Z", "2026-12-17T19:00:00Z"), [false, true, true, false]));
  check("summer: the same hours there", same(works("2026-07-16T03:59:00Z", "2026-07-16T04:00:00Z", "2026-07-16T17:59:00Z", "2026-07-16T18:00:00Z"), [false, true, true, false]));
  const dates = Array.from({ length: 16 }, (_, i) => new Date(Date.UTC(2026, 11, 21 + i, 9)));
  check("from 21 December to 5 January it runs on 21 to 24 and 29 to 31 December, and from 5 January", same(dates.filter((d) => atWork(d)).map((d) => d.toISOString().slice(5, 10)), ["12-21", "12-22", "12-23", "12-24", "12-29", "12-30", "12-31", "01-05"]), dates.filter((d) => atWork(d)));

  // ---------------------------------------------------------------- times past 12 months
  const times = async () => (await q<{ n: number }>("SELECT count(*)::int AS n FROM review_time"))[0].n;
  const decisions = async () => (await q<{ n: string }>("SELECT (SELECT count(*) FROM design_ratings) || ':' || (SELECT count(*) FROM site_reviews) || ':' || (SELECT count(*) FROM review_tasks) AS n"))[0].n;
  const [kept, all] = [await decisions(), await times()];
  check("nothing newer than 12 months goes", (await forgetTimes(sql)) === 0 && (await times()) === all);
  const [old] = await q<{ id: string; task_id: string }>("SELECT id, task_id FROM review_time WHERE ended_at IS NOT NULL LIMIT 1");
  await q("UPDATE review_time SET started_at=started_at - interval '12 months 1 day', seen_at=seen_at - interval '12 months 1 day', ended_at=ended_at - interval '12 months 1 day' WHERE id=$1", [old.id]);
  await byHand("UPDATE review_task_events SET at=at - interval '12 months 1 day' WHERE task_id=$1", [old.task_id]);
  const steps = async () => (await q<{ event: string }>("SELECT DISTINCT event FROM review_task_events WHERE task_id=$1", [old.task_id])).map((e) => e.event);
  const had = await steps();
  await runReviewDay(new Date("2026-12-20T09:00:00Z"));
  const has = await steps();
  check("a time past 12 months goes, at the weekend too, with the events that tell it", had.includes("started") && !has.includes("started") && !has.includes("paused") && has.includes("given") && (await times()) === all - 1, { had, has });
  check("and no decision goes with it", (await decisions()) === kept);
  await q("DELETE FROM review_time");
  await q("DELETE FROM review_task_events");
  check("the database itself refuses to delete anything newer", (await times()) === all - 1 && (await events()) > 0);

  // ---------------------------------------------------------------- off
  process.env.REVIEW_DAY = "yes";
  const count = async () => (await q<{ n: string }>("SELECT (SELECT count(*) FROM review_tasks) || ':' || (SELECT count(*) FROM review_task_events) AS n"))[0].n;
  const was = await count();
  const [last] = await q<{ host: string }>("SELECT s.host FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id=s.id AND p.live_capture_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM site_reviews r WHERE r.site_id=s.id) ORDER BY s.host DESC LIMIT 1");
  await judge(alex, last.host);
  check("anything but \"on\" is off: no page, no answer, nothing written, and reviews work as before", (await day.GET(req(alex, "/api/reviews/day"))).status === 404 && (await rate(alex, last.host, 2)).status === 201 && (await report.GET(req(alex, "/api/reviews/design/report"))).status === 200 && (await count()) === was);
  check("off, the guided review answers nothing", (await wizard.GET(req(alex, `/api/reviews/day/wizard?task=${later[0].id}`))).status === 404);
  await runReviewDay(atNine);
  check("off, the morning run does nothing", (await count()) === was);
  // Off, anyone but the two who disagree settles it, from any pile, and nobody is emailed.
  await told();
  await rate(sam, last.host, 4);
  const lone = async (who: Who) => (await read(await queue.GET(req(who, `/api/reviews/design/queue?source=settle&host=${last.host}`)))).body.items.length;
  check("off, a disagreement is shown to a third person only, with no email", (await lone(alex)) === 0 && (await lone(sam)) === 0 && (await lone(lead)) === 1 && (await told()).length === 0);
  check("off, neither of the two can rate it again", (await rate(alex, last.host, 4)).status === 403 && (await rate(sam, last.host, 2, { settle: true })).status === 403);
  check("off, a third person settles it from any pile", (await rate(lead, last.host, 3)).body.rating?.settles === true);
  await rate(alex, last.host, 1);
  check("off, and may settle it again when it comes back", (await lone(lead)) === 1 && (await rate(lead, last.host, 2)).body.state?.settle === false);
} catch (error) {
  console.error(error);
  failed++;
} finally {
  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}
