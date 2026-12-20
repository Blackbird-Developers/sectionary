// npm test: the crawler in AWS (docs/CRAWLER-AWS.md). The sectionary-crawler image (ops/crawler/Dockerfile) holds what
// every command it runs needs: each file they import, the settings and seed lists they read, and every package; and
// nothing else, no settings files, captures or tests. Anything missing would only show when a command failed in AWS.
// Also: ops/crawler/run.ts reads commands as npm run does; the task definition, the workflow and the setup script
// agree on names; and the setup script writes the policies that are in ops/aws/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { commandOf, NOT_IN_AWS, parseSteps, PLATFORM_COMMANDS, prepareState, readScripts, SEEDS_RECORD, STATE_FOLDERS, syncSeeds, type Scripts } from '../ops/crawler/run.js';

const REPO = resolve(import.meta.dirname, '..');
const inRepo = (file: string) => relative(REPO, file).replaceAll('\\', '/');
const read = (file: string) => readFile(resolve(REPO, file), 'utf8');

/** Every local file `entry` imports, itself included, as paths in the repository; and every package they import, by file. */
async function importsOf(entries: string[]): Promise<{ files: string[]; packages: Map<string, string[]> }> {
  const files = new Set<string>();
  const packages = new Map<string, string[]>();
  const visit = async (file: string): Promise<void> => {
    if (files.has(file)) return;
    files.add(file);
    const code = await readFile(file, 'utf8');
    for (const m of code.matchAll(/^\s*(?:import|export)\s[^;]*?\sfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('node:')) continue;
      if (!spec.startsWith('.')) {
        const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
        packages.set(name, [...(packages.get(name) ?? []), inRepo(file)]);
        continue;
      }
      const target = [resolve(dirname(file), spec), resolve(dirname(file), spec.replace(/\.js$/, '.ts'))].find(existsSync);
      assert.ok(target, `${inRepo(file)} imports ${spec}, which is not there`);
      await visit(target);
    }
  };
  for (const entry of entries) await visit(resolve(REPO, entry));
  return { files: [...files].map(inRepo).sort(), packages };
}

/** What a Dockerfile copies in: the sources of its COPY lines. */
const copied = (dockerfile: string) =>
  dockerfile.split('\n').filter((line) => /^COPY\s/.test(line)).flatMap((line) => line.trim().split(/\s+/).slice(1).filter((w) => !w.startsWith('--')).slice(0, -1));

/** A .dockerignore pattern as a regular expression for what it names and everything under it (as in platform/src/ai-image.test.ts). */
function pattern(glob: string): RegExp {
  const body = glob.replace(/^\/+|\/+$/g, '').split(/(\*\*\/|\*\*|\*|\?)/).map((part) =>
    part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part === '?' ? '[^/]' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&'),
  ).join('');
  return new RegExp(`^${body}(?:/.*)?$`);
}

/** Whether a .dockerignore lets a file into the build: the last pattern that names it decides. */
function letIn(file: string, ignore: string): boolean {
  let inside = true;
  for (const line of ignore.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
    const keep = line.startsWith('!');
    if (pattern(keep ? line.slice(1) : line).test(file)) inside = keep;
  }
  return inside;
}

const isCopied = (file: string, sources: string[]) => sources.some((s) => file === s || file.startsWith(`${s.replace(/\/+$/, '')}/`));
const tracked = (folder: string) => execFileSync('git', ['ls-files', folder], { cwd: REPO, encoding: 'utf8' }).split('\n').filter(Boolean);
const scripts = readScripts(REPO);
/** The commands run.ts runs: every root script but those that have no place in AWS, and the three of platform/. */
const runnable = () => [
  ...Object.keys(scripts.root).filter((name) => !(name in NOT_IN_AWS)).map((name) => ({ name, folder: 'root' as const })),
  ...PLATFORM_COMMANDS.map((name) => ({ name, folder: 'platform' as const })),
];

