// Blimp's training data (docs/AI.md): what people decided about captured blocks, cut from feedback_log
// (migration 0031, in the app's database) into a snapshot the model is trained and tested on. And the weekly
// counts of what went wrong (failure_weekly).
//
// An example is one block: its screenshot, what is known of it and of its page, and what was said of it:
// a problem (and which) or fine. Two kinds:
//   decisions     A decision a person stands behind (feedback_log.by_person) about the block's own
//                 screenshot (about_block), made on the capture the block belongs to (on_this_capture),
//                 whose screenshot is still there. When a block was decided more than once, the newest
//                 decision stands. A problem is taught as one of TRAIN_ISSUES, the faults that show in a
//                 screenshot: a block hidden for its type, as a duplicate or in a review of its whole
//                 site is left out, an AI review's own name for a fault the rules know is read as the
//                 rule's (SAME_FAULT in rule-flags.ts), and any other name, or none, as 'other'. Weight 1.
//   clean blocks  Blocks of a live capture that nobody reviewed and that are on the wall: `clean` of them
//                 for every problem in the same split (CLEAN_RATIO unless told), the same ones every time
//                 (in the order of a hash of the block's id). Weight 0.5: that nobody objected says less
//                 than a person saying a block is fine.
// Only people teach it. An AI's own decision is not ground truth, and a reviewer's words and the parts
// they marked go in only when a person raised the review.
//
// The split is by store (ai_split): a test store is never trained on, so the test says how the model
// does on a store it has never seen, as every new store is.
//
// The daily check (ai-check.ts) asks a version about new blocks nobody has decided on, as examples without a label
// (newBlocks).
//
// A snapshot is three files kept in S3 under its id (ai-store.ts): train.jsonl and test.jsonl, one example
// per line, and manifest.json with the counts. The id is the start of a hash of the examples, so the same
// decisions always make the same snapshot. The screenshots stay where they are (image, thumb): a training
// job reads them from there.

import { createHash } from "node:crypto";
import type postgres from "postgres";
import { ISSUES, SITE_PICK, WHOLE_SITE } from "../../web/src/lib/review-rules.ts";
import { uuidArray } from "./hide-blocks.js";
import { SAME_FAULT } from "./rule-flags.js";

export type Split = "train" | "test";
export const SPLITS: readonly Split[] = ["train", "test"];
export type Verdict = "problem" | "fine";

/** Clean blocks per problem, in each split. */
export const CLEAN_RATIO = 3;
/** How much of a block's text an example carries. */
export const TEXT_CHARS = 400;

/** Faults that are not in the screenshot: the block's type, its being on the wall twice, a review of its whole site. */
const NOT_IN_THE_SHOT: readonly string[] = ["wrong-type", "duplicate", SITE_PICK, WHOLE_SITE];
/** The faults the model is taught: the people's list (web/src/lib/review-rules.ts) but those not in the screenshot. */
export const TRAIN_ISSUES: readonly string[] = ISSUES.map((i) => i.key as string).filter((key) => !NOT_IN_THE_SHOT.includes(key));
/** An AI review's own names for the faults the rules look for. */
const ALIASES = new Map(Object.entries(SAME_FAULT).flatMap(([issue, names]) => names.map((name) => [name, issue] as const)));

/** A fault named the way the model is taught to name it: an AI review's name for a rule's fault read as the rule's, none given as 'other'. */
export const sameIssue = (issue: string | null | undefined): string => (issue ? (ALIASES.get(issue) ?? issue) : "other");

/** A decision's fault as taught (one of TRAIN_ISSUES), or undefined when it is not a fault of the screenshot. */
export function trainIssue(issue: string | null | undefined): string | undefined {
  const named = sameIssue(issue);
  if (NOT_IN_THE_SHOT.includes(named)) return undefined;
  return TRAIN_ISSUES.includes(named) ? named : "other";
}

/**
 * A block's text as an example carries it: from its first letter or digit, spaces closed up, at most
 * TEXT_CHARS. Empty when it has no words, so the rules read an example as they read the block.
 */
export function exampleText(text: string | null | undefined): string {
  const s = text ?? "";
  const first = s.search(/[\p{L}\p{N}]/u);
  return first < 0 ? "" : s.slice(first).replace(/\s+/g, " ").slice(0, TEXT_CHARS).trimEnd();
}

