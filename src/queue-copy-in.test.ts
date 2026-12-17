// npm test: a computer's queue copied in (src/queue-copy-in.ts), as before the first crawl in AWS. It is checked,
// switched from WAL to the DELETE journal on this machine's own disk, and put in place in one step. A queue that has
// stores is replaced only with --replace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { copyIn, describe, sourceOf } from './queue-copy-in.js';
import { Queue } from './queue.js';

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

const journalOf = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode;
  } finally {
    db.close();
  }
};

/** A queue made with QUEUE_JOURNAL_MODE as given (unset: WAL, as on a computer), holding `hosts`, closed. */
function queueAt(file: string, hosts: string[], mode?: 'DELETE'): void {
  const before = process.env.QUEUE_JOURNAL_MODE;
  if (mode) process.env.QUEUE_JOURNAL_MODE = mode;
  else delete process.env.QUEUE_JOURNAL_MODE;
  try {
    const q = new Queue(file);
    if (hosts.length) q.enqueue(hosts.map((host) => ({ host })));
    q.close();
  } finally {
    if (before === undefined) delete process.env.QUEUE_JOURNAL_MODE;
    else process.env.QUEUE_JOURNAL_MODE = before;
  }
}

/** The computer's queue: WAL, three stores, one of them done with its page, one still running when it stopped. */
function computerQueue(file: string): void {
  queueAt(file, ['a.com', 'b.com', 'c.com']);
  const before = process.env.QUEUE_JOURNAL_MODE;
  delete process.env.QUEUE_JOURNAL_MODE;
  try {
    const q = new Queue(file);
    const a = q.claim()!;
    q.recordPage(a.host, { url: `https://${a.host}/`, type: 'home', status: 'captured', reason: null, blocks: 3, desktopMs: 10, mobileMs: 10 });
    q.finish(a.host, { status: 'done', reason: null, pagesTotal: 1, pagesOk: 1, blocks: 3, ms: 20 });
    q.claim(); // running when the computer stopped
    q.close();
  } finally {
    if (before === undefined) delete process.env.QUEUE_JOURNAL_MODE;
    else process.env.QUEUE_JOURNAL_MODE = before;
  }
}

