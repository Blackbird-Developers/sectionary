// The daily check (docs/AI.md): `npm run ai -- check`, every day through the Blimp AI workflow. Every trained version
// of Blimp's model in shadow or live looks at the blocks captured since it went into shadow, in a SageMaker job that
// trains nothing (predictingJob in ai-train.ts), and its answer for each block is kept in the model's database
// (ai_checks, platform/ai-db/0002_checks.sql). Each block is looked at once per version: each day goes on from the
// newest capture a version has looked at, a day back (LOOK_BACK_MS), and passes over what it has looked at already,
// asking the model's database (newBlocks in ai-data.ts). Neither database is sent a list that grows every day.
//
//   shadow   It only answers. What it said is set beside what people decide on the same blocks, and beside what
//            the capture rules said of them, so a person can tell whether it should go live.
//   live     It also acts on the app's database, as "Blimp <version>" (modelReviewer), the way the capture rules do
//            (rule-flags.ts):
//              - a fault it is at least HIDE_AT sure of: the block is hidden from the wall, as an applied review,
//                so the Hidden pile shows it and K brings it back. A fault of the whole page (PAGE_ISSUES) opens a
//                retake of the page, as a person's hide does;
//              - a fault it is at least FLAG_AT sure of, a fault it may only flag (FLAG_ONLY), and a store's last
//                blocks on the wall: flagged, for a person to decide in /review;
//              - fine, or less sure: left alone.
//            It touches only blocks still on the wall that nobody has reviewed. When the page is captured again,
//            what it did to the old capture is withdrawn (withdrawRuleFlags in web/src/server/recapture.ts).
// What a person decides about what the model did is what the next round learns from; its own decisions teach it
// nothing (feedback_log counts them as an AI's).
//
// Until a trained version is in shadow there is nothing to check: the command says so and ends, at no cost.

import { PutObjectCommand } from "@aws-sdk/client-s3";
import type postgres from "postgres";
import { hiddenReason, modelReviewer, PAGE_ISSUES, RULES_REVIEWER } from "../../web/src/lib/review-rules.js";
import { parsePredictions, pct, type Prediction } from "./ai-bench.js";
import { ID_PAGE, newBlocks, trainIssue, TRAIN_ISSUES, type CheckItem, type Verdict } from "./ai-data.js";
import { titleOf, versions, type Model, type Refusal } from "./ai-models.js";
import { checkKey, checkUri, getPredictions, type S3 } from "./ai-store.js";
import { followTraining, jobName, outcomeLine, PREDICT_HOURS, startPredicting, type AwsSettings } from "./ai-train.js";
import type { AwsJson } from "./aws-json.js";
import { textArray, uuidArray } from "./hide-blocks.js";
import { refreshWall } from "./wall.js";

/** The live version hides a block it is at least this sure has a fault. */
export const HIDE_AT = 0.9;
/** It flags one it is at least this sure of, for a person to decide. */
export const FLAG_AT = 0.6;
/** Faults the live version only flags, however sure: 'other' says too little to hide a block for. */
export const FLAG_ONLY: readonly string[] = ["other"];
/** The most new blocks a version looks at in a day: the oldest first, so a backlog is worked off over the days. */
export const CHECK_LIMIT = 5000;
/**
 * Each day's look starts this long before the newest capture a version has looked at, and passes over the blocks it
 * has looked at already: a capture whose import was still running at the last look, or that came into Incoming late,
 * is not left behind. A block older than that which it never looked at stays unlooked at.
 */
export const LOOK_BACK_MS = 24 * 60 * 60 * 1000;

/** Said on a flag the live version would have made a hide: the reviewer knows it was sure. */
export const LAST_OF_STORE = "Not hidden by the model: it would leave the store with no blocks on the wall.";
const DECIDED_FIRST = "Not done: someone reviewed or hid the block while the model was looking at it.";
/** Said of a block the live version had acted on already, by a check that acted and then could not keep its answers. */
export const DONE_BEFORE = "Done by an earlier check, which could not keep its answers that day.";

