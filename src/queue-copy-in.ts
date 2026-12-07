// A computer's crawl queue, copied in once (docs/CRAWLER-AWS.md, "Carrying a computer's queue over"): before the first
// crawl in AWS, the queue there becomes the one the computer crawled with, so a crawl carries on where the computer left
// off instead of capturing again every store Blimp already has.
//
//   npm run queue-copy-in                                 in AWS: queue.sqlite in the hand-over bucket (CRAWLER_HANDOVER)
//   npm run queue-copy-in -- --from path/to/queue.sqlite   a file on this machine
//   npm run queue-copy-in -- --from s3://bucket/key        an object this process may read
//
//   --db data/queue.sqlite   where it goes
//   --replace                even over a queue that has stores (what it knew is then forgotten)
//
// It holds data/crawl.lock while it works, so no crawl starts meanwhile. The file is fetched to this machine's own
// disk first (CRAWL_TMP), and checked there: SQLite's integrity check, and the queue's two tables. There it is also
// switched from the WAL journal a computer keeps to the DELETE journal a network file system needs (src/queue.ts,
// journalMode). Only then is it written beside the queue under another name, and renamed over it in one step.
// A queue that has stores is replaced only with --replace. An empty one is replaced without asking:
// `crawl --report` leaves one on a new file system.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { dropLock, takeLock } from './crawl-lock.js';

export type Source = { kind: 'file'; file: string } | { kind: 's3'; bucket: string; key: string };

/** What a queue holds: its stores by status, its pages, and its journal. */
export type QueueSummary = { stores: number; byStatus: Record<string, number>; pages: number; journal: string };

export type CopyInResult = {
  /** The source as it was named. */
  from: string;
  bytes: number;
  /** The file as it was fetched, before its journal was switched: the same as the computer's. */
  sha256: string;
  /** The journal the computer kept: wal, as a rule. */
  journalBefore: string;
  /** The stores of the queue it replaced: null where there was none, 'unreadable' for a file SQLite could not read. */
  replaced: number | 'unreadable' | null;
  /** The queue now in place, read back from it. */
  summary: QueueSummary;
};

/** The files SQLite keeps beside a database while it is open, or after a run that did not close it. */
const BESIDE = ['-journal', '-wal', '-shm'];

/**
 * Of the files beside a computer's queue, the one that holds what the file alone lacks: a WAL with changes not yet in
 * the file, or the journal of a write that did not finish. Empty ones hold nothing: a connection that only reads a WAL
 * queue (review-sheets, say) leaves an empty -wal and an -shm behind.
 */
const unfinished = (file: string) => ['-wal', '-journal'].find((s) => existsSync(file + s) && statSync(file + s).size > 0);

export const nameOf = (source: Source) => (source.kind === 's3' ? `s3://${source.bucket}/${source.key}` : source.file);

/** Where the computer's queue is: --from, else queue.sqlite in the hand-over bucket the task names (CRAWLER_HANDOVER). */
export function sourceOf(from: string | null, env: NodeJS.ProcessEnv = process.env): Source {
  const handover = env.CRAWLER_HANDOVER?.trim().replace(/\/+$/, '');
  const where = from ?? (handover ? `${handover}/queue.sqlite` : null);
  if (!where) {
    throw new Error("Where is the computer's queue? --from path/to/queue.sqlite, or --from s3://bucket/key. In AWS the task "
      + 'names the hand-over bucket (CRAWLER_HANDOVER), where it looks for queue.sqlite (docs/CRAWLER-AWS.md).');
  }
  const s3 = /^s3:\/\/([^/]+)\/(.+)$/.exec(where);
  if (s3) return { kind: 's3', bucket: s3[1], key: s3[2] };
  if (where.startsWith('s3://')) throw new Error(`${where} names no file: s3://bucket/key.`);
  return { kind: 'file', file: where };
}

