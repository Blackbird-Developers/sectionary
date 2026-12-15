// Hide blocks from the Blocks page (migration 0019): they stay on their store's page in Sites; nothing is deleted.
//
//   npm run hide-blocks -- --from <answers.jsonl> [--except <file>] [--apply]
//       Hide every block a review answered "hide" for. answers.jsonl has one JSON object a line:
//       {"id": "<block uuid>", "action": "keep" | "hide" | "retake", "issue": "...", "score": 1-5, "reason": "..."}
//       (the 26 Nov 2026 Haiku review writes exactly this). --except names a file whose block ids are left alone:
//       any text with uuids in it, such as the review sheet's "Copy my ticks" output.
//   npm run hide-blocks -- --unhide <file> [--apply]
//       Bring back every block whose id is in the file.
//   npm run hide-blocks -- --open [--apply]
//       Hide every block with a hide review still open in block_reviews (a flag nobody has decided), the same
//       way: the table holds answers in the shape of the file. Not the flags the capture rules made
//       (rule-flags.ts): a rule's suspicion is decided by a person in the queue, never hidden in bulk.
//   npm run hide-blocks -- --status
//       How many blocks are hidden, by issue, and by who (people in the app, agents, this script); and how many
//       flags and page retakes wait, how long the oldest has waited, and how many the capture rules flagged.
//
// Without --apply nothing is written: it says what would change. With --apply it writes, then rebuilds the wall's
// set (wall_shown) so the Blocks page shows the change at once. Environment: DATABASE_URL (platform/.env).
//
// One history (migration 0022): --from --apply also writes each answer as a block_reviews row from an agent
// (--reviewer <name>, default "agent"), next to the reviews people make in the app, and --unhide closes the hide
// reviews it reverses. The rules are the app's (web/src/lib/review-rules.ts): a hide only takes a block off the
// wall, never off its page, and hiding a blank, whole-page or cut-mid-section block opens a page retake. Blocks on
// a home, collection, product or cart page stay in their store's flow: the script says how many of the ones it
// is about to hide are, before it hides them.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import { FLOW_PAGES, hiddenReason, PAGE_ISSUES, RULES_REVIEWER } from "../../web/src/lib/review-rules.js";
import { refreshWall } from "./wall.js";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export interface ReviewAnswer { id: string; action: string; issue?: string; score?: number; reason?: string }
export interface HidePlan { hide: { id: string; reason: string }[]; excepted: number; notHide: number; invalid: number }

/** Review answers from JSONL text. Lines that are not an object with a block id and an action are counted, not thrown. */
export function parseAnswers(text: string): { answers: ReviewAnswer[]; invalid: number } {
  const answers: ReviewAnswer[] = [];
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const a = JSON.parse(line) as Partial<ReviewAnswer>;
      if (typeof a.id === "string" && new RegExp(`^${UUID.source}$`, "i").test(a.id) && typeof a.action === "string") answers.push(a as ReviewAnswer);
      else invalid += 1;
    } catch { invalid += 1; }
  }
  return { answers, invalid };
}

/** Every block id in a piece of text, lower-cased and once each. */
export function idsIn(text: string): Set<string> {
  return new Set((text.match(UUID) ?? []).map((id) => id.toLowerCase()));
}

/** What a hidden block records as its reason: short, and says it came from a review. The app writes the same (hiddenReason). */
export function reasonOf(a: ReviewAnswer): string {
  return hiddenReason(a.issue, a.reason, a.score);
}

/** One answer as its block_reviews row (migration 0022): what the reviewer said, and what was done about it. */
export interface ReviewRow { id: string; action: "keep" | "hide" | "retake"; issue: string | null; score: number | null; reason: string | null; status: "open" | "applied" | "rejected"; note: string | null }

/**
 * The review rows for a file of answers, the last answer for a block winning as in planHides. A
 * hide is "applied" (or "rejected" when --except left the block alone), a keep is "applied", and a
 * retake stays "open" until the crawler brings a new capture. Other actions are not reviews.
 */
