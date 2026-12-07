// The A/B tests report (A/B test tracking brief, AB-05): the numbers the screens wait on. How many
// stores load a testing tool we can read, how many are testing at a time, how many turn the crawler
// away, and which tools are worth a reader next (order of work, step 4). Write them down before work
// on the screens starts.
//
//   npm run ab-report                  the numbers, from each store's latest pass
//   npm run ab-report -- --stores      and each store testing now, test by test
//   npm run ab-report -- --json        the numbers alone, as JSON
//
// It reads what the importer stored (npm run ab-import). It is for staff: it counts and describes the
// test types no screen shows (price, shipping, offer), marked so, and never prints a configuration or
// a tool's ids. Environment: DATABASE_URL (platform/.env).

import { resolve } from "node:path";
import postgres from "postgres";
import type { AbExperiment, AbToolName } from "../../web/src/contracts/ab-tests.ts";
import { describeExperiment, HELD_BACK, TOOL_NAMES } from "../../src/ab-describe.ts";

/** A failed pass that is the store's server turning the crawler away, not something breaking. */
export const TURNED_AWAY = /^(page|script) answered (401|403|423|429)$/;

export type AbNumbers = {
  /** Stores with at least one pass, and the days the passes span (UTC). */
  passes: { stores: number; first: string | null; last: string | null };
  /** Library stores (at least one capture users can see), and how many of them have had a pass. */
  library: { stores: number; passed: number };
  /** Each store's latest pass, by what it found. */
  latest: { read: number; testing: number; nothingLive: number; notRead: number; noTool: number; refused: number; failed: number; turnedAway: number };
  /** The reasons behind the latest passes that did not read a configuration, with how many stores each. */
  reasons: { notRead: Record<string, number>; refused: Record<string, number>; failed: Record<string, number> };
  /** Testing tools found on each store's latest page, and on how many of those the configuration was read. */
  tools: Record<string, { seen: number; read: number }>;
  /** Experiments as they stand. Durations are first seen to last seen, in days. */
  experiments: {
    live: number; liveStores: number; byType: Record<string, number>; heldBack: number; preview: number;
    namedOnly: number; namedOnlyStores: number; ended: number; endedMedianDays: number | null; endedLongestDays: number | null;
  };
};

export type TestingStore = { host: string; tool: AbToolName; since: Date; experiments: AbExperiment[] };

const tally = (values: string[]) => {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
};

