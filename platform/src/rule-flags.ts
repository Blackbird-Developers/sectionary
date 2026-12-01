// Capture rules (block-review brief, section 7).
//
// Three faults a rule can see without a person: a blank capture, a whole page cut as one block, and
// an empty strip. The rules themselves are in web/src/lib/review-rules.ts (ruleFlag, RULE_LIMITS),
// with what they were measured to find and why they stand where they do.
//
// Flag: what a rule finds is written as a block_reviews row from the agent "capture rules", action
// 'hide', status 'open'. It waits in the Flagged pile of /review like a flag a person pressed, with
// what the rule measured as its comment. Nothing is hidden and no page retake is opened: a wrong
// rule costs a reviewer one press of K, never good content. This is what happens unless a run asks
// for more.
//
// Hide: a run may ask the rules to hide what they find (the importer's --rule-hides, --hide here).
// Only the rules in RULES_MAY_HIDE do, the two the measurement found no wrong answer for: blank and
// sliver. whole-page never hides. A hide by a rule is the app's hide (blocks.wall_hidden: off the
// wall, still on its page), written as an applied review from "capture rules", so the Hidden pile
// shows it and K brings it back; hiding a blank block opens a retake of its page, as it does for a
// person. A rule does not hide a store's last blocks on the wall: that needs a person's "anyway", so
// those are flagged instead.
//
// A block is left alone when it is hidden already or anyone has reviewed it: a person who kept a
// tall block is not asked about it again. What a rule did is about one capture: when the page is
// captured again the importer withdraws the rule's flags still waiting and its own hides on the
// capture before, and the rules look at the new one.
//
// The importer runs the rules on every new capture (import.ts; skipped with --no-rules). This
// script is for the blocks that were captured before the rules existed, and for measuring them:
//
//   npm run rule-flags                       what the rules would find among the blocks of the latest captures
//                                            that are not hidden and not reviewed. Dry run: nothing is written
//   npm run rule-flags -- --apply            write the flags
//   npm run rule-flags -- --apply --hide     hide what blank and sliver find, flag the rest
//   npm run rule-flags -- --only blank,sliver   only these rules      --host <host>   one store only
//   npm run rule-flags -- --limit <n>        at most n blocks        --no-images   skip the blank rule (it downloads screenshots)
//   npm run rule-flags -- --measure [answers.jsonl] [--blocks <file or folder> --images <folder>] [--out report.md]
//       Score the rules against reviewed blocks: the answers file of an AI review (the format of
//       npm run hide-blocks), or without a file every hide and keep on record in block_reviews.
//       The blocks come from the database, or with --blocks from the review run's own listing (JSON
//       arrays of blocks as /api/blocks gives them) and with --images from its screenshots
//       (<id>.jpg): then no database is needed. For each rule: how the blocks it flags were
//       answered, and the same at other thresholds. Writes the numbers to platform/eval/reports/.
//       Changes nothing.
//
// Environment: DATABASE_URL (platform/.env); for the blank rule, the screenshots as the tagger reads
// them (S3_* or S3_PUBLIC_BASE_URL / TAGGER_IMAGE_BASE_URL, tagger-images.ts).

import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import sharp from "sharp";
import {
  differingShare, hiddenReason, PAGE_ISSUES, RULE_LIMITS, ruleFlag, RULES_MAY_HIDE, RULES_REVIEWER, SCREEN_HEIGHT, type RuleFacts, type RuleIssue,
} from "../../web/src/lib/review-rules.js";
import { parseAnswers, textArray, uuidArray } from "./hide-blocks.js";
import { imageSource } from "./tagger-images.js";
import { refreshWall } from "./wall.js";

type Tx = { execute: (query: SQL) => PromiseLike<unknown> };
const rows = async <T>(tx: Tx, query: SQL) => (await tx.execute(query)) as unknown as T[] & { count: number };

export type Suspect = { id: string; issue: RuleIssue; why: string };
export type Flagged = Record<RuleIssue, number>;
export const NOTHING_FLAGGED: Flagged = { blank: 0, "whole-page": 0, sliver: 0 };
const ISSUES_IN_ORDER: RuleIssue[] = ["blank", "whole-page", "sliver"];
/** What the rules did with their suspects: flagged for a person, or hidden (with the page retakes a blank hide opened). */
export type RuleOutcome = { flagged: Flagged; hidden: Flagged; retakes: number };
export const NOTHING_DONE = (): RuleOutcome => ({ flagged: { ...NOTHING_FLAGGED }, hidden: { ...NOTHING_FLAGGED }, retakes: 0 });
const total = (f: Flagged) => ISSUES_IN_ORDER.reduce((n, i) => n + f[i], 0);