test('the crawler image holds every file its commands import, the settings and seeds they read, and their packages', async () => {
  const [dockerfile, ignore] = await Promise.all([read('ops/crawler/Dockerfile'), read('ops/crawler/Dockerfile.dockerignore')]);
  const entries = ['ops/crawler/run.ts', ...runnable().flatMap(({ name, folder }) =>
    scripts[folder][name].split(/\s+/).filter((w) => /\.(ts|mjs|js)$/.test(w)).map((w) => (folder === 'platform' ? `platform/${w}` : w)))];
  assert.ok(entries.includes('src/crawl.ts') && entries.includes('platform/src/import.ts') && entries.includes('scripts/with-dns-pool.mjs'), entries.join('\n'));
  const { files, packages } = await importsOf(entries);
  assert.ok(files.includes('src/crawl-lock.ts') && files.includes('web/src/contracts/manifest.ts') && files.includes('web/src/server/retake-plan.ts'), files.join('\n'));
  const read_at_run_time = [...tracked('config'), ...tracked('seeds')];
  assert.ok(read_at_run_time.includes('config/blocklist.txt') && read_at_run_time.includes('seeds/stores.validated.csv'));
  const sources = copied(dockerfile);
  for (const file of [...files, ...read_at_run_time, 'package.json', 'package-lock.json', 'platform/package.json', 'platform/package-lock.json', 'tsconfig.json']) {
    assert.ok(letIn(file, ignore), `ops/crawler/Dockerfile.dockerignore keeps ${file} out of the image`);
    assert.ok(isCopied(file, sources), `ops/crawler/Dockerfile does not copy ${file}`);
  }
  // A file finds its packages in the node_modules above it: the repository's for src/, scripts/ and ops/; the
  // platform's for platform/, and for web/ too, through the image's web/node_modules link.
  const deps = async (pkg: string) => {
    const { dependencies = {}, devDependencies = {} } = JSON.parse(await read(pkg)) as Record<string, Record<string, string> | undefined>;
    return { ...dependencies, ...devDependencies };
  };
  const [root, platform] = await Promise.all([deps('package.json'), deps('platform/package.json')]);
  for (const [name, by] of packages) {
    for (const file of by) {
      const own = file.startsWith('platform/') || file.startsWith('web/') ? platform : root;
      assert.ok(name in own, `${file} imports ${name}, which ${own === root ? 'package.json' : 'platform/package.json'} does not install`);
    }
  }
  assert.ok('tsx' in root && 'tsx' in platform, 'tsx runs the commands in both folders');
  assert.match(dockerfile, /&& ln -s \/app\/platform\/node_modules web\/node_modules\r?$/m, 'web/ files find their packages among the platform\'s');
  assert.match(dockerfile, /^ENTRYPOINT \["node", "--import", "tsx", "ops\/crawler\/run\.ts"\]\r?$/m, 'the image runs run.ts');
});

test('no settings files, captures or tests go into the image', async () => {
  const ignore = await read('ops/crawler/Dockerfile.dockerignore');
  for (const file of [
    '.env', 'platform/.env', 'web/.env.local', 'data/queue.sqlite', 'data/allbirds.com/home/manifest.json', 'data-archive/replaced-2026-12-01/x.com/home/full.png',
    'node_modules/sharp/package.json', 'platform/node_modules/postgres/package.json', 'src/crawl.test.ts', 'src/crawler-image.test.ts', 'platform/src/import.test.ts',
    'web/src/lib/learner.test.ts', 'seeds/validate-cache.json', 'seeds/live-cache.json', 'seeds/transient.log', 'seeds/stores.validated.interim.csv',
    'web/src/app/page.tsx', 'fixtures/manifests/x/manifest.json', '.git/config', 'viewer/index.html',
  ]) {
    assert.ok(!letIn(file, ignore), `${file} would go into the image`);
  }
});

test('the image keeps what the crawler keeps on /mnt/crawler, where run.ts makes its folders', async () => {
  const dockerfile = await read('ops/crawler/Dockerfile');
  for (const [link, target] of [
    ['data', '/mnt/crawler/data'], ['data-archive', '/mnt/crawler/data-archive'], ['seeds', '/mnt/crawler/seeds'],
  ]) {
    assert.ok(dockerfile.includes(`ln -s ${target} ${link}`), `the image links ${link} to ${target}`);
    assert.ok(STATE_FOLDERS.includes(target.split('/').pop()!), `run.ts makes ${target}`);
  }
  assert.match(dockerfile, /for plan in retakes\.json recipes\.json; do ln -s "\/mnt\/crawler\/plans\/\$plan" "\$plan" && ln -s "\/mnt\/crawler\/plans\/\$plan" "platform\/\$plan"; done/);
  assert.ok(STATE_FOLDERS.includes('plans'));
  assert.match(dockerfile, /CRAWLER_STATE=\/mnt\/crawler/);
  assert.match(dockerfile, /COPY seeds \.\/seeds-from-git/, 'run.ts brings the seeds from seeds-from-git');
  assert.match(dockerfile, /CRAWL_TMP=\/tmp\/crawl/);
  assert.match(dockerfile, /QUEUE_JOURNAL_MODE=DELETE/);
  assert.match(dockerfile, /^ARG CRAWLER_COMMIT=""\r?$/m);
});

