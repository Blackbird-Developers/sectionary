// Capture when a test starts (A/B test tracking): after the day's tests pass, the pages of each live A/B test
// whose versions the capture can picture (src/ab-versions.ts) and no capture has pictured yet, once. A test that
// starts and ends between two crawls of its store is pictured all the same, and its block keeps the pictures.
//
//   npm run ab-capture                                       today's pass (data/ab-tests/<today>.jsonl)
//   npm run ab-capture -- --pass data/ab-tests/2026-12-07.jsonl
//   npm run ab-capture -- --dry-run                          the plan only: which pages, for which tests; visits nothing
//
//   --hosts a.com,b.com   only these stores of the pass
//   --limit 40            pages in this run, at most
//   --parallel 2          stores captured at the same time (one store's pages go one after the other)
//   --out data            where captures go, as the crawl's --out
//   --styles --clips --sliders --product --play --interact
//                         as the crawl's (src/crawl.ts): give the ones the crawl runs with, so a page's new capture
//                         is as complete as its last one
//   --force               ignore the crawl's lock, as the crawl's --force
//   --pin                 also tests whose versions need the testing tool (AB-09): each version of such a test is
//                         opened once with the tool's preview link, marked as a preview so the store's results leave
//                         it out, and the blocks the test changes are pictured (src/ab-pin.ts, src/ab-pin-visit.ts).
//                         One such test a page, at most eight pinned visits a store a day (the ledger's `visits`); a
//                         test with a country or another audience rule but a device is skipped, the rule written as
//                         the reason. One failed safety check stops pinning for the rest of the run. The crawl never pins.
//                         Also tests whose versions are other pages (a redirect, the home page's template, a theme):
//                         each version's page is opened by its own address with the tool kept off, and its first
//                         screen pictured (src/ab-page-versions.ts); its visits count as pinned visits do.
//   --survey              a pinned run that shows every problem at once (AB-09, Ben, 9 Dec 2026): every pinned test not
//                         pictured yet, a test tried today or given up too, within the same limits a day; every check of
//                         every visit is run and written down, none stops the run, and the run ends with a table of
//                         them all. Nothing is kept, no try is spent; the visits count against each store's day.
//   --asked <file>        only the tests a person answered "Can picture" on /review/ab (Ben, 10 Dec 2026), each on the page
//                         the answer gives, with the answer's words as hints to the block: the file platform's
//                         `npm run ab-asked -- --out <file>` writes (src/ab-capture-plan.ts planAsked). Pinned as --pin pins, within
//                         the same limits a day; an answer gets its own tries on its page, even where guessing gave up.
//                         A redirect (its versions are other pages) is pictured page by page from the page it runs on.
//                         An answer that names the part the reviewer clicked pictures that part (src/ab-pin-visit.ts
//                         placeOfPart). With the reviewer's own pictures and ANTHROPIC_API_KEY set, they are fetched
//                         from the private bucket the file names, and Claude finds the part from them when none was
//                         clicked, and checks Blimp's pictures against them before anything is kept (src/ab-claude.ts).
//                         Each ledger line names the answer (`answer`) and Claude's check (`check`), and platform's
//                         `npm run ab-outcomes` keeps them for the card.
//   --report <file>       with --asked: what came of each answer in the plan (asked for, or why not) is written there,
//                         for platform's ab-run (src/ab-capture-plan.ts AskedState).
//   --beside <folder>     the captures folder this run works beside (data), when its own captures go to another (--out):
//                         the ledger there is read and written, and its captures count as known, so a store's limits a
//                         day hold whichever run visits it. ab-run pictures beside a long crawl this way. Two runs on one
//                         ledger never go at the same time (<folder>/ab-captures.lock).
//   --no-claude           with --asked: Claude never looks, even with a key.
//                         With --pin, a test whose every change aims at a part of the page that is not on it (src/ab-targets.ts:
//                         the store changed the page after the test was made) gets no pinned visit; its ledger line says so
//                         (`target`), and platform's `npm run ab-broken` writes Blimp's answer on /review/ab from it.
//   --preview-bar "<css>" with --pin: one more name for the testing tool's preview bar, hidden before each pinned
//                         picture (repeat it for more). When a pinned page's bar could not be removed, the run ends
//                         with a FLAG listing what on the page may be the bar: its selector goes here, then into
//                         src/ab-tools.ts PREVIEW_WIDGET_SELECTORS so later runs know it.
//
// Which pages, and how often: src/ab-capture-plan.ts. At most two pages a store a day and forty a run; a test is tried
// at most twice, never twice in one day, and once its versions are pictured it is never asked for again. Every
// try is a line in <out>/ab-captures.jsonl (the ledger), with what came of it, and with --pin the visits it made.
//
// A page is captured as the crawl captures it (src/capture-page.ts: both widths, filed under the store's own
// name, through the Shopify lane of src/polite.ts), into a folder beside the captures first. Only a capture that
// pictured a version is kept: the page's last capture moves to <out>-archive/replaced-<day>/<host>/<page>
// (nothing is deleted), the new one takes its place, and once imported it waits in Incoming like any recapture.
// Any other is thrown away and the page keeps its last capture. It takes the crawl's lock (<out>/crawl.lock), so
// it never runs beside a crawl, and `npm run crawl -- --stop` stops it too.
//
// The crawler's rules hold (docs/bot-page.md): robots.txt and the block list, the testing tool's reports of the
// visit blocked (src/ab-guard.ts), nothing typed or submitted, nothing pressed beyond what the crawl's own flags
// above press, and no visit for a test once its versions are pictured.
import { chromium, type Browser } from 'playwright';
import { captureBrowser } from './capture-browser.js';
import { appendFile, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { claudeLooks, type ClaudeLooks } from './ab-claude.js';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AbExperiment, AbObservation } from '../web/src/contracts/ab-tests.js';
import type { Manifest } from '../web/src/contracts/manifest.js';
import { AB_CAPTURE_LIMITS, judgeCapture, pageTests, picturableTests, pinnableTests, plainHost, planAsked, planCaptures, readAsked, visitsToday, worthKeeping, type CaptureAsk, type CaptureTry, type KnownPage, type Shot } from './ab-capture-plan.js';
import { PIN_STOPPED, PinRun, previewBarFlagLines, previewReportLines, surveyLines } from './ab-pin.js';
import { AB_TARGET_RECHECK_DAYS } from './ab-targets.js';
import { buildIndex } from './build-index.js';
import { LOCK_TOUCH_MS, dropLock, takeLock, touchLock } from './crawl-lock.js';
import { capturePage, DEFAULT_CAPTURE, pageSlug, pageType, type CaptureOptions, type PageResult } from './capture-page.js';
import { discoverShopify } from './discover.js';
import { Politeness, installFetchCrashGuard, laneFor } from './polite.js';