/**
 * The share of a screenshot's pixels that differ from its main colour (differingShare). Read small:
 * at most 256 wide and 2,048 tall, which keeps a photo, a line of text or a block of colour and is
 * quick on a capture of a whole page. Null when the bytes are not an image.
 */
export async function differingOf(image: Buffer): Promise<number | null> {
  try {
    const { data, info } = await sharp(image, { limitInputPixels: false })
      .resize({ width: 256, height: 2048, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
    return differingShare(data, info.channels);
  } catch {
    return null;
  }
}

/** A block as the rules read it. `image` loads its screenshot; without one the blank rule does not see the block. */
export type RuleBlock = { id: string; viewport: string; height: number; text: string | null; images: number; videos: number; image?: () => Promise<Buffer | null> };

/** How many screenshots are read at once. */
const READING = 8;
async function each<T>(items: T[], job: (item: T, n: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(READING, items.length) }, async () => {
    while (next < items.length) { const n = next++; await job(items[n], n); }
  }));
}

/**
 * What the rules measure of each block: its shape and words, and how much of its screenshot differs
 * from its main colour. Every screenshot is read (a failed capture often has its text in the page
 * and nothing in the picture), except a strip's, which is a sliver whatever it shows.
 */
export async function factsOf(blocks: RuleBlock[], limits = RULE_LIMITS): Promise<(RuleFacts & { id: string })[]> {
  const facts = blocks.map((b) => ({ id: b.id, viewport: b.viewport, height: b.height, text: b.text, images: b.images, videos: b.videos, differing: null as number | null }));
  await each(blocks, async (b, n) => {
    if (!b.image || ruleFlag(facts[n], limits)?.issue === "sliver") return;
    const image = await b.image().catch(() => null);
    if (image) facts[n].differing = await differingOf(image);
  });
  return facts;
}

/** What the rules suspect among these blocks, in their order. */
export async function suspectsAmong(blocks: RuleBlock[], limits = RULE_LIMITS): Promise<Suspect[]> {
  return (await factsOf(blocks, limits)).flatMap((f) => { const flag = ruleFlag(f, limits); return flag ? [{ id: f.id, ...flag }] : []; });
}

/** A review on the block that says someone has looked, or a flag still waits: anything but what the importer withdrew of the rules' own. `b.` is blocks. */
const REVIEWED = sql`EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id
  AND NOT (r.reviewer_label = ${RULES_REVIEWER} AND r.status = 'rejected' AND r.resolved_by = 'import'))`;
const BLOCK = sql`blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id`;
const KEY = sql`jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index, 'top', b.top, 'height', b.height,
  'type', coalesce(b.block_type, b.type_hint))`;
const LATEST = (page: SQL) => sql`(SELECT c2.id FROM captures c2 WHERE c2.page_id = ${page} ORDER BY c2.captured_at DESC LIMIT 1)`;

/** Why a rule that may hide only flagged: said on the flag, so the reviewer knows the rule was sure of the block. */
const LAST_OF_STORE = "Not hidden by the rule: it would leave the store with no blocks on the wall.";

/**
 * Write the suspects as flags, each once, leaving alone a block that is hidden or reviewed. With
 * `hide`, what a rule in RULES_MAY_HIDE found is hidden from the wall instead, as an applied review
 * from the rules, and a blank block's page gets a retake unless one waits; a store's last blocks on
 * the wall are flagged, not hidden. Returns how many each rule flagged and hid.
 */
