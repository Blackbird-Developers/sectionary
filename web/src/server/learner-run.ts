// The review learner's run (lib/learner.ts says what it learns). One function, used by the app's
// daily run (server/learner-daily.ts) and by npm run learn (platform/src/learn.ts), so the two
// cannot differ.
//
// It reads the team's decisions (block_reviews, never written here) and the blocks' thumbnails, asks
// the model about the decisions it has not read yet, 40 at a time, and keeps the result as a
// learner_runs row (migration 24): the run, and every lesson so far after it. The newest finished
// run's lessons are the current ones. Lessons are saved after every group, so a failure later in a
// run keeps what was learned up to there.
//
// Relative imports with their extension: the platform scripts load this file too.

import Anthropic from "@anthropic-ai/sdk";
import type { Sql } from "postgres";
import {
  LEARN_SCHEMA, LEARN_SYSTEM, chunk, costOf, describe, emptyLessons, estimateUsd, isAnswer, lessonsForPrompt, mergeAnswer, priceOf, settingsLine, summarize, unread,
  type Count, type Decision, type Lessons,
} from "../lib/learner.ts";
import { markedLines, type CaptureKey } from "../lib/review-rules.ts";

/** Decisions per request. */
export const GROUP = 40;
/**
 * Room for one answer, thinking included. An answer holds only what a group adds or changes
 * (lib/learner.ts), so it does not grow with the lessons; a group whose answer still does not fit
 * is read again in two halves instead of failing the run.
 */
const MAX_TOKENS = 64_000;
/** How old a decision must be before a run reads it. */
const SETTLE_MS = 60_000;
/** Thumbnails larger than this are not sent (the API takes up to 5 MB an image; ours are about 50 KB). */
const MAX_IMAGE_BYTES = 4_000_000;

export type Shot = { data: string; mediaType: "image/webp" | "image/jpeg" | "image/png"; width: number; height: number };
export type FetchShot = (url: string) => Promise<Shot | null>;

export interface LearnOptions {
  trigger: "daily" | "manual";
  /** A daily run's row, from claimDailyRun. A manual run makes its own. */
  runId?: string;
  /** Count and estimate only: no model, nothing written. */
  dryRun?: boolean;
  /** Forget the lessons and learn again from every decision. */
  fresh?: boolean;
  model?: string;
  capUsd?: number;
  maxDecisions?: number;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  /** For tests: the model and the thumbnails. */
  client?: Pick<Anthropic, "messages">;
  fetchShot?: FetchShot;
}

export interface LearnResult { runId: string | null; status: "done" | "skipped" | "failed" | "dry-run"; read: number; usd: number; message: string; lessons: Lessons }

/** A page decision in Incoming made by a person: not migration 26's own approval of what was live, nor the importer giving way to a newer capture. */
const BY_PEOPLE = (sql: Sql) => sql`c.reviewed_at IS NOT NULL AND c.reviewed_by IS NOT NULL AND c.reviewed_by NOT IN ('migration 26', 'import')`;

/**
 * Every decision a person made, oldest change first:
 *   - their block reviews, and AI reviews a person decided, with the parts they marked and, for a
 *     page retake, whether it worked (migration 29);
 *   - the pages they rejected in Incoming, with why (a retake there is a block review already, and an
 *     approval carries no reason: incomingCounts counts those);
 *   - their site reviews: a verdict on a store, or a flag on it or one of its pages (a hide or retake
 *     of a site is written as block reviews, read in the first query).
 * Each says how its capture was made, when the crawler recorded it (captures.settings).
 */