/** Fetches the source to `file`, on this machine's own disk. */
async function fetchTo(source: Source, file: string): Promise<void> {
  if (source.kind === 'file') {
    if (!existsSync(source.file)) throw new Error(`${source.file} is not there.`);
    const side = unfinished(source.file);
    if (side) {
      throw new Error(`${source.file}${side} is beside it, and not empty: the queue is open, or holds changes not yet in `
        + 'the file. Stop every crawl there; then npm run crawl -- --report, run once, folds them in.');
    }
    copyFileSync(source.file, file);
    return;
  }
  const s3 = new S3Client({ region: process.env.AWS_REGION || 'eu-west-1' });
  let bytes: Uint8Array;
  try {
    const got = await s3.send(new GetObjectCommand({ Bucket: source.bucket, Key: source.key }));
    if (!got.Body) throw new Error('S3 sent no body');
    bytes = await got.Body.transformToByteArray();
  } catch (e) {
    const name = (e as { name?: string }).name ?? '';
    if (['NoSuchKey', 'NotFound', 'AccessDenied', 'NoSuchBucket'].includes(name)) {
      throw new Error(`${nameOf(source)} is not there, or this task may not read it (${name}). Upload the computer's `
        + 'data/queue.sqlite there first, as queue.sqlite (docs/CRAWLER-AWS.md).');
    }
    throw e;
  }
  writeFileSync(file, bytes);
}

function summaryOf(db: DatabaseSync): QueueSummary {
  const byStatus: Record<string, number> = {};
  for (const r of db.prepare('select status, count(*) n from stores group by status order by status').all() as { status: string; n: number }[]) {
    byStatus[r.status] = Number(r.n);
  }
  return {
    stores: Object.values(byStatus).reduce((a, b) => a + b, 0),
    byStatus,
    pages: Number((db.prepare('select count(*) n from pages').get() as { n: number }).n),
    journal: (db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode,
  };
}

/**
 * Checks the fetched copy, on this machine's own disk, and gives it the DELETE journal: SQLite's integrity check
 * passes, and it has the queue's two tables. Returns the journal it had, and what it holds.
 */
export function prepareCopy(file: string): { journalBefore: string; summary: QueueSummary } {
  const db = new DatabaseSync(file);
  try {
    let check: string;
    try {
      check = (db.prepare('pragma integrity_check').all() as { integrity_check: string }[]).map((r) => r.integrity_check).join('; ');
    } catch (e) {
      throw new Error(`it is not a queue SQLite can read: ${(e as Error).message}`);
    }
    if (check !== 'ok') throw new Error(`SQLite's integrity check fails: ${check.slice(0, 300)}`);
    const tables = (db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]).map((r) => r.name);
    for (const table of ['stores', 'pages']) {
      if (!tables.includes(table)) throw new Error(`it has no ${table} table, so it is not a crawl queue`);
    }
    const journalBefore = (db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode;
    const now = (db.prepare('pragma journal_mode = delete').get() as { journal_mode: string }).journal_mode;
    if (now !== 'delete') throw new Error(`its journal could not be switched to DELETE: it is still ${now}`);
    return { journalBefore, summary: summaryOf(db) };
  } finally {
    db.close();
  }
}

/**
 * The stores of the queue at `file`: 0 for a database with no stores table yet. Throws where SQLite cannot read it.
 * Opened as the crawler opens it, not read-only: a computer's queue keeps WAL, and closing a connection that may write
 * leaves no -wal or -shm behind.
 */
export function storesIn(file: string): number {
  const db = new DatabaseSync(file);
  try {
    const has = db.prepare("select 1 from sqlite_master where type = 'table' and name = 'stores'").get();
    return has ? Number((db.prepare('select count(*) n from stores').get() as { n: number }).n) : 0;
  } finally {
    db.close();
  }
}

/** Reads back the queue at `file`, as the crawler will find it. */
export function readBack(file: string): QueueSummary {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return summaryOf(db);
  } finally {
    db.close();
  }
}

/**
 * Copies the queue at `source` to `db`. The crawl lock is the caller's to hold. `tmp` is a folder on this machine's own
 * disk, where the copy is fetched and checked; nothing of it is left there.
 */
