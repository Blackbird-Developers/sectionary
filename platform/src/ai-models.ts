// The record of Blimp's model versions (docs/AI.md), in the model's own database in AWS (ai-db.ts): register a
// version, keep its scores, move it from candidate to shadow to live, roll it back, and read what happened.
//
//   candidate   registered: trained from an open model on a snapshot (npm run ai -- export), its weights at
//               an s3:// address where they are kept for good.
//   shadow      it passed the gate (GATE in ai-bench.ts) against the live version, on a snapshot both were
//               scored on. In shadow it looks at new captures beside the live version and decides nothing.
//   live        after SHADOW_DAYS in shadow (sooner only with a reason, which is kept) and only if it still
//               passes. The version live before it is retired. One live version per name.
//   retired     was live. A rollback retires the live version and makes the one live before it live again.
//   rejected    a person turned it down.
// Nothing is deleted: each step is an event, with who took it and why.

import type postgres from "postgres";
import { compareVersions, titleOf, type Status } from "../../web/src/lib/model-versions.ts";
import { compare, issueTable, pct, scoreLine, type Comparison, type Scores } from "./ai-bench.js";
import { textArray } from "./hide-blocks.js";

// How versions are numbered, named and stand is shared with the app's page of versions (web/src/lib/model-versions.ts).
export { compareVersions, titleOf };
export type { Status };

/** Days a version spends in shadow before it may go live. */
export const SHADOW_DAYS = 7;
export const VERSION = /^[0-9]+(\.[0-9]+)*$/;

export type Model = {
  id: string; name: string; version: string; kind: "rules" | "model"; base_model: string | null; artifact: string | null; dataset: string | null;
  status: Status; card: string | null; notes: string | null; made_by: string; created_at: Date; updated_at: Date;
};
export type ModelEvent = { version: string; event: string; made_by: string; note: string | null; at: Date };
export type Refusal = { error: string };
type Q = postgres.ISql;

const day =(at: Date | string) => new Date(at).toISOString().slice(0, 10);
const joined = (...parts: (string | null | undefined)[]) => parts.map((p) => p?.trim()).filter(Boolean).join(" ") || null;

async function modelOf(sql: Q, name: string, version: string): Promise<Model | undefined> {
  return (await sql<Model[]>`SELECT * FROM ai_models WHERE name = ${name} AND version = ${version}`)[0];
}
async function liveOf(sql: Q, name: string): Promise<Model | undefined> {
  return (await sql<Model[]>`SELECT * FROM ai_models WHERE name = ${name} AND status = 'live'`)[0];
}
async function addEvent(sql: Q, modelId: string, event: string, by: string, note: string | null): Promise<void> {
  await sql`INSERT INTO ai_model_events (model_id, event, made_by, note) VALUES (${modelId}, ${event}, ${by}, ${note})`;
}
/** Hold the versions of a name until the transaction ends, so two changes to them do not cross. */
const lock = (sql: Q, name: string) => sql`SELECT id FROM ai_models WHERE name = ${name} FOR UPDATE`;
const missing = (name: string, version: string): Refusal => ({ error: `There is no ${name} ${version}: npm run ai lists the versions.` });

/** Every version of a model, in order. */
export async function versions(sql: Q, name: string): Promise<Model[]> {
  return (await sql<Model[]>`SELECT * FROM ai_models WHERE name = ${name}`).sort((a, b) => compareVersions(a.version, b.version));
}

/** Record a newly trained version as a candidate. Its number must come after every version of the name. */
export async function registerVersion(sql: postgres.Sql, v: {
  name: string; version: string; base: string; artifact: string; dataset: string; by: string; notes?: string | null; card?: string | null;
}): Promise<Model | Refusal> {
  if (!VERSION.test(v.version)) return { error: `"${v.version}" is not a version number: say 1.0, 1.1, 2.0 …` };
  if (!v.base?.trim()) return { error: "Say which open model it was trained from (--base), with its revision." };
  if (!/^s3:\/\/[a-z0-9][a-z0-9.-]*\/\S+$/.test(v.artifact ?? "")) return { error: "Say where its weights are (--artifact): an s3://bucket/path address, where they are kept for good." };
  if (!v.dataset?.trim()) return { error: "Say which snapshot it was trained on (--dataset): the id npm run ai -- export gave." };
  return sql.begin(async (tx): Promise<Model | Refusal> => {
    await lock(tx, v.name);
    const top = (await versions(tx, v.name)).at(-1);
    if (top && compareVersions(v.version, top.version) <= 0) return { error: `${v.name} ${v.version} does not come after ${top.version}: a new version takes a higher number.` };
    const [m] = await tx<Model[]>`INSERT INTO ai_models (name, version, kind, base_model, artifact, dataset, notes, card, made_by)
      VALUES (${v.name}, ${v.version}, 'model', ${v.base.trim()}, ${v.artifact}, ${v.dataset.trim()}, ${v.notes?.trim() || null}, ${v.card?.trim() || null}, ${v.by})
      RETURNING *`;
    await addEvent(tx, m.id, "registered", v.by, `Trained from ${m.base_model} on snapshot ${m.dataset}. Weights: ${m.artifact}.`);
    return m;
  });
}