export async function flagSuspects(tx: Tx, suspects: Suspect[], o: { hide?: boolean } = {}): Promise<RuleOutcome> {
  const done = NOTHING_DONE();
  for (let i = 0; i < suspects.length; i += 500) {
    const part = suspects.slice(i, i + 500);
    let toHide: Suspect[] = [];
    if (o.hide) {
      const able = part.filter((s) => RULES_MAY_HIDE.includes(s.issue));
      // Only where the store keeps another block that can show on the wall once these are hidden (the app's empties-store check, which an agent cannot override).
      const kept = able.length ? await rows<{ id: string }>(tx, sql`
        SELECT b.id FROM unnest(${uuidArray(able.map((s) => s.id))}::uuid[]) AS a(id) JOIN ${BLOCK} ON b.id = a.id
        WHERE EXISTS (SELECT 1 FROM blocks o JOIN captures oc ON oc.id = o.capture_id JOIN pages op ON op.id = oc.page_id
          WHERE op.site_id = p.site_id AND oc.id = ${LATEST(sql`op.id`)} AND NOT o.wall_hidden AND o.id <> ALL(${uuidArray(able.map((s) => s.id))}::uuid[]))`) : [];
      const ok = new Set(kept.map((r) => r.id));
      toHide = able.filter((s) => ok.has(s.id));
    }
    const hiding = new Set(toHide.map((s) => s.id));
    const toFlag = part.filter((s) => !hiding.has(s.id)).map((s) => (o.hide && RULES_MAY_HIDE.includes(s.issue) ? { ...s, why: `${s.why} ${LAST_OF_STORE}` } : s));

    if (toFlag.length) {
      const made = await rows<{ issue: RuleIssue }>(tx, sql`
        INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment, status)
        SELECT b.id, ${KEY}, 'block', 'agent', ${RULES_REVIEWER}, 'hide', a.issue, a.why, 'open'
        FROM unnest(${uuidArray(toFlag.map((s) => s.id))}::uuid[], ${textArray(toFlag.map((s) => s.issue))}::text[], ${textArray(toFlag.map((s) => s.why))}::text[]) AS a(id, issue, why)
          JOIN ${BLOCK} ON b.id = a.id
        WHERE NOT b.wall_hidden AND NOT ${REVIEWED}
        RETURNING issue`);
      for (const m of made) done.flagged[m.issue]++;
    }
    if (toHide.length) {
      // The review first, for the blocks still unhidden and unreviewed; then exactly those are hidden, for the reason the review gives.
      const made = await rows<{ block_id: string; issue: RuleIssue }>(tx, sql`
        INSERT INTO block_reviews (block_id, capture_key, scope, reviewer_kind, reviewer_label, action, issue, comment,
          status, resolved_by, resolved_at, resolution_note, applied_blocks)
        SELECT b.id, ${KEY}, 'block', 'agent', ${RULES_REVIEWER}, 'hide', a.issue, a.why,
          'applied', ${RULES_REVIEWER}, now(), 'Hidden from the wall by the rule. It is still on its page; K in the review queue brings it back.', ARRAY[b.id]
        FROM unnest(${uuidArray(toHide.map((s) => s.id))}::uuid[], ${textArray(toHide.map((s) => s.issue))}::text[], ${textArray(toHide.map((s) => s.why))}::text[]) AS a(id, issue, why)
          JOIN ${BLOCK} ON b.id = a.id
        WHERE NOT b.wall_hidden AND NOT ${REVIEWED}
        RETURNING block_id, issue`);
      if (!made.length) continue;
      const why = new Map(toHide.map((s) => [s.id, hiddenReason(s.issue, s.why)]));
      await tx.execute(sql`UPDATE blocks b SET wall_hidden = true, wall_hidden_reason = h.reason, wall_hidden_at = now(), updated_at = now()
        FROM unnest(${uuidArray(made.map((m) => m.block_id))}::uuid[], ${textArray(made.map((m) => why.get(m.block_id)!))}::text[]) AS h(id, reason)
        WHERE b.id = h.id AND NOT b.wall_hidden`);
      for (const m of made) done.hidden[m.issue]++;
      // A blank block usually means its page was captured wrongly (PAGE_ISSUES): a retake of the page, once, as a person's hide opens.
      const faults = made.filter((m) => PAGE_ISSUES.includes(m.issue));
      if (faults.length) {
        done.retakes += (await rows(tx, sql`
          INSERT INTO block_reviews (block_id, capture_key, scope, parent_id, reviewer_kind, reviewer_label, action, issue, comment, status)
          SELECT DISTINCT ON (s.host, p.url) b.id, ${KEY}, 'page',
            (SELECT h.id FROM block_reviews h WHERE h.block_id = b.id AND h.reviewer_label = ${RULES_REVIEWER} AND h.action = 'hide' AND h.status = 'applied' ORDER BY h.created_at DESC LIMIT 1),
            'agent', ${RULES_REVIEWER}, 'retake', a.issue, 'Opened automatically: a block the rules hid as ' || a.issue || ' usually means the page was captured wrongly.', 'open'
          FROM unnest(${uuidArray(faults.map((m) => m.block_id))}::uuid[], ${textArray(faults.map((m) => m.issue))}::text[]) AS a(id, issue) JOIN ${BLOCK} ON b.id = a.id
          WHERE NOT EXISTS (SELECT 1 FROM block_reviews k WHERE k.action = 'retake' AND k.status = 'open' AND k.capture_key->>'host' = s.host AND k.capture_key->>'url' = p.url)
          ORDER BY s.host, p.url, b.block_index`)).count;
      }
    }
  }
  return done;
}