installFetchCrashGuard();

type Options = {
  pass: string | null;
  hosts: string[];
  limit: number;
  parallel: number;
  out: string;
  dryRun: boolean;
  force: boolean;
  styles: boolean;
  clips: boolean;
  sliders: boolean;
  product: boolean;
  play: boolean;
  interact: boolean;
  pin: boolean;
  survey: boolean;
  /** ab-capture --asked: the file of "Can picture" answers (platform/src/ab-asked.ts). */
  asked: string | null;
  /** ab-capture --report: where what came of each answer goes. */
  report: string | null;
  /** ab-capture --beside: the captures folder whose ledger this run shares. */
  beside: string | null;
  bar: string[];
  /** --no-claude: Claude never looks at the reviewers' pictures. */
  noClaude: boolean;
};

function parseArgs(argv: string[]): Options {
  const o: Options = { pass: null, hosts: [], limit: AB_CAPTURE_LIMITS.pages, parallel: 2, out: 'data', dryRun: false, force: false, styles: false, clips: false, sliders: false, product: false, play: false, interact: false, pin: false, survey: false, asked: null, report: null, beside: null, bar: [], noClaude: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pass') o.pass = argv[++i];
    else if (a === '--hosts') o.hosts = (argv[++i] ?? '').split(',').map(plainHost).filter(Boolean);
    else if (a === '--limit') o.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--parallel') o.parallel = Math.max(1, Number(argv[++i]) || 1);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--force') o.force = true;
    else if (a === '--styles') o.styles = true;
    else if (a === '--clips') o.clips = true;
    else if (a === '--sliders') o.sliders = true;
    else if (a === '--product') o.product = true;
    else if (a === '--play') o.play = true;
    else if (a === '--interact') o.interact = true;
    else if (a === '--pin') o.pin = true;
    else if (a === '--survey') o.survey = o.pin = true;
    else if (a === '--no-claude') o.noClaude = true;
    else if (a === '--report' || a === '--beside') {
      const value = argv[++i];
      if (!value) {
        console.error(a === '--report' ? '--report needs the file to write, such as --report data/asked-plan.json.' : '--beside needs the captures folder to work beside, such as --beside data.');
        process.exit(1);
      }
      o[a === '--report' ? 'report' : 'beside'] = value;
    }
    else if (a === '--asked') {
      o.asked = argv[++i] ?? '';
      o.pin = true;
      if (!o.asked) {
        console.error('--asked needs the file of answers that npm run ab-asked -- --out <file> wrote.');
        process.exit(1);
      }
    }
    else if (a === '--preview-bar') {
      const name = (argv[++i] ?? '').trim();
      if (!name) {
        console.error('--preview-bar needs the CSS selector of the testing tool\'s preview bar, such as --preview-bar "#ig-preview".');
        process.exit(1);
      }
      o.bar.push(name);
    }
    else {
      console.error(`Unknown option ${a}. See the top of src/ab-capture.ts.`);
      process.exit(1);
    }
  }
  if (o.asked && o.survey) {
    console.error('--asked and --survey do not go together: a survey is about the tests nobody answered.');
    process.exit(1);
  }
  if (o.bar.length && !o.pin) {
    console.error('--preview-bar goes with --pin.');
    process.exit(1);
  }
  return o;
}

