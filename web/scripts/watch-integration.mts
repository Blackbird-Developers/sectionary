// Competitor Watch, the two-account check: one week of Watch as three people use it, on made-up stores, in a
// throwaway database, with no network, email or AI.
//
//   npm run watch:integration                        # from web/; exit 0 when every check passes
//   npm run watch:integration -- --inject <fault>    # the same, with one fault put in (watch-inject.mjs): it must fail
//   npm run watch:integration -- --prove             # each fault in turn; passes when each fails its own checks alone
//
// One store, Leaf Club (fixtures/watch), checked by the weekly job from its command line; two customers who both
// watch it; one staff reviewer. The app's own route handlers are called in process with real Request objects. Weeks
// 1 and 2 make the store watchable. Week 3 is the week under test: the job finds two changes, both customers' issues
// are published while the check waits, staff approve one change and dismiss the other, and each customer answers with
// a note of their own. The job and the publishing each run more than once. The checks, by what they guard:
//
//   duplicate  one check of the store a week, and one issue a customer, however often the job and publishing run
//   draft      nothing is shown before the review, and after it only what staff approved
//   review     staff alone decide, once, with a reason, and one decision reaches both issues
//   private    neither customer can open, answer or see the other's issue, answers, notes or account
//
// It ends with the week's checks, reviews and issues, counted in the database: printed, written as JSON to
// WATCH_COUNTS_FILE when that is set, and on GitHub Actions added to the job summary. Its output names no account,
// cookie or id. Not here: requests at the same instant (platform/src/watch-concurrency.test.ts, a real Postgres).
// When Watch checks real pages, the real weekly command takes the place of the fixture job in runJob; the checks stay.
import { execFile } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { WatchIssue, WatchIssues, WatchList, WatchReviewQueue } from "@/contracts/api";
import { seedWatch, WEEKS } from "./watch-seed.mts";

