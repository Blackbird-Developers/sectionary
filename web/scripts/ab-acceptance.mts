// A/B tests acceptance: a block's tests read from a real database, deterministic:
//
//   npm run ab:acceptance          # from web/
//
// A throwaway Postgres (PGlite, platform/src/local-db.ts) with every migration and the fixture
// manifests imported, and one live test added on a fixture store. The app's own findBlockTests is
// called in process:
//
//  1. a block whose store runs a test Blimp never pictured lists that test. On 8 Dec 2026 this query
//     sorted by a bare `false` there, which Postgres refuses ("non-integer constant in ORDER BY"),
//     so the A/B section of every such block answered 500 and ECS rolled two deploys back;
//  2. a store with no tests at all lists none, without an error.
// Exit 0 when every check passes.

import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startLocalDb } from "../../platform/src/local-db.ts";

const run = promisify(execFile);
const here = import.meta.dirname;
const platform = resolve(here, "../../platform");

const local = await startLocalDb();
Object.assign(process.env, { DATABASE_URL: local.url, DATABASE_POOL_MAX: "1", PLAN_GATES: "off", AUTH_ENCRYPTION_KEY: "acceptance-key" });

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
  if (!ok) failed++;
};

try {
  await run("npm", ["run", "-s", "import", "--", resolve(here, "../../fixtures/manifests")], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  // Nothing imported is shown until it is approved (migration 0026): approve the lot, as a first import is.
  await run("npm", ["run", "-s", "approve", "--", "--all", "--by", "acceptance", "--apply"], { cwd: platform, env: process.env, shell: true, maxBuffer: 1 << 26 });
  const blocks = (await local.db.query<{ id: string; host: string; site_id: string }>(
    `SELECT DISTINCT ON (s.host) b.id, s.host, s.id AS site_id FROM blocks b JOIN captures c ON c.id=b.capture_id
       JOIN pages p ON p.id=c.page_id JOIN sites s ON s.id=p.site_id
     WHERE c.review_status='approved' ORDER BY s.host, b.id LIMIT 2`,
  )).rows;
  check("fixtures imported (blocks on two stores)", blocks.length === 2, String(blocks.length));
  const [tested, untested] = blocks;

  // One live content test on the first store, with no pictures of its versions.
  const host = tested.host.trim().toLowerCase().replace(/^www\./, "");
  const [experiment] = (await local.db.query<{ id: string }>(
    `INSERT INTO ab_experiments (site_id, host, tool, tool_id, name, type, status, first_seen_at, last_seen_at, first_live_at, first_noted_at, last_noted_at)
     VALUES ($1, $2, 'intelligems', 'acceptance-1', 'Hero headline', 'content', 'live', now() - interval '3 days', now(), now() - interval '3 days', now() - interval '3 days', now())
     RETURNING id`,
    [tested.site_id, host],
  )).rows;
  await local.db.query(
    `INSERT INTO ab_variations (experiment_id, tool_id, name, control, share, changes, first_seen_at, last_seen_at)
     SELECT $1, v.tool_id, v.name, v.control, 0.5, '[]', e.first_seen_at, e.last_seen_at
     FROM ab_experiments e, (VALUES ('a', 'Control', true), ('b', 'Version B', false)) AS v(tool_id, name, control) WHERE e.id = $1`,
    [experiment.id],
  );
  const shown = (await local.db.query("SELECT id FROM ab_tests_shown WHERE id = $1", [experiment.id])).rows.length;
  check("the test is in ab_tests_shown", shown === 1, String(shown));

  const { findBlockTests } = await import("@/server/ab-tests");

  // ------------------------------------------------------------ 1. a test never pictured
  try {
    const result = await findBlockTests(tested.id);
    check("a block whose store runs a test never pictured lists it", result?.tests.some((t) => t.id === experiment.id) === true,
      JSON.stringify(result?.tests.map((t) => t.id)));
  } catch (error) {
    check("a block whose store runs a test never pictured lists it", false, (error as Error).message);
  }

  // ------------------------------------------------------------ 2. no tests at all
  try {
    const result = await findBlockTests(untested.id);
    check("a block on a store with no tests lists none", result !== null && result.tests.length === 0, JSON.stringify(result?.tests));
  } catch (error) {
    check("a block on a store with no tests lists none", false, (error as Error).message);
  }
} catch (error) {
  console.error(error);
  failed++;
} finally {
  await local.stop();
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll A/B checks passed");
process.exit(failed ? 1 : 0);
