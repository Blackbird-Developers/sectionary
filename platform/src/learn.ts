// The review learner: reads every decision people made in the review app and keeps what it teaches,
// in docs/lessons/ (lessons.json, and LESSONS.md for people). See learn-core.ts for what it learns.
// It never reviews a block itself, and it changes nothing in the database: it only reads.
//
//   npm run learn                 learn from the decisions it has not read yet, then write docs/lessons/
//   npm run learn -- --dry-run    what it would read and send, and the estimated cost; writes nothing
//   npm run learn -- --stats      refresh the numbers in docs/lessons/ only, without the model (free)
//   npm run learn -- --fresh      forget the lessons and learn again from every decision
//   npm run learn -- --pr         the weekly run: on a new branch from origin/main, learn, commit, push and
//                                 open a pull request, so a person approves what was learned by merging it
//
// Each run reads the decisions changed since the last one (an undo makes a decision new again), in
// groups of 40, each with its block's screenshot, and asks the model to update the lessons.
//
// Environment: DATABASE_URL (platform/.env); ANTHROPIC_API_KEY (platform/.env or the root .env);
// screenshots are read as the tagger reads them (tagger-images.ts). LEARN_MODEL (default
// claude-sonnet-5-5), LEARN_MAX_COST_USD (default 3, per run), LEARN_MAX_DECISIONS (default 400 per
// run; the rest wait for the next run).

import Anthropic from "@anthropic-ai/sdk";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres, { type Sql } from "postgres";
import sharp from "sharp";
import { imageSource, type ImageSource } from "./tagger-images.js";
import { estimateImageTokens, priceOf, type Price } from "./tagging.js";
import {
  LEARN_SCHEMA, LEARN_SYSTEM, chunk, describe, emptyLessons, isAnswer, lessonsForPrompt, mergeAnswer, renderMarkdown, summarize, unread,
  type Decision, type Lessons,
} from "./learn-core.js";

const ROOT = resolve(import.meta.dirname, "../..");
const LESSONS_DIR = resolve(ROOT, "docs/lessons");
export const LESSONS_JSON = resolve(LESSONS_DIR, "lessons.json");
const LESSONS_MD = resolve(LESSONS_DIR, "LESSONS.md");

/** Decisions per request. */
const GROUP = 40;
/** Screenshots are fitted inside this many pixels wide and twice that tall: enough to see what went wrong. */
const IMAGE_SIDE = 768;
const MAX_TOKENS = 16_000;
/** What an answer usually costs in output, for the estimate before each request (thinking included). */
const EXPECTED_OUTPUT_TOKENS = 6_000;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);

/** Every decision a person made: their own reviews, and AI reviews a person decided. Oldest change first. */
export async function loadDecisions(sql: Sql): Promise<Decision[]> {
  const rows = await sql`
    SELECT r.id, r.updated_at, r.reviewer_kind, r.reviewer_label, r.resolved_by, r.action, r.status, r.issue, r.comment,
      r.resolution_note, r.scope, r.capture_key, r.previous_type, r.proposed_type, r.block_id,
      b.image_key, b.image_width, b.image_height, b.block_type, b.type_hint, b.top, b.height, b.viewport,
      p.type AS page_type, c.captured_at, c.desktop->>'strategy' AS d_strategy, c.mobile->>'strategy' AS m_strategy,
      c.desktop->>'fullHeight' AS d_full, c.mobile->>'fullHeight' AS m_full
    FROM block_reviews r
    LEFT JOIN blocks b ON b.id = r.block_id
    LEFT JOIN captures c ON c.id = b.capture_id
    LEFT JOIN pages p ON p.id = c.page_id
    WHERE r.reviewer_kind = 'person' OR r.resolved_by_id IS NOT NULL
    ORDER BY r.updated_at, r.id`;
  return rows.map((r) => {
    const key = (r.capture_key ?? {}) as Record<string, unknown>;
    const viewport = (r.viewport as string | null) ?? String(key.viewport ?? "desktop");
    const mobile = viewport === "mobile";
    const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    const person = r.reviewer_kind === "person" ? String(r.reviewer_label) : String(r.resolved_by ?? "someone");
    return {
      id: r.id, at: (r.updated_at as Date).toISOString(), by: person.split("@")[0], kind: r.reviewer_kind === "person" ? "own" : "on-ai",
      action: r.action, status: r.status, issue: r.issue, comment: r.comment, note: r.resolution_note, scope: r.scope,
      host: String(key.host ?? "?"), url: String(key.url ?? ""), pageType: r.page_type, viewport,
      blockType: r.block_type ?? r.type_hint ?? (key.type as string | undefined) ?? null,
      top: num(r.top ?? key.top), height: num(r.height ?? key.height),
      pageHeight: num(mobile ? r.m_full : r.d_full), strategy: (mobile ? r.m_strategy : r.d_strategy) ?? null,
      capturedAt: r.captured_at ? (r.captured_at as Date).toISOString() : null,
      previousType: r.previous_type, proposedType: r.proposed_type, blockId: r.block_id,
      imageKey: r.image_key, imageWidth: r.image_width, imageHeight: r.image_height,
    } satisfies Decision;
  });
}