/** The lines of a JSON-lines file; none when it is not there. A line cut short by a crash is passed over. */
async function readLines<T>(file: string): Promise<T[]> {
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // cut short
    }
  }
  return out;
}

// ---- What this machine has captured ----------------------------------------------

/** Old captures live beside the captures folder, never inside it, as src/crawl.ts keeps them: the importer reads every manifest under it. */
export function archiveRoot(out: string): string {
  const abs = path.resolve(out);
  return path.join(path.dirname(abs), `${path.basename(abs)}-archive`);
}

async function folders(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
  } catch {
    return [];
  }
}

async function readManifest(file: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Manifest;
  } catch {
    return null;
  }
}

const shotsOf = (m: Manifest): Shot[] => [...(m.abVersions ?? []), ...(m.abPages ?? [])].filter((v) => v.file).map((v) => ({ experimentId: v.experimentId, variationId: v.variationId }));

/**
 * Every capture of these stores on this machine: the captures folder, and the older ones in the archive (moved
 * there by the crawl's --recapture, whole stores, as <host> or <host>-<time>, and by this script, page by page).
 */
export async function knownPages(out: string, hosts: string[]): Promise<KnownPage[]> {
  const archive = archiveRoot(out);
  const runs = await Promise.all((await folders(archive)).map(async (run) => ({ run, stores: await folders(path.join(archive, run)) })));
  const found: KnownPage[] = [];
  for (const host of hosts) {
    const dirs = [path.join(out, host)];
    for (const { run, stores } of runs) {
      for (const d of stores) if (d === host || (d.startsWith(`${host}-`) && /^\d+$/.test(d.slice(host.length + 1)))) dirs.push(path.join(archive, run, d));
    }
    for (const dir of dirs) {
      for (const page of await folders(dir)) {
        const m = await readManifest(path.join(dir, page, 'manifest.json'));
        if (m?.page?.url) found.push({ host, url: m.page.url, shots: shotsOf(m) });
      }
    }
  }
  return found;
}

/**
 * With --pin: for each store with a pinned test whose pages Blimp never captured a product or collection page of, a
 * few such pages from the store's catalogue, as the crawl finds them (src/discover.ts: two of each, robots.txt
 * applied), so a test that runs on product or collection pages has one to be tried on (Ben, 9 Dec 2026). Never throws.
 */
