// The tests pass (A/B test tracking brief, AB-03): which stores are running A/B tests, and
// what each test changes. Light on purpose, so it can run every day across the library
// without the cost of a capture: per store, the home page and the script of the testing
// tool it loads, two plain requests through src/polite.ts (src/ab-observe.ts). Only
// Intelligems is read so far; other tools are recorded as seen.
//
//   npm run ab-pass -- --hosts sisterlylab.com,spacegoods.com   these stores
//   npm run ab-pass -- --seed data/ab-tests/library.csv         every store in a CSV with a host column
//                                                               (the platform's npm run ab-library writes
//                                                               the current library as one)
//
//   --limit N        only the first N stores of the list
//   --parallel 4     stores read at the same time (each store's requests go one after the other)
//   --out DIR        where the day's file goes (default data/ab-tests)
//   --quiet          the summary only, not a line per store
//
// Each store's result is one line (web/src/contracts/ab-tests.ts) appended to
// <out>/<day>.jsonl as soon as it is read, so a stopped pass keeps what it did. The platform
// imports the lines (npm run ab-import), which is where "first seen", "last seen" and
// "ended" are worked out.
//
// The crawler's rules hold here too (brief, "Rules the crawler must keep"):
//   * at most two requests per store per day, and up to two more for the store's product list
//     when a test runs on chosen products (src/ab-products.ts, Ben, 14 Dec 2026): a store with a
//     line in today's file already is skipped, whatever that line says, until the next day (UTC)
//   * a store on the block list is never asked anything and leaves no line
//   * nothing is pressed, typed or submitted; no store is visited again to "collect" variations
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AbObservation, AbToolName } from '../web/src/contracts/ab-tests.js';
import { describeObservation, TOOL_NAMES } from './ab-describe.js';
import { observeStore, type Store } from './ab-observe.js';
import { parseCsv } from './csv.js';
import { Politeness, installFetchCrashGuard } from './polite.js';

installFetchCrashGuard();

type Options = { hosts: string[]; seed: string | null; limit: number; parallel: number; out: string; quiet: boolean };

function parseArgs(argv: string[]): Options {
  const o: Options = { hosts: [], seed: null, limit: Infinity, parallel: 4, out: path.join('data', 'ab-tests'), quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--hosts') o.hosts = argv[++i].split(',').map((h) => h.trim()).filter(Boolean);
    else if (a === '--seed') o.seed = argv[++i];
    else if (a === '--limit') o.limit = Math.max(0, Number(argv[++i]));
    else if (a === '--parallel') o.parallel = Math.max(1, Number(argv[++i]));
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--quiet') o.quiet = true;
    else {
      console.error(`Unknown option ${a}`);
      process.exit(1);
    }
  }
  if (!o.hosts.length && !o.seed) {
    console.error('Name the stores: --hosts a.com,b.com or --seed <csv with a host column> (see the top of src/ab-pass.ts).');
    process.exit(1);
  }
  return o;
}

const normalise = (h: string) => h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

async function storeList(o: Options): Promise<Store[]> {
  const stores: Store[] = o.hosts.map((host) => ({ host }));
  if (o.seed) {
    for (const row of parseCsv(await readFile(o.seed, 'utf8'))) if (row.host) stores.push({ host: row.host, platform: row.platform || null });
  }
  const seen = new Set<string>();
  return stores
    .map((s) => ({ ...s, host: normalise(s.host) }))
    .filter((s) => s.host && !seen.has(s.host) && !!seen.add(s.host))
    .slice(0, o.limit);
}

/** Hosts that already have a line in this file. */
async function readToday(file: string): Promise<Set<string>> {
  const done = new Set<string>();
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      done.add((JSON.parse(line) as AbObservation).host);
    } catch {
      // a line cut short by a crash: that store is read again
    }
  }
  return done;
}

const o = parseArgs(process.argv.slice(2));
const polite = await Politeness.fromConfig('config');
const day = new Date().toISOString().slice(0, 10);
const file = path.join(o.out, `${day}.jsonl`);
await mkdir(o.out, { recursive: true });
const today = await readToday(file);

const all = await storeList(o);
const blocked = all.filter((s) => polite.isAbBlocked(s.host));
const again = all.filter((s) => !polite.isAbBlocked(s.host) && today.has(s.host));
const queue = all.filter((s) => !polite.isAbBlocked(s.host) && !today.has(s.host));
console.log(`Tests pass ${day}: ${queue.length} store(s) to read${again.length ? `, ${again.length} already read today (skipped)` : ''}${blocked.length ? `, ${blocked.length} on the block list (skipped)` : ''}. Writing to ${file}`);

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(130);
  stopping = true;
  console.log('\nStopping: the stores being read finish, nothing new starts. Ctrl+C again to quit now.');
});

const results: AbObservation[] = [];
let writes = Promise.resolve();
const write = (obs: AbObservation) => (writes = writes.then(() => appendFile(file, `${JSON.stringify(obs)}\n`)));

let next = 0;
async function worker() {
  while (!stopping && next < queue.length) {
    const store = queue[next++];
    const obs = await observeStore(polite, store);
    if (!obs) continue; // its page sent us to a blocked store
    results.push(obs);
    await write(obs);
    if (!o.quiet) for (const line of describeObservation(obs)) console.log(line);
  }
}
await Promise.all(Array.from({ length: Math.min(o.parallel, queue.length) }, worker));
await writes;

// Summary: the numbers the brief's first step is for (AB-05 reports them across passes).
const count = (s: AbObservation['status']) => results.filter((r) => r.status === s).length;
const testing = results.filter((r) => r.reading?.experiments.some((e) => !e.preview));
const tools = new Map<AbToolName, number>();
for (const r of results) for (const t of r.toolsSeen) tools.set(t, (tools.get(t) ?? 0) + 1);
console.log(`\nRead ${results.length} store(s)${stopping ? ' (stopped early)' : ''}:`);
console.log(`  configuration read    ${count('ok')}  (${testing.length} testing now, ${count('ok') - testing.length} with the tool but nothing live)`);
console.log(`  tool not read         ${count('unreadable')}`);
console.log(`  no testing tool       ${count('no-tool')}`);
console.log(`  refused by the rules  ${count('refused')}`);
console.log(`  failed                ${count('error')}`);
if (tools.size) console.log(`  tools seen: ${[...tools].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${TOOL_NAMES[t]} ${n}`).join(', ')}`);
const fromPlatform = path.relative('platform', path.resolve(file));
if (results.length) console.log(`\nNext: cd platform && npm run ab-import -- ${(fromPlatform.startsWith(`..${path.sep}..`) ? path.resolve(file) : fromPlatform).split(path.sep).join('/')}`);