export type Limits = { hideAt: number; flagAt: number };

/** What a version said of a block: fine, or a fault and how sure it is. Nothing when it could not answer. */
export type Answer = { item: CheckItem; verdict: Verdict | null; issue: string | null; confidence: number | null };

/** What the live version does about an answer. */
export function actionFor(a: Pick<Answer, "verdict" | "issue" | "confidence">, limits: Limits = { hideAt: HIDE_AT, flagAt: FLAG_AT }): "hide" | "flag" | "none" {
  if (a.verdict !== "problem" || a.confidence == null || a.confidence < limits.flagAt) return "none";
  return a.confidence >= limits.hideAt && !FLAG_ONLY.includes(a.issue ?? "other") ? "hide" : "flag";
}

/** Each item's answer from a job's predictions, a line per item ('b:<block id>'). An item it did not answer has none. */
export function answersOf(items: readonly CheckItem[], predictions: readonly Prediction[]): Answer[] {
  const said = new Map(predictions.map((p) => [p.id, p]));
  return items.map((item) => {
    const p = said.get(item.id);
    if (!p) return { item, verdict: null, issue: null, confidence: null };
    return { item, verdict: p.verdict, issue: p.verdict === "problem" ? (p.issue ?? "other") : null, confidence: p.confidence ?? null };
  });
}

/**
 * What the live version did to a block in the app, and why it did less than its answer asked. `before`: an earlier
 * check did it (DONE_BEFORE), not this one.
 */
export type Done = { action: "hidden" | "flagged"; note: string | null; before?: true };
/** A block the live version acts on: hide it, or flag it for a person. */
export type Act = { block: string; issue: string; why: string; hide: boolean };

/**
 * Act on the app's database as `reviewer` (modelReviewer), each block once, as the capture rules do (flagSuspects in
 * rule-flags.ts): flags as open reviews; hides as applied ones with the block off the wall, and a page retake for a
 * fault of the whole page unless one waits. A block hidden already or reviewed by anyone is left alone, and so are
 * a store's last blocks on the wall: those are flagged. Returns what was done to each block, and what `reviewer` had
 * done already to a block it was asked to act on again: an earlier check that acted, then could not keep its answers.
 */