test('the task definition, the workflow and the setup script name the same things', async () => {
  const [taskText, workflow, setup] = await Promise.all([read('ops/aws/crawler-task.json'), read('.github/workflows/crawler.yml'), read('ops/aws/crawler-setup.sh')]);
  const task = JSON.parse(taskText);
  const container = task.containerDefinitions[0];
  assert.equal(task.family, 'sectionary-crawler');
  assert.equal(task.taskRoleArn, 'arn:aws:iam::944851228389:role/sectionary-crawler-task');
  assert.equal(task.executionRoleArn, 'arn:aws:iam::944851228389:role/sectionary-crawler-execution');
  assert.match(workflow, new RegExp(`CONTAINER: ${container.name}\\r?\\n`));
  assert.match(workflow, /REPOSITORY: sectionary-crawler\r?\n/);
  assert.match(workflow, new RegExp(`LOG_GROUP: ${container.logConfiguration.options['awslogs-group']}\\r?\\n`));
  assert.match(workflow, new RegExp(`stream="${container.logConfiguration.options['awslogs-stream-prefix']}/\\$CONTAINER/\\$id"`));
  assert.match(workflow, /docker build -f ops\/crawler\/Dockerfile /);
  assert.match(workflow, /--secret-id sectionary\/crawler /);
  assert.deepEqual(container.secrets.map((s: { name: string }) => s.name), ['DATABASE_URL', 'FIRECRAWL_API_KEY']);
  assert.match(setup, /'\{DATABASE_URL: \$db, FIRECRAWL_API_KEY: \$fc\}'/, 'the setup script puts the two keys the task reads in the secret');
  // Claude's key, for ab-describe: in the task only while CRAWLER_ANTHROPIC is on, which comes after
  // crawler-setup.sh --claude-key has put it in the secret. A task naming a key its secret lacks does not start.
  assert.match(workflow, /CLAUDE: \$\{\{ vars\.CRAWLER_ANTHROPIC \}\}/);
  assert.match(workflow, /if \$claude == "on" then \.containerDefinitions\[0\]\.secrets \+= \[\{ name: "ANTHROPIC_API_KEY" \}\] else \. end\r?\n *\| \.containerDefinitions\[0\]\.secrets \|= map/,
    'the key is added before every secret gets its valueFrom');
  assert.match(setup, /--claude-key\) CLAUDE_KEY=yes/);
  assert.match(setup, /jq '\. \+ \{ANTHROPIC_API_KEY: env\.KEY\}'/, 'crawler-setup.sh --claude-key adds the key the task reads, beside what is there');
  assert.deepEqual(container.mountPoints, [{ sourceVolume: task.volumes[0].name, containerPath: '/mnt/crawler', readOnly: false }]);
  assert.equal(task.volumes[0].efsVolumeConfiguration.transitEncryption, 'ENABLED');
  assert.equal(container.stopTimeout, 120);
  assert.equal(container.linuxParameters.initProcessEnabled, true);
  for (const name of ['S3_ENDPOINT', 'S3_REGION', 'S3_BUCKET', 'S3_PUBLIC_BASE_URL']) {
    assert.ok(container.environment.some((e: { name: string }) => e.name === name), `the task sets ${name}`);
  }
  assert.ok(!container.environment.some((e: { name: string }) => e.name.startsWith('S3_ACCESS') || e.name.startsWith('S3_SECRET') || e.name === 'S3_ACL'),
    'no keys (the task role uploads) and no ACL (the bucket has ACLs off)');
  for (const variable of ['CRAWLER_SUBNETS', 'CRAWLER_SECURITY_GROUP', 'CRAWLER_EFS', 'CRAWLER_EFS_ACCESS_POINT']) {
    assert.match(workflow, new RegExp(`vars\\.${variable}\\b`), `the workflow reads ${variable}`);
    assert.match(setup, new RegExp(`note "${variable} +\\$`), `the setup script prints ${variable}`);
  }
  assert.match(workflow, /role-duration-seconds: 21600/);
  assert.match(setup, /^SESSION=21600$/m, 'the setup script lets the deploy role sessions last as long as the workflow asks');
  const bucket = setup.match(/^HANDOVER=(\S+)$/m)?.[1];
  assert.ok(bucket, 'the setup script names the hand-over bucket');
  assert.ok(container.environment.some((e: { name: string; value: string }) => e.name === 'CRAWLER_HANDOVER' && e.value === `s3://${bucket}`),
    'the task looks for hand-overs in the bucket the setup script makes');
  const taskPolicy = JSON.parse(await read('ops/aws/crawler-task-policy.json')) as { Statement: { Action: string; Resource: string }[] };
  assert.ok(taskPolicy.Statement.some((s) => s.Action === 's3:GetObject' && s.Resource === `arn:aws:s3:::${bucket}/*`), 'the task may read what is handed over');
});