/**
 * What the rules did to a capture is withdrawn when its page is captured again: it was about that
 * capture, and the rules look at the new one. Their flags still waiting are closed; their own hides
 * are taken back (a hide a person decided on a rule's flag is that person's, and is carried like any
 * other). Before carryReviews, so nothing of the rules' is moved to a block they never saw.
 * Returns how many reviews were withdrawn.
 */
export async function withdrawRuleFlags(tx: Tx, captureId: string, capturedOn: string): Promise<number> {
  const note = `Withdrawn: this page was captured again on ${capturedOn}, and the rules looked at the new capture.`;
  const flags = (await rows(tx, sql`UPDATE block_reviews r SET status = 'rejected', resolved_by = 'import', resolved_at = now(), resolution_note = ${note}, updated_at = now()
    FROM blocks b WHERE b.id = r.block_id AND b.capture_id = ${captureId}
      AND r.reviewer_kind = 'agent' AND r.reviewer_label = ${RULES_REVIEWER} AND r.action = 'hide' AND r.status = 'open'`)).count;
  const hides = await rows<{ block_id: string }>(tx, sql`UPDATE block_reviews r SET status = 'rejected', resolved_by = 'import', resolved_at = now(), resolution_note = ${note},
      applied_blocks = '{}', updated_at = now()
    FROM blocks b WHERE b.id = r.block_id AND b.capture_id = ${captureId}
      AND r.reviewer_kind = 'agent' AND r.reviewer_label = ${RULES_REVIEWER} AND r.action = 'hide' AND r.status = 'applied' AND r.resolved_by = ${RULES_REVIEWER}
    RETURNING r.block_id`);
  if (hides.length) {
    // Unless another hide in force still covers the block (a person hid its whole section, or its site).
    await tx.execute(sql`UPDATE blocks b SET wall_hidden = false, wall_hidden_reason = NULL, wall_hidden_at = NULL, updated_at = now()
      WHERE b.id = ANY(${uuidArray(hides.map((h) => h.block_id))}::uuid[]) AND b.wall_hidden
        AND NOT EXISTS (SELECT 1 FROM block_reviews x WHERE x.action = 'hide' AND x.status = 'applied' AND x.applied_blocks @> ARRAY[b.id])`);
  }
  return flags + hides.length;
}

/**
 * Run the rules on a capture the importer has just written. `shot` reads a block's screenshot from
 * where the crawler left it (null when it is not there: the blank rule then does not see that block).
 * With `hide`, blank and sliver hide what they find (flagSuspects).
 */
export async function flagCapture(tx: Tx, captureId: string, shot: (viewport: string, index: number) => Promise<Buffer | null>, o: { hide?: boolean } = {}): Promise<RuleOutcome> {
  const blocks = await rows<{ id: string; viewport: string; block_index: number; height: number; text: string | null; images: number; videos: number }>(tx, sql`
    SELECT b.id, b.viewport, b.block_index, b.height, left(b.text, 400) AS text, b.images, b.videos FROM blocks b
    WHERE b.capture_id = ${captureId} AND NOT b.wall_hidden AND NOT ${REVIEWED}`);
  const suspects = await suspectsAmong(blocks.map((b) => ({ ...b, image: () => shot(b.viewport, b.block_index) })));
  return suspects.length ? flagSuspects(tx, suspects, o) : NOTHING_DONE();
}

/** "3 blank, 8 whole-page, 1 sliver", or nothing when no rule found anything. */
export function flaggedLine(f: Flagged): string {
  return ISSUES_IN_ORDER.filter((i) => f[i] > 0).map((i) => `${f[i]} ${i}`).join(", ");
}
/** What the importer adds to its last line: what the rules hid and what they flagged; nothing when they found nothing. */
export function outcomeLine(o: RuleOutcome): string {
  return [
    total(o.hidden) ? `hidden from the wall by the capture rules: ${flaggedLine(o.hidden)}${o.retakes ? ` (${o.retakes} page ${o.retakes === 1 ? "retake" : "retakes"} opened)` : ""}` : "",
    total(o.flagged) ? `flagged for review by the capture rules: ${flaggedLine(o.flagged)}` : "",
  ].filter(Boolean).join(", ");
}
export function addOutcome(to: RuleOutcome, more: RuleOutcome): void {
  for (const i of ISSUES_IN_ORDER) { to.flagged[i] += more.flagged[i]; to.hidden[i] += more.hidden[i]; }
  to.retakes += more.retakes;
}