export async function actOn(app: postgres.Sql, reviewer: string, acts: readonly Act[]): Promise<Map<string, Done>> {
  const done = new Map<string, Done>();
  if (!acts.length) return done;
  await app.begin(async (tx) => {
    /** The block, its capture, page and store: `b.`, `c.`, `p.`, `s.`. */
    const place = () => tx`blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id`;
    const key = () => tx`jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index, 'top', b.top, 'height', b.height,
      'type', coalesce(b.block_type, b.type_hint))`;
    /** On the wall, and nobody has reviewed it: any review but what the importer withdrew (the rules' and the model's own, on an earlier capture). */
    const untouched = () => tx`NOT b.wall_hidden AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id AND NOT (r.status = 'rejected' AND r.resolved_by = 'import'))`;
    for (let i = 0; i < acts.length; i += 500) {
      const part = acts.slice(i, i + 500);
      const able = part.filter((a) => a.hide);
      // Only where the store keeps another block that can show on the wall once these are hidden: its live captures,
      // and the capture these blocks are in (it may still wait for approval). The app's empties-store check, which an agent cannot override.
      const ids = uuidArray(able.map((a) => a.block));
      const kept = able.length ? await tx<{ id: string }[]>`
        SELECT b.id FROM unnest(${ids}::uuid[]) AS a(id) JOIN ${place()} ON b.id = a.id
        WHERE EXISTS (SELECT 1 FROM blocks o JOIN captures oc ON oc.id = o.capture_id JOIN pages op ON op.id = oc.page_id
          WHERE op.site_id = p.site_id AND (oc.id = op.live_capture_id OR oc.id = c.id) AND NOT o.wall_hidden AND o.id <> ALL(${ids}::uuid[]))` : [];
      const ok = new Set(kept.map((r) => r.id));
      const toHide = able.filter((a) => ok.has(a.block));
      const hiding = new Set(toHide.map((a) => a.block));
      const toFlag = part.filter((a) => !hiding.has(a.block)).map((a) => (a.hide ? { ...a, why: `${a.why} ${LAST_OF_STORE}`, last: true } : { ...a, last: false }));

      if (toFlag.length) {
        const made = await tx<{ block_id: string }[]>`
          INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment, status)
          SELECT b.id, ${key()}, 'block', 'agent', ${reviewer}, 'hide', a.issue, a.why, 'open'
          FROM unnest(${uuidArray(toFlag.map((a) => a.block))}::uuid[], ${textArray(toFlag.map((a) => a.issue))}::text[], ${textArray(toFlag.map((a) => a.why))}::text[])
            AS a(id, issue, why) JOIN ${place()} ON b.id = a.id
          WHERE ${untouched()}
          RETURNING block_id`;
        const last = new Set(toFlag.filter((a) => a.last).map((a) => a.block));
        for (const m of made) done.set(m.block_id, { action: "flagged", note: last.has(m.block_id) ? LAST_OF_STORE : null });
      }
      if (toHide.length) {
        // The review first, for the blocks still unhidden and unreviewed; then exactly those are hidden, for the reason the review gives.
        const made = await tx<{ id: string; block_id: string; issue: string }[]>`
          INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment,
            status, resolved_by, resolved_at, resolution_note, applied_blocks)
          SELECT b.id, ${key()}, 'block', 'agent', ${reviewer}, 'hide', a.issue, a.why,
            'applied', ${reviewer}, now(), ${`Hidden from the wall by ${reviewer}. It is still on its page; K in the review queue brings it back.`}, ARRAY[b.id]
          FROM unnest(${uuidArray(toHide.map((a) => a.block))}::uuid[], ${textArray(toHide.map((a) => a.issue))}::text[], ${textArray(toHide.map((a) => a.why))}::text[])
            AS a(id, issue, why) JOIN ${place()} ON b.id = a.id
          WHERE ${untouched()}
          RETURNING id, block_id, issue`;
        if (made.length) {
          const why = new Map(toHide.map((a) => [a.block, hiddenReason(a.issue, a.why)]));
          await tx`UPDATE blocks b SET wall_hidden = true, wall_hidden_reason = h.reason, wall_hidden_at = now(), updated_at = now()
            FROM unnest(${uuidArray(made.map((m) => m.block_id))}::uuid[], ${textArray(made.map((m) => why.get(m.block_id)!))}::text[]) AS h(id, reason)
            WHERE b.id = h.id AND NOT b.wall_hidden`;
          for (const m of made) done.set(m.block_id, { action: "hidden", note: null });
          // A fault of the whole page usually means it was captured wrongly: a retake of the page, once, as a person's hide opens.
          const faults = made.filter((m) => PAGE_ISSUES.includes(m.issue));
          if (faults.length) {
            await tx`
              INSERT INTO block_reviews (block_id, capture_key, scope, parent_id, reviewer_kind, reviewer_label, action, issue, comment, status)
              SELECT DISTINCT ON (s.host, p.url) b.id, ${key()}, 'page', a.parent, 'agent', ${reviewer}, 'retake', a.issue,
                'Opened automatically: a block ' || ${reviewer}::text || ' hid as ' || a.issue || ' usually means the page was captured wrongly.', 'open'
              FROM unnest(${uuidArray(faults.map((m) => m.block_id))}::uuid[], ${uuidArray(faults.map((m) => m.id))}::uuid[], ${textArray(faults.map((m) => m.issue))}::text[])
                AS a(id, parent, issue) JOIN ${place()} ON b.id = a.id
              WHERE NOT EXISTS (SELECT 1 FROM block_reviews k WHERE k.action = 'retake' AND k.status IN ('open', 'needs_person')
                AND k.capture_key->>'host' = s.host AND k.capture_key->>'url' = p.url)
              ORDER BY s.host, p.url, b.block_index`;
          }
        }
      }
      // A block left alone because `reviewer` itself reviewed it: an earlier check acted on it, then could not keep its
      // answers, so the block was asked about again. What it did then: a hide is its own (resolved by it, in force or
      // brought back since by K); a flag is resolved by a person, or by nobody yet. What a new capture withdrew is not counted.
      const left = part.filter((a) => !done.has(a.block)).map((a) => a.block);
      if (left.length) {
        const mine = await tx<{ block_id: string; hid: boolean }[]>`
          SELECT DISTINCT ON (block_id) block_id, coalesce(resolved_by = reviewer_label, false) AS hid FROM block_reviews
          WHERE reviewer_label = ${reviewer} AND scope = 'block' AND action = 'hide' AND block_id = ANY(${uuidArray(left)}::uuid[])
            AND NOT (status = 'rejected' AND resolved_by = 'import')
          ORDER BY block_id, created_at DESC`;
        for (const r of mine) done.set(r.block_id, { action: r.hid ? "hidden" : "flagged", note: DONE_BEFORE, before: true });
      }
    }
  });
  return done;
}

