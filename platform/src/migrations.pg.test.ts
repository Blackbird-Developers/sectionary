// npm run test:pg: the migrations on a real Postgres 17, from empty and as an upgrade of what main has.
//
// A production database is never built from empty: it has main's migrations, and a branch adds its own on top. When
// a branch's file sorts before one main already ran (a branch cut weeks ago, or a file that keeps an old number
// because it already ran somewhere), an empty database and a production one run the files in different orders.
// Both must end as the same database. The base is origin/main; set MIGRATIONS_BASE_REF to compare with another ref.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type postgres from "postgres";
import { migrationFiles, PG_SKIP, startPgDb, type Migration, type PgDb } from "./pg-db.ts";

const BASE_REF = process.env.MIGRATIONS_BASE_REF ?? "origin/main";
const ROOT = resolve(import.meta.dirname, "../..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");

/** The migration files of the base ref, read from git without a checkout. Null when the ref is not in this clone. */
function baseFiles(): Migration[] | null {
  try {
    const names = git("ls-tree", "--name-only", `${BASE_REF}:platform/drizzle`).split(/\r?\n/).filter((f) => f.endsWith(".sql")).sort();
    return names.map((name) => ({ name, sql: git("show", `${BASE_REF}:platform/drizzle/${name}`) }));
  } catch { return null; }
}

/**
 * Everything the migrations decide, as sorted lines: columns, constraints, indexes, views, functions, triggers,
 * row level security, policies and who is granted what. Column order is left out on purpose: a column added by a
 * later file lands at the end of its table whichever order the files ran in, but two files adding to one table do not.
 */
async function schemaPrint(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ line: string }[]>`
    SELECT 'column ' || table_name || '.' || column_name || ' ' || udt_name || coalesce('(' || character_maximum_length || ')', '')
        || CASE WHEN is_nullable = 'NO' THEN ' not null' ELSE '' END || coalesce(' default ' || column_default, '')
        || CASE WHEN is_generated = 'ALWAYS' THEN ' generated ' || generation_expression ELSE '' END AS line
      FROM information_schema.columns WHERE table_schema = 'public'
    UNION ALL SELECT 'constraint ' || c.conrelid::regclass || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE n.nspname = 'public' AND c.conrelid <> 0
    UNION ALL SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL SELECT 'view ' || viewname || ' ' || md5(definition) FROM pg_views WHERE schemaname = 'public'
    UNION ALL SELECT 'matview ' || matviewname || ' ' || md5(definition) FROM pg_matviews WHERE schemaname = 'public'
    UNION ALL SELECT 'function ' || p.oid::regprocedure || ' ' || md5(pg_get_functiondef(p.oid)) || ' acl ' || coalesce(p.proacl::text, 'default')
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    UNION ALL SELECT 'trigger ' || t.tgrelid::regclass || ' ' || pg_get_triggerdef(t.oid)
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT t.tgisinternal
    UNION ALL SELECT 'rls ' || c.relname || ' ' || c.relrowsecurity || ' forced ' || c.relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    UNION ALL SELECT 'policy ' || tablename || ' "' || policyname || '" ' || cmd || ' to ' || array_to_string(roles, ',') || ' using ' || coalesce(qual, '-') || ' check ' || coalesce(with_check, '-')
      FROM pg_policies WHERE schemaname = 'public'
    UNION ALL SELECT 'grant ' || table_name || ' ' || grantee || ' ' || string_agg(privilege_type, ',' ORDER BY privilege_type)
      FROM information_schema.role_table_grants WHERE table_schema = 'public' GROUP BY table_name, grantee
    UNION ALL SELECT 'sequence ' || sequencename || ' ' || data_type FROM pg_sequences WHERE schemaname = 'public'
    UNION ALL SELECT 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'public' GROUP BY t.typname
    UNION ALL SELECT 'default acl ' || pg_get_userbyid(defaclrole) || ' ' || defaclobjtype::text || ' ' || defaclacl::text
      FROM pg_default_acl a JOIN pg_namespace n ON n.oid = a.defaclnamespace WHERE n.nspname = 'public'`;
  return rows.map((r) => r.line).sort();
}

let fresh: PgDb, here: Migration[];
before(async () => {
  if (PG_SKIP) return;
  here = await migrationFiles();
  fresh = await startPgDb();
});
after(async () => { await fresh?.stop(); });

test("every migration applies to an empty Postgres 17, in name order, each in its own transaction", { skip: PG_SKIP }, async () => {
  assert.deepEqual(fresh.migrations, here.map((f) => f.name));
  const recorded = await fresh.sql`SELECT name FROM sectionary_migrations ORDER BY name`;
  assert.deepEqual(recorded.map((r) => r.name), here.map((f) => f.name));
});