/** Keep a version's scores on a snapshot (again: the newest replace them). */
export async function saveBenchmark(sql: postgres.Sql, o: {
  name: string; version: string; dataset: string; scores: Scores; wrong: string[]; by: string;
}): Promise<Model | Refusal> {
  const m = await modelOf(sql, o.name, o.version);
  if (!m) return missing(o.name, o.version);
  await sql.begin(async (tx) => {
    await tx`INSERT INTO ai_benchmarks (model_id, dataset, scores, wrong, made_by)
      VALUES (${m.id}, ${o.dataset}, ${tx.json(o.scores as never)}, ${textArray(o.wrong)}::text[], ${o.by})
      ON CONFLICT (model_id, dataset) DO UPDATE SET scores = EXCLUDED.scores, wrong = EXCLUDED.wrong, made_by = EXCLUDED.made_by, updated_at = now()`;
    await addEvent(tx, m.id, "benchmarked", o.by, `On snapshot ${o.dataset}: ${scoreLine(o.scores)}.`);
  });
  return m;
}

export type Gate = { dataset: string; live: Model; comparison: Comparison };

/** A version against the live one on the newest snapshot both were scored on. */
export async function gateFor(sql: Q, m: Model): Promise<Gate | Refusal> {
  const live = await liveOf(sql, m.name);
  if (!live) return { error: `No version of ${m.name} is live to compare it with.` };
  if (live.id === m.id) return { error: `${titleOf(m)} is the live version.` };
  const [pair] = await sql<{ dataset: string; candidate: Scores; candidate_wrong: string[]; live: Scores; live_wrong: string[] }[]>`
    SELECT c.dataset, c.scores AS candidate, c.wrong AS candidate_wrong, l.scores AS live, l.wrong AS live_wrong
    FROM ai_benchmarks c JOIN ai_benchmarks l ON l.dataset = c.dataset AND l.model_id = ${live.id}
    WHERE c.model_id = ${m.id}
    ORDER BY greatest(c.updated_at, l.updated_at) DESC LIMIT 1`;
  if (!pair) {
    return { error: `${titleOf(m)} and the live version, ${live.version}, have not been scored on the same snapshot. Score both on one: npm run ai -- ${live.kind === "rules" ? "rules <snapshot>" : `bench <snapshot> <predictions> --version ${live.version}`}, and npm run ai -- bench <snapshot> <predictions> --version ${m.version}.` };
  }
  return { dataset: pair.dataset, live, comparison: compare({ scores: pair.candidate, wrong: pair.candidate_wrong }, { scores: pair.live, wrong: pair.live_wrong }) };
}

/** The gate's answer in a line, for the history. */
export const gateLine = (g: Gate) =>
  `On snapshot ${g.dataset} it agrees with people on ${pct(g.comparison.agreement.candidate)} of the items, ${titleOf(g.live)} on ${pct(g.comparison.agreement.live)}; ` +
  `it gets ${g.comparison.fixed.length} right that ${titleOf(g.live)} got wrong, and ${g.comparison.broken.length} wrong that it got right` +
  `${g.comparison.better.length ? `; better at ${g.comparison.better.join(", ")}` : ""}${g.comparison.worse.length ? `; worse at ${g.comparison.worse.join(", ")}` : ""}.`;

/**
 * Move a version on: a candidate into shadow, or a version in shadow live. Both need the gate passed
 * against the version live now; live also needs SHADOW_DAYS in shadow, or `early`, the reason for going
 * sooner. Going live retires the version that was.
 */