export async function readLessons(): Promise<Lessons | null> {
  try { return JSON.parse(await readFile(LESSONS_JSON, "utf8")) as Lessons; } catch { return null; }
}

async function writeLessons(l: Lessons): Promise<void> {
  await mkdir(LESSONS_DIR, { recursive: true });
  await writeFile(LESSONS_JSON, JSON.stringify(l, null, 2) + "\n");
  await writeFile(LESSONS_MD, renderMarkdown(l));
}

type Shot = { data: string; width: number; height: number };

/** The block's screenshot, made small; null when there is none or it cannot be read. */
async function shotOf(source: ImageSource, d: Decision): Promise<Shot | null> {
  if (!d.imageKey) return null;
  try {
    const { data, info } = await sharp(await source(d.imageKey), { limitInputPixels: false })
      .resize({ width: IMAGE_SIDE, height: IMAGE_SIDE * 2, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 70 }).toBuffer({ resolveWithObject: true });
    return { data: data.toString("base64"), width: info.width, height: info.height };
  } catch {
    return null;
  }
}

async function shotsOf(source: ImageSource, group: Decision[]): Promise<Map<string, Shot>> {
  const out = new Map<string, Shot>();
  const queue = [...group];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let d = queue.shift(); d; d = queue.shift()) { const s = await shotOf(source, d); if (s) out.set(d.id, s); }
  }));
  return out;
}

function content(l: Lessons, group: Decision[], shots: Map<string, Shot>): Anthropic.Messages.ContentBlockParam[] {
  const blocks: Anthropic.Messages.ContentBlockParam[] = [
    { type: "text", text: `The lessons so far:\n${lessonsForPrompt(l)}` },
    { type: "text", text: `${group.length} new decisions, each followed by its block's screenshot when there is one:` },
  ];
  for (const d of group) {
    blocks.push({ type: "text", text: describe(d) });
    const s = shots.get(d.id);
    if (s) blocks.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.data } });
  }
  blocks.push({ type: "text", text: "Update the lessons from these decisions." });
  return blocks;
}

function estimateUsd(l: Lessons, group: Decision[], shots: Map<string, Shot>, price: Price): number {
  const text = LEARN_SYSTEM.length + lessonsForPrompt(l).length + group.reduce((n, d) => n + describe(d).length + 2, 200);
  const images = [...shots.values()].reduce((n, s) => n + estimateImageTokens(s.width, s.height), 0);
  return ((Math.ceil(text / 3) + images) * price.input + EXPECTED_OUTPUT_TOKENS * price.output) / 1e6;
}

const costOf = (u: Anthropic.Messages.Usage, price: Price) =>
  ((u.input_tokens + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1) * price.input + u.output_tokens * price.output) / 1e6;