/** The paths an event of the workflow is limited to. */
function pathsOf(workflow: string, event: 'push' | 'pull_request'): string[] {
  const listed = workflow.match(new RegExp(`^ {2}${event}:\\r?\\n(?: +(?:#|branches:).*\\r?\\n)* +paths:\\r?\\n((?: +- .*\\r?\\n)+)`, 'm'));
  assert.ok(listed, `${event} lists its paths`);
  return listed[1].split('\n').map((line) => line.trim().replace(/^- /, '')).filter(Boolean);
}

/** A step of the workflow, from its name (or its first line) to the next step. */
function stepOf(workflow: string, first: string): string {
  const at = workflow.indexOf(`      - ${first}`);
  assert.ok(at >= 0, `the workflow has the step: ${first}`);
  return workflow.slice(at).split(/\r?\n(?= {6}- | {2}\S)/)[0];
}

test('a merge that changes what goes into the image builds and registers it, one at a time, and runs no command', async () => {
  const workflow = await read('.github/workflows/crawler.yml');
  assert.match(workflow, /^ {2}push:\r?\n {4}branches: \[main\]\r?$/m, 'main only: the deploy role trusts nothing else');
  assert.deepEqual(pathsOf(workflow, 'push'), pathsOf(workflow, 'pull_request'), 'what is checked before the merge is built after it');
  for (const first of ["name: This commit's image", 'name: Register the task definition with it']) {
    assert.doesNotMatch(stepOf(workflow, first), /^ {8}if:/m, `a merge runs: ${first}`);
  }
  // The one step that starts a task.
  assert.equal(workflow.match(/aws ecs run-task /g)?.length, 1);
  const run = stepOf(workflow, 'name: "crawler: ${{ inputs.command }}"');
  assert.match(run, /aws ecs run-task /);
  assert.match(run, /^ {8}if: github\.event_name == 'workflow_dispatch'\r?$/m, 'a merge runs no command');
  // An older commit's image registered last would be the one retakes run. A run started by hand never waits for a merge, nor is dropped for one.
  assert.match(workflow, /group: \$\{\{ github\.event_name == 'push' && 'crawler-image-main' \|\| format\('crawler-run-\{0\}', github\.run_id\) \}\}\r?\n +cancel-in-progress: false/);
});

test('ECR keeps the image the dispatcher runs, however many are built after it', async () => {
  const setup = await read('ops/aws/crawler-setup.sh');
  const policy = setup.match(/--lifecycle-policy-text \\\r?\n +'(\{.*\})'/);
  assert.ok(policy, 'the setup script sets what ECR keeps');
  const { rules } = JSON.parse(policy[1]) as { rules: { rulePriority: number; selection: { tagStatus: string; tagPrefixList?: string[]; countType: string; countNumber: number } }[] };
  const [kept, rest] = [...rules].sort((a, b) => a.rulePriority - b.rulePriority);
  // An image a rule names is never deleted by a rule after it, so the order is what keeps it.
  assert.deepEqual(kept.selection, { tagStatus: 'tagged', tagPrefixList: ['dispatch'], countType: 'imageCountMoreThan', countNumber: 1 });
  assert.deepEqual(rest.selection, { tagStatus: 'any', countType: 'imageCountMoreThan', countNumber: 10 });
  assert.match(setup, /put-image --repository-name "\$NAME" --image-tag dispatch /, 'and tags the image it gives the dispatcher');
});