// ---------------------------------------------------------------- measuring the rules

/**
 * What a review may have called the fault a rule looks for: its own labels are kept as given, and
 * the 26 Nov AI review used its own list (not-loaded and mostly-empty for a blank capture,
 * tiny-fragment for a strip; it had no word for a whole page cut as one block).
 */
export const SAME_FAULT: Record<RuleIssue, readonly string[]> = {
  blank: ["blank", "not-loaded", "mostly-empty"], "whole-page": ["whole-page"], sliver: ["sliver", "tiny-fragment"],
};

export type Answer = { action: string; issue: string | null };
export type RuleScore = {
  issue: RuleIssue;
  /** Reviewed blocks the rule flags, and how the review answered them. A retake is a bad capture: the flag was right. */
  flagged: number; hide: number; retake: number; keep: number;
  /** Blocks the review hid or sent for a retake under one of the rule's own labels (SAME_FAULT), and how many of those the rule flags. */
  sameFault: number; found: number;
};

/**
 * The rules against reviewed blocks. `answers` say what a review decided for a block (and the
 * issue it gave); `flags` what a rule says of it. For each rule: of the blocks it flags, how many
 * the review hid, sent for a retake, or kept (a keep it flags is a wrong flag, and would be a wrong
 * hide the day the rule hides by itself); and of the blocks the review found that fault in, how many
 * the rule finds.
 */
export function scoreRules(answers: Map<string, Answer>, flags: Map<string, RuleIssue>): RuleScore[] {
  return ISSUES_IN_ORDER.map((issue) => {
    const score: RuleScore = { issue, flagged: 0, hide: 0, retake: 0, keep: 0, sameFault: 0, found: 0 };
    for (const [id, a] of answers) {
      const flagged = flags.get(id) === issue;
      if (flagged) {
        score.flagged++;
        if (a.action === "hide") score.hide++;
        else if (a.action === "retake") score.retake++;
        else score.keep++;
      }
      if (a.action !== "keep" && a.issue && SAME_FAULT[issue].includes(a.issue)) {
        score.sameFault++;
        if (flagged) score.found++;
      }
    }
    return score;
  });
}

type Limits = typeof RULE_LIMITS;
/** The rules' answers for measured blocks, at any limits. */
export const flagsAt = (facts: (RuleFacts & { id: string })[], limits: Limits): Map<string, RuleIssue> =>
  new Map(facts.flatMap((f) => { const flag = ruleFlag(f, limits); return flag ? [[f.id, flag.issue] as [string, RuleIssue]] : []; }));

/** One row of a sweep: a rule's score with one of its limits moved, the others as they stand. */
export type SweepRow = { rule: RuleIssue; setting: string; current: boolean; score: RuleScore };
const NEVER = -1;
/**
 * The same measurement at other thresholds, a limit at a time, so a change to a rule can be read
 * off instead of guessed. The two halves of the blank rule are swept alone (the other turned off),
 * since either can flag the same block.
 */
export function sweepRules(answers: Map<string, Answer>, facts: (RuleFacts & { id: string })[], limits: Limits = RULE_LIMITS): SweepRow[] {
  const at = (rule: RuleIssue, setting: string, current: boolean, change: Partial<Limits>): SweepRow =>
    ({ rule, setting, current, score: scoreRules(answers, flagsAt(facts, { ...limits, ...change })).find((s) => s.issue === rule)! });
  const pct = (n: number) => `${+(n * 100).toFixed(2)}%`;
  return [
    ...[0.0005, 0.001, 0.002, 0.005, 0.01].map((v) => at("blank", `one flat colour, with or without text: under ${pct(v)} differing`, v === limits.flatShare, { flatShare: v, blankShare: NEVER })),
    ...[0.005, 0.01, 0.02, 0.03, 0.05].map((v) => at("blank", `no text: under ${pct(v)} differing`, v === limits.blankShare, { blankShare: v, flatShare: NEVER })),
    ...[40, 50, 60, 80, 100].map((v) => at("sliver", `under ${v}px, no text, image or video`, v === limits.sliverHeight, { sliverHeight: v })),
    ...[3, 4, 5, 6, 8, 10, 15].map((v) => at("whole-page", `over ${v} screens`, v === limits.tallScreens, { tallScreens: v })),
  ];
}

const pct = (n: number, of: number) => (of ? `${((n / of) * 100).toFixed(1)}%` : "n/a");
const n = (count: number) => count.toLocaleString("en-GB");