export async function loadDecisions(sql: Sql): Promise<Decision[]> {
  const rows = await sql`
    SELECT r.id, r.updated_at, r.reviewer_kind, r.reviewer_label, r.resolved_by, r.action, r.status, r.issue, r.comment,
      r.resolution_note, r.scope, r.about, r.applied_blocks, r.capture_key, r.previous_type, r.proposed_type, r.block_id, r.regions, r.outcome, r.created_at,
      an.review_note AS answer_note,
      b.image_key, b.thumbnail_key, b.block_type, b.type_hint, b.top, b.height, b.viewport,
      p.type AS page_type, c.captured_at, c.settings, c.desktop->>'strategy' AS d_strategy, c.mobile->>'strategy' AS m_strategy,
      c.desktop->>'fullHeight' AS d_full, c.mobile->>'fullHeight' AS m_full
    FROM block_reviews r
    LEFT JOIN blocks b ON b.id = r.block_id
    LEFT JOIN captures c ON c.id = b.capture_id
    LEFT JOIN pages p ON p.id = c.page_id
    LEFT JOIN captures an ON an.id = r.answer_capture_id
    WHERE (r.reviewer_kind = 'person' OR r.resolved_by_id IS NOT NULL)
      -- A Keep copied to the blocks like it is one judgment: the review it was copied from is read, its copies are not.
      AND NOT (r.action = 'keep' AND r.parent_id IS NOT NULL)
    ORDER BY r.updated_at, r.id`;
  const rejected = await sql`
    SELECT c.id, c.reviewed_at, c.reviewed_by, c.review_note, c.captured_at, c.settings, coalesce(c.incoming->'page'->>'type', p.type) AS page_type,
      p.url, s.host, c.desktop->>'strategy' AS d_strategy, c.desktop->>'fullHeight' AS d_full
    FROM captures c JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id
    WHERE c.review_status = 'rejected' AND ${BY_PEOPLE(sql)}`;
  const sites = await sql`
    SELECT id, updated_at, reviewer_kind, reviewer_label, resolved_by, verdict, issue, comment, resolution_note, status, host, page_url
    FROM site_reviews WHERE (reviewer_kind = 'person' OR resolved_by_id IS NOT NULL) AND action IS NULL`;
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : new Date(String(v)).toISOString());
  const nobody = { pageType: null, viewport: "", blockType: null, top: null, height: null, previousType: null, proposedType: null, blockId: null, imageKey: null, thumbKey: null };
  const pages = rejected.map((r): Decision => ({
    ...nobody, id: r.id, source: "capture", at: iso(r.reviewed_at)!, by: String(r.reviewed_by).split("@")[0], kind: "own",
    action: "reject", status: "applied", issue: null, comment: r.review_note ?? null, note: null, scope: "page",
    host: String(r.host), url: String(r.url), pageType: r.page_type ?? null, pageHeight: num(r.d_full), strategy: r.d_strategy ?? null,
    capturedAt: iso(r.captured_at), settings: settingsLine(r.settings),
  }));
  const stores = sites.map((r): Decision => {
    const person = r.reviewer_kind === "person" ? String(r.reviewer_label) : String(r.resolved_by ?? "someone");
    return {
      ...nobody, id: r.id, source: "site", at: iso(r.updated_at)!, by: person.split("@")[0], kind: r.reviewer_kind === "person" ? "own" : "on-ai",
      action: r.verdict ? "verdict" : "flag", status: r.status, issue: r.issue ?? null, comment: r.comment ?? null, note: r.resolution_note ?? null,
      scope: r.page_url ? "page" : "site", host: String(r.host), url: r.page_url ?? "", pageHeight: null, strategy: null, capturedAt: null,
      verdict: r.verdict ?? null,
    };
  });
  // The blocks of a page hidden together are one decision about the page, written as a review per block (hideSite in
  // site-reviews.ts, all in one transaction): read once, with how many blocks it took.
  const pageHide = (r: (typeof rows)[number]) => (r.action === "hide" && r.about === "page"
    ? [r.reviewer_label, r.capture_key?.host, r.capture_key?.url, new Date(r.created_at as string | Date).toISOString(), r.status].join("\n") : null);
  const covered = new Map<string, number>();
  for (const r of rows) { const k = pageHide(r); if (k) covered.set(k, (covered.get(k) ?? 0) + 1); }
  const told = new Set<string>();
  const once = rows.filter((r) => { const k = pageHide(r); if (!k) return true; if (told.has(k)) return false; told.add(k); return true; });
  const blocks = once.map((r) => {
    const about = r.about as "block" | "page" | "site";
    // About the page or the site: the block on the row is a stand-in, so nothing of it is told.
    const own = about === "block";
    const group = pageHide(r);
    const covers = own ? 0 : group ? covered.get(group)! : Array.isArray(r.applied_blocks) ? r.applied_blocks.length : 0;
    const key = (r.capture_key ?? {}) as Record<string, unknown>;
    const viewport = (r.viewport as string | null) ?? String(key.viewport ?? "desktop");
    const mobile = viewport === "mobile";
    const person = r.reviewer_kind === "person" ? String(r.reviewer_label) : String(r.resolved_by ?? "someone");
    const decision: Decision = {
      id: r.id, at: iso(r.updated_at)!, by: person.split("@")[0], kind: r.reviewer_kind === "person" ? "own" : "on-ai",
      action: r.action, status: r.status, issue: r.issue, comment: r.comment, note: r.resolution_note, scope: r.scope, about, ...(covers ? { covers } : {}),
      host: String(key.host ?? "?"), url: String(key.url ?? ""), pageType: r.page_type ?? null, viewport: own ? viewport : "",
      blockType: own ? r.block_type ?? r.type_hint ?? (typeof key.type === "string" ? key.type : null) : null,
      top: own ? num(r.top ?? key.top) : null, height: own ? num(r.height ?? key.height) : null,
      pageHeight: num(mobile ? r.m_full : r.d_full), strategy: (mobile ? r.m_strategy : r.d_strategy) ?? null,
      capturedAt: iso(r.captured_at), previousType: r.previous_type, proposedType: r.proposed_type, blockId: own ? r.block_id : null,
      imageKey: own ? r.image_key ?? null : null, thumbKey: own ? r.thumbnail_key ?? null : null,
      marked: markedLines(r.regions, key as Partial<CaptureKey>),
      outcome: r.outcome === "worked" || r.outcome === "failed" ? r.outcome : null,
      outcomeNote: r.outcome === "failed" ? ((r.answer_note as string | null) ?? null) : null,
      settings: settingsLine(r.settings),
    };
    return decision;
  });
  return [...blocks, ...pages, ...stores].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

