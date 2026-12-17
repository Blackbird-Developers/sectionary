// npm run review-day:acceptance (from web/): My day from start to finish, through the app's own routes, as the app's own
// database role, on a throwaway database. One store: Alex says it is worth having and rates it, Sam rates it without seeing
// Alex's rating, Jo settles it. Then timing, the task board going down, taking a decision back, and the switch being off.
import { isDeepStrictEqual as same } from "node:util";
import { seedDay, standInBoard } from "./review-day-seed.mts";
import type { MyDay, TeamDay } from "../src/lib/review-day.ts";

const { local, q, alex, sam, jo, lead } = await seedDay();
let failed = 0;
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
  if (!ok) failed++;
};
type Who = { cookie: string; id: string };
try {
  const day = await import("@/app/api/reviews/day/route");
  const design = await import("@/app/api/reviews/design/route");
  const report = await import("@/app/api/reviews/design/report/route");
  const queue = await import("@/app/api/reviews/design/queue/route");
  const sites = await import("@/app/api/reviews/sites/route");
  const site = await import("@/app/api/reviews/sites/[id]/route");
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

  const two = await rate(sam, host, 2);
  check("Sam rates it 2, and then sees Alex's", two.status === 201 && JSON.stringify(two.body.others).includes("SECRET-4"), two.body);
  check("Jo gets the disagreement, nobody else", open(await mine(jo), host)[0]?.label === "Settle a disagreement" && !open(await mine(alex), host).length && !open(await mine(sam), host).length);
  for (const [name, who] of [["Alex", alex], ["Sam", sam]] as const) {
    const pile = await read(await queue.GET(req(who, `/api/reviews/design/queue?source=settle&host=${host}`)));
    check(`${name} cannot settle their own disagreement`, (await rate(who, host, 3, { settle: true })).status === 403 && (await rate(who, host, 3)).status === 403 && pile.body.items.length === 0);
  }
  const leadPile = await read(await queue.GET(req(lead, `/api/reviews/design/queue?source=settle&host=${host}`)));
  check("a third person not chosen to settle cannot, and is not shown it", (await rate(lead, host, 3, { settle: true })).status === 403 && leadPile.body.items.length === 0);
  const rateable = (await read(await queue.GET(req(jo, "/api/reviews/design/queue?source=rate")))).body.items.length;
  check("whoever settles is given nothing to rate and cannot rate", rateable === 0 && (await rate(jo, t2.host, 3)).status === 403 && (await rate(jo, t2.host, 3, { settle: true })).status === 403);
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
  await q("UPDATE review_tasks SET work_date=work_date-1, first_date=first_date-1");
  await q("UPDATE review_day_sync SET work_date=work_date-1");
  const next = await plan();
  const carried = (await mine(alex)).tasks.filter((x) => x.since);
  check("what was left comes first the next day, with the day it is from, and does not add to the day's stores", unfinished > 0 && carried.length === unfinished && next.carried >= unfinished
    && (await mine(alex)).tasks.filter((x) => x.label === "Is this store worth having?").length === 2, { unfinished, next, carried });

  // ---------------------------------------------------------------- nobody free to settle
  const active = async (on: boolean) => { await q("RESET ROLE"); await q("UPDATE review_people SET active=$2 WHERE user_id=$1", [jo.id, on]); await q("SET ROLE sectionary_app"); };
  await active(false);
  await rate(alex, free.host, 1);
  check("with nobody free to settle, the disagreement waits and the team view says so", (await team()).unassigned === 1);
  await active(true);
  await plan();
  check("and it is given out once someone is", (await team()).unassigned === 0 && open(await mine(jo), free.host).length === 1);

  // ---------------------------------------------------------------- leave
  const byHand = async (text: string, params: unknown[] = []) => { await q("RESET ROLE"); const rows = await q<Record<string, unknown>>(text, params); await q("SET ROLE sectionary_app"); return rows; };
  const today = "(now() AT TIME ZONE 'Europe/Belgrade')::date";
  const leave = (who: Who | null) => byHand(`INSERT INTO review_leave (user_id, first_day, last_day) VALUES ($1, ${today}, ${today})`, [who?.id ?? null]);
  const back = () => byHand("DELETE FROM review_leave");
  const atNine = new Date("2026-12-17T08:00:00Z"); // a Thursday, 09:00 in Belgrade
  const [begun, fresh] = open(await mine(alex)).filter((x) => x.label === "Is this store worth having?");
  await act(alex, begun.id, "start");
  await act(alex, begun.id, "pause");
  await leave(alex);
  await leave(jo);
  await byHand("UPDATE review_people SET can_sites=true, stores_a_day=1 WHERE user_id=$1", [sam.id]);
  await runReviewDay(atNine);
  const away = open(await mine(alex));
  check("on leave, Alex keeps only what was started", away.some((x) => x.id === begun.id) && away.every((x) => x.seconds > 0 || x.id === begun.id) && !away.some((x) => x.id === fresh.id), away);
  check("what Alex had not started goes to Sam", open(await mine(sam), fresh.host).some((x) => x.label === "Is this store worth having?"), { fresh, sam: (await mine(sam)).tasks });
  check("with the settler away a disagreement waits for nobody else", open(await mine(jo)).length === 0 && (await team()).unassigned === 1 && (await team()).people.filter((p) => p.away).length === 2, await team());
  await runReviewDay(atNine);
  check("run again while they are away, nothing more is made", (await team()).unassigned === 1 && (await q("SELECT 1 FROM review_tasks WHERE kind='settle' AND status='open'")).length === 1);
  await q(`UPDATE review_tasks SET work_date=work_date-1, first_date=first_date-1 WHERE id=$1`, [begun.id]);
  await plan();
  check("an unfinished task is not carried through leave", (await q<{ late: boolean }>(`SELECT work_date < ${today} AS late FROM review_tasks WHERE id=$1`, [begun.id]))[0].late);
  await back();
  await runReviewDay(atNine);
  check("back at work, Alex finds it waiting and Jo gets the disagreement", open(await mine(alex)).some((x) => x.id === begun.id && x.since !== null) && open(await mine(jo), free.host).length === 1);

  // ---------------------------------------------------------------- when it runs
  const works = async (...at: string[]) => Promise.all(at.map((x) => atWork(sql, new Date(x))));
  check("winter: from 06:00 to 20:00 in Belgrade", same(await works("2026-12-17T04:59:00Z", "2026-12-17T05:00:00Z", "2026-12-17T18:59:00Z", "2026-12-17T19:00:00Z"), [false, true, true, false]));
  check("summer: the same hours there", same(await works("2026-07-16T03:59:00Z", "2026-07-16T04:00:00Z", "2026-07-16T17:59:00Z", "2026-07-16T18:00:00Z"), [false, true, true, false]));
  check("not at the weekend", same(await works("2026-12-19T09:00:00Z", "2026-12-20T09:00:00Z", "2026-12-21T09:00:00Z"), [false, false, true]));
  await byHand("INSERT INTO review_leave (user_id, first_day, last_day) VALUES (NULL, '2026-12-17', '2026-12-17')");
  const events = async () => (await q<{ n: number }>("SELECT count(*)::int AS n FROM review_task_events"))[0].n;
  await byHand("UPDATE review_people SET stores_a_day=3 WHERE user_id=$1", [sam.id]);
  const quietDay = await events();
  await runReviewDay(atNine);
  check("nor on a day off for everyone", !(await atWork(sql, atNine)) && (await events()) === quietDay);
  await back();
  await runReviewDay(atNine);
  check("the next look at work fills the gap", (await events()) > quietDay);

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
  await runReviewDay(atNine);
  check("off, the morning run does nothing", (await count()) === was);
} catch (error) {
  console.error(error);
  failed++;
} finally {
  console.log(failed ? `\n${failed} failed` : "\nAll passed");
  process.exit(failed ? 1 : 0);
}