test("no migration main already has was edited or removed", { skip: PG_SKIP }, () => {
  const base = baseFiles();
  if (!base) return; // the ref is not in this clone: the upgrade test below says so
  const mine = new Map(here.map((f) => [f.name, f.sql]));
  assert.deepEqual(base.filter((f) => !mine.has(f.name)).map((f) => f.name), [], `on ${BASE_REF} and missing here: a merged migration is never removed or renamed`);
  assert.deepEqual(base.filter((f) => mine.has(f.name) && !sameText(f.sql, mine.get(f.name)!)).map((f) => f.name), [],
    `differs from ${BASE_REF}: a merged migration is never edited, because databases that ran it would not get the change`);
});

test("a database that has main's migrations and then gets this branch's ends the same as an empty one", { skip: PG_SKIP }, async (t) => {
  const base = baseFiles();
  if (!base) return t.skip(`${BASE_REF} is not in this clone: git fetch origin main, or set MIGRATIONS_BASE_REF`);
  const onMain = new Set(base.map((f) => f.name));
  const added = here.filter((f) => !onMain.has(f.name));
  // What production does: it already ran main's files; migrate.ts then runs the rest, in name order.
  const upgraded = await startPgDb({ files: base });
  try {
    await upgraded.apply(added);
    assert.deepEqual([...upgraded.migrations].sort(), here.map((f) => f.name), "both ran every file");
    const [a, b] = [await schemaPrint(fresh.sql), await schemaPrint(upgraded.sql)];
    assert.ok(a.length > 500, "the print covers the schema");
    assert.deepEqual(b.filter((line) => !a.includes(line)), [], "only in the upgraded database");
    assert.deepEqual(a.filter((line) => !b.includes(line)), [], "only in the empty-start database");
    t.diagnostic(`${base.length} files from ${BASE_REF}, then ${added.length} added here${added.length ? `: ${added.map((f) => f.name).join(", ")}` : ""}; ${a.length} schema lines equal`);
  } finally { await upgraded.stop(); }
});

/**
 * The review team's rows that Watch must leave alone: a block's also types (migration 0058), its layout (0059) and the
 * columns both added to block_reviews. Every column of the three tables, so a change anywhere shows.
 */
async function reviewRows(sql: postgres.Sql): Promise<string> {
  const also = await sql`SELECT to_jsonb(a) AS row FROM block_also_types a ORDER BY block_id, type`;
  const blocks = await sql`SELECT to_jsonb(b) AS row FROM blocks b ORDER BY id`;
  const reviews = await sql`SELECT to_jsonb(r) AS row FROM block_reviews r ORDER BY id`;
  return JSON.stringify({ also: also.map((r) => r.row), blocks: blocks.map((r) => r.row), reviews: reviews.map((r) => r.row) });
}