/** The page decisions people made in Incoming, by decision: approvals are counted here and never sent to the model (they carry no reason). */
export async function incomingCounts(sql: Sql): Promise<Count[]> {
  const rows = await sql`SELECT c.review_status AS status, count(*)::int AS n FROM captures c
    WHERE c.review_status IN ('approved', 'rejected', 'retake') AND ${BY_PEOPLE(sql)}
    GROUP BY c.review_status ORDER BY n DESC, c.review_status`;
  return rows.map((r): Count => [String(r.status), Number(r.n)]);
}

/** The current lessons: the newest finished run's. Null before the first run. */
export async function latestLessons(sql: Sql): Promise<Lessons | null> {
  const [row] = await sql`SELECT lessons FROM learner_runs WHERE status = 'done' AND lessons IS NOT NULL ORDER BY finished_at DESC LIMIT 1`;
  return (row?.lessons as Lessons | undefined) ?? null;
}

export interface RunRow { id: string; day: string; trigger: string; status: string; startedAt: string; finishedAt: string | null; decisionsRead: number; model: string | null; usd: number; message: string | null }

/** The last runs, newest first. */
export async function recentRuns(sql: Sql, limit = 10): Promise<RunRow[]> {
  const rows = await sql`SELECT id, day::text AS day, trigger, status, started_at, finished_at, decisions_read, model, usd, message FROM learner_runs ORDER BY started_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({
    id: r.id, day: r.day, trigger: r.trigger, status: r.status, startedAt: new Date(r.started_at).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null, decisionsRead: r.decisions_read, model: r.model, usd: Number(r.usd), message: r.message,
  }));
}

/** A run that has said nothing for this long has died with its server: the day may be claimed again. */
export const STALLED_MINUTES = 60;

/**
 * Today's daily run (UTC), for one server only: the row's id when this caller got the day, null when
 * another server has it or it is done. A run left 'running' for an hour (its server stopped) is
 * taken over; a failed one waits for the next day, so a fault cannot spend money every half hour.
 */
export async function claimDailyRun(sql: Sql): Promise<string | null> {
  const [row] = await sql`
    INSERT INTO learner_runs (day, trigger) VALUES ((now() AT TIME ZONE 'UTC')::date, 'daily')
    ON CONFLICT (day) WHERE trigger = 'daily' DO UPDATE SET started_at = now(), message = 'taken over from a run that stopped'
      WHERE learner_runs.status = 'running' AND learner_runs.started_at < now() - make_interval(mins => ${STALLED_MINUTES})
    RETURNING id`;
  return (row?.id as string | undefined) ?? null;
}

const MEDIA: Record<string, Shot["mediaType"]> = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" };

/** A thumbnail over HTTP (they are public CDN addresses). Its size is read from the file. */
export const fetchShot: FetchShot = async (url) => {
  const mediaType = MEDIA[(/\.(webp|jpe?g|png)(?:\?|$)/i.exec(url)?.[1] ?? "").toLowerCase()];
  if (!mediaType || !/^https?:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) return null;
    const size = imageSize(buf, mediaType) ?? { width: 600, height: 600 };
    return { data: buf.toString("base64"), mediaType, ...size };
  } catch {
    return null;
  }
};

/** Width and height from a WebP, PNG or JPEG header, for the cost estimate. */
export function imageSize(b: Buffer, type: Shot["mediaType"]): { width: number; height: number } | null {
  try {
    if (type === "image/png" && b.length > 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (type === "image/webp" && b.length > 30 && b.toString("ascii", 0, 4) === "RIFF") {
      const kind = b.toString("ascii", 12, 16);
      if (kind === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (kind === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") { const bits = b.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
    }
    if (type === "image/jpeg") {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1], len = b.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        i += 2 + len;
      }
    }
  } catch { /* a header we cannot read */ }
  return null;
}

async function shotsOf(group: Decision[], get: FetchShot): Promise<Map<string, Shot>> {
  const out = new Map<string, Shot>();
  const queue = group.filter((d) => d.thumbKey);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let d = queue.shift(); d; d = queue.shift()) { const s = await get(d.thumbKey!); if (s) out.set(d.id, s); }
  }));
  return out;
}

function content(l: Lessons, group: Decision[], shots: Map<string, Shot>): Anthropic.Messages.ContentBlockParam[] {
  const blocks: Anthropic.Messages.ContentBlockParam[] = [
    { type: "text", text: `The lessons so far:\n${lessonsForPrompt(l)}` },
    { type: "text", text: `${group.length} new decisions, each followed by its block's screenshot when it is about one block and there is one:` },
  ];
  for (const d of group) {
    blocks.push({ type: "text", text: describe(d) });
    const s = shots.get(d.id);
    if (s) blocks.push({ type: "image", source: { type: "base64", media_type: s.mediaType, data: s.data } });
  }
  blocks.push({ type: "text", text: "Update the lessons from these decisions." });
  return blocks;
}