function inDir(run: (dir: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'queue-copy-in-test-'));
    try {
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('where the queue comes from: --from, else queue.sqlite in the hand-over bucket the task names', () => {
  assert.deepEqual(sourceOf('x/queue.sqlite', {}), { kind: 'file', file: 'x/queue.sqlite' });
  assert.deepEqual(sourceOf('s3://b/old/queue.sqlite', {}), { kind: 's3', bucket: 'b', key: 'old/queue.sqlite' });
  assert.deepEqual(sourceOf(null, { CRAWLER_HANDOVER: 's3://hand-over/' }), { kind: 's3', bucket: 'hand-over', key: 'queue.sqlite' });
  assert.deepEqual(sourceOf('elsewhere.sqlite', { CRAWLER_HANDOVER: 's3://hand-over' }), { kind: 'file', file: 'elsewhere.sqlite' }, '--from comes first');
  assert.throws(() => sourceOf(null, {}), /Where is the computer's queue\?/);
  assert.throws(() => sourceOf('s3://only-a-bucket', {}), /names no file/);
});

test("a computer's WAL queue is copied in whole, with the DELETE journal, and the computer's file is left as it was", inDir(async (dir) => {
  const from = join(dir, 'computer', 'queue.sqlite');
  mkdirSync(join(dir, 'computer'));
  computerQueue(from);
  assert.equal(journalOf(from), 'wal');
  const hash = sha256(from);
  const db = join(dir, 'aws', 'data', 'queue.sqlite');
  const tmp = join(dir, 'tmp');

  const r = await copyIn({ kind: 'file', file: from }, db, { replace: false, tmp });
  assert.equal(r.sha256, hash, 'the sha256 printed is the computer\'s file\'s');
  assert.equal(sha256(from), hash, 'the computer\'s file is not changed');
  assert.equal(r.journalBefore, 'wal');
  assert.equal(r.replaced, null);
  assert.deepEqual(r.summary, { stores: 3, byStatus: { done: 1, pending: 1, running: 1 }, pages: 1, journal: 'delete' });
  assert.equal(journalOf(db), 'delete');
  assert.deepEqual(readdirSync(join(dir, 'aws', 'data')), ['queue.sqlite'], 'nothing beside it: no -wal, -shm, -journal or half-copied file');
  assert.deepEqual(readdirSync(tmp), [], 'nothing is left on the local disk');

  const lines = describe(r, 'data/queue.sqlite');
  assert.ok(lines.includes('  Journal: WAL on the computer, DELETE here.'));
  assert.ok(lines.includes('  data/queue.sqlite now holds 3 store(s) (done 1, pending 1, running 1) and 1 page(s).'));
  assert.ok(lines.some((line) => line.includes('1 store(s) were running when the computer stopped')));

  // The crawler opens it as it does in AWS, and finds what the computer had.
  const before = process.env.QUEUE_JOURNAL_MODE;
  process.env.QUEUE_JOURNAL_MODE = 'DELETE';
  const q = new Queue(db);
  try {
    assert.deepEqual(q.counts(), { done: 1, pending: 1, running: 1 });
    assert.equal(q.resetRunning(), 1, 'the store that was running goes back in line');
    assert.equal(q.pageCaptured('a.com', 'https://a.com/')?.blocks, 3, 'its pages are known, so they are not captured again');
  } finally {
    q.close();
    if (before === undefined) delete process.env.QUEUE_JOURNAL_MODE;
    else process.env.QUEUE_JOURNAL_MODE = before;
  }
}));

test('a queue that has stores is replaced only with --replace; an empty one is replaced', inDir(async (dir) => {
  const from = join(dir, 'computer.sqlite');
  computerQueue(from);
  const db = join(dir, 'data', 'queue.sqlite');
  mkdirSync(join(dir, 'data'));
  const tmp = join(dir, 'tmp');

  queueAt(db, ['x.com'], 'DELETE');
  await assert.rejects(copyIn({ kind: 'file', file: from }, db, { replace: false, tmp }), /already holds 1 store\(s\), so it stays as it is/);
  const q = new DatabaseSync(db, { readOnly: true });
  assert.deepEqual(q.prepare('select host from stores').all().map((r) => (r as { host: string }).host), ['x.com'], 'it was left as it was');
  q.close();

  const replaced = await copyIn({ kind: 'file', file: from }, db, { replace: true, tmp });
  assert.equal(replaced.replaced, 1);
  assert.equal(replaced.summary.stores, 3);

  rmSync(db);
  queueAt(db, [], 'DELETE'); // as crawl --report leaves one on a new file system
  const overEmpty = await copyIn({ kind: 'file', file: from }, db, { replace: false, tmp });
  assert.equal(overEmpty.replaced, 0);
  assert.equal(overEmpty.summary.stores, 3);
  assert.ok(describe(overEmpty, 'data/queue.sqlite').includes('  It took the place of an empty queue.'));

  writeFileSync(db, 'a file that is no database '.repeat(40));
  await assert.rejects(copyIn({ kind: 'file', file: from }, db, { replace: false, tmp }), /is there, but SQLite cannot read it/);
  const overBroken = await copyIn({ kind: 'file', file: from }, db, { replace: true, tmp });
  assert.equal(overBroken.replaced, 'unreadable');
  assert.equal(overBroken.summary.stores, 3);
}));

test('what is not a crawl queue is refused, and nothing is put in place', inDir(async (dir) => {
  const db = join(dir, 'data', 'queue.sqlite');
  const tmp = join(dir, 'tmp');

  const text = join(dir, 'notes.sqlite');
  writeFileSync(text, 'not a database at all, just some words that go on for a while '.repeat(20));
  await assert.rejects(copyIn({ kind: 'file', file: text }, db, { replace: false, tmp }), /it is not a queue SQLite can read: .*Nothing was changed\./);

  const other = join(dir, 'other.sqlite');
  const o = new DatabaseSync(other);
  o.exec('create table notes (text text)');
  o.close();
  await assert.rejects(copyIn({ kind: 'file', file: other }, db, { replace: false, tmp }), /it has no stores table, so it is not a crawl queue/);

  await assert.rejects(copyIn({ kind: 'file', file: join(dir, 'missing.sqlite') }, db, { replace: false, tmp }), /missing\.sqlite is not there/);

  assert.ok(!existsSync(db), 'no queue was made');
  assert.deepEqual(readdirSync(tmp), [], 'nothing is left on the local disk');
}));

test('a queue that is open, or holds changes not yet in its file, is not copied, nor copied over', inDir(async (dir) => {
  const from = join(dir, 'computer.sqlite');
  computerQueue(from);
  const db = join(dir, 'data', 'queue.sqlite');
  mkdirSync(join(dir, 'data'));
  const tmp = join(dir, 'tmp');

  writeFileSync(`${from}-wal`, 'frames not yet in the file'.repeat(40));
  await assert.rejects(copyIn({ kind: 'file', file: from }, db, { replace: false, tmp }), /computer\.sqlite-wal is beside it, and not empty/);
  writeFileSync(`${from}-journal`, 'half a write'.repeat(40));
  rmSync(`${from}-wal`);
  await assert.rejects(copyIn({ kind: 'file', file: from }, db, { replace: false, tmp }), /computer\.sqlite-journal is beside it, and not empty/);
  rmSync(`${from}-journal`);

  // What a connection that only reads leaves behind: an empty -wal and an -shm. They hold nothing, so they stop nothing.
  writeFileSync(`${from}-wal`, '');
  writeFileSync(`${from}-shm`, 'index');
  assert.equal((await copyIn({ kind: 'file', file: from }, db, { replace: false, tmp })).summary.stores, 3);
  rmSync(db);

  queueAt(db, [], 'DELETE');
  writeFileSync(`${db}-journal`, '');
  await assert.rejects(copyIn({ kind: 'file', file: from }, db, { replace: true, tmp }), /queue\.sqlite-journal is there: a run has the queue open/);
}));
