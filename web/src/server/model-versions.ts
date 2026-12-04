// The staff page of Blimp's model versions (/review/model, docs/AI.md) reads the model's own database in AWS
// (platform/ai-db/): each version, its scores on each snapshot, and everything that happened to it. npm run ai writes
// them; the app only reads. It reads as blimp_ai_reader, which may only SELECT, and in read-only transactions, so it
// could not write even with another login.
//
// Environment: AI_DATABASE_URL, the blimp_ai_reader login. Without it the page says the app is not connected. The database
// is inside the AWS account's network: the app's ECS tasks reach it, Vercel and a laptop do not.
//
// platform/src/ai.test.ts writes versions with npm run ai's own code and reads them back through here: relative imports only.

import postgres from "postgres";
import { compareVersions, type Scores, type Status } from "../lib/model-versions.ts";
import { needsTls } from "./db.ts";

declare global { var blimpAiSql: ReturnType<typeof postgres> | undefined; }

/** The model's database, or null when the app has no AI_DATABASE_URL. A small pool, kept across reloads as database() keeps its own. */
export function aiDatabase(): postgres.Sql | null {
  const url = process.env.AI_DATABASE_URL?.trim();
  if (!url) return null;
  return globalThis.blimpAiSql ??= postgres(url, { max: 2, prepare: false, idle_timeout: 20, connect_timeout: 10, ...(needsTls(url) && { ssl: "require" as const }) });
}

/** A version, as ai_models keeps it. */
export type Version = {
  id: string; name: string; version: string; kind: "rules" | "model"; status: Status;
  base_model: string | null; artifact: string | null; dataset: string | null; card: string | null; notes: string | null;
  made_by: string; created_at: Date; updated_at: Date;
};
/** A version's scores on one snapshot's test items (ai_benchmarks): first scored at created_at, last at updated_at. */
export type Scored = { model_id: string; dataset: string; scores: Scores; made_by: string; created_at: Date; updated_at: Date };
/** One thing that happened to a version (ai_model_events). */
export type Happened = { model_id: string; version: string; event: string; made_by: string; note: string | null; at: Date };

/** What /review/model shows of one model. */
export type Overview = {
  name: string;
  /** The newest version first. */
  versions: Version[];
  live: Version | null;
  /** The snapshots its versions were scored on, the newest first (by when the first was scored on it), and how many were. */
  snapshots: { dataset: string; at: Date; versions: number }[];
  /** The snapshot the scores are shown on: the one asked for when the model has it, or the newest. Null before any scores. */
  snapshot: string | null;
  /** The scores on that snapshot, the newest version first, and the versions that were not scored on it. */
  scored: { version: Version; scores: Scores; made_by: string; at: Date }[];
  unscored: Version[];
  /** What happened to its versions lately, the newest first. */
  recent: Happened[];
};

/** How much of what happened the overview shows, per model. */
export const RECENT = 12;

/**
 * Each model's overview, in the order of their names, from its rows: every version and score, and what happened (the
 * newest first, RECENT per model at most). The page's half that needs no database.
 */
export function overviews(rows: { versions: Version[]; scored: Scored[]; happened: Happened[] }, snapshot?: string | null): Overview[] {
  return [...new Set(rows.versions.map((v) => v.name))].sort().map((name) => {
    const versions = rows.versions.filter((v) => v.name === name).sort((a, b) => compareVersions(b.version, a.version));
    const ids = new Set(versions.map((v) => v.id));
    const scored = rows.scored.filter((s) => ids.has(s.model_id));
    const first = new Map<string, { at: Date; versions: number }>();
    for (const s of scored) {
      const had = first.get(s.dataset);
      first.set(s.dataset, { at: had && had.at <= s.created_at ? had.at : s.created_at, versions: (had?.versions ?? 0) + 1 });
    }
    const snapshots = [...first].map(([dataset, f]) => ({ dataset, ...f })).sort((a, b) => b.at.getTime() - a.at.getTime() || b.dataset.localeCompare(a.dataset));
    const shown = snapshots.find((s) => s.dataset === snapshot)?.dataset ?? snapshots[0]?.dataset ?? null;
    const on = new Map(scored.filter((s) => s.dataset === shown).map((s) => [s.model_id, s]));
    return {
      name,
      versions,
      live: versions.find((v) => v.status === "live") ?? null,
      snapshots,
      snapshot: shown,
      scored: versions.flatMap((v) => {
        const s = on.get(v.id);
        return s ? [{ version: v, scores: s.scores, made_by: s.made_by, at: s.updated_at }] : [];
      }),
      unscored: shown ? versions.filter((v) => !on.has(v.id)) : [],
      recent: rows.happened.filter((h) => ids.has(h.model_id)).slice(0, RECENT),
    };
  });
}