/** When a version began looking at new captures: when it first went into shadow. */
export async function checkingSince(ai: postgres.Sql, m: Model): Promise<Date> {
  const [first] = await ai<{ at: Date }[]>`SELECT min(at) AS at FROM ai_model_events WHERE model_id = ${m.id} AND event = 'shadow'`;
  return first?.at ? new Date(first.at) : new Date(m.created_at);
}

/**
 * Where a version's look at new blocks starts today: LOOK_BACK_MS before the newest capture it has looked at, or when
 * it began looking (`since`) if that is later.
 */
export async function checkFrom(ai: postgres.Sql, m: Model, since: Date): Promise<Date> {
  const [last] = await ai<{ at: Date | null }[]>`SELECT max(capture_created_at) AS at FROM ai_checks WHERE model_id = ${m.id}`;
  if (!last?.at) return since;
  const back = new Date(new Date(last.at).getTime() - LOOK_BACK_MS);
  return back > since ? back : since;
}

/** Which of these blocks a version has looked at already, from the model's database: newBlocks asks a page at a time. */
export function lookedAt(ai: postgres.Sql, m: Model): (ids: string[]) => Promise<Set<string>> {
  return async (ids) => new Set((await ai<{ block_id: string }[]>`
    SELECT block_id FROM ai_checks WHERE model_id = ${m.id} AND block_id = ANY(${uuidArray(ids)}::uuid[])`).map((r) => r.block_id));
}

/** A check's items in S3 under checks/<job>/, as a snapshot is kept: test.jsonl, then manifest.json, which says it is whole. */
export async function putCheckSet(s3: S3, s: AwsSettings, o: { job: string; model: Model; items: readonly CheckItem[]; made: Date }): Promise<string> {
  const manifest = {
    id: o.job,
    made: o.made.toISOString(),
    from: `New blocks for ${titleOf(o.model)} to look at (npm run ai -- check, platform/src/ai-check.ts): nobody's answers are in it.`,
    version: o.model.version,
    issues: TRAIN_ISSUES,
    items: o.items.length,
  };
  await s3.send(new PutObjectCommand({
    Bucket: s.bucket, Key: checkKey(o.job, "test.jsonl"), Body: o.items.map((i) => `${JSON.stringify(i)}\n`).join(""), ContentType: "application/x-ndjson",
  }));
  await s3.send(new PutObjectCommand({ Bucket: s.bucket, Key: checkKey(o.job, "manifest.json"), Body: `${JSON.stringify(manifest, null, 2)}\n`, ContentType: "application/json" }));
  return checkUri(s, o.job);
}