/** The measurement as the report a person reads, and the file kept beside the tagger's. */
export function scoreReport(scores: RuleScore[], o: { source: string; answers: number; hides: number; retakes: number; keeps: number; unread: number; missing: number; sweep?: SweepRow[]; limits?: Limits }): string {
  const limits = o.limits ?? RULE_LIMITS;
  const row = (name: string, s: RuleScore) => `| ${name} | ${n(s.flagged)} | ${n(s.hide)} | ${n(s.retake)} | ${n(s.keep)} | ${o.keeps ? pct(s.keep, s.flagged) : "n/a"} |`;
  return [
    `# Capture rules against reviewed blocks`,
    "",
    `Answers: ${o.source}. ${n(o.answers)} reviewed blocks measured (${n(o.hides)} hide, ${n(o.retakes)} retake, ${n(o.keeps)} keep)${o.missing ? `; ${n(o.missing)} answered blocks could not be found and are left out` : ""}.`,
    `Rules as they stand: blank is a screenshot of one flat colour (under ${limits.flatShare * 100}% of its pixels differing) or, on a block with no text, under ${limits.blankShare * 100}%; `
      + `whole-page is over ${limits.tallScreens} screens (${SCREEN_HEIGHT.desktop}px desktop, ${SCREEN_HEIGHT.mobile}px mobile); sliver is under ${limits.sliverHeight}px with no text, image or video.`,
    ...(o.unread ? [`${n(o.unread)} screenshots could not be read: the blank rule did not see those blocks, so its numbers are low by up to that many.`] : []),
    ...(o.keeps === 0 ? ["", "**There are no \"keep\" answers here, so the kept share cannot be read from this run.** Measure against the answers file of the review, which holds its keeps: `npm run rule-flags -- --measure <answers.jsonl>`."] : []),
    "",
    "| Rule | Flags | Answered hide | Answered retake | Answered keep | Kept share |",
    "|---|---|---|---|---|---|",
    ...scores.map((s) => row(s.issue, s)),
    "",
    "Kept share: of the reviewed blocks a rule flags, the share the review kept. A flag on a kept block costs a reviewer a press; a hide by rule would take that share of good content off the wall. A retake answer is a bad capture, so the flag was right.",
    "",
    "| Rule | The review found this fault in | Of those, the rule flags |",
    "|---|---|---|",
    ...scores.map((s) => `| ${s.issue} | ${n(s.sameFault)} (${SAME_FAULT[s.issue].join(", ")}) | ${n(s.found)} (${pct(s.found, s.sameFault)}) |`),
    "",
    "A review's own labels are kept as given, so the second table only counts the labels listed. A low share there means the fault is one a person or a model sees and this rule does not.",
    ...(o.sweep?.length ? [
      "",
      "## At other thresholds",
      "",
      "One limit moved at a time; **bold** is where the rule stands.",
      "",
      "| Rule | Flags | Answered hide | Answered retake | Answered keep | Kept share |",
      "|---|---|---|---|---|---|",
      ...o.sweep.map((s) => row(s.current ? `**${s.rule}: ${s.setting}**` : `${s.rule}: ${s.setting}`, s.score)),
    ] : []),
    "",
  ].join("\n");
}

// ---------------------------------------------------------------- the script

type BlockRow = { id: string; viewport: string; height: number; text: string | null; images: number; videos: number; thumbnail_key: string | null; image_key: string | null; host: string; url: string; type: string };