export function planReviews(answers: ReviewAnswer[], except: Set<string> = new Set()): ReviewRow[] {
  const last = new Map(answers.map((a) => [a.id.toLowerCase(), a]));
  const rows: ReviewRow[] = [];
  for (const [id, a] of last) {
    if (a.action !== "keep" && a.action !== "hide" && a.action !== "retake") continue;
    const score = typeof a.score === "number" && a.score >= 1 && a.score <= 5 ? Math.round(a.score) : null;
    const left = a.action === "hide" && except.has(id);
    rows.push({
      id, action: a.action, issue: a.issue || null, score, reason: (a.reason ?? "").replace(/\s+/g, " ").trim().slice(0, 2000) || null,
      status: a.action === "retake" ? "open" : left ? "rejected" : "applied",
      note: a.action === "retake" ? null : a.action === "keep" ? "Kept on the wall." : left ? "Left on the wall (--except)." : "Hidden from the wall.",
    });
  }
  return rows;
}

/** Whether hiding a block with this issue should also ask for a retake of its page (the app's rule). */
export const opensRetake = (issue: string | null | undefined) => Boolean(issue && PAGE_ISSUES.includes(issue));

/** The blocks to hide: answered "hide", not in `except`. The last answer for a block wins. */
export function planHides(answers: ReviewAnswer[], except: Set<string> = new Set(), invalid = 0): HidePlan {
  const last = new Map(answers.map((a) => [a.id.toLowerCase(), a]));
  const hide: HidePlan["hide"] = [];
  let excepted = 0, notHide = 0;
  for (const [id, a] of last) {
    if (a.action !== "hide") { notHide += 1; continue; }
    if (except.has(id)) { excepted += 1; continue; }
    hide.push({ id, reason: reasonOf(a) });
  }
  return { hide, excepted, notHide, invalid };
}