test('a pull request that changes what goes into the image builds it as a run would, and starts its commands', async () => {
  const [workflow, dockerfile] = await Promise.all([read('.github/workflows/crawler.yml'), read('ops/crawler/Dockerfile')]);
  const builds = [...workflow.matchAll(/docker build (.*) -t \S+ \.\r?$/gm)].map((m) => m[1]);
  assert.equal(builds.length, 2, 'a run and a pull request build the image');
  assert.equal(builds[0], builds[1], 'in the same way');
  const paths = pathsOf(workflow, 'pull_request');
  const checked = (file: string) => paths.some((p) => pattern(p).test(file));
  for (const source of [...copied(dockerfile), 'ops/crawler/Dockerfile', 'ops/crawler/Dockerfile.dockerignore', '.github/workflows/crawler.yml']) {
    assert.ok(checked(source) || checked(`${source}/any.ts`), `a pull request that changes ${source} does not check the image`);
  }
  assert.match(workflow, /^ {4}if: \(github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'push'\) && vars\.CRAWLER_SUBNETS != ''\r?$/m, 'a pull request does not run the task');
  assert.match(workflow, /^ {4}if: github\.event_name == 'pull_request'\r?$/m);
  for (const start of [
    "start works npm run crawl -- --report '&&' crawl --stop", 'start works wall-check', 'start stops image-process data', 'start stops hello-capture',
    'start stops ab-pass', 'start stops ab-capture', 'start stops queue-copy-in', 'for command in import retakes recipes ab-library ab-import ab-report ab-describe ab-asked ab-broken ab-outcomes ab-run name-pages retake-run retake-dispatch tag-blocks rule-tag; do',
  ]) {
    assert.ok(workflow.includes(start), `the pull request check has: ${start}`);
  }
  for (const command of PLATFORM_COMMANDS) assert.match(workflow, new RegExp(`for command in .*\\b${command}\\b`), `the pull request check starts ${command}`);
});

test('the setup script writes the policies that are in ops/aws/', async () => {
  const setup = await read('ops/aws/crawler-setup.sh');
  for (const kind of ['execution', 'task', 'github', 'dispatch']) {
    const embedded = setup.match(new RegExp(`cat > "\\$DIR/sectionary-crawler-${kind}-policy\\.json" <<'JSON'\\r?\\n([\\s\\S]*?)\\r?\\nJSON\\r?\\n`));
    assert.ok(embedded, `the setup script has the ${kind} policy`);
    assert.deepEqual(JSON.parse(embedded[1]), JSON.parse(await read(`ops/aws/crawler-${kind}-policy.json`)), `the ${kind} policy differs from ops/aws/crawler-${kind}-policy.json`);
  }
});

test('run.ts reads a command as npm run does, and refuses what needs a shell', () => {
  const steps = (line: string) => parseSteps(line.split(' ').filter(Boolean), scripts);
  assert.deepEqual(steps('crawl --report'), [{ name: 'crawl', args: ['--report'], folder: 'root' }]);
  assert.deepEqual(steps('npm run crawl -- --report'), [{ name: 'crawl', args: ['--report'], folder: 'root' }]);
  assert.deepEqual(steps('import ../data --rule-hides'), [{ name: 'import', args: ['../data', '--rule-hides'], folder: 'platform' }]);
  assert.deepEqual(steps('retakes --plan retakes.json && crawl --retakes retakes.json && image-process data && import ../data').map((s) => [s.name, s.folder]),
    [['retakes', 'platform'], ['crawl', 'root'], ['image-process', 'root'], ['import', 'platform']]);
  assert.throws(() => steps(''), /No command given\. Commands: .*crawl.*ab-pass.*; and in platform\/: import, retakes, recipes, ab-library, ab-import, ab-report, ab-describe, ab-asked, ab-broken, ab-outcomes, ab-run, name-pages, retake-run, retake-dispatch, tag-blocks, rule-tag\./);
  assert.throws(() => steps('crawl &&'), /A command is missing next to &&/);
  assert.throws(() => steps('crawl ; rm -rf data'), /";" needs a shell/);
  assert.throws(() => steps('crawl --report > out.txt'), /">" needs a shell/);
  assert.throws(() => steps('cd platform && import ../data'), /Leave out cd/);
  assert.throws(() => steps('viewer'), /viewer does not run in AWS/);
  assert.throws(() => steps('ai list'), /There is no command ai\./, "Lane B's other commands are not the crawler's");
  assert.throws(() => steps('rm -rf data'), /There is no command rm\./);
});