/** Keep what a version said of each block and what it did, each block once. */
export async function keepChecks(ai: postgres.Sql, o: { model: Model; job: string; answers: readonly Answer[]; done: Map<string, Done>; acts: Set<string> }): Promise<void> {
  const rows = o.answers.map((a) => {
    const block = a.item.block.id;
    const done = o.done.get(block);
    return {
      model_id: o.model.id, block_id: block, capture_id: a.item.capture, capture_created_at: a.item.at, host: a.item.page.host, job: o.job, mode: o.model.status,
      verdict: a.verdict, issue: a.verdict === "problem" ? a.issue : null, confidence: a.confidence,
      action: done?.action ?? "none", note: done ? done.note : o.acts.has(block) ? DECIDED_FIRST : null,
    };
  });
  for (let i = 0; i < rows.length; i += 1000) {
    await ai`INSERT INTO ai_checks ${ai(rows.slice(i, i + 1000), "model_id", "block_id", "capture_id", "capture_created_at", "host", "job", "mode", "verdict", "issue", "confidence", "action", "note")}
      ON CONFLICT (model_id, block_id) DO NOTHING`;
  }
}

/** How a version's answers stand beside people's decisions on the same blocks, and the capture rules' beside them. */
export type Agreement = {
  looked: number; decided: number; agreed: number; rulesAgreed: number;
  problems: number; found: number; sameFault: number; rulesFound: number;
  fine: number; alarms: number; rulesAlarms: number;
};

/**
 * A version's answers (every block it looked at, since it began looking: `since`) beside the decisions people stand
 * behind on the same blocks, about the block's own screenshot, the newest on each; and the capture rules' beside
 * them (a block they flagged or hid is one they called a problem). Decisions about what the screenshot does not show
 * (its type, a duplicate) are left out, as the training data leaves them out.
 *
 * It starts from people's decisions, never from the blocks the version looked at, a list that grows every day: the
 * app's database is asked for the decisions made since `since` (one on a block's own capture is made after that
 * capture, so after `since`), the model's database which of those blocks the version answered for, and the app's
 * again what the rules said of those alone. Each list is as long as the decisions people made, sent a part at a time.
 */
export async function agreementOf(app: postgres.Sql, ai: postgres.Sql, m: Model, since: Date): Promise<Agreement> {
  const [{ looked }] = await ai<{ looked: number }[]>`SELECT count(*)::int AS looked FROM ai_checks WHERE model_id = ${m.id} AND verdict IS NOT NULL`;
  const a: Agreement = { looked, decided: 0, agreed: 0, rulesAgreed: 0, problems: 0, found: 0, sameFault: 0, rulesFound: 0, fine: 0, alarms: 0, rulesAlarms: 0 };
  if (!looked) return a;
  const people = await app<{ block_id: string; label: Verdict; issue: string | null }[]>`
    SELECT DISTINCT ON (f.block_id) f.block_id, f.label, f.issue FROM feedback_log f
    WHERE f.source = 'block' AND f.by_person AND f.label IS NOT NULL AND f.about_block AND f.on_this_capture AND f.at >= ${since}
    ORDER BY f.block_id, f.at DESC, f.id DESC`;
  const model = new Map<string, { verdict: Verdict | null; issue: string | null }>();
  const rules = new Set<string>();
  for (let i = 0; i < people.length; i += ID_PAGE) {
    const part = uuidArray(people.slice(i, i + ID_PAGE).map((p) => p.block_id));
    const said = await ai<{ block_id: string; verdict: Verdict | null; issue: string | null }[]>`
      SELECT block_id, verdict, issue FROM ai_checks WHERE model_id = ${m.id} AND verdict IS NOT NULL AND block_id = ANY(${part}::uuid[])`;
    for (const s of said) model.set(s.block_id, s);
    if (!said.length) continue;
    for (const r of await app<{ block_id: string }[]>`
      SELECT DISTINCT block_id FROM block_reviews WHERE reviewer_label = ${RULES_REVIEWER} AND action = 'hide'
        AND block_id = ANY(${uuidArray(said.map((s) => s.block_id))}::uuid[])`) rules.add(r.block_id);
  }
  for (const p of people) {
    const mine = model.get(p.block_id);
    if (!mine) continue;
    const issue = p.label === "problem" ? trainIssue(p.issue) : null;
    if (p.label === "problem" && !issue) continue;
    const rulesSay = rules.has(p.block_id) ? "problem" : "fine";
    a.decided++;
    if (mine.verdict === p.label) a.agreed++;
    if (rulesSay === p.label) a.rulesAgreed++;
    if (p.label === "problem") {
      a.problems++;
      if (mine.verdict === "problem") a.found++;
      if (mine.verdict === "problem" && mine.issue === issue) a.sameFault++;
      if (rulesSay === "problem") a.rulesFound++;
    } else {
      a.fine++;
      if (mine.verdict === "problem") a.alarms++;
      if (rulesSay === "problem") a.rulesAlarms++;
    }
  }
  return a;
}

