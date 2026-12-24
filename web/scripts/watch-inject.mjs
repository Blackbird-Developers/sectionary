// Puts one known fault into the server code, in memory and for one run only, so the two-account check can show that
// it catches it (watch-integration.mts --inject <fault>, or --prove for each in turn). Inert unless a fault is named;
// nothing in the app imports it.
//
//   duplicate-issue     publishing a week no longer skips an account that already has its issue (watch-issues.ts);
//                       watch-integration.mts also drops the database's one-issue-a-week rule, the other half of it
//   draft-before-review an issue reads a check that waits for review as approved, and shows its changes (watch-issues.ts)
//   visible-draft       approving a check publishes every change, the ones staff dismissed too (watch-review.ts)
//   cross-account-read  an issue is read by its id alone, not by its owner's (watch-issues.ts)
//
// Each fault replaces text that must appear exactly once. If that code has changed, the run stops: a fault that no
// longer applies is rewritten here, never skipped.
import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

export const FAULTS = {
  "duplicate-issue": {
    file: "/src/server/watch-issues.ts",
    edits: [["ON CONFLICT (user_id, week) DO NOTHING", "ON CONFLICT DO NOTHING"]],
  },
  "draft-before-review": {
    file: "/src/server/watch-issues.ts",
    edits: [
      ['s.state === "approved" && ', ""],
      ["f.state IN ('approved', 'withdrawn')", "f.state IN ('approved', 'withdrawn', 'draft')"],
      ['of.filter((f) => f.state === "approved")', 'of.filter((f) => f.state === "approved" || f.state === "draft")'],
      ["state: s.state,", 'state: s.state === "in-review" ? "approved" : s.state,'],
    ],
  },
  "visible-draft": {
    file: "/src/server/watch-review.ts",
    edits: [['SET state = ${g.decision === "dismiss" ? "dismissed" : "approved"}', "SET state = 'approved'"]],
  },
  "cross-account-read": {
    file: "/src/server/watch-issues.ts",
    edits: [
      ["FROM watch_issues WHERE user_id = ${userId} ${issueId ? sql`AND id = ${issueId}` : sql``}", "FROM watch_issues WHERE ${issueId ? sql`id = ${issueId}` : sql`user_id = ${userId}`}"],
      ["WHERE i.user_id = ${userId} AND x.issue_id IN ${sql(ids)}", "WHERE x.issue_id IN ${sql(ids)}"],
    ],
  },
};

// The hooks run on Node's loader thread, which is told the fault when they are registered.
let active = "";
export function initialize(data) {
  active = data?.fault ?? "";
}

if (isMainThread) {
  const named = process.argv.indexOf("--inject");
  const fault = process.env.WATCH_INJECT || (named > 0 ? process.argv[named + 1] ?? "" : "");
  if (fault) {
    if (!Object.hasOwn(FAULTS, fault)) throw new Error(`No fault named "${fault}". Known: ${Object.keys(FAULTS).join(", ")}`);
    // WATCH_INJECT tells the check which fault it runs with; __WATCH_INJECT_HOOK that the code is really changed.
    Object.assign(process.env, { WATCH_INJECT: fault, __WATCH_INJECT_HOOK: "1" });
    register(import.meta.url, { data: { fault } });
  }
}

export async function load(url, context, next) {
  const result = await next(url, context);
  const f = FAULTS[active];
  if (!f || !url.endsWith(f.file)) return result;
  let source = String(result.source);
  for (const [from, to] of f.edits) {
    if (source.split(from).length !== 2) {
      throw new Error(`The ${active} fault no longer applies: ${f.file} has changed. Rewrite it in web/scripts/watch-inject.mjs.`);
    }
    source = source.replace(from, () => to);
  }
  return { ...result, source };
}