export type Example = {
  /** 'r:<review id>' for a decision (feedback_log.id), 'b:<block id>' for a clean block. */
  id: string;
  split: Split;
  /** The block's screenshot, and its thumbnail (what the rules read). */
  image: string;
  thumb: string | null;
  block: { id: string; type: string | null; viewport: string; index: number; top: number; height: number; width: number; images: number; videos: number; text: string };
  /** cut: how the crawler cut the page into blocks. height: the page's, in the block's viewport. */
  page: { host: string; url: string; type: string | null; platform: string | null; cut: string | null; height: number | null };
  label: { verdict: Verdict; issue: string | null };
  /** What the person did, and their words and the parts they marked when a person raised the review. Null for a clean block. */
  why: { action: string; comment: string | null; regions: unknown[]; outcome: string | null } | null;
  /** 1 for a decision, 0.5 for a clean block. */
  weight: number;
  /** When the decision was made; for a clean block, when its capture was approved. */
  at: string;
};

export type Counts = { examples: number; decisions: number; clean: number; problems: number; fine: number; issues: Record<string, number> };
export type Manifest = {
  id: string;
  made: string;
  from: string;
  split: string;
  cleanRatio: number;
  textChars: number;
  issues: readonly string[];
  counts: Record<Split, Counts>;
};
export type Snapshot = { manifest: Manifest; train: Example[]; test: Example[] };

type Row = {
  id: string; split: Split; at: Date; label: Verdict; issue: string | null; action: string | null; raised_by: string | null;
  comment: string | null; regions: unknown[] | null; outcome: string | null;
  host: string; url: string; page_type: string | null; platform: string | null; cut: string | null;
  block_id: string; image_key: string; thumbnail_key: string | null; type: string | null; viewport: string; block_index: number;
  top: number; height: number; width: number; images: number; videos: number; text: string | null; page_height: string | null;
};

/** The block's own columns, `b.` blocks and `c.` its capture. */
const BLOCK = (sql: postgres.ISql) => sql`b.id AS block_id, b.image_key, b.thumbnail_key, coalesce(b.block_type, b.type_hint) AS type, b.viewport,
  b.block_index, b.top, b.height, b.width, b.images, b.videos, b.text,
  (CASE WHEN b.viewport = 'mobile' THEN c.mobile ELSE c.desktop END)->>'fullHeight' AS page_height`;

/** The newest decision a person stands behind on each block, about its own screenshot on its own capture. */
async function decisions(sql: postgres.ISql): Promise<Row[]> {
  return sql<Row[]>`
    SELECT DISTINCT ON (f.block_id) f.id, f.split, f.at, f.label, f.issue, f.action, f.raised_by, f.comment, f.regions, f.outcome,
      f.host, f.url, f.page_type, f.platform, f.cut, ${BLOCK(sql)}
    FROM feedback_log f JOIN blocks b ON b.id = f.block_id JOIN captures c ON c.id = b.capture_id
    WHERE f.source = 'block' AND f.by_person AND f.label IS NOT NULL AND f.about_block AND f.on_this_capture AND b.image_key IS NOT NULL
    ORDER BY f.block_id, f.at DESC, f.id DESC`;
}

/** n blocks of live captures in this split that are on the wall and nobody reviewed, the same ones every time. */
async function cleanBlocks(sql: postgres.ISql, split: Split, n: number): Promise<Row[]> {
  if (n <= 0) return [];
  return sql<Row[]>`
    SELECT 'b:' || b.id AS id, ${split}::text AS split, coalesce(c.reviewed_at, c.created_at) AS at, 'fine'::text AS label, NULL::text AS issue,
      NULL::text AS action, NULL::text AS raised_by, NULL::text AS comment, NULL::jsonb AS regions, NULL::text AS outcome,
      s.host, p.url, p.type AS page_type, s.platform,
      replace(CASE WHEN b.viewport = 'mobile' THEN c.mobile->>'strategy' ELSE c.desktop->>'strategy' END, '+refine', '') AS cut, ${BLOCK(sql)}
    FROM pages p JOIN captures c ON c.id = p.live_capture_id JOIN blocks b ON b.capture_id = c.id JOIN sites s ON s.id = p.site_id
    WHERE ai_split(s.host) = ${split} AND NOT b.wall_hidden AND b.image_key IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id)
    ORDER BY md5('blimp-clean-1:' || b.id), b.id
    LIMIT ${n}`;
}