export async function catalogPages(polite: Politeness, observations: AbObservation[], known: KnownPage[]): Promise<KnownPage[]> {
  const found: KnownPage[] = [];
  const kind = (u: string) => { try { return pageType(new URL(u)); } catch { return ''; } };
  for (const host of new Set(observations.filter((x) => pinnableTests(x).length).map((x) => plainHost(x.host)))) {
    const mine = known.filter((k) => plainHost(k.host) === host).map((k) => kind(k.url));
    if (mine.includes('product') && mine.includes('collection')) continue;
    const d = await discoverShopify(polite, `https://${host}`, { collections: 2, products: 2 }).catch(() => null);
    for (const url of d?.urls ?? []) if (kind(url) === 'product' || kind(url) === 'collection') found.push({ host, url, shots: [] });
  }
  return found;
}

/**
 * A capture made into the staging folder, judged (src/ab-capture-plan.ts judgeCapture) and then put in its
 * place: one that pictured a version replaces the page's last capture, which moves to the archive as
 * replaced-<day>/<host>/<page> (a second the same day gets the time after its name); any other is thrown away
 * and the page keeps its last capture. Returns the ledger's lines for it, and the page's folder when it was kept.
 */
export async function settleCapture(input: { out: string; staging: string; day: string; ask: CaptureAsk; result: PageResult | null; error: string | null; when: Date; survey?: boolean }): Promise<{ lines: CaptureTry[]; kept: boolean; dir: string | null }> {
  const { out, staging, day, ask, result: r } = input;
  const slug = r?.slug ?? pageSlug(new URL(ask.url));
  const staged = path.join(staging, ask.host, slug);
  const m = r ? await readManifest(path.join(staged, 'manifest.json')) : null;
  const lines = judgeCapture(
    ask,
    r
      ? { status: r.status, reason: r.reason, blocks: r.blocks, notes: r.lines.filter((l) => /A\/B (?:pinned |page )?versions:/.test(l)).map((l) => l.trim()), shots: m ? shotsOf(m) : [], visits: r.pinnedVisits, targets: r.abTargets, checks: r.abChecks }
      : { status: 'failed', reason: input.error, blocks: 0, notes: [], shots: [] },
    input.when,
  );
  // A survey keeps nothing (ab-capture --survey).
  const kept = !input.survey && !!m && worthKeeping(lines);
  const dest = path.join(out, ask.host, slug);
  if (kept) {
    if (existsSync(dest)) {
      const aside = path.join(archiveRoot(out), `replaced-${day}`, ask.host, slug);
      await mkdir(path.dirname(aside), { recursive: true });
      await rename(dest, existsSync(aside) ? `${aside}-${Date.now()}` : aside);
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await rename(staged, dest);
  } else {
    await rm(staged, { recursive: true, force: true }).catch(() => {});
  }
  for (const l of lines) {
    l.kept = kept;
    if (input.survey) l.survey = true;
  }
  return { lines, kept, dir: kept ? dest : null };
}

// ---- The reviewers' pictures (ab-capture --asked) -----------------------------------

/** The private bucket the answers file names (platform/src/ab-asked.ts picturesBucket), else AB_PICTURES_BUCKET. */
export const picturesBucketOf = (file: unknown): string =>
  (file && typeof file === 'object' && typeof (file as { picturesBucket?: unknown }).picturesBucket === 'string' ? (file as { picturesBucket: string }).picturesBucket : '') ||
  process.env.AB_PICTURES_BUCKET?.trim() || 'sectionary-ab-pictures-944851228389';

/**
 * The pictures of the tests asked for, fetched into `dir`, by their key. One that cannot be fetched is left out (the
 * test is pictured as without it) and said so; nothing stops the run.
 */
async function fetchPictures(asks: CaptureAsk[], bucket: string, dir: string): Promise<Map<string, string>> {
  const keys = [...new Set(asks.flatMap((a) => a.tests.flatMap((t) => (t.pictures ?? []).map((p) => p.key))))];
  const files = new Map<string, string>();
  if (!keys.length) return files;
  await mkdir(dir, { recursive: true });
  const s3 = new S3Client({ region: process.env.AB_PICTURES_REGION || process.env.AWS_REGION || 'eu-west-1' });
  for (const key of keys) {
    try {
      const got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const bytes = got.Body ? await got.Body.transformToByteArray() : null;
      if (!bytes?.length) throw new Error('empty');
      const file = path.join(dir, key.replace(/[^a-z0-9.-]+/gi, '_'));
      await writeFile(file, bytes);
      files.set(key, file);
    } catch (e) {
      console.log(`  a reviewer's picture could not be fetched (${key}): ${(e as Error).name}`);
    }
  }
  return files;
}

// ---- The run ---------------------------------------------------------------------

const BROWSER_GONE = /browser:|has been closed|Target closed|Browser closed|disconnected|crashed/i;
const testName = (t: CaptureAsk['tests'][number]) => `${t.name ? `"${t.name}"` : 'a test'}${t.pinned ? ' (pinned)' : t.pages ? ' (pages)' : ''}`;

async function main(): Promise<void> {
  const o = parseArgs(process.argv.slice(2));
  const day = new Date().toISOString().slice(0, 10);
  const passFile = o.pass ?? path.join('data', 'ab-tests', `${day}.jsonl`);
  if (!existsSync(passFile)) {
    console.error(`No tests pass at ${passFile}. Run npm run ab-pass first, or name a pass with --pass.`);
    process.exit(1);
  }
  let observations = await readLines<AbObservation>(passFile);
  if (o.hosts.length) observations = observations.filter((x) => o.hosts.includes(plainHost(x.host)));
  const polite = await Politeness.fromConfig();
  const beside = o.beside ?? o.out;
  const ledger = path.join(beside, 'ab-captures.jsonl');
  const tries = await readLines<CaptureTry>(ledger);
  // ab-capture --asked: the answers, and only the stores they are about.
  const askedFile = o.asked ? JSON.parse(await readFile(o.asked, 'utf8')) : null;
  const asked = askedFile ? readAsked(askedFile) : null;
  if (asked) observations = observations.filter((x) => asked.some((a) => a.host === plainHost(x.host)));
  // With --asked every store left is one an answer is about: a template test that names no page is pictured on the
  // answer's page (planAsked), so its store counts though pageTests finds nothing there.
  const hosts = [...new Set(observations.filter((x) => asked || picturableTests(x).length || (o.pin && (pinnableTests(x).length || pageTests(x).length))).map((x) => plainHost(x.host)))];
  const known = await knownPages(o.out, hosts);
  if (path.resolve(beside) !== path.resolve(o.out)) known.push(...await knownPages(beside, hosts));
  // Each store's tests as the pass read them, for the pages of a test whose versions are other pages.
  const testsOf = new Map(observations.flatMap((x) => (x.reading?.experiments ?? []).map((e) => [`${plainHost(x.host)} ${e.id}`, e] as const)));
  // Product and collection pages for stores Blimp has none of (catalogPages); a dry run visits nothing, so it has none.
  // An asked run goes to the pages its answers give: no catalogue pages are looked up for it.
  if ((o.pin || o.survey) && !o.dryRun && !asked) {
    const more = await catalogPages(polite, observations, known);
    known.push(...more);
    if (more.length) console.log(`Catalogue pages found for ${new Set(more.map((k) => k.host)).size} store(s): ${more.length}.`);
  } else if ((o.pin || o.survey) && !asked) console.log('Dry run: no catalogue pages looked up, so tests that run only on product or collection pages Blimp never captured show as on no page.');
  const plan = asked
    ? planAsked({ observations, known, tries, asked, day, blocked: (h) => polite.isBlocked(h), limits: { ...AB_CAPTURE_LIMITS, pages: o.limit }, at: new Date().toISOString() })
    : planCaptures({ observations, known, tries, day, blocked: (h) => polite.isBlocked(h), limits: { ...AB_CAPTURE_LIMITS, pages: o.limit }, pin: o.pin, survey: o.survey, at: new Date().toISOString() });
  if (asked) console.log(`Answered "Can picture": ${asked.length} test(s), from ${o.asked}.`);
  if (asked && o.report) {
    await mkdir(path.dirname(path.resolve(o.report)), { recursive: true });
    await writeFile(o.report, `${JSON.stringify({ version: 1, answers: plan.answers ?? [] }, null, 2)}\n`);
  }

  const c = plan.counts;
  console.log(`A/B captures ${day}, from ${passFile}: ${plan.asks.length} page(s) to capture, for ${plan.asks.reduce((n, a) => n + a.tests.length, 0)} test(s).`);
  const rest = [
    c.pictured && `${c.pictured} pictured already`,
    c.today && `${c.today} tried today`,
    c.givenUp && `${c.givenUp} tried ${AB_CAPTURE_LIMITS.tries} times (given up)`,
    c.broken && `${c.broken} broken on the store (the part of the page they change is not on it; looked for again after ${AB_TARGET_RECHECK_DAYS} days)`,
    c.nowhere && `${c.nowhere} on no page where the capture would picture it`,
    c.later && `${c.later} left for the next run`,
  ].filter(Boolean);
  if (rest.length) console.log(`  other tests: ${rest.join(', ')}`);
  for (const n of plan.notes) console.log(`  ${n}`);
  for (const sk of plan.skips) console.log(`  ${sk.host}: a test skipped, never pinned · ${sk.reason}`);
  if (o.survey) console.log('  survey: every check of every pinned visit is written down and none stops the run; nothing is kept and no try is used.');
  if (o.pin && o.bar.length) console.log(`  preview bar, also hidden by these names this run: ${o.bar.join(' | ')}`);
  for (const a of plan.asks) console.log(`  ${a.url} · ${a.tests.map((t) => `${testName(t)} (${t.variations.length} versions)`).join(', ')}`);
  if (o.dryRun) {
    console.log('Dry run: nothing was visited.');
    return;
  }
  if (!plan.asks.length && !plan.skips.length) return;

  await mkdir(o.out, { recursive: true });
  await mkdir(beside, { recursive: true });
  const lock = path.join(o.out, 'crawl.lock');
  const ledgerLock = path.join(beside, 'ab-captures.lock');
  const stopFile = path.join(o.out, 'crawl.stop');
  // The crawl's own lock (src/crawl-lock.ts): one crawler at a time, whichever it is, on this machine or on machines
  // that share this folder, which see by its touches that this one runs.
  takeLock(lock, o.force);
  // And one run at a time on a ledger, wherever each keeps its captures: both count the store's visits from it.
  // takeLock ends the process when the ledger is taken: the crawl's lock, just taken, goes with it.
  const letGo = () => dropLock(lock);
  process.once('exit', letGo);
  takeLock(ledgerLock, o.force);
  process.off('exit', letGo);
  const touching = setInterval(() => { touchLock(lock); touchLock(ledgerLock); }, LOCK_TOUCH_MS);
  touching.unref();
  // A skipped test is a try like any other, so the ledger says why it was never asked for.
  if (plan.skips.length && !o.survey) await appendFile(ledger, plan.skips.map((l) => `${JSON.stringify(l)}\n`).join(''));
  dropLock(stopFile); // a stop request left over from an earlier run
  // New captures wait beside the captures folder until they are judged, never inside it: an import running
  // meanwhile would take them. A run that was killed leaves its folder behind, cleared here.
  const staging = path.join(archiveRoot(o.out), '.staging');
  await rm(staging, { recursive: true, force: true });
  // Chromium's scratch profile goes where the crawl's does: next to the captures, or where CRAWL_TMP says.
  const tmp = path.resolve(process.env.CRAWL_TMP || path.join(o.out, '.tmp'));
  await mkdir(tmp, { recursive: true });
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = tmp;

  const capture: CaptureOptions = { ...DEFAULT_CAPTURE, out: staging, styles: o.styles, clips: o.clips, sliders: o.sliders, product: o.product, play: o.play, interact: o.interact, abVersions: true, abPin: o.pin, abPinBar: o.bar.length ? o.bar : undefined };
  // The run's pinned visits: what each store has left today, and whether a failed safety check stopped them all.
  const pinRun = new PinRun(AB_CAPTURE_LIMITS.pinnedVisitsPerStore, visitsToday(tries, day), o.survey);
  // The reviewers' pictures, fetched once, only when Claude will look at them.
  const claude: ClaudeLooks | null = asked && !o.noClaude ? claudeLooks() : null;
  const pictureFiles = claude ? await fetchPictures(plan.asks, picturesBucketOf(askedFile), path.join(tmp, 'ab-pictures')) : new Map<string, string>();
  if (asked) console.log(claude ? `Claude looks at the reviewers' pictures: ${pictureFiles.size} fetched.` : `Claude does not look at the reviewers' pictures (${o.noClaude ? '--no-claude' : 'no ANTHROPIC_API_KEY'}).`);

  // One browser for the run, replaced when it dies. Playwright's own Ctrl+C handling is off: it would kill the browser under the page in flight.
  let browser: Browser | null = null;
  let launching: Promise<Browser> | null = null;
  const getBrowser = async (): Promise<Browser> => {
    if (browser && browser.isConnected()) return browser;
    if (!launching) {
      const dead = browser;
      browser = null;
      launching = (async () => {
        await dead?.close().catch(() => {});
        const b = await chromium.launch({ ...captureBrowser(), headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
        browser = b;
        launching = null;
        return b;
      })().catch((e) => {
        launching = null;
        throw e;
      });
    }
    return launching;
  };

  let stopping = false;
  const stop = () => {
    if (stopping) {
      dropLock(lock);
      dropLock(ledgerLock);
      process.exit(130);
    }
    stopping = true;
    console.log('\nStopping: the pages in flight finish first. Ctrl+C again to quit now.');
  };
  const isStopping = () => {
    if (!stopping && existsSync(stopFile)) stop();
    return stopping;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  let writes = Promise.resolve();
  const write = (lines: CaptureTry[]) => (writes = writes.then(() => appendFile(ledger, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))));

  /** One page: captured aside, judged, then kept in place of its last capture or thrown away. */
  async function captureOne(ask: CaptureAsk): Promise<{ r: PageResult | null; lines: CaptureTry[]; kept: boolean; dir: string | null }> {
    const opts: CaptureOptions = { ...capture, host: ask.host, lane: laneFor('shopify') }; // Intelligems runs on Shopify stores only
    const pinned = ask.tests.filter((t) => t.pinned).map((t) => t.experimentId);
    // A test whose versions are other pages, as the day's pass read it (src/ab-page-versions.ts).
    const paged = ask.tests.filter((t) => t.pages).map((t) => testsOf.get(`${ask.host} ${t.experimentId}`)).filter((e): e is AbExperiment => !!e);
    // A person's words for a test (ab-capture --asked), as hints to its block.
    const hints = Object.fromEntries(ask.tests.filter((t) => t.hints?.length).map((t) => [t.experimentId, t.hints!]));
    // The part a person clicked, and their pictures as fetched (ab-capture --asked).
    const parts = Object.fromEntries(ask.tests.filter((t) => t.part).map((t) => [t.experimentId, t.part!]));
    const pictures = Object.fromEntries(ask.tests
      .map((t) => [t.experimentId, (t.pictures ?? []).flatMap((p) => (pictureFiles.has(p.key) ? [{ versionId: p.versionId, file: pictureFiles.get(p.key)! }] : []))] as const)
      .filter(([, list]) => list.length));
    const given = { ...(Object.keys(hints).length ? { hints } : {}), ...(Object.keys(parts).length ? { parts } : {}), ...(Object.keys(pictures).length ? { pictures, claude } : {}) };
    const pin = o.pin && (pinned.length || paged.length) ? { run: pinRun, tests: pinned, pages: paged, ...given } : undefined;
    // Pinning stopped earlier in the run, and the page was asked for nothing else: not visited at all.
    if (pin && pinRun.stopped && pinned.length + paged.length === ask.tests.length) {
      const when = new Date();
      const lines = ask.tests.map((t): CaptureTry => ({ day: when.toISOString().slice(0, 10), at: when.toISOString(), host: ask.host, experimentId: t.experimentId, url: ask.url, outcome: 'skipped', pictures: 0, reason: `${PIN_STOPPED}: ${pinRun.stopped}`, ...(t.answer ? { answer: t.answer } : {}) }));
      await write(lines);
      return { r: null, lines, kept: false, dir: null };
    }
    let r: PageResult | null = null;
    let error: string | null = null;
    try {
      r = await capturePage(await getBrowser(), ask.url, opts, polite, pin);
      if (r.status === 'failed' && r.reason && BROWSER_GONE.test(r.reason) && !isStopping()) r = await capturePage(await getBrowser(), ask.url, opts, polite, pin);
    } catch (e) {
      error = (e as Error).message.split('\n')[0];
    }
    const settled = await settleCapture({ out: o.out, staging, day, ask, result: r, error, when: new Date(), survey: o.survey });
    await write(settled.lines);
    return { r, ...settled };
  }

  // A store's pages one after the other; stores side by side.
  const stores = new Map<string, CaptureAsk[]>();
  for (const a of plan.asks) stores.set(a.host, [...(stores.get(a.host) ?? []), a]);
  const queue = [...stores.values()];
  const total = plan.asks.length;
  let finished = 0;
  const keptDirs: string[] = [];
  const worker = async () => {
    for (let asks = queue.shift(); asks && !isStopping(); asks = queue.shift()) {
      for (const ask of asks) {
        if (isStopping()) break;
        const t0 = Date.now();
        const one = await captureOne(ask);
        finished++;
        if (one.dir) keptDirs.push(one.dir);
        const what = one.lines.map((l) => `${testName(ask.tests.find((t) => t.experimentId === l.experimentId)!)}: ${l.outcome}${l.pictures ? ` (${l.pictures} picture(s))` : ''}${l.visits ? ` · ${l.visits} pinned visit(s)` : ''}${l.reason && l.outcome !== 'pictured' ? ` · ${l.reason.slice(0, 160)}` : ''}`);
        console.log(`[${finished}/${total}] ${ask.url} · ${one.r ? `${one.r.status} · ${one.r.blocks} blocks` : one.lines.length && one.lines.every((l) => l.outcome === 'skipped') ? 'skipped, not visited' : 'failed'} · ${what.join(' · ')} · ${one.kept ? 'kept' : 'not kept'} · ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(o.parallel, queue.length) }, worker));
    await writes;
  } finally {
    await (browser as Browser | null)?.close().catch(() => {});
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    // A folder of its own had no captures to set aside: the empty folder beside it goes too.
    if (o.beside) await rmdir(archiveRoot(o.out)).catch(() => {});
    clearInterval(touching);
    dropLock(ledgerLock);
    dropLock(lock);
    dropLock(stopFile);
  }

  const kept = [...new Set(keptDirs)];
  if (pinRun.stopped) console.log(`\nPinning stopped for the rest of this run: ${pinRun.stopped}. Nothing more was pinned; the ledger says so on the tests it touched.`);
  // A preview bar that was not removed is flagged loudly, with what on the page may be it, so a person can name it.
  if (pinRun.bar) for (const line of previewBarFlagLines(pinRun.bar)) console.log(line);
  if (pinRun.reports) for (const line of previewReportLines(pinRun.reports)) console.log(line);
  if (o.survey) for (const line of surveyLines(pinRun.surveyed)) console.log(line);
  if (kept.length) await buildIndex(o.out).catch(() => 0);
  console.log(`\n${finished} page(s) captured${stopping ? ' (stopped early)' : ''}: ${kept.length} kept with version pictures, ${finished - kept.length} thrown away (each page keeps its last capture). The tries are in ${ledger}.`);
  if (!kept.length) return;
  console.log(`\nNext, as after a crawl: the kept pages' pictures, then the pages into the database, where they wait in Incoming (run "ab-capture ${day}").`);
  for (const line of nextSteps(kept, day)) console.log(line);
}

/**
 * What to run, from the repository root, once a run kept pages: their pictures, then the pages into the database.
 * The image pipeline and the importer each go through the whole folder they are given, so these name the pages
 * kept rather than all of the captures folder; one run label, so the day's pages wait together in Incoming.
 */
export function nextSteps(dirs: string[], day: string): string[] {
  const arg = (from: string, dir: string) => {
    const p = path.relative(from, dir).split(path.sep).join('/');
    return /\s/.test(p) ? `"${p}"` : p;
  };
  return [
    ...dirs.map((d) => `npm run image-process -- ${arg('.', d)}`),
    'cd platform',
    ...dirs.map((d) => `npm run import -- ${arg('platform', d)} --run "ab-capture ${day}"`),
  ];
}

// Run from the command line; imported by its tests, it runs nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