const WATCH_FILES = ["0060_watch.sql", "0061_watch_review.sql", "0062_watch_pilot.sql", "0063_watch_cutoff.sql", "0064_watch_removal.sql", "0065_watch_admission.sql", "0066_watch_requests.sql", "0067_watch_unavailable.sql", "0068_watch_removal_approved.sql", "0069_watch_goal_history.sql", "0070_watch_export_and_overlap.sql", "0071_watch_examples.sql", "0072_watch_shots.sql"];
test("going back from Competitor Watch: rollback/watch-0060-0072.sql leaves the schema as it was before 0060 and the review team's rows as they were, with Watch rows in it", { skip: PG_SKIP }, async (t) => {
  const before = here.filter((f) => !WATCH_FILES.includes(f.name));
  const watch = here.filter((f) => WATCH_FILES.includes(f.name));
  if (watch.length !== WATCH_FILES.length) return t.skip("this checkout does not have Watch's thirteen migrations");
  assert.ok(here.at(-1)!.name === WATCH_FILES.at(-1), "a migration after Watch's: check that it does not build on them, then say so here");
  const without = await startPgDb({ files: before }), back = await startPgDb({ files: before });
  try {
    // Before Watch: what production holds since 20 December. A block with two also types and a layout, and the retag that set them.
    const [store] = await back.sql`INSERT INTO sites (host, origin) VALUES ('reviewed.example', 'https://reviewed.example') RETURNING id`;
    const [page] = await back.sql`INSERT INTO pages (site_id, url, type, slug) VALUES (${store.id}, 'https://reviewed.example/', 'home', 'home') RETURNING id`;
    const [capture] = await back.sql`INSERT INTO captures (page_id, captured_at) VALUES (${page.id}, '2026-12-19T10:00:00Z') RETURNING id`;
    const [block] = await back.sql`INSERT INTO blocks (capture_id, ref, block_index, viewport, type_hint, block_type, layout, top, height, width, text, text_length, buttons, images, videos, background)
      VALUES (${capture.id}, 'b1', 0, 'desktop', 'section', 'features', 'image-with-text', 0, 600, 1440, 'Three steps', 11, 1, 1, 0, '#ffffff') RETURNING id`;
    await back.sql`INSERT INTO block_also_types (block_id, type, position) VALUES (${block.id}, 'how-it-works', 0), (${block.id}, 'benefits', 1)`;
    await back.sql`INSERT INTO block_reviews (block_id, capture_key, reviewer_kind, reviewer_label, action, proposed_type, proposed_also, previous_also, proposed_layout, previous_layout, status)
      VALUES (${block.id}, ${back.sql.json({ host: "reviewed.example", url: "https://reviewed.example/", viewport: "desktop" })}, 'person', 'Test', 'retag', 'features',
        ${["how-it-works", "benefits"]}, ${[] as string[]}, 'image-with-text', 'none', 'applied')`;
    const reviewed = await reviewRows(back.sql);
    assert.ok(reviewed.includes("how-it-works") && reviewed.includes("image-with-text") && reviewed.includes("previous_layout"), "the review rows are in the print");

    await back.apply(watch);
    assert.equal(await reviewRows(back.sql), reviewed, "applying Watch changed none of the review team's rows");
    // Rows in every kind of table, so the script is shown to work on a database that was used.
    const user = crypto.randomUUID();
    await back.sql`INSERT INTO auth.users (id) VALUES (${user})`;
    await back.sql`INSERT INTO users (id, email, plan, watch_pilot) VALUES (${user}, 'back@studio.test', 'pro', true)`;
    const [site] = await back.sql`INSERT INTO sites (host, origin) VALUES ('back.example', 'https://back.example') RETURNING id`;
    const [profile] = await back.sql`INSERT INTO watch_profiles (site_id, page_url, market, funded, status) VALUES (${site.id}, 'https://back.example/', 'IE', true, 'active') RETURNING id`;
    const [check] = await back.sql`INSERT INTO watch_checks (profile_id, week) VALUES (${profile.id}, '2026-12-07') RETURNING id`;
    // A picture let go of, so the list of files to delete has a row when the script runs.
    await back.sql`INSERT INTO watch_checks (profile_id, week, state, outcome, observation, observed_at, shot_key, shot_width, shot_height)
      VALUES (${profile.id}, '2026-11-30', 'in-review', 'baseline', '{"sections":[]}', now(), 'watch/back/2026-11-30/a-1.jpg', 2880, 9000)`;
    await back.sql`UPDATE watch_checks SET state = 'rejected' WHERE week = '2026-11-30'`;
    assert.equal((await back.sql`SELECT count(*)::int AS n FROM watch_shot_removals`)[0].n, 1, "the picture is listed for deletion");
    const [finding] = await back.sql`INSERT INTO watch_findings (check_id, event_key, kind, fact) VALUES (${check.id}, 'k', 'headline', 'The headline changed') RETURNING id`;
    await back.sql`INSERT INTO watch_reviews (check_id, finding_id, decision, reason) VALUES (${check.id}, ${finding.id}, 'approve', 'Seen on both pages')`;
    assert.equal((await back.sql`SELECT set_watch(${user}, ${profile.id}, 'increase-paid-subscriptions', 5) AS r`)[0].r, "watching");
    const [issue] = await back.sql`INSERT INTO watch_issues (user_id, week) VALUES (${user}, '2026-12-07') RETURNING id`;
    await back.sql`INSERT INTO watch_issue_stores (issue_id, profile_id, goal, position) VALUES (${issue.id}, ${profile.id}, 'increase-paid-subscriptions', 1)`;
    await back.sql`INSERT INTO watch_feedback (issue_id, finding_id, answer) VALUES (${issue.id}, ${finding.id}, 'save')`;
    await back.sql`INSERT INTO watch_weeks (week, cutoff_at, accounts, stores) VALUES ('2026-12-07', '2026-12-14T00:00:00Z', 1, 1)`;
    await back.sql`INSERT INTO watch_week_selections (week, user_id, profile_id, goal, position) VALUES ('2026-12-07', ${user}, ${profile.id}, 'increase-paid-subscriptions', 0)`;
    assert.equal((await back.sql`SELECT count(*)::int AS n FROM watch_selection_spans`)[0].n, 1, "the history followed the selection");
    await back.sql`INSERT INTO watch_admissions (profile_id, host, page_url, market, viewport, settings_version, action, outcome, cap, taken) VALUES (${profile.id}, 'back.example', 'https://back.example/', 'IE', 'desktop', 1, 'admit', 'admitted', 10, 0)`;
    assert.equal((await back.sql`SELECT request_watch(${user}, 'asked.example', 'asked.example', '/', 'IE', 'desktop', 1, 'increase-paid-subscriptions', 20) AS r`)[0].r, "requested");
    await back.sql`UPDATE watch_candidates SET state = 'admitted', profile_id = ${profile.id}`;
    await back.sql`INSERT INTO watch_blocked_hosts (host) VALUES ('listed.example')`;
    assert.equal((await back.sql`SELECT watch_unavailable('shop.listed.example') AS gone`)[0].gone, true);

    await back.sql.unsafe(await readFile(resolve(import.meta.dirname, "../rollback/watch-0060-0072.sql"), "utf8"));

    const [a, b] = [await schemaPrint(without.sql), await schemaPrint(back.sql)];
    assert.deepEqual(b.filter((line) => !a.includes(line)), [], "left behind by the rollback");
    assert.deepEqual(a.filter((line) => !b.includes(line)), [], "taken by the rollback and not Watch's");
    assert.deepEqual((await back.sql`SELECT name FROM sectionary_migrations ORDER BY name`).map((r) => r.name), before.map((f) => f.name), "the ledger no longer says Watch's files ran");
    assert.equal((await back.sql`SELECT count(*)::int AS n FROM users WHERE id = ${user}`)[0].n, 1, "the account is still there");
    assert.equal(await reviewRows(back.sql), reviewed, "the rollback changed none of the review team's rows");
    const kept = (await back.sql`SELECT name FROM sectionary_migrations WHERE name IN ('0058_also_types.sql', '0059_block_layout.sql') ORDER BY name`).map((r) => r.name);
    assert.deepEqual(kept, ["0058_also_types.sql", "0059_block_layout.sql"], "the ledger still says the two review migrations ran");
    // And forward again: the same thirteen files apply to the database that went back.
    await back.apply(watch);
    assert.deepEqual(await schemaPrint(back.sql), await schemaPrint(fresh.sql), "applied again, it is the full schema");
    t.diagnostic(`${a.length} schema lines equal after going back; the review team's rows unchanged; the thirteen files then applied again`);
  } finally { await without.stop(); await back.stop(); }
});