export async function promote(sql: postgres.Sql, o: {
  name: string; version: string; to: "shadow" | "live"; by: string; note?: string | null; early?: string | null; now?: Date;
}): Promise<{ model: Model; gate: Gate; retired?: Model } | Refusal> {
  return sql.begin(async (tx): Promise<{ model: Model; gate: Gate; retired?: Model } | Refusal> => {
    await lock(tx, o.name);
    const m = await modelOf(tx, o.name, o.version);
    if (!m) return missing(o.name, o.version);
    if (o.to === "shadow" && m.status !== "candidate") return { error: `${titleOf(m)} is ${m.status}: only a candidate goes into shadow.` };
    if (o.to === "live" && m.status !== "shadow") return { error: `${titleOf(m)} is ${m.status}: a version goes live from shadow (npm run ai -- promote ${m.version} --to shadow first).` };
    const gate = await gateFor(tx, m);
    if ("error" in gate) return gate;
    if (!gate.comparison.pass) return { error: `${titleOf(m)} does not pass the gate on snapshot ${gate.dataset} against ${titleOf(gate.live)}:\n  ${gate.comparison.reasons.join("\n  ")}` };
    if (o.to === "shadow") {
      const [model] = await tx<Model[]>`UPDATE ai_models SET status = 'shadow', updated_at = now() WHERE id = ${m.id} RETURNING *`;
      await addEvent(tx, m.id, "shadow", o.by, joined(gateLine(gate), o.note));
      return { model, gate };
    }
    const [since] = await tx<{ at: Date }[]>`SELECT at FROM ai_model_events WHERE model_id = ${m.id} AND event = 'shadow' ORDER BY seq DESC LIMIT 1`;
    const days = since ? ((o.now ?? new Date()).getTime() - new Date(since.at).getTime()) / 86_400_000 : 0;
    const early = days < SHADOW_DAYS;
    if (early && !o.early?.trim()) {
      return { error: `${titleOf(m)} has been in shadow for ${days.toFixed(1)} days: it goes live after ${SHADOW_DAYS}, or sooner with --early "<why>".` };
    }
    const [retired] = await tx<Model[]>`UPDATE ai_models SET status = 'retired', updated_at = now() WHERE id = ${gate.live.id} RETURNING *`;
    await addEvent(tx, retired.id, "retired", o.by, `Replaced by ${titleOf(m)}.`);
    const [model] = await tx<Model[]>`UPDATE ai_models SET status = 'live', updated_at = now() WHERE id = ${m.id} RETURNING *`;
    await addEvent(tx, m.id, "live", o.by, joined(gateLine(gate), early ? `Live after ${days.toFixed(1)} days in shadow: ${o.early!.trim()}` : null, o.note));
    return { model, gate, retired };
  });
}

/**
 * Take the live version back: it is retired, and the version live before it is live again (or `to`,
 * any version that was live once). The version before is the one live most recently, unless its own
 * time live ended in a rollback.
 */
export async function rollback(sql: postgres.Sql, o: { name: string; by: string; note: string; to?: string | null }): Promise<{ from: Model; to: Model } | Refusal> {
  if (!o.note?.trim()) return { error: "Say why (--note): a rollback is kept with its reason." };
  return sql.begin(async (tx): Promise<{ from: Model; to: Model } | Refusal> => {
    await lock(tx, o.name);
    const live = await liveOf(tx, o.name);
    if (!live) return { error: `No version of ${o.name} is live.` };
    const [target] = o.to
      ? await tx<Model[]>`SELECT * FROM ai_models WHERE name = ${o.name} AND version = ${o.to}`
      : await tx<Model[]>`SELECT m.* FROM ai_models m
          JOIN LATERAL (SELECT max(seq) AS seq FROM ai_model_events WHERE model_id = m.id AND event = 'live') l ON l.seq IS NOT NULL
          WHERE m.name = ${o.name} AND m.id <> ${live.id} AND m.status = 'retired'
            AND NOT EXISTS (SELECT 1 FROM ai_model_events r WHERE r.model_id = m.id AND r.event = 'rolled-back' AND r.seq > l.seq)
          ORDER BY l.seq DESC LIMIT 1`;
    if (!target) return o.to ? missing(o.name, o.to) : { error: `Nothing was live before ${titleOf(live)}: there is nothing to go back to.` };
    if (target.id === live.id) return { error: `${titleOf(target)} is the live version.` };
    const [wasLive] = await tx`SELECT 1 FROM ai_model_events WHERE model_id = ${target.id} AND event = 'live' LIMIT 1`;
    if (target.status !== "retired" || !wasLive) {
      return { error: `${titleOf(target)} was never live (it is ${target.status}): a rollback goes back to a version that was. A new version goes live through shadow.` };
    }
    const [from] = await tx<Model[]>`UPDATE ai_models SET status = 'retired', updated_at = now() WHERE id = ${live.id} RETURNING *`;
    await addEvent(tx, live.id, "rolled-back", o.by, o.note.trim());
    const [to] = await tx<Model[]>`UPDATE ai_models SET status = 'live', updated_at = now() WHERE id = ${target.id} RETURNING *`;
    await addEvent(tx, target.id, "live", o.by, `Back by a rollback from ${titleOf(live)}: ${o.note.trim()}`);
    return { from, to };
  });
}