/** A uuid[] parameter as a Postgres array literal (cast with ::uuid[]): with prepare: false a fresh pool sends sql.array() wrongly (web/src/server/db.ts, pgArray). */
export const uuidArray = (ids: string[]) => `{${ids.join(",")}}`;
/** A text[] parameter the same way, each value quoted (cast with ::text[]). */
export const textArray = (values: string[]) => `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
/** A text[] or int[] parameter that may hold NULLs: quoted values, and NULL written bare. */
export const nullableArray = (values: (string | number | null)[]) =>
  `{${values.map((v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`)).join(",")}}`;

type Sql = postgres.Sql;
/** True when block_reviews exists: a database before migration 0022 is still served, without the history. */
async function hasReviews(sql: Sql): Promise<boolean> {
  const [{ there }] = await sql`SELECT to_regclass('public.block_reviews') IS NOT NULL AS there`;
  return there === true;
}

const CAPTURE_KEY = (sql: Sql) => sql`jsonb_build_object('host', s.host, 'url', p.url, 'viewport', b.viewport, 'index', b.block_index,
  'top', b.top, 'height', b.height, 'type', coalesce(b.block_type, b.type_hint))`;
const JOINS = (sql: Sql) => sql`blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id JOIN sites s ON s.id = p.site_id`;

/** Write the answers as review rows, once per reviewer, block and action. Returns how many were new. */
async function recordReviews(sql: Sql, rows: ReviewRow[], reviewer: string): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const part = rows.slice(i, i + 1000);
    const res = await sql`INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, issue, score, comment,
        status, resolved_by, resolved_at, resolution_note, applied_blocks)
      SELECT b.id, ${CAPTURE_KEY(sql)}, 'agent', ${reviewer}, a.action, a.issue, a.score, a.reason, a.status,
        CASE WHEN a.status = 'open' THEN NULL ELSE 'hide-blocks' END, CASE WHEN a.status = 'open' THEN NULL ELSE now() END, a.note,
        CASE WHEN a.action = 'hide' AND a.status = 'applied' THEN ARRAY[b.id] ELSE '{}'::uuid[] END
      FROM unnest(${uuidArray(part.map((r) => r.id))}::uuid[], ${textArray(part.map((r) => r.action))}::text[], ${nullableArray(part.map((r) => r.issue))}::text[],
          ${nullableArray(part.map((r) => r.score))}::int[], ${nullableArray(part.map((r) => r.reason))}::text[], ${textArray(part.map((r) => r.status))}::text[],
          ${nullableArray(part.map((r) => r.note))}::text[]) AS a(id, action, issue, score, reason, status, note)
        JOIN ${JOINS(sql)} ON b.id = a.id
      WHERE NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.block_id = b.id AND r.reviewer_label = ${reviewer} AND r.action = a.action)`;
    written += res.count;
  }
  return written;
}

/** A page retake for each page that had a block hidden for a page fault, unless one is already waiting. Returns how many were opened. */
async function openRetakes(sql: Sql, hidden: { id: string; issue: string | null }[], reviewer: string): Promise<number> {
  const faults = hidden.filter((h) => opensRetake(h.issue));
  let opened = 0;
  for (let i = 0; i < faults.length; i += 1000) {
    const part = faults.slice(i, i + 1000);
    const res = await sql`INSERT INTO block_reviews (block_id, capture_key, scope, about, reviewer_kind, reviewer_label, action, issue, comment, status)
      SELECT DISTINCT ON (s.host, p.url) b.id, ${CAPTURE_KEY(sql)}, 'page', 'block', 'agent', ${reviewer}, 'retake', a.issue,
        'Opened automatically: a block hidden as ' || a.issue || ' usually means the page was captured wrongly.', 'open'
      FROM unnest(${uuidArray(part.map((h) => h.id))}::uuid[], ${nullableArray(part.map((h) => h.issue))}::text[]) AS a(id, issue)
        JOIN ${JOINS(sql)} ON b.id = a.id
      WHERE NOT EXISTS (SELECT 1 FROM block_reviews r WHERE r.action = 'retake' AND r.status IN ('open', 'needs_person')
        AND r.capture_key->>'host' = s.host AND r.capture_key->>'url' = p.url)
      ORDER BY s.host, p.url, b.block_index`;
    opened += res.count;
  }
  return opened;
}

/** How many blocks sit on each kind of flow page (home, collection, product, cart), most first. */
export type FlowCount = { type: string; n: number };
/** What to say before hiding blocks that are part of a store's flow (the app's flow-step check, for many at once). Nothing when none are. */
export function flowLine(counts: FlowCount[]): string {
  const on = counts.filter((c) => FLOW_PAGES.includes(c.type) && c.n > 0).sort((a, b) => b.n - a.n);
  const total = on.reduce((n, c) => n + c.n, 0);
  return total ? `${total} of them ${total === 1 ? "is" : "are"} on flow pages (${on.map((c) => `${c.type} ${c.n}`).join(", ")}): they stay on those pages and in their stores' flows. A hide only takes a block off the wall.` : "";
}
async function flowCounts(sql: Sql, ids: string[]): Promise<FlowCount[]> {
  const byType = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 1000) {
    const part = await sql`SELECT p.type, count(*)::int AS n FROM blocks b JOIN captures c ON c.id = b.capture_id JOIN pages p ON p.id = c.page_id
      WHERE b.id = ANY(${uuidArray(ids.slice(i, i + 1000))}::uuid[]) GROUP BY 1`;
    for (const r of part) byType.set(r.type as string, (byType.get(r.type as string) ?? 0) + (r.n as number));
  }
  return [...byType].map(([type, n]) => ({ type, n }));
}

/** "9 days", for how long the oldest review of a pile has waited; nothing when the pile is empty. */
export function waitedLine(oldest: Date | string | null, overdue: number, now = Date.now()): string {
  if (!oldest) return "";
  const days = Math.floor((now - new Date(oldest).getTime()) / 86_400_000);
  return ` (oldest ${days <= 0 ? "under a day" : days === 1 ? "1 day" : `${days} days`}${overdue ? `, ${overdue} over a week` : ""})`;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const apply = args.includes("--apply");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const CHUNK = 1000;
  try {
    if (args.includes("--status")) {
      const rows = await sql`SELECT coalesce(substring(wall_hidden_reason FROM '^review: ([a-z-]+)'), 'other') AS issue, count(*)::int AS n
        FROM blocks WHERE wall_hidden GROUP BY 1 ORDER BY 2 DESC`;
      const total = rows.reduce((t, r) => t + (r.n as number), 0);
      console.log(`${total} blocks hidden from the Blocks page${rows.length ? `: ${rows.map((r) => `${r.issue} ${r.n}`).join(", ")}` : ""}`);
      if (await hasReviews(sql)) {
        // People and agents together: who each hidden block's review came from (migration 0022).
        // One pass over the hides in force, joined once: asking per hidden block is thousands of scans of block_reviews.
        const who = await sql`SELECT coalesce(v.kind, 'no review') AS kind, count(*)::int AS n FROM blocks b
          LEFT JOIN (SELECT DISTINCT ON (x) x AS id, r.reviewer_kind AS kind FROM block_reviews r CROSS JOIN LATERAL unnest(r.applied_blocks) x
            WHERE r.action = 'hide' AND r.status = 'applied' ORDER BY x, r.created_at DESC) v ON v.id = b.id
          WHERE b.wall_hidden GROUP BY 1 ORDER BY 2 DESC`;
        const name: Record<string, string> = { person: "by people", agent: "by agents", "no review": "with no review on record" };
        if (who.length) console.log(`  ${who.map((r) => `${r.n} ${name[r.kind as string] ?? r.kind}`).join(", ")}`);
        // Size and age of what waits: a pile nobody works is how fresh content stops reaching the wall.
        // A retake waiting for a person (its page's retakes did not fix it, migration 0030, or an agent passed it on) is not the crawler's.
        const [waiting] = await sql`SELECT count(*) FILTER (WHERE action <> 'retake')::int AS flags, count(*) FILTER (WHERE action = 'retake' AND status = 'open')::int AS retakes,
            min(created_at) FILTER (WHERE action <> 'retake') AS oldest_flag, min(created_at) FILTER (WHERE action = 'retake' AND status = 'open') AS oldest_retake,
            count(*) FILTER (WHERE action <> 'retake' AND created_at < now() - interval '7 days')::int AS late_flags,
            count(*) FILTER (WHERE action = 'retake' AND status = 'open' AND created_at < now() - interval '7 days')::int AS late_retakes,
            count(*) FILTER (WHERE action = 'retake' AND status = 'needs_person')::int AS retakes_for_people,
            count(*) FILTER (WHERE action <> 'retake' AND reviewer_label = ${RULES_REVIEWER})::int AS by_rules
          FROM block_reviews WHERE status IN ('open', 'needs_person')`;
        console.log(`  ${waiting.flags} flags waiting for a decision${waitedLine(waiting.oldest_flag, waiting.late_flags)}${waiting.by_rules ? `, ${waiting.by_rules} of them from the capture rules` : ""}`
          + `, ${waiting.retakes} page retakes waiting for the crawler${waitedLine(waiting.oldest_retake, waiting.late_retakes)}`
          + (waiting.retakes_for_people ? `, ${waiting.retakes_for_people} waiting for a person in the review queue` : ""));
      }
      return;
    }

    if (args.includes("--open")) {
      if (!(await hasReviews(sql))) throw new Error("block_reviews does not exist yet: apply migration 0022 (npm run db:migrate)");
      const waiting = await sql`SELECT r.id, r.block_id, r.issue, r.comment, r.score, r.reviewer_label FROM block_reviews r JOIN blocks b ON b.id = r.block_id
        WHERE r.status = 'open' AND r.action = 'hide' AND NOT b.wall_hidden ORDER BY r.created_at`;
      // The capture rules flag and hide nothing: their flags stay for a person, whatever this is asked to apply.
      const open = waiting.filter((r) => r.reviewer_label !== RULES_REVIEWER);
      const byRules = waiting.length - open.length;
      console.log(`${open.length} open hide reviews on blocks still on the wall${byRules ? ` · ${byRules} more are flags from the capture rules, left for a person to decide in the queue` : ""}${apply ? "" : " · dry run, nothing changed (add --apply)"}`);
      const inFlows = flowLine(await flowCounts(sql, open.map((r) => r.block_id as string)));
      if (inFlows) console.log(inFlows);
      if (!apply || !open.length) return;
      for (const r of open) {
        await sql.begin(async (tx) => {
          await tx`UPDATE blocks SET wall_hidden = true, wall_hidden_reason = ${hiddenReason(r.issue, r.comment, r.score)}, wall_hidden_at = now() WHERE id = ${r.block_id} AND NOT wall_hidden`;
          await tx`UPDATE block_reviews SET status = 'applied', resolved_by = 'hide-blocks', resolved_at = now(), resolution_note = 'Hidden from the wall.',
            applied_blocks = ARRAY[${r.block_id}::uuid], updated_at = now() WHERE id = ${r.id}`;
        });
      }
      const retakes = await openRetakes(sql, open.map((r) => ({ id: r.block_id as string, issue: (r.issue as string | null) ?? null })), "hide-blocks");
      console.log(`Hid ${open.length} blocks from the Blocks page (they stay on their store's page).${retakes ? ` Opened ${retakes} page retakes.` : ""}`);
      await refreshWall(sql);
      return;
    }

    const unhideFile = option("unhide");
    if (unhideFile) {
      const ids = [...idsIn(await readFile(unhideFile, "utf8"))];
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM blocks WHERE id = ANY(${uuidArray(ids)}::uuid[]) AND wall_hidden`;
      console.log(`${ids.length} ids in ${unhideFile} · ${n} of them hidden now${apply ? "" : " · dry run, nothing changed (add --apply)"}`);
      if (!apply) return;
      let changed = 0;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const part = ids.slice(i, i + CHUNK);
        const res = await sql`UPDATE blocks SET wall_hidden = false, wall_hidden_reason = NULL, wall_hidden_at = NULL
          WHERE id = ANY(${uuidArray(part)}::uuid[]) AND wall_hidden`;
        changed += res.count;
      }
      console.log(`Brought back ${changed} blocks.`);
      if (changed && await hasReviews(sql)) {
        // The hide reviews with nothing left hidden are closed, saying how.
        for (let i = 0; i < ids.length; i += CHUNK) {
          await sql`UPDATE block_reviews r SET status = 'rejected', resolution_note = concat_ws(' ', r.resolution_note, 'Brought back by hide-blocks --unhide.'), updated_at = now()
            WHERE r.action = 'hide' AND r.status = 'applied' AND r.applied_blocks && ${uuidArray(ids.slice(i, i + CHUNK))}::uuid[]
              AND NOT EXISTS (SELECT 1 FROM blocks x WHERE x.id = ANY(r.applied_blocks) AND x.wall_hidden)`;
        }
      }
      await refreshWall(sql);
      return;
    }

    const from = option("from");
    if (!from) throw new Error("say what to hide: --from <answers.jsonl> (or --open, --unhide <file>, or --status)");
    const { answers, invalid } = parseAnswers(await readFile(from, "utf8"));
    const exceptFile = option("except");
    const except = exceptFile ? idsIn(await readFile(exceptFile, "utf8")) : new Set<string>();
    const plan = planHides(answers, except, invalid);
    const ids = plan.hide.map((h) => h.id);
    let found = 0, already = 0;
    for (let i = 0; i < ids.length; i += CHUNK) {
      const [r] = await sql`SELECT count(*)::int AS found, count(*) FILTER (WHERE wall_hidden)::int AS already
        FROM blocks WHERE id = ANY(${uuidArray(ids.slice(i, i + CHUNK))}::uuid[])`;
      found += r.found; already += r.already;
    }
    console.log([
      `${answers.length} answers in ${from}${invalid ? ` (${invalid} unreadable lines)` : ""}`,
      `${plan.hide.length} to hide`, `${plan.notHide} keep or retake`, plan.excepted ? `${plan.excepted} left alone (--except)` : "",
      `${found} of the ${plan.hide.length} exist`, already ? `${already} already hidden` : "",
    ].filter(Boolean).join(" · "));
    const inFlows = flowLine(await flowCounts(sql, ids));
    if (inFlows) console.log(inFlows);
    if (!apply) { console.log("Dry run: nothing changed. Add --apply to hide them."); return; }
    let changed = 0;
    for (let i = 0; i < plan.hide.length; i += CHUNK) {
      const part = plan.hide.slice(i, i + CHUNK);
      const res = await sql`UPDATE blocks b SET wall_hidden = true, wall_hidden_reason = h.reason, wall_hidden_at = now()
        FROM unnest(${uuidArray(part.map((h) => h.id))}::uuid[], ${textArray(part.map((h) => h.reason))}::text[]) AS h(id, reason)
        WHERE b.id = h.id AND NOT b.wall_hidden`;
      changed += res.count;
    }
    console.log(`Hid ${changed} blocks from the Blocks page (they stay on their store's page).`);
    if (await hasReviews(sql)) {
      const reviewer = option("reviewer") ?? "agent";
      const written = await recordReviews(sql, planReviews(answers, except), reviewer);
      const byId = new Map(answers.map((a) => [a.id.toLowerCase(), a]));
      const retakes = await openRetakes(sql, plan.hide.map((h) => ({ id: h.id, issue: byId.get(h.id)?.issue ?? null })), reviewer);
      console.log(`Recorded ${written} reviews from "${reviewer}" in block_reviews.${retakes ? ` Opened ${retakes} page retakes.` : ""}`);
    }
    await refreshWall(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