/** One run: read, learn, write. Returns how many decisions the model read. */
async function learn(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  let all: Decision[];
  try { all = await loadDecisions(sql); } finally { await sql.end({ timeout: 5 }); }

  const now = new Date().toISOString();
  let lessons = (!flag("fresh") && (await readLessons())) || emptyLessons(now);
  lessons = { ...lessons, stats: summarize(all) };
  const todo = unread(all, lessons.learnedThrough);
  const cap = Number(process.env.LEARN_MAX_COST_USD || 3);
  const maxDecisions = Number(process.env.LEARN_MAX_DECISIONS || 400);
  const model = process.env.LEARN_MODEL || "claude-sonnet-5-5";
  const price = priceOf(model);
  const groups = chunk(todo.slice(0, maxDecisions), GROUP);
  console.log(`${all.length} decisions by ${lessons.stats.people.join(", ") || "nobody"}; ${todo.length} not read yet${todo.length > maxDecisions ? ` (this run reads ${maxDecisions})` : ""}. Model ${model}, cap $${cap.toFixed(2)}.`);

  if (flag("stats")) {
    await writeLessons({ ...lessons, updatedAt: now });
    console.log(`Numbers refreshed in ${LESSONS_MD} (no model).`);
    return 0;
  }
  if (!todo.length) {
    if (!flag("dry-run") && !flag("pr")) await writeLessons({ ...lessons, updatedAt: now });
    console.log("Nothing new to learn from.");
    return 0;
  }

  const source = imageSource(process.env);
  const client = flag("dry-run") ? null : new Anthropic();
  let spent = 0, read = 0;
  for (const [i, group] of groups.entries()) {
    const shots = await shotsOf(source, group);
    const estimate = estimateUsd(lessons, group, shots, price);
    console.log(`Group ${i + 1}/${groups.length}: ${group.length} decisions, ${shots.size} screenshots, about $${estimate.toFixed(2)}.`);
    if (!client) { spent += estimate; continue; }
    if (spent + estimate > cap) { console.log(`Stopping: the next group would pass the $${cap.toFixed(2)} cap. The rest wait for the next run.`); break; }
    const message = await client.messages.stream({
      model, max_tokens: MAX_TOKENS, thinking: { type: "adaptive" }, system: LEARN_SYSTEM,
      messages: [{ role: "user", content: content(lessons, group, shots) }],
      output_config: { format: { type: "json_schema", schema: LEARN_SCHEMA as unknown as Record<string, unknown> } },
    }).finalMessage();
    const usd = costOf(message.usage, price);
    spent += usd;
    if (message.stop_reason !== "end_turn") throw new Error(`The model stopped with ${message.stop_reason}; nothing from this group was kept (spent $${spent.toFixed(2)}).`);
    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const answer: unknown = JSON.parse(text);
    if (!isAnswer(answer)) throw new Error("The model's answer did not have the expected shape; nothing from this group was kept.");
    lessons = mergeAnswer(lessons, answer, group, new Date().toISOString());
    lessons.runs = [...lessons.runs, { at: new Date().toISOString(), decisions: group.length, model, usd }].slice(-50);
    read += group.length;
    // Written after every group, so a failure later keeps what was learned up to there.
    await writeLessons(lessons);
    console.log(`  learned: ${answer.summary}`);
  }
  console.log(flag("dry-run")
    ? `Dry run: would read ${groups.flat().length} decisions for about $${spent.toFixed(2)}. Nothing written.`
    : `Read ${read} decisions for $${spent.toFixed(2)}. Lessons in ${LESSONS_MD}.`);
  return read;
}

const git = (...a: string[]) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim();

/** The weekly run: learn on a fresh branch from origin/main and open a pull request with what changed. */
async function learnAsPullRequest(): Promise<void> {
  if (git("status", "--porcelain")) throw new Error("--pr needs a clean working tree (commit or stash first).");
  const back = git("rev-parse", "--abbrev-ref", "HEAD");
  git("fetch", "origin", "main");
  const branch = `lessons/${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}`;
  git("switch", "-c", branch, "origin/main");
  let opened = false;
  try {
    const read = await learn();
    if (!read || !git("status", "--porcelain", "docs/lessons")) { console.log("No new lessons: no pull request."); return; }
    const l = (await readLessons())!;
    const spent = l.runs.slice(-Math.ceil(read / GROUP)).reduce((s, r) => s + r.usd, 0);
    git("add", "docs/lessons");
    git("commit", "-m", `Lessons from ${read} review decisions`);
    git("push", "-u", "origin", branch);
    const body = [
      `The learner read ${read} new review decision(s) and updated [LESSONS.md](../blob/${branch}/docs/lessons/LESSONS.md). Cost: $${spent.toFixed(2)}.`,
      "", l.summary, "",
      `Causes: ${l.causes.length} · store notes: ${l.storeNotes.length} · team rules: ${l.teamRules.length} · tagger fixes: ${l.taggerFixes.length} · questions: ${l.questions.length}.`,
      "", "Merging this keeps what was learned. The harvester and tagger changes it proposes are not made by merging: each needs its own pull request.",
      "", "Written by `npm run learn -- --pr` (platform/src/learn.ts).",
    ].join("\n");
    execFileSync("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", `Lessons: ${read} new review decisions`, "--body", body], { cwd: ROOT, stdio: "inherit" });
    opened = true;
  } finally {
    git("switch", back);
    if (!opened) { try { git("branch", "-D", branch); } catch { /* already gone */ } }
  }
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  try { process.loadEnvFile(resolve(ROOT, ".env")); } catch {}
  if (flag("pr")) await learnAsPullRequest();
  else await learn();
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