function toExample(r: Row, weight: number): Example {
  const person = r.raised_by === "person";
  const pageHeight = r.page_height == null ? null : Number(r.page_height);
  return {
    id: r.id, split: r.split, image: r.image_key, thumb: r.thumbnail_key,
    block: { id: r.block_id, type: r.type, viewport: r.viewport, index: r.block_index, top: r.top, height: r.height, width: r.width, images: r.images, videos: r.videos, text: exampleText(r.text) },
    page: { host: r.host, url: r.url, type: r.page_type, platform: r.platform, cut: r.cut, height: Number.isFinite(pageHeight) ? pageHeight : null },
    label: { verdict: r.label, issue: r.label === "problem" ? (trainIssue(r.issue) ?? null) : null },
    why: r.action == null ? null : { action: r.action, comment: person ? r.comment : null, regions: person ? (r.regions ?? []) : [], outcome: r.outcome },
    weight,
    at: new Date(r.at).toISOString(),
  };
}

function countsOf(examples: Example[]): Counts {
  const issues: Record<string, number> = {};
  for (const e of examples) if (e.label.issue) issues[e.label.issue] = (issues[e.label.issue] ?? 0) + 1;
  const clean = examples.filter((e) => e.id.startsWith("b:")).length;
  const problems = examples.filter((e) => e.label.verdict === "problem").length;
  return { examples: examples.length, decisions: examples.length - clean, clean, problems, fine: examples.length - problems, issues };
}

const jsonl = (examples: Example[]) => examples.map((e) => JSON.stringify(e)).join("\n");

/** Cut a snapshot from the database as it stands. `clean`: clean blocks per problem (CLEAN_RATIO). */
export async function cutSnapshot(sql: postgres.ISql, o: { clean?: number; now?: Date } = {}): Promise<Snapshot> {
  const ratio = o.clean ?? CLEAN_RATIO;
  if (!Number.isFinite(ratio) || ratio < 0) throw new Error(`--clean takes a number of clean blocks per problem, 0 or more (not ${ratio})`);
  const out: Record<Split, Example[]> = { train: [], test: [] };
  for (const r of await decisions(sql)) {
    if (r.label === "problem" && !trainIssue(r.issue)) continue;
    out[r.split].push(toExample(r, 1));
  }
  for (const split of SPLITS) {
    const problems = out[split].filter((e) => e.label.verdict === "problem").length;
    out[split].push(...(await cleanBlocks(sql, split, Math.ceil(problems * ratio))).map((r) => toExample(r, 0.5)));
    out[split].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const id = createHash("sha256").update(`${jsonl(out.train)}\n--\n${jsonl(out.test)}`).digest("hex").slice(0, 12);
  const manifest: Manifest = {
    id,
    made: (o.now ?? new Date()).toISOString(),
    from: "feedback_log (migration 0031): decisions a person stands behind, and clean blocks of live captures (platform/src/ai-data.ts)",
    split: "by store: ai_split(host), 15 stores in 100 to test; a test store is never trained on",
    cleanRatio: ratio,
    textChars: TEXT_CHARS,
    issues: TRAIN_ISSUES,
    counts: { train: countsOf(out.train), test: countsOf(out.test) },
  };
  return { manifest, train: out.train, test: out.test };
}

/** The files a snapshot is kept as, the manifest last: a snapshot whose manifest is there is whole. */
export const SNAPSHOT_FILES = ["train.jsonl", "test.jsonl", "manifest.json"] as const;
export type SnapshotFiles = Record<(typeof SNAPSHOT_FILES)[number], string>;

/** A snapshot as the files it is kept as. */
export function snapshotFiles(snapshot: Snapshot): SnapshotFiles {
  const lines = (examples: Example[]) => (examples.length ? `${jsonl(examples)}\n` : "");
  return { "train.jsonl": lines(snapshot.train), "test.jsonl": lines(snapshot.test), "manifest.json": `${JSON.stringify(snapshot.manifest, null, 2)}\n` };
}

const parseLines = (text: string): Example[] => text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Example);

/** A snapshot from the files it is kept as. */
export function parseSnapshot(files: SnapshotFiles): Snapshot {
  return { manifest: JSON.parse(files["manifest.json"]) as Manifest, train: parseLines(files["train.jsonl"]), test: parseLines(files["test.jsonl"]) };
}