type Group = "setup" | "duplicate" | "draft" | "review" | "private" | "error";
/** The faults in watch-inject.mjs, and the checks each must fail. Keep the two in step. */
const FAULTS: Record<string, Group> = {
  "duplicate-issue": "duplicate", "draft-before-review": "draft", "visible-draft": "draft", "cross-account-read": "private",
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** What may be printed: no id, address, cookie or token, and not much of it. */
const clean = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? String(v))
  .replace(UUID, "<id>").replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>").replace(/=[\w.~+/-]{20,}/g, "=<secret>").slice(0, 300);
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const toSummary = async (lines: string[]) => { if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n\n`); };

const args = process.argv.slice(2);
const fault = process.env.WATCH_INJECT ?? "";
if ((fault || args.includes("--inject")) && !process.env.__WATCH_INJECT_HOOK) {
  console.error("--inject needs scripts/watch-inject.mjs loaded first: npm run watch:integration -- --inject <fault>");
  process.exit(2);
}
if (args.includes("--prove")) process.exit(await prove());

const results: { group: Group; name: string; ok: boolean; detail: string }[] = [];
const check = (group: Group, name: string, ok: boolean, detail: unknown = "") => {
  const shown = ok || detail === "" ? "" : clean(detail);
  results.push({ group, name, ok, detail: shown });
  console.log(`${ok ? "PASS" : "FAIL"}  [${group}] ${name}${shown ? `  (${shown})` : ""}`);
};

const [W1, W2, WEEK] = WEEKS;
const STORE = "leafclub.example";
type Counts = { week: string; store: string; checks: number; reviews: number; decisions: number; issues: number };
let counts: Counts | null = null;

console.log(`Competitor Watch: two customers, one shared store, one staff reviewer${fault ? `; the ${fault} fault is put in` : ""}`);
const seed = await seedWatch();
console.log(`A throwaway Postgres in this process (${seed.local.migrations.length} migrations); the weekly job on fixtures/watch, from its command line; no network.\n`);

try {
  const { q, profiles, job } = seed;
  const store = profiles[STORE];
  const list = await import("@/app/api/watch/route");
  const one = await import("@/app/api/watch/[profileId]/route");
  const issues = await import("@/app/api/watch/issues/route");
  const issue = await import("@/app/api/watch/issues/[id]/route");
  const feedback = await import("@/app/api/watch/issues/[id]/feedback/route");
  const staffQueue = await import("@/app/api/reviews/watch/route");
  const staffCheck = await import("@/app/api/reviews/watch/[checkId]/route");
  const { database } = await import("@/server/db");
  const { publishWeek } = await import("@/server/watch-issues");
  const { userData } = await import("@/server/account-deletion");
  const sql = database();
  // The weekly publisher, as npm run watch-publish runs it: the week's list frozen at its cutoff, one issue a customer.
  // It runs in this process, not as the command line, so that --prove's faults reach it.
  const publish = async () => (await publishWeek(sql as never, WEEK)).made;
  /** The weekly job on the made-up pages. When Watch checks real pages, the real weekly command goes here. */
  const runJob = (week: string) => job(week);

  // The other half of the duplicate-issue fault: the database's own one-issue-a-week rule goes too.
  if (fault === "duplicate-issue") {
    await q(`DO $$ BEGIN EXECUTE format('ALTER TABLE watch_issues DROP CONSTRAINT %I',
      (SELECT conname FROM pg_constraint WHERE conrelid = 'watch_issues'::regclass AND contype = 'u')); END $$`);
  }
  // One store is checked: the job would check every funded one.
  await q("UPDATE watch_profiles SET funded = (id = $1)", [store]);

  const a = await seed.account("customer-a@watch.test", true);
  const b = await seed.account("customer-b@watch.test", true);
  const staff = await seed.account("reviewer@watch.test", false);
  await seed.makeStaff(staff.id);

  // Every answer each of them is given is kept: what one customer is served is searched for the other's.
  type Who = "a" | "b" | "staff" | "nobody";
  const cookies: Record<Who, string> = { a: a.cookie, b: b.cookie, staff: staff.cookie, nobody: "" };
  const served: Record<Who, string[]> = { a: [], b: [], staff: [], nobody: [] };
  const cacheable: number[] = [];
  const ctx = <T,>(params: T) => ({ params: Promise.resolve(params) });
  /** A route called as one of them, with a real Request; what they were answered. */
  const call = async <T,>(who: Who, path: string, handler: (r: Request) => Promise<Response>, init: { method?: string; json?: unknown } = {}) => {
    const response = await handler(new Request(`http://app.test${path}`, {
      method: init.method ?? "GET",
      headers: { cookie: cookies[who], ...(init.json !== undefined && { "content-type": "application/json" }) },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    }));
    const text = await response.text();
    served[who].push(text);
    if ((who === "a" || who === "b") && path.startsWith("/api/watch") && response.headers.get("cache-control") !== "private, no-store") cacheable.push(response.status);
    return { status: response.status, text, body: (text ? JSON.parse(text) : {}) as T };
  };
  const watchStore = (who: Who) => call<WatchList>(who, `/api/watch/${store}`, (r) => one.PUT(r, ctx({ profileId: store })), { method: "PUT", json: {} });
  const ownList = (who: Who) => call<WatchList>(who, "/api/watch", (r) => list.GET(r));
  const ownIssues = (who: Who) => call<WatchIssues>(who, "/api/watch/issues", (r) => issues.GET(r));
  const openIssue = (who: Who, id: string) => call<WatchIssue>(who, `/api/watch/issues/${id}`, (r) => issue.GET(r, ctx({ id })));
  const answer = (who: Who, id: string, json: unknown) => call<unknown>(who, `/api/watch/issues/${id}/feedback`, (r) => feedback.POST(r, ctx({ id })), { method: "POST", json });
  const queue = (who: Who) => call<WatchReviewQueue>(who, "/api/reviews/watch", (r) => staffQueue.GET(r));
  const decide = (who: Who, checkId: string, json: unknown) => call<WatchReviewQueue>(who, `/api/reviews/watch/${checkId}`, (r) => staffCheck.POST(r, ctx({ checkId })), { method: "POST", json });
  /** Whether anything served to them holds these words, as they read inside JSON. */
  const seenBy = (who: Who[], words: string) => who.some((w) => served[w].some((t) => t.includes(JSON.stringify(words).slice(1, -1))));

  // ------------------------------------------------------------ setup: weeks 1 and 2 make the store watchable
  const setupWeeks: number[] = [];
  for (const week of [W1, W2]) {
    await runJob(week);
    const card = (await queue("staff")).body.waiting?.find((c) => c.host === STORE && c.week === week);
    const approveAll = { approve: true, reason: "Both pages read side by side", findings: (card?.findings ?? []).map((f) => ({ id: f.id, decision: "approve", reason: "Seen on both pages" })) };
    setupWeeks.push(card ? (await decide("staff", card.id, approveAll)).status : 0);
  }
  check("setup", "the job checks the store in weeks 1 and 2, and staff approve both in the app", setupWeeks.join() === "200,200", setupWeeks);
  const [{ status }] = await q<{ status: string }>("SELECT status FROM watch_profiles WHERE id = $1", [store]);
  check("setup", "after two approved checks the store can be watched", status === "active", status);
  const joined = [await watchStore("a"), await watchStore("b")];
  check("setup", "both customers watch it", joined.every((r) => r.status === 200 && r.body.stores.some((s) => s.profileId === store)), joined.map((r) => r.status));
  await seed.backdate();

  // ------------------------------------------------------------ week 3: one check, however often the job runs
  await runJob(WEEK);
  await runJob(WEEK);
  const checks = await q<{ id: string; state: string }>("SELECT id, state FROM watch_checks WHERE profile_id = $1 AND week = $2::date", [store, WEEK]);
  check("duplicate", "the job run twice makes one check of the store for the week", checks.length === 1, checks.length);
  const checkId = checks[0]?.id ?? crypto.randomUUID();
  const drafts = await q<{ id: string; kind: string; fact: string; after_text: string | null }>(
    "SELECT id, kind, fact, after_text FROM watch_findings WHERE check_id = $1 AND state = 'draft' ORDER BY created_at, id", [checkId]);
  check("setup", "the check waits for review with two changes or more", checks[0]?.state === "in-review" && drafts.length >= 2, { state: checks[0]?.state, changes: drafts.length });
  const kept = drafts.find((d) => d.kind === "headline") ?? drafts[0];
  const dismissed = drafts.filter((d) => d.id !== kept?.id);
  const wordsOf = (ds: typeof drafts) => ds.flatMap((d) => [d.fact, d.after_text]).filter((w): w is string => Boolean(w && w.trim().length > 3));

  // ------------------------------------------------------------ one issue a customer, however often the week is published
  const published = [await publish(), await publish()];
  check("duplicate", "the week published twice gives each customer one issue: 2, then none", published.join() === "2,0", published);
  const weekOf = async (who: Who) => ((await ownIssues(who)).body.items ?? []).filter((i) => i.week === WEEK);
  const [aWeek, bWeek] = [await weekOf("a"), await weekOf("b")];
  check("duplicate", "each customer has one issue for the week", aWeek.length === 1 && bWeek.length === 1, { a: aWeek.length, b: bWeek.length });
  const aIssue = aWeek[0]?.id ?? crypto.randomUUID(), bIssue = bWeek[0]?.id ?? crypto.randomUUID();

  // ------------------------------------------------------------ nothing shown before the review
  const waitingViews = [await openIssue("a", aIssue), await openIssue("b", bIssue)];
  await ownList("a");
  await ownList("b");
  check("draft", "while the check waits, both issues show the store as pending, with no change",
    waitingViews.every((v) => v.status === 200 && v.body.items?.length === 1 && v.body.items[0].state === "pending" && v.body.items[0].findings.length === 0),
    waitingViews.map((v) => v.body.items?.map((i) => [i.state, i.findings.length])));
  const early = wordsOf(drafts).filter((w) => seenBy(["a", "b"], w));
  check("draft", "no draft's words reach either customer before the review", early.length === 0, `${early.length} of ${wordsOf(drafts).length}`);

  // ------------------------------------------------------------ staff alone review, once, with a reason
  const refused = [await queue("a"), await queue("nobody"), await decide("b", checkId, { approve: true, reason: "Looks right to me", findings: [] })];
  check("review", "customers and someone signed out can neither see nor use the review queue", refused.every((r) => r.status === 404), refused.map((r) => r.status));
  const card = (await queue("staff")).body.waiting?.find((c) => c.id === checkId);
  check("review", "staff see the check waiting, with every change", card?.findings.length === drafts.length, card?.findings.length ?? "not in the queue");
  const decision = (reason: string) => ({ approve: true, reason, findings: drafts.map((d) => d.id === kept?.id
    ? { id: d.id, decision: "approve", reason: "Seen on both pages" }
    : { id: d.id, decision: "dismiss", reason: "Not a change worth a customer's time" }) });
  const blank = await decide("staff", checkId, decision("  "));
  check("review", "a decision without a reason is refused", blank.status === 400, blank.status);
  const done = await decide("staff", checkId, decision("Both pages read side by side"));
  const twice = await decide("staff", checkId, decision("Both pages read side by side"));
  check("review", "staff decide once: the check leaves the queue, and a second decision is refused",
    done.status === 200 && !done.body.waiting?.some((c) => c.id === checkId) && twice.status === 409, [done.status, twice.status]);
  const decisions = await q<{ finding_id: string | null; decision: string; reason: string; reviewer_id: string | null }>(
    "SELECT finding_id, decision, reason, reviewer_id FROM watch_reviews WHERE check_id = $1", [checkId]);
  check("review", "the review is kept once, with its reason, its reviewer and a decision on each change",
    decisions.filter((d) => !d.finding_id).length === 1 && decisions.filter((d) => d.finding_id).length === drafts.length
      && decisions.every((d) => d.reviewer_id === staff.id && d.reason.trim().length >= 3),
    decisions.map((d) => `${d.finding_id ? "change" : "check"}:${d.decision}`));

  // ------------------------------------------------------------ after it, only what staff approved
  const views = [await openIssue("a", aIssue), await openIssue("b", bIssue)];
  const shown = views.map((v) => v.body.items?.[0]?.findings ?? []);
  check("draft", "after the review, both issues show the change staff approved, and not the one they dismissed",
    shown.every((fs) => fs.length === 1 && fs[0].id === kept?.id), shown.map((fs) => fs.map((f) => f.kind)));
  const approved = new Set(decisions.filter((d) => d.finding_id && ["approve", "correct"].includes(d.decision)).map((d) => d.finding_id));
  check("draft", "every change a customer is shown has a staff approval with a reason", shown.flat().every((f) => approved.has(f.id)),
    shown.flat().filter((f) => !approved.has(f.id)).map((f) => f.kind));
  const keptText = JSON.stringify(shown.flat().filter((f) => f.id === kept?.id));
  const late = wordsOf(dismissed).filter((w) => !keptText.includes(JSON.stringify(w).slice(1, -1)) && seenBy(["a", "b"], w));
  check("draft", "the dismissed change's words reach neither customer", late.length === 0, `${late.length} of ${wordsOf(dismissed).length}`);
  check("review", "one review reaches both issues, word for word", shown[0].length > 0 && JSON.stringify(shown[0]) === JSON.stringify(shown[1]));

  // ------------------------------------------------------------ private: issues, answers, notes and accounts
  const NOTE_A = "Customer A's own note: we tried this headline in the spring";
  const NOTE_B = "Customer B's own note: saved for the January plan";
  const answered = [await answer("a", aIssue, { findingId: kept?.id, answer: "tested", note: NOTE_A }), await answer("b", bIssue, { findingId: kept?.id, answer: "save", note: NOTE_B })];
  check("private", "each customer answers the change in their own issue", answered.every((r) => r.status === 200), answered.map((r) => r.status));
  const peek = await openIssue("b", aIssue);
  const meddle = await answer("b", aIssue, { findingId: kept?.id, answer: "pass", note: "Written by B into A's issue" });
  const missing = await openIssue("b", crypto.randomUUID());
  check("private", "a customer can neither open nor answer the other's issue: a 404, as for one that does not exist",
    peek.status === 404 && meddle.status === 404 && peek.text === missing.text, [peek.status, meddle.status]);
  const [mineA, mineB] = [await openIssue("a", aIssue), await openIssue("b", bIssue)];
  const only = (answers: Record<string, string> | undefined, value: string) => JSON.stringify(answers) === JSON.stringify({ [kept?.id ?? ""]: value });
  check("private", "each issue shows its own customer's answer alone", only(mineA.body.answers, "tested") && only(mineB.body.answers, "save"),
    { a: Object.values(mineA.body.answers ?? {}), b: Object.values(mineB.body.answers ?? {}) });
  await ownList("a");
  await ownList("b");
  await ownIssues("a");
  await ownIssues("b");
  await queue("staff");
  const exported = { a: JSON.stringify(await userData(a.id)), b: JSON.stringify(await userData(b.id)) };
  check("private", "each account's export holds its own note alone",
    exported.a.includes(NOTE_A) && !exported.a.includes(NOTE_B) && exported.b.includes(NOTE_B) && !exported.b.includes(NOTE_A));
  const LABELS = ["note", "issue", "account", "address"];
  const theirs = { a: [NOTE_B, bIssue, b.id, "customer-b@"], b: [NOTE_A, aIssue, a.id, "customer-a@"] };
  const crossed = (["a", "b"] as const).flatMap((who) => theirs[who].flatMap((t, i) => (seenBy([who], t) ? [`${who} saw the other's ${LABELS[i]}`] : [])));
  check("private", "nothing served to one customer carries the other's note, issue or account", crossed.length === 0, crossed);
  const named = [NOTE_A, NOTE_B, a.id, b.id, aIssue, bIssue, "customer-a@", "customer-b@"].filter((t) => seenBy(["staff"], t));
  check("private", "nothing served to staff names a customer or carries their notes", named.length === 0, `${named.length} found`);
  check("private", "every Watch answer to a customer is private: no browser or CDN may keep it", cacheable.length === 0, cacheable);

  // ------------------------------------------------------------ again, after the review: nothing new
  await runJob(WEEK);
  const again = await publish();
  const [c] = await q<Omit<Counts, "week" | "store">>(`SELECT
      (SELECT count(*) FROM watch_checks WHERE profile_id = $1 AND week = $2::date)::int AS checks,
      (SELECT count(*) FROM watch_reviews r JOIN watch_checks k ON k.id = r.check_id WHERE k.profile_id = $1 AND k.week = $2::date AND r.finding_id IS NULL)::int AS reviews,
      (SELECT count(*) FROM watch_reviews r JOIN watch_checks k ON k.id = r.check_id WHERE k.profile_id = $1 AND k.week = $2::date AND r.finding_id IS NOT NULL)::int AS decisions,
      (SELECT count(*) FROM watch_issues WHERE week = $2::date)::int AS issues`, [store, WEEK]);
  counts = { week: WEEK, store: STORE, ...c };
  check("duplicate", "run again after the review, the week still has 1 check, 1 review and 2 issues",
    again === 0 && c.checks === 1 && c.reviews === 1 && c.issues === 2, { publishedAgain: again, ...c });
} catch (error) {
  check("error", "the check stopped", false, error instanceof Error ? error.message : error);
} finally {
  await seed.local.stop();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed${fault ? `, with the ${fault} fault put in` : ""}`);
if (counts) {
  console.log(`Week of ${counts.week} at ${counts.store}: ${plural(counts.checks, "check")}, ${plural(counts.reviews, "review")} (${plural(counts.decisions, "decision")} on changes), ${plural(counts.issues, "issue")}`);
  console.log(`COUNTS ${JSON.stringify(counts)}`);
  if (process.env.WATCH_COUNTS_FILE) await writeFile(process.env.WATCH_COUNTS_FILE, `${JSON.stringify({ ...counts, passed: !failed.length, fault: fault || null }, null, 2)}\n`);
}
await toSummary([
  `### Watch two-account check: ${failed.length ? `${failed.length} of ${results.length} checks failed` : `all ${results.length} checks passed`}${fault ? ` (${fault} put in)` : ""}`,
  ...(counts ? ["", "| Week | Store | Checks | Reviews | Decisions on changes | Issues |", "|---|---|---|---|---|---|",
    `| ${counts.week} | ${counts.store} | ${counts.checks} | ${counts.reviews} | ${counts.decisions} | ${counts.issues} |`] : []),
  ...(failed.length ? ["", ...failed.map((f) => `- FAIL \`[${f.group}]\` ${f.name}${f.detail ? ` (${f.detail})` : ""}`)] : []),
]);
process.exit(failed.length ? 1 : 0);