export async function abNumbers(sql: postgres.Sql): Promise<AbNumbers> {
  const [span] = await sql`SELECT count(DISTINCT host)::int AS stores,
      to_char(min(observed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS first, to_char(max(observed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last
    FROM ab_observations`;
  const [library] = await sql`SELECT count(*)::int AS stores,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ab_observations o WHERE o.host = regexp_replace(lower(s.host), '^www\\.', '')))::int AS passed
    FROM sites s WHERE EXISTS (SELECT 1 FROM pages p WHERE p.site_id = s.id AND p.live_capture_id IS NOT NULL)`;
  const latest = await sql`SELECT DISTINCT ON (host) host, status, reason, tools_seen, tool, live_count
    FROM ab_observations ORDER BY host, observed_at DESC`;
  const of = (status: string) => latest.filter((o) => o.status === status);
  const read = of("ok");
  const failed = of("error");
  const reasons = (rows: readonly postgres.Row[]) => tally(rows.map((o) => String(o.reason ?? "no reason given")));

  const tools: AbNumbers["tools"] = {};
  for (const o of latest) for (const t of (o.tools_seen as string[]) ?? []) {
    tools[t] ??= { seen: 0, read: 0 };
    tools[t].seen++;
    if (o.status === "ok" && o.tool === t) tools[t].read++;
  }

  const byType = await sql`SELECT type, count(*)::int AS n FROM ab_experiments WHERE status = 'live' GROUP BY type ORDER BY n DESC, type`;
  const [e] = await sql`SELECT count(*) FILTER (WHERE status = 'live')::int AS live, count(DISTINCT host) FILTER (WHERE status = 'live')::int AS live_stores,
      count(*) FILTER (WHERE status = 'preview')::int AS preview,
      count(*) FILTER (WHERE status = 'paused-or-unknown')::int AS named_only, count(DISTINCT host) FILTER (WHERE status = 'paused-or-unknown')::int AS named_only_stores,
      count(*) FILTER (WHERE status = 'ended')::int AS ended,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY (extract(epoch FROM last_seen_at - first_seen_at) / 86400)::float8) FILTER (WHERE status = 'ended') AS median_days,
      max((extract(epoch FROM last_seen_at - first_seen_at) / 86400)::float8) FILTER (WHERE status = 'ended') AS longest_days
    FROM ab_experiments`;
  const types = Object.fromEntries(byType.map((t) => [String(t.type), Number(t.n)]));

  return {
    passes: { stores: span.stores, first: span.first, last: span.last },
    library: { stores: library.stores, passed: library.passed },
    latest: {
      read: read.length, testing: read.filter((o) => o.live_count > 0).length, nothingLive: read.filter((o) => !(o.live_count > 0)).length,
      notRead: of("unreadable").length, noTool: of("no-tool").length, refused: of("refused").length,
      failed: failed.length, turnedAway: failed.filter((o) => TURNED_AWAY.test(String(o.reason))).length,
    },
    reasons: { notRead: reasons(of("unreadable")), refused: reasons(of("refused")), failed: reasons(failed) },
    tools: Object.fromEntries(Object.entries(tools).sort((a, b) => b[1].seen - a[1].seen || a[0].localeCompare(b[0]))),
    experiments: {
      live: e.live, liveStores: e.live_stores, byType: types, heldBack: Object.entries(types).filter(([t]) => HELD_BACK.has(t as never)).reduce((n, [, c]) => n + c, 0),
      preview: e.preview, namedOnly: e.named_only, namedOnlyStores: e.named_only_stores, ended: e.ended,
      endedMedianDays: e.median_days === null ? null : Number(e.median_days), endedLongestDays: e.longest_days === null ? null : Number(e.longest_days),
    },
  };
}

/** The experiments live or in preview now, store by store, with the variations seen in their latest pass. */
export async function testingNow(sql: postgres.Sql): Promise<TestingStore[]> {
  const rows = await sql`SELECT e.host, e.tool, e.tool_id, e.name, e.type, e.tool_type, e.pages, e.audience, e.status, e.first_seen_at,
      coalesce(json_agg(json_build_object('id', v.tool_id, 'name', v.name, 'control', v.control, 'share', v.share, 'changes', v.changes)
        ORDER BY v.control DESC, v.name) FILTER (WHERE v.id IS NOT NULL AND v.last_seen_at = e.last_seen_at), '[]') AS variations
    FROM ab_experiments e LEFT JOIN ab_variations v ON v.experiment_id = e.id
    WHERE e.status IN ('live', 'preview')
    GROUP BY e.id ORDER BY e.host, e.status, e.first_seen_at, e.name`;
  const stores = new Map<string, TestingStore>();
  for (const r of rows) {
    const store = stores.get(r.host) ?? { host: String(r.host), tool: r.tool as AbToolName, since: r.first_seen_at as Date, experiments: [] };
    if (r.first_seen_at < store.since) store.since = r.first_seen_at;
    store.experiments.push({
      id: String(r.tool_id), name: r.name, type: r.type, toolType: r.tool_type, preview: r.status === "preview",
      pages: r.pages, audience: r.audience, variations: r.variations,
    });
    stores.set(store.host, store);
  }
  return [...stores.values()];
}

const days = (d: number | null) => (d === null ? "-" : `${d.toFixed(d < 10 ? 1 : 0)} day(s)`);
const counts = (r: Record<string, number>) => Object.entries(r).map(([k, n]) => `${k} ${n}`).join(", ");