test('run.ts starts each command as npm would, with no shell: node as node, tsx by its entry point', () => {
  const fake: Scripts = { root: { crawl: 'node scripts/with-dns-pool.mjs src/crawl.ts', index: 'tsx src/build-index.ts', odd: 'tsx src/a.ts && rm -rf x', other: 'python x.py' }, platform: { import: 'tsx src/import.ts' } };
  const repo = resolve('/app');
  assert.deepEqual(commandOf({ name: 'crawl', args: ['--hosts', 'a.com,b.com'], folder: 'root' }, fake, repo),
    { file: process.execPath, args: ['scripts/with-dns-pool.mjs', 'src/crawl.ts', '--hosts', 'a.com,b.com'], cwd: repo });
  assert.deepEqual(commandOf({ name: 'import', args: ['../data'], folder: 'platform' }, fake, repo),
    { file: process.execPath, args: [join(repo, 'platform', 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/import.ts', '../data'], cwd: join(repo, 'platform') });
  assert.throws(() => commandOf({ name: 'odd', args: [], folder: 'root' }, fake, repo), /needs a shell/);
  assert.throws(() => commandOf({ name: 'other', args: [], folder: 'root' }, fake, repo), /node and tsx scripts only/);
  for (const { name, folder } of runnable()) {
    assert.doesNotThrow(() => commandOf({ name, args: [], folder }, scripts), `npm run ${name} (${folder}) is a plain command run.ts can start`);
  }
});

test('run.ts brings the commit\'s seed lists in as git pull would, and keeps what the crawler changed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crawler-seeds-'));
  try {
    const git = join(dir, 'git');
    const state = join(dir, 'state');
    const kept = join(state, 'seeds');
    const write = (folder: string, name: string, text: string) => writeFileSync(join(folder, name), text);
    mkdirSync(git);
    write(git, 'stores.csv', 'v1');
    write(git, 'phase0.txt', 'p1');

    assert.deepEqual(prepareState(state, git), ['seeds/phase0.txt: copied from this commit.', 'seeds/stores.csv: copied from this commit.']);
    for (const folder of STATE_FOLDERS) assert.ok(existsSync(join(state, folder)), `${folder} is made`);
    assert.ok(existsSync(join(kept, SEEDS_RECORD)));
    assert.deepEqual(syncSeeds(git, kept), [], 'nothing new: nothing to say');

    write(git, 'stores.csv', 'v2'); // the next commit changes a list the crawler has not touched
    assert.deepEqual(syncSeeds(git, kept), ["seeds/stores.csv: this commit's version, which replaces the last one."]);
    assert.equal(readFileSync(join(kept, 'stores.csv'), 'utf8'), 'v2');

    write(kept, 'phase0.txt', 'changed by harvest in AWS');
    write(kept, 'live-cache.json', '{}'); // a cache the commit does not have
    assert.deepEqual(syncSeeds(git, kept), [], 'the crawler\'s own change, and the commit has nothing new: nothing to say');
    write(git, 'phase0.txt', 'p2'); // now the commit changes it too
    assert.deepEqual(syncSeeds(git, kept), ['seeds/phase0.txt: kept as the crawler changed it in AWS; this commit has another version, not taken.']);
    assert.equal(readFileSync(join(kept, 'phase0.txt'), 'utf8'), 'changed by harvest in AWS');
    assert.deepEqual(syncSeeds(git, kept), [], 'said once a version');
    assert.equal(readFileSync(join(kept, 'live-cache.json'), 'utf8'), '{}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