test("Supabase's public roles hold nothing, and the web app's role reads but does not own", { skip: PG_SKIP }, async () => {
  const open = await fresh.sql`SELECT c.relname, r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, pg_roles r
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND r.rolname IN ('anon', 'authenticated')
      AND (has_table_privilege(r.oid, c.oid, 'SELECT') OR (c.relkind <> 'S' AND has_table_privilege(r.oid, c.oid, 'INSERT, UPDATE, DELETE')))`;
  assert.deepEqual(open.map((r) => `${r.rolname} on ${r.relname}`), [], "migration 11 closed every table to the Data API roles; a new table must stay closed");
  const noRls = await fresh.sql`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity AND c.relname <> 'sectionary_migrations'`;
  assert.deepEqual(noRls.map((r) => r.relname), [], "every table has row level security on");

  await fresh.sql`INSERT INTO sites (host, origin) VALUES ('role-check.example', 'https://role-check.example')`;
  // Its own session, as the web app has: a real server keeps the role apart from the owner's connection.
  const app = fresh.connect();
  await app`SET ROLE sectionary_app`;
  const [me] = await app`SELECT current_user AS name, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS above_rules`;
  assert.deepEqual({ ...me }, { name: "sectionary_app", above_rules: false });
  assert.equal((await app`SELECT host FROM sites WHERE host = 'role-check.example'`).length, 1, "it reads through its policy");
  await assert.rejects(app`INSERT INTO sites (host, origin) VALUES ('written-by-app.example', 'https://written-by-app.example')`, /permission denied/, "it writes only what it is granted");
  await assert.rejects(app`CREATE TABLE made_by_app (id int)`, /permission denied/, "it cannot change the schema");
  // The web app reads the ledger to know whether the database is ready for its build (web/src/server/migrations.ts).
  assert.ok((await app`SELECT name FROM sectionary_migrations`).length > 50, "it reads the ledger");
  await assert.rejects(app`DELETE FROM sectionary_migrations`, /permission denied/, "and cannot change it");
});