/** Everything /review/model shows, read at one moment. */
export async function readOverviews(sql: postgres.Sql, snapshot?: string | null): Promise<Overview[]> {
  const rows = await sql.begin("read only", async (tx) => ({
    versions: await tx<Version[]>`SELECT * FROM ai_models`,
    scored: await tx<Scored[]>`SELECT model_id, dataset, scores, made_by, created_at, updated_at FROM ai_benchmarks`,
    happened: await tx<Happened[]>`SELECT model_id, version, event, made_by, note, at FROM (
        SELECT e.model_id, m.version, e.event, e.made_by, e.note, e.at, e.seq, row_number() OVER (PARTITION BY m.name ORDER BY e.seq DESC) AS n
        FROM ai_model_events e JOIN ai_models m ON m.id = e.model_id
      ) r
      WHERE n <= ${RECENT} ORDER BY seq DESC`,
  }));
  return overviews(rows, snapshot);
}

/** A version's scores on one snapshot, and the live version's on the same items when another version is live and was scored on it. */
export type ScoredBeside = Scored & {
  /** fixed: the items the live version got wrong and this one gets right; broken: the other way round. */
  live: { scores: Scores; fixed: number; broken: number } | null;
};
/** What a version's page shows: the snapshots it was scored on the newest first, and its history the oldest first. */
export type VersionPage = { version: Version; live: Version | null; scored: ScoredBeside[]; history: Happened[] };

/** One version's page, read at one moment, or null when there is no such version. */
export async function readVersion(sql: postgres.Sql, name: string, version: string): Promise<VersionPage | null> {
  return sql.begin("read only", async (tx): Promise<VersionPage | null> => {
    const [v] = await tx<Version[]>`SELECT * FROM ai_models WHERE name = ${name} AND version = ${version}`;
    if (!v) return null;
    const [live] = await tx<Version[]>`SELECT * FROM ai_models WHERE name = ${name} AND status = 'live'`;
    const beside = live && live.id !== v.id ? live.id : null;
    const scored = await tx<(Scored & { live_scores: Scores | null; fixed: number | null; broken: number | null })[]>`
      SELECT c.model_id, c.dataset, c.scores, c.made_by, c.created_at, c.updated_at, l.scores AS live_scores,
        CASE WHEN l.id IS NULL THEN NULL ELSE (SELECT count(*) FROM (SELECT unnest(l.wrong) EXCEPT SELECT unnest(c.wrong)) f)::int END AS fixed,
        CASE WHEN l.id IS NULL THEN NULL ELSE (SELECT count(*) FROM (SELECT unnest(c.wrong) EXCEPT SELECT unnest(l.wrong)) b)::int END AS broken
      FROM ai_benchmarks c
      LEFT JOIN ai_benchmarks l ON l.dataset = c.dataset AND l.model_id = ${beside}
      WHERE c.model_id = ${v.id}
      ORDER BY c.created_at DESC, c.dataset DESC`;
    const history = await tx<Happened[]>`SELECT e.model_id, m.version, e.event, e.made_by, e.note, e.at
      FROM ai_model_events e JOIN ai_models m ON m.id = e.model_id
      WHERE e.model_id = ${v.id} ORDER BY e.seq`;
    return {
      version: v,
      live: live ?? null,
      scored: scored.map(({ live_scores, fixed, broken, ...s }) => ({ ...s, live: live_scores ? { scores: live_scores, fixed: fixed ?? 0, broken: broken ?? 0 } : null })),
      history,
    };
  });
}