/** A new block a version is asked about (ai-check.ts): an example without what was said of it, and its capture. */
export type CheckItem = Pick<Example, "id" | "image" | "thumb" | "block" | "page" | "at"> & { split: "test"; capture: string };

type ItemRow = Pick<Row, "id" | "at" | "host" | "url" | "page_type" | "platform" | "cut" | "block_id" | "image_key" | "thumbnail_key" | "type" | "viewport"
  | "block_index" | "top" | "height" | "width" | "images" | "videos" | "text" | "page_height"> & { capture_id: string };

/** How many block ids newBlocks reads from the app's database at a time. */
export const ID_PAGE = 5000;

/**
 * The blocks a version has not looked at yet: those with a screenshot, of the captures made since `from` that are
 * live or wait in Incoming, but the ones `seen` says it has looked at; the oldest captures first, at most `limit`.
 * Blocks hidden, flagged or decided already are asked about too: what the version says of them is set beside what
 * people said.
 *
 * The app's database is never sent what a version has looked at, a list that would grow every day. It is read a page
 * of ids at a time (`page`, ID_PAGE), each page is passed to `seen`, which asks the model's database, and only the
 * blocks chosen, at most `limit`, are read whole.
 */
export async function newBlocks(sql: postgres.ISql, o: {
  from: Date; limit: number; seen: (ids: string[]) => Promise<ReadonlySet<string>>; page?: number;
}): Promise<CheckItem[]> {
  const size = o.page ?? ID_PAGE;
  const chosen: string[] = [];
  // Where the last page ended, in the order the pages are read: the capture's time as Postgres writes it, to the
  // microsecond (a JavaScript Date keeps milliseconds), then the block's id.
  let after: { at: string; id: string } | null = null;
  while (chosen.length < o.limit) {
    const page: { id: string; at: string }[] = await sql<{ id: string; at: string }[]>`
      SELECT b.id, c.created_at::text AS at
      FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id
      WHERE c.created_at >= ${o.from} AND (c.id = p.live_capture_id OR c.review_status = 'pending') AND b.image_key IS NOT NULL
        ${after ? sql`AND (c.created_at, b.id) > (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
      ORDER BY c.created_at, b.id
      LIMIT ${size}`;
    if (!page.length) break;
    const seen = await o.seen(page.map((r) => r.id));
    for (const r of page) {
      if (chosen.length === o.limit) break;
      if (!seen.has(r.id)) chosen.push(r.id);
    }
    if (page.length < size) break;
    after = page[page.length - 1];
  }
  const rows: ItemRow[] = [];
  for (let i = 0; i < chosen.length; i += ID_PAGE) {
    rows.push(...await sql<ItemRow[]>`
      SELECT 'b:' || b.id AS id, c.created_at AS at, s.host, p.url, p.type AS page_type, s.platform, b.capture_id,
        replace(CASE WHEN b.viewport = 'mobile' THEN c.mobile->>'strategy' ELSE c.desktop->>'strategy' END, '+refine', '') AS cut, ${BLOCK(sql)}
      FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
      WHERE b.id = ANY(${uuidArray(chosen.slice(i, i + ID_PAGE))}::uuid[])
      ORDER BY c.created_at, b.capture_id, b.viewport, b.block_index`);
  }
  return rows.map((r) => {
    const { block, page, image, thumb } = toExample({ ...r, split: "test", label: "fine", issue: null, action: null, raised_by: null, comment: null, regions: null, outcome: null }, 0);
    return { id: r.id, split: "test", image, thumb, block, page, capture: r.capture_id, at: new Date(r.at).toISOString() };
  });
}

export type FailureWeek = { week: string; failure_key: string; n: number; by_people: number };

/** Problems per week and failure key (failure_weekly), the last `weeks` weeks up to `now`, oldest first. */
export async function failureWeeks(sql: postgres.ISql, weeks = 8, now = new Date()): Promise<FailureWeek[]> {
  return sql<FailureWeek[]>`SELECT week::text AS week, failure_key, n, by_people FROM failure_weekly
    WHERE week > (${now}::timestamptz AT TIME ZONE 'UTC')::date - ${weeks * 7}::int
    ORDER BY week, n DESC, failure_key`;
}