/** Blocks from a review run's own listing: a JSON array as /api/blocks gives them (`h` is the height), or a folder of such files (the run's snapshots of the wall). A block listed more than once is taken once. */
export async function blocksFromFiles(path: string): Promise<BlockRow[]> {
  const files = (await stat(path)).isDirectory() ? (await readdir(path)).filter((f) => f.endsWith(".json")).sort().map((f) => resolve(path, f)) : [path];
  const found = new Map<string, BlockRow>();
  for (const file of files) {
    const list = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!Array.isArray(list)) continue;
    for (const b of list as Record<string, unknown>[]) {
      if (typeof b?.id !== "string" || typeof b.viewport !== "string" || typeof b.h !== "number" || found.has(b.id)) continue;
      found.set(b.id, { id: b.id, viewport: b.viewport, height: b.h, text: typeof b.text === "string" ? b.text : null, images: Number(b.images) || 0, videos: Number(b.videos) || 0,
        thumbnail_key: typeof b.thumb === "string" ? b.thumb : null, image_key: typeof b.src === "string" ? b.src : null,
        host: String(b.host ?? ""), url: String(b.pageUrl ?? ""), type: String(b.typeHint ?? "") });
    }
  }
  return [...found.values()];
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : undefined; };
  const flag = (name: string) => args.includes(`--${name}`);
  const withImages = !flag("no-images");
  let unread = 0;

  /** Score the rules on these blocks against the answers, and write the report. */
  const measure = async (answers: Map<string, Answer>, blocks: BlockRow[], shot: (b: BlockRow) => () => Promise<Buffer | null>, source: string) => {
    const here = new Set(blocks.map((b) => b.id));
    const known = new Map([...answers].filter(([id]) => here.has(id)));
    console.log(`${n(answers.size)} answers from ${source} · ${n(known.size)} of their blocks found · reading ${withImages ? n(known.size) : 0} screenshots…`);
    const facts = await factsOf(blocks.filter((b) => known.has(b.id)).map((b) => ({ ...b, image: shot(b) })));
    const count = (action: string) => [...known.values()].filter((a) => a.action === action).length;
    const report = scoreReport(scoreRules(known, flagsAt(facts, RULE_LIMITS)), {
      source, answers: known.size, hides: count("hide"), retakes: count("retake"), keeps: known.size - count("hide") - count("retake"), unread, missing: answers.size - known.size,
      sweep: sweepRules(known, facts),
    });
    console.log(`\n${report}`);
    const out = resolve(option("out") ?? resolve(import.meta.dirname, `../eval/reports/rule-flags-${new Date().toISOString().replace(/[:.]/g, "-")}.md`));
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, report);
    console.log(`Written to ${out}. Nothing was changed.`);
  };
  const answersIn = async (file: string) => new Map(parseAnswers(await readFile(file, "utf8")).answers.map((a) => [a.id.toLowerCase(), { action: a.action, issue: a.issue ?? null }]));

  // The review run's own files: no database, and the screenshots the review itself looked at.
  const listing = option("blocks");
  if (flag("measure") && listing) {
    const file = option("measure");
    if (!file) throw new Error("--measure with --blocks needs the answers file: --measure <answers.jsonl> --blocks <file or folder> --images <folder>");
    const images = option("images");
    const shot = (b: BlockRow) => async () => {
      if (!withImages || !images) return null;
      return readFile(resolve(images, `${b.id}.jpg`)).catch(() => { unread++; return null; });
    };
    await measure(await answersIn(file), await blocksFromFiles(listing), shot, `the file ${file}`);
    return;
  }

  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const db = drizzle(client);
  const read = imageSource();
  /** A block's screenshot from storage: its thumbnail is enough to tell a flat colour, and far smaller. */
  const shotOf = (b: BlockRow) => async () => {
    const key = b.thumbnail_key ?? b.image_key;
    if (!withImages || !key) return null;
    return read(key).catch(() => { unread++; return null; });
  };
  const COLUMNS = sql`b.id, b.viewport, b.height, left(b.text, 400) AS text, b.images, b.videos, b.thumbnail_key, b.image_key, s.host, p.url, coalesce(b.block_type, b.type_hint) AS type`;

  try {
    if (!(await rows<{ there: boolean }>(db, sql`SELECT to_regclass('public.block_reviews') IS NOT NULL AS there`))[0].there) {
      throw new Error("block_reviews does not exist yet: apply migration 0022 (npm run db:migrate)");
    }

    if (flag("measure")) {
      const file = option("measure");
      let answers: Map<string, Answer>;
      if (file) answers = await answersIn(file);
      else {
        // What is on record, the newest per block: a hide in force, a keep, and a flag someone closed without hiding
        // (a rule's own flag included, once a person has decided it). Not what the rules hid by themselves, nor what the
        // importer closed or let go at a recapture, nor a decision that was undone: nobody judged the block there.
        const recorded = await rows<{ id: string; action: string; issue: string | null }>(db, sql`
          SELECT DISTINCT ON (r.block_id) r.block_id AS id, CASE WHEN r.action = 'hide' AND r.status = 'applied' THEN 'hide' ELSE 'keep' END AS action, r.issue
          FROM block_reviews r WHERE r.block_id IS NOT NULL AND r.reviewer_label <> 'import' AND coalesce(r.resolved_by, '') NOT IN ('import', ${RULES_REVIEWER})
            AND coalesce(r.resolution_note, '') NOT LIKE 'Undone%' AND coalesce(r.resolution_note, '') NOT LIKE '%No longer in force%'
            AND ((r.action = 'hide' AND r.status IN ('applied', 'rejected')) OR (r.action = 'keep' AND r.status = 'applied'))
          ORDER BY r.block_id, r.created_at DESC`);
        answers = new Map(recorded.map((a) => [a.id, { action: a.action, issue: a.issue }]));
      }
      const ids = [...answers.keys()];
      const blocks: BlockRow[] = [];
      for (let i = 0; i < ids.length; i += 1000) blocks.push(...await rows<BlockRow>(db, sql`SELECT ${COLUMNS} FROM ${BLOCK} WHERE b.id = ANY(${uuidArray(ids.slice(i, i + 1000))}::uuid[])`));
      await measure(answers, blocks, shotOf, file ? `the file ${file}` : "every hide and keep on record in block_reviews");
      return;
    }

    const apply = flag("apply"), hide = flag("hide");
    const host = option("host")?.toLowerCase();
    const limit = Number(option("limit")) || Infinity;
    const only = option("only")?.split(",").map((s) => s.trim()).filter(Boolean);
    if (only?.some((o) => !ISSUES_IN_ORDER.includes(o as RuleIssue))) throw new Error(`--only takes ${ISSUES_IN_ORDER.join(", ")}`);
    const tall = Math.min(...Object.values(SCREEN_HEIGHT)) * RULE_LIMITS.tallScreens;
    // With screenshots every block is read: a failed capture can be any size and have any text. Without them, only the blocks a shape rule could apply to.
    const candidates = await rows<BlockRow>(db, sql`SELECT ${COLUMNS} FROM ${BLOCK}
      WHERE c.id = ${LATEST(sql`p.id`)} AND NOT b.wall_hidden AND NOT ${REVIEWED} ${host ? sql`AND s.host = ${host}` : sql``}
        ${withImages ? sql`` : sql`AND (b.height > ${tall} OR b.height < ${RULE_LIMITS.sliverHeight})`}
      ORDER BY s.host, p.url, b.viewport, b.block_index`);
    console.log(`${n(candidates.length)} blocks of the latest captures to look at (not hidden, not reviewed${host ? `, ${host}` : ""})${withImages ? " · reading their screenshots…" : " · blank rule skipped (--no-images)"}`);
    const suspects = (await suspectsAmong(candidates.map((b) => ({ ...b, image: shotOf(b) })))).filter((s) => !only || only.includes(s.issue)).slice(0, limit);
    const byIssue = (issue: RuleIssue) => suspects.filter((s) => s.issue === issue);
    const where = new Map(candidates.map((b) => [b.id, b]));
    console.log(`${n(suspects.length)} would be ${hide ? "hidden or flagged" : "flagged"}: ${ISSUES_IN_ORDER.map((i) => `${byIssue(i).length} ${i}`).join(", ")}${unread ? ` · ${n(unread)} screenshots could not be read (the blank rule did not see those)` : ""}`);
    if (hide) console.log(`With --hide: ${RULES_MAY_HIDE.join(" and ")} are hidden from the wall (a store's last blocks are flagged instead), and a blank block's page gets a retake. ${ISSUES_IN_ORDER.filter((i) => !RULES_MAY_HIDE.includes(i)).join(", ")} only flags.`);
    const stores = new Map<string, number>();
    for (const s of suspects) stores.set(where.get(s.id)!.host, (stores.get(where.get(s.id)!.host) ?? 0) + 1);
    const most = [...stores].sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (most.length) console.log(`Across ${n(stores.size)} stores; the most: ${most.map(([h, count]) => `${h} ${count}`).join(", ")}`);
    for (const issue of ISSUES_IN_ORDER) {
      for (const s of byIssue(issue).slice(0, 5)) console.log(`  ${issue} · ${where.get(s.id)!.host} · ${where.get(s.id)!.type} · ${s.why} · ${s.id}`);
    }
    if (!apply) { console.log(`Dry run: nothing changed. Add --apply to put them in the Flagged pile of /review${hide ? " and hide what the rules may" : " (a flag hides nothing)"}.`); return; }
    const made = await db.transaction((tx) => flagSuspects(tx, suspects, { hide }));
    if (total(made.hidden)) {
      console.log(`Hid ${n(total(made.hidden))} blocks from the wall (${flaggedLine(made.hidden)}); they stay on their pages.${made.retakes ? ` Opened ${n(made.retakes)} page ${made.retakes === 1 ? "retake" : "retakes"}.` : ""}`);
      await refreshWall(client);
    }
    console.log(`Flagged ${n(total(made.flagged))} blocks (${flaggedLine(made.flagged) || "none"}). They wait in the Flagged pile of /review${total(made.hidden) ? "" : "; nothing was hidden"}.`);
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