const share = (n: number, of: number) => `${n} (${pct(of ? n / of : null)})`;

/** An agreement in a few lines. */
export function agreementLines(m: Pick<Model, "name" | "version" | "status">, since: Date, a: Agreement): string[] {
  const title = titleOf(m);
  const head = `${title}, ${m.status === "live" ? "live" : "in shadow"}: it has answered for ${a.looked} new blocks since ${since.toISOString().slice(0, 10)}.`;
  if (!a.decided) return [head, `  People have not decided on any of them yet: there is nothing to set its answers beside.`];
  return [
    head,
    `  People have decided on ${a.decided} of them. ${title} agrees with them on ${share(a.agreed, a.decided)}, the capture rules on ${share(a.rulesAgreed, a.decided)}.`,
    a.problems ? `  People found a fault in ${a.problems} of them: it found ${share(a.found, a.problems)}, the same fault for ${a.sameFault}; the rules found ${a.rulesFound}.` : "",
    a.fine ? `  People kept ${a.fine} of them: it called ${a.alarms} a problem, the rules ${a.rulesAlarms}.` : "",
  ].filter(Boolean);
}

export type CheckDeps = {
  app: postgres.Sql; ai: postgres.Sql; s3: S3; settings: AwsSettings; call: AwsJson; print: (line: string) => void;
  /** How long to wait between looks at a job, and the waiting itself: the tests do not wait. */
  every?: number; sleep?: (ms: number) => Promise<void>; now?: () => Date;
};
export type CheckOptions = { name: string; limit: number; limits: Limits; hours: number; dryRun: boolean };
/** How the check went for each version: how many blocks it answered for, and whether its job failed. */
export type Checked = { version: string; status: string; looked: number; hidden: number; flagged: number; failed: boolean };