/** Turn down a candidate or a version in shadow. A live version is rolled back instead. */
export async function reject(sql: postgres.Sql, o: { name: string; version: string; by: string; note: string }): Promise<Model | Refusal> {
  if (!o.note?.trim()) return { error: "Say why (--note): it is kept with the version." };
  return sql.begin(async (tx): Promise<Model | Refusal> => {
    await lock(tx, o.name);
    const m = await modelOf(tx, o.name, o.version);
    if (!m) return missing(o.name, o.version);
    if (m.status !== "candidate" && m.status !== "shadow") {
      return { error: `${titleOf(m)} is ${m.status}: only a candidate or a version in shadow is turned down.${m.status === "live" ? " A live version is rolled back (npm run ai -- rollback)." : ""}` };
    }
    const [model] = await tx<Model[]>`UPDATE ai_models SET status = 'rejected', updated_at = now() WHERE id = ${m.id} RETURNING *`;
    await addEvent(tx, m.id, "rejected", o.by, o.note.trim());
    return model;
  });
}

/** What happened to a model's versions (or one of them), oldest first. */
export async function history(sql: Q, name: string, version?: string | null): Promise<ModelEvent[]> {
  return sql<ModelEvent[]>`SELECT m.version, e.event, e.made_by, e.note, e.at FROM ai_model_events e JOIN ai_models m ON m.id = e.model_id
    WHERE m.name = ${name} ${version ? sql`AND m.version = ${version}` : sql``}
    ORDER BY e.seq`;
}

export type BenchmarkRow = { dataset: string; scores: Scores; made_by: string; updated_at: Date };

/** A version's scores on each snapshot it was scored on, newest first. */
export async function benchmarksOf(sql: Q, modelId: string): Promise<BenchmarkRow[]> {
  return sql<BenchmarkRow[]>`SELECT dataset, scores, made_by, updated_at FROM ai_benchmarks WHERE model_id = ${modelId} ORDER BY updated_at DESC`;
}

/** A version's model card, in markdown: what it is, what it was trained on, its release notes, scores and history. */
export function cardText(m: Model, benches: BenchmarkRow[], events: ModelEvent[]): string {
  const facts = m.kind === "rules"
    ? ["Kind: rules, not a trained model."]
    : [`Kind: trained model.`, `Trained from: ${m.base_model}`, `Training data: snapshot ${m.dataset}`, `Weights: ${m.artifact}`];
  return [
    `# ${titleOf(m)}`,
    "",
    `Status: ${m.status}. Registered ${day(m.created_at)} by ${m.made_by}.`,
    ...facts.map((f) => `${f}  `),
    "",
    m.card?.trim() || "No card written yet: what it is, what it learned from, what it is for and what it is not for.",
    "",
    "## Release notes",
    "",
    m.notes?.trim() || "None.",
    "",
    "## Scores",
    "",
    ...(benches.length
      ? benches.flatMap((b) => [`### Snapshot ${b.dataset} (${day(b.updated_at)}, by ${b.made_by})`, "", `It ${scoreLine(b.scores)}.`, "", issueTable(b.scores), ""])
      : ["Not scored yet.", ""]),
    "## History",
    "",
    ...events.map((e) => `- ${day(e.at)} ${e.event} by ${e.made_by}${e.note ? `: ${e.note}` : ""}`),
    "",
  ].join("\n");
}

/** A version's model card (cardText), from the database. */
export async function modelCard(sql: Q, name: string, version: string): Promise<string | Refusal> {
  const m = await modelOf(sql, name, version);
  if (!m) return missing(name, version);
  return cardText(m, await benchmarksOf(sql, m.id), await history(sql, name, version));
}