/** The report as lines of text. `stores` adds the list of stores testing now. */
export function reportLines(n: AbNumbers, stores: TestingStore[] | null): string[] {
  const out: string[] = [];
  const row = (count: number, what: string, more = "") => out.push(`  ${String(count).padStart(5)}  ${what.padEnd(24)}${more}`.trimEnd());
  const why = (r: Record<string, number>, max = 8) => {
    const entries = Object.entries(r);
    for (const [reason, count] of entries.slice(0, max)) out.push(`  ${"".padStart(5)}    ${String(count).padStart(5)}  ${reason}`);
    if (entries.length > max) out.push(`  ${"".padStart(5)}           and ${entries.length - max} other reason(s)`);
  };

  out.push(`A/B tests: what the tests pass found (staff only)`, "");
  if (!n.passes.stores) {
    out.push("No passes imported yet: npm run ab-pass in the repository root, then npm run ab-import here.");
    return out;
  }
  out.push(`Passes   ${n.passes.stores} store(s), ${n.passes.first === n.passes.last ? `on ${n.passes.first}` : `from ${n.passes.first} to ${n.passes.last}`}`);
  out.push(`Library  ${n.library.stores} store(s) with a capture users can see, ${n.library.passed} of them passed`, "");

  out.push("Each store's latest pass");
  const l = n.latest;
  row(l.read, "tool read", `${l.testing} testing now, ${l.nothingLive} with nothing live`);
  row(l.notRead, "tool seen, not read");
  why(n.reasons.notRead);
  row(l.noTool, "no testing tool found", "never \"runs no tests\": server-side tests are invisible to us");
  row(l.refused, "refused by our rules", "robots.txt and the like: not visited");
  why(n.reasons.refused);
  row(l.failed, "failed", l.turnedAway ? `${l.turnedAway} turned away (answered 401, 403, 423 or 429)` : "");
  why(n.reasons.failed);
  out.push("");

  out.push("Testing tools on the page (latest pass)");
  const tools = Object.entries(n.tools);
  if (!tools.length) out.push("  none seen");
  for (const [tool, t] of tools) out.push(`  ${String(t.seen).padStart(5)}  ${(TOOL_NAMES[tool as AbToolName] ?? tool).padEnd(24)}${t.read ? `configuration read on ${t.read}` : "not read (no reader yet)"}`);
  out.push("");

  const e = n.experiments;
  out.push("Experiments");
  row(e.live, "live", e.live ? `on ${e.liveStores} store(s): ${counts(e.byType)}` : "");
  row(e.heldBack, "held back", "live price, shipping and offer tests: recorded, never shown");
  row(e.preview, "in preview");
  row(e.ended, "ended", e.ended ? `ran ${days(e.endedMedianDays)} at the median, ${days(e.endedLongestDays)} at the longest` : "");
  row(e.namedOnly, "named only", e.namedOnly ? `on ${e.namedOnlyStores} store(s): paused, finished or never started; nothing runs them` : "");

  if (stores) {
    out.push("", "Testing now");
    if (!stores.length) out.push("  none");
    for (const s of stores) {
      out.push(`  ${s.host}  ${TOOL_NAMES[s.tool] ?? s.tool}, seen since ${s.since.toISOString().slice(0, 10)}`);
      for (const x of s.experiments) out.push(...describeExperiment(x).map((line) => `    ${line}`));
    }
  }
  return out;
}

async function main() {
  try { process.loadEnvFile(resolve(import.meta.dirname, "../.env")); } catch {}
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required (set it in platform/.env)");
  const args = process.argv.slice(2);
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const [{ ready }] = await sql`SELECT to_regclass('public.ab_observations') IS NOT NULL AS ready`;
    if (!ready) throw new Error("Migration 0033 (A/B tests) is not applied to this database: run `npm run db:migrate` first.");
    const numbers = await abNumbers(sql);
    if (args.includes("--json")) console.log(JSON.stringify(numbers, null, 2));
    else console.log(reportLines(numbers, args.includes("--stores") ? await testingNow(sql) : null).join("\n"));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