/** One run: read the decisions, learn from the new ones, keep the lessons. Never throws for a model or network fault: the run row says what happened. */
export async function runLearner(sql: Sql, o: LearnOptions): Promise<LearnResult> {
  const env = o.env ?? process.env;
  const log = o.log ?? (() => {});
  const model = o.model ?? env.LEARN_MODEL ?? "claude-sonnet-5-5";
  const cap = o.capUsd ?? Number(env.LEARN_MAX_COST_USD || 3);
  const maxDecisions = o.maxDecisions ?? Number(env.LEARN_MAX_DECISIONS || 400);
  const price = priceOf(model, env);

  const all = await loadDecisions(sql);
  const now = new Date().toISOString();
  let lessons: Lessons = { ...((!o.fresh && (await latestLessons(sql))) || emptyLessons(now)), stats: { ...summarize(all), incoming: await incomingCounts(sql) } };
  // A decision changed in the last minute waits for the next run, so one still being saved when this
  // run reads is never stepped over by the run's high-water mark.
  const settled = new Date(Date.now() - SETTLE_MS).toISOString();
  const todo = unread(all, lessons.learnedThrough, lessons.learnedThroughId ?? null).filter((d) => d.at < settled);
  const groups = chunk(todo.slice(0, maxDecisions), GROUP);
  log(`${all.length} decisions by ${lessons.stats.people.join(", ") || "nobody"}; ${todo.length} not read yet${todo.length > maxDecisions ? ` (this run reads ${maxDecisions})` : ""}. Model ${model}, cap $${cap.toFixed(2)}.`);

  const finish = async (id: string | null, status: "done" | "skipped" | "failed", read: number, usd: number, message: string, keep: Lessons | null) => {
    if (id) await sql`UPDATE learner_runs SET status = ${status}, finished_at = now(), decisions_read = ${read}, usd = ${usd}, model = ${read ? model : null},
      message = ${message.slice(0, 2000)}, lessons = ${keep ? sql.json(keep as never) : null} WHERE id = ${id}`;
    return { runId: id, status, read, usd, message, lessons };
  };

  if (o.dryRun) {
    let estimate = 0;
    for (const group of groups) {
      const text = LEARN_SYSTEM.length + lessonsForPrompt(lessons).length + group.reduce((n, d) => n + describe(d).length + 2, 200);
      estimate += estimateUsd(text, group.filter((d) => d.thumbKey).map(() => ({ width: 600, height: 400 })), price);
    }
    const message = `Dry run: would read ${groups.flat().length} decisions in ${groups.length} group(s) for about $${estimate.toFixed(2)}. Nothing written.`;
    log(message);
    return { runId: null, status: "dry-run", read: 0, usd: estimate, message, lessons };
  }

  let runId = o.runId ?? null;
  if (!runId) runId = String((await sql`INSERT INTO learner_runs (trigger) VALUES (${o.trigger}) RETURNING id`)[0].id);
  if (!todo.length) return finish(runId, "skipped", 0, 0, "Nothing new to learn from.", null);

  const client = o.client ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const get = o.fetchShot ?? fetchShot;
  let usd = 0, read = 0;
  const summaries: string[] = [];
  try {
    const queue = [...groups];
    for (let asked = 1; queue.length; asked++) {
      const group = queue.shift()!;
      const shots = await shotsOf(group, get);
      const text = LEARN_SYSTEM.length + lessonsForPrompt(lessons).length + group.reduce((n, d) => n + describe(d).length + 2, 200);
      const estimate = estimateUsd(text, [...shots.values()], price);
      log(`Group ${asked}, ${queue.length} more waiting: ${group.length} decisions, ${shots.size} screenshots, about $${estimate.toFixed(2)}.`);
      if (usd + estimate > cap) { summaries.push(`Stopped at the $${cap.toFixed(2)} cap; ${todo.length - read} decisions wait for the next run.`); break; }
      const message = await client.messages.stream({
        model, max_tokens: MAX_TOKENS, thinking: { type: "adaptive" }, system: LEARN_SYSTEM,
        messages: [{ role: "user", content: content(lessons, group, shots) }],
        output_config: { format: { type: "json_schema", schema: LEARN_SCHEMA as unknown as Record<string, unknown> } },
      }).finalMessage();
      usd += costOf(message.usage, price);
      // An answer cut off at the limit is not read: the same decisions are asked about again in two
      // halves, oldest first, so one crowded group cannot stop this run and every run after it.
      if (message.stop_reason === "max_tokens" && group.length > 1) {
        const half = Math.ceil(group.length / 2);
        queue.unshift(group.slice(0, half), group.slice(half));
        log(`  the answer did not fit; reading these ${group.length} decisions again in two halves.`);
        continue;
      }
      if (message.stop_reason !== "end_turn") throw new Error(`the model stopped with ${message.stop_reason}`);
      const answer: unknown = JSON.parse(message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""));
      if (!isAnswer(answer)) throw new Error("the model's answer did not have the expected shape");
      lessons = mergeAnswer(lessons, answer, group, new Date().toISOString());
      lessons.runs = [...lessons.runs, { at: new Date().toISOString(), decisions: group.length, model, usd: costOf(message.usage, price) }].slice(-50);
      read += group.length;
      summaries.push(answer.summary);
      log(`  learned: ${answer.summary}`);
      // Kept after every group: a fault in a later one loses nothing learned before it.
      await sql`UPDATE learner_runs SET decisions_read = ${read}, usd = ${usd}, model = ${model}, lessons = ${sql.json(lessons as never)} WHERE id = ${runId}`;
    }
  } catch (error) {
    const why = `Stopped: ${(error as Error).message}.`;
    log(why);
    // What was learned before the fault stands; with nothing learned, the run failed.
    return read ? finish(runId, "done", read, usd, `${summaries.join(" ")} ${why}`.trim(), lessons) : finish(runId, "failed", 0, usd, why, null);
  }
  if (!read) return finish(runId, "skipped", 0, usd, summaries.join(" ") || "Nothing read.", null);
  return finish(runId, "done", read, usd, summaries.join(" "), lessons);
}