/** Have every trained version in shadow or live look at the new blocks: the live one first, as it acts. */
export async function dailyCheck(d: CheckDeps, o: CheckOptions): Promise<Checked[] | Refusal> {
  if (!(o.limits.flagAt > 0 && o.limits.flagAt <= o.limits.hideAt && o.limits.hideAt <= 1)) {
    return { error: `--flag-at and --hide-at take how sure the model is, from 0 to 1, flagging at no more than hiding (${o.limits.flagAt}, ${o.limits.hideAt})` };
  }
  const now = d.now ?? (() => new Date());
  const looking = (await versions(d.ai, o.name)).filter((m) => m.kind === "model" && (m.status === "live" || m.status === "shadow"))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "live" ? -1 : 1));
  if (!looking.length) {
    d.print(`No trained version of ${o.name} is in shadow or live: there are no new blocks to look at. (npm run ai lists the versions.)`);
    return [];
  }
  const out: Checked[] = [];
  for (const m of looking) {
    const title = titleOf(m);
    const since = await checkingSince(d.ai, m);
    const items = await newBlocks(d.app, { from: await checkFrom(d.ai, m, since), limit: o.limit, seen: lookedAt(d.ai, m) });
    const row: Checked = { version: m.version, status: m.status, looked: 0, hidden: 0, flagged: 0, failed: false };
    out.push(row);
    if (!items.length) {
      d.print(`${title} (${m.status}): no new blocks since ${since.toISOString().slice(0, 10)} that it has not looked at.`);
    } else if (o.dryRun) {
      d.print(`${title} (${m.status}) would look at ${items.length} new blocks${items.length === o.limit ? ` (at most ${o.limit} a day)` : ""}. A dry run: nothing was started.`);
    } else {
      const job = jobName(m.name, `${m.version}-check`, now());
      const where = await putCheckSet(d.s3, d.settings, { job, model: m, items, made: now() });
      d.print(`${title} (${m.status}) looks at ${items.length} new blocks${items.length === o.limit ? ` (at most ${o.limit} a day: the rest tomorrow)` : ""}, in SageMaker job ${job}. They are in ${where}.`);
      await startPredicting(d.call, d.s3, d.settings, { job, version: m.version, base: m.base_model!, artifact: m.artifact!, items: where, hours: o.hours });
      const state = await followTraining({ call: d.call, job, print: d.print, every: d.every, sleep: d.sleep });
      d.print(outcomeLine(state));
      if (state.TrainingJobStatus !== "Completed") {
        row.failed = true;
      } else {
        const { uri, text } = await getPredictions(d.s3, d.settings, job);
        const { predictions, errors } = parsePredictions(text);
        if (errors.length) {
          d.print(`${uri} has lines that are not answers: ${errors.slice(0, 5).join("; ")}. Nothing was kept: the blocks are looked at again tomorrow.`);
          row.failed = true;
        } else {
          const answers = answersOf(items, predictions);
          const acts: Act[] = [];
          if (m.status === "live") {
            for (const a of answers) {
              const what = actionFor(a, o.limits);
              if (what !== "none") acts.push({ block: a.item.block.id, issue: a.issue!, why: `${modelReviewer(m.version)} is ${Math.round(a.confidence! * 100)}% sure.`, hide: what === "hide" });
            }
          }
          const done = await actOn(d.app, modelReviewer(m.version), acts);
          await keepChecks(d.ai, { model: m, job, answers, done, acts: new Set(acts.map((a) => a.block)) });
          row.looked = answers.length;
          const today = [...done.values()].filter((x) => !x.before);
          row.hidden = today.filter((x) => x.action === "hidden").length;
          row.flagged = today.filter((x) => x.action === "flagged").length;
          const before = [...done.values()].filter((x) => x.before);
          const problems = answers.filter((a) => a.verdict === "problem");
          const unanswered = answers.filter((a) => a.verdict === null).length;
          const counts = new Map<string, number>();
          for (const a of problems) counts.set(a.issue ?? "other", (counts.get(a.issue ?? "other") ?? 0) + 1);
          const faults = [...counts].sort((x, y) => y[1] - x[1]).map(([issue, n]) => `${issue} ${n}`).join(", ");
          const u = unanswered;
          d.print(`${title} answered for ${answers.length - u} blocks: ${answers.length - u - problems.length} fine, ${problems.length} with a fault${faults ? ` (${faults})` : ""}.` +
            (u ? ` No answer for ${u} ${u === 1 ? "block: its picture" : "blocks: their pictures"} could not be fetched, and ${u === 1 ? "it is" : "they are"} not asked about again.` : ""));
          if (m.status === "live") {
            d.print(`As ${modelReviewer(m.version)} it hid ${row.hidden} from the wall and flagged ${row.flagged} for /review.`);
            if (before.length) {
              const hid = before.filter((x) => x.action === "hidden").length;
              d.print(`It had acted on ${before.length} of them already (hid ${hid}, flagged ${before.length - hid}), in an earlier check that could not keep its answers: those are kept now.`);
            }
            if (row.hidden) await refreshWall(d.app, d.print);
          } else {
            d.print("In shadow: it decided nothing.");
          }
        }
      }
    }
    for (const line of agreementLines(m, since, await agreementOf(d.app, d.ai, m, since))) d.print(line);
  }
  return out;
}

export const CHECK_DEFAULTS = { limit: CHECK_LIMIT, limits: { hideAt: HIDE_AT, flagAt: FLAG_AT }, hours: PREDICT_HOURS };