export async function copyIn(source: Source, db: string, o: { replace: boolean; tmp: string }): Promise<CopyInResult> {
  const side = BESIDE.find((s) => existsSync(db + s));
  if (side) {
    throw new Error(`${db}${side} is there: a run has the queue open, or one ended without closing it. `
      + 'Try again once nothing runs (crawl --report says).');
  }
  let replaced: CopyInResult['replaced'] = null;
  if (existsSync(db)) {
    try {
      replaced = storesIn(db);
    } catch (e) {
      if (!o.replace) throw new Error(`${db} is there, but SQLite cannot read it (${(e as Error).message}). With --replace, the computer's queue takes its place.`);
      replaced = 'unreadable';
    }
    if (typeof replaced === 'number' && replaced > 0 && !o.replace) {
      throw new Error(`${db} already holds ${replaced.toLocaleString('en-US')} store(s), so it stays as it is. `
        + "If the computer's queue should take its place anyway, add --replace: what this queue knows is then forgotten.");
    }
  }

  mkdirSync(o.tmp, { recursive: true });
  const work = mkdtempSync(path.join(o.tmp, 'queue-copy-in-'));
  try {
    const local = path.join(work, 'queue.sqlite');
    await fetchTo(source, local);
    const bytes = statSync(local).size;
    const sha256 = createHash('sha256').update(readFileSync(local)).digest('hex');
    let prepared: ReturnType<typeof prepareCopy>;
    try {
      prepared = prepareCopy(local);
    } catch (e) {
      throw new Error(`${nameOf(source)}: ${(e as Error).message}. Nothing was changed.`);
    }
    const left = BESIDE.find((s) => existsSync(local + s));
    if (left) throw new Error(`SQLite left ${left} beside the copy after switching its journal. Nothing was changed.`);

    mkdirSync(path.dirname(db), { recursive: true });
    const next = `${db}.copy-in-${process.pid}.new`;
    try {
      copyFileSync(local, next);
      renameSync(next, db);
    } finally {
      rmSync(next, { force: true });
    }
    const summary = readBack(db);
    if (summary.stores !== prepared.summary.stores || summary.pages !== prepared.summary.pages) {
      throw new Error(`${db} reads back ${summary.stores} store(s) and ${summary.pages} page(s), not the ${prepared.summary.stores} and ${prepared.summary.pages} that were copied.`);
    }
    return { from: nameOf(source), bytes, sha256, journalBefore: prepared.journalBefore, replaced, summary };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** What the run prints once the queue is in place. */
export function describe(r: CopyInResult, db: string): string[] {
  const n = (x: number) => x.toLocaleString('en-US');
  const statuses = Object.entries(r.summary.byStatus).map(([status, count]) => `${status} ${n(count)}`).join(', ');
  const lines = [
    `Copied in: ${r.from}, ${(r.bytes / 1e6).toFixed(1)} MB.`,
    `  sha256 ${r.sha256}`,
    '  The computer\'s file has the same sha256: in PowerShell, Get-FileHash data\\queue.sqlite; elsewhere, sha256sum data/queue.sqlite.',
    `  Journal: ${r.journalBefore.toUpperCase()} on the computer, ${r.summary.journal.toUpperCase()} here.`,
    `  ${db} now holds ${n(r.summary.stores)} store(s)${statuses ? ` (${statuses})` : ''} and ${n(r.summary.pages)} page(s).`,
    r.replaced === null ? '  There was no queue here before.'
      : r.replaced === 'unreadable' ? '  It took the place of a file SQLite could not read (--replace).'
      : r.replaced === 0 ? '  It took the place of an empty queue.'
      : `  It took the place of a queue of ${n(r.replaced)} store(s) (--replace).`,
  ];
  const running = r.summary.byStatus.running ?? 0;
  if (running) lines.push(`  ${n(running)} store(s) were running when the computer stopped: the next crawl puts them back in line.`);
  lines.push('Next: crawl --report shows the same numbers as npm run crawl -- --report on the computer.');
  return lines;
}

function parseArgs(argv: string[]): { from: string | null; db: string; replace: boolean } {
  const o = { from: null as string | null, db: path.join('data', 'queue.sqlite'), replace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`${a} needs a value. See the header of src/queue-copy-in.ts.`);
      return v;
    };
    if (a === '--from') o.from = value();
    else if (a === '--db') o.db = value();
    else if (a === '--replace') o.replace = true;
    else throw new Error(`Unknown argument ${a}. See the header of src/queue-copy-in.ts.`);
  }
  return o;
}

async function main(): Promise<void> {
  let o: ReturnType<typeof parseArgs>;
  let source: Source;
  try {
    o = parseArgs(process.argv.slice(2));
    source = sourceOf(o.from);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  const folder = path.dirname(o.db);
  mkdirSync(folder, { recursive: true });
  const lock = path.join(folder, 'crawl.lock');
  takeLock(lock, false); // no crawl starts while the queue changes under it; a running one stops this here
  try {
    const result = await copyIn(source, o.db, { replace: o.replace, tmp: process.env.CRAWL_TMP || tmpdir() });
    for (const line of describe(result, o.db)) console.log(line);
  } catch (e) {
    console.error(`STOPPED: ${(e as Error).message}`);
    process.exitCode = 1;
  } finally {
    dropLock(lock);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