/** Each fault in turn, in its own process: each must fail at least one of its own checks, and none of the others. */
async function prove(): Promise<number> {
  const env = { ...process.env };
  for (const k of ["__SERVER_ALIAS_HOOK", "__WATCH_INJECT_HOOK", "WATCH_INJECT", "WATCH_COUNTS_FILE", "GITHUB_STEP_SUMMARY"]) delete env[k];
  const rows: string[] = [];
  let missed = 0;
  for (const [name, group] of Object.entries(FAULTS)) {
    const run = await promisify(execFile)(process.execPath, [...process.execArgv, process.argv[1], "--inject", name], { cwd: process.cwd(), env, maxBuffer: 1 << 24 })
      .then((r) => ({ code: 0, out: r.stdout }), (e) => ({ code: typeof e.code === "number" ? e.code : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` }));
    const fails = [...run.out.matchAll(/^FAIL {2}\[(\w+)\] (.+?)(?: {2}\(.*\))?$/gm)].map((m) => ({ group: m[1], name: m[2] }));
    const own = fails.filter((f) => f.group === group), other = fails.filter((f) => f.group !== group);
    const caught = run.code === 1 && own.length > 0 && other.length === 0;
    if (!caught) missed++;
    console.log(`${caught ? "PASS" : "FAIL"}  ${name}: ${caught ? `caught by ${plural(own.length, `${group} check`)}, and nothing else failed` : run.code === 0 ? "not caught: every check passed" : other.length ? "caught by the wrong checks" : `the run stopped, with exit code ${run.code}`}`);
    for (const f of fails) console.log(`        ${f.group === group ? "failed" : "NOT EXPECTED"}  [${f.group}] ${f.name}`);
    if (!fails.length || run.code > 1) console.log(`        ${clean(run.out.trim().split("\n").slice(-3).join(" | "))}`);
    rows.push(`| \`${name}\` | ${group} | ${caught ? "caught" : "**not caught**"} | ${fails.map((f) => `[${f.group}] ${f.name}`).join("; ") || "nothing failed"} |`);
  }
  const total = Object.keys(FAULTS).length;
  console.log(`\n${missed ? `${missed} of ${total} faults were not caught as they should be` : `All ${total} faults were caught, each by its own checks alone`}`);
  await toSummary([`### Watch two-account check, each fault put in: ${missed ? `${missed} of ${total} not caught` : `all ${total} caught`}`, "",
    "| Fault | Must fail | Result | Checks that failed |", "|---|---|---|---|", ...rows]);
  return missed ? 1 : 0;
}
