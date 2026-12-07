// npm test: the queue's journal (src/queue.ts): WAL on a computer's disk, as before; DELETE where QUEUE_JOURNAL_MODE
// says so, as the crawler's task in AWS does, its queue being on a network file system.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { journalMode, Queue } from './queue.js';

const journalOf = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode;
  } finally {
    db.close();
  }
};

test('QUEUE_JOURNAL_MODE: WAL unless it says DELETE, and nothing else', () => {
  assert.equal(journalMode({}), 'WAL');
  assert.equal(journalMode({ QUEUE_JOURNAL_MODE: 'delete' }), 'DELETE');
  assert.equal(journalMode({ QUEUE_JOURNAL_MODE: ' WAL ' }), 'WAL');
  assert.throws(() => journalMode({ QUEUE_JOURNAL_MODE: 'off; drop table stores' }), /WAL or DELETE/);
});

test('the queue keeps the journal it is told to, and a queue made with WAL turns into DELETE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crawl-queue-'));
  const before = process.env.QUEUE_JOURNAL_MODE;
  try {
    const file = join(dir, 'queue.sqlite');
    delete process.env.QUEUE_JOURNAL_MODE;
    let q = new Queue(file);
    q.enqueue([{ host: 'a.com' }]);
    q.close();
    assert.equal(journalOf(file), 'wal');

    process.env.QUEUE_JOURNAL_MODE = 'DELETE';
    q = new Queue(file);
    assert.equal(q.counts().pending, 1, 'the stores are still there');
    q.close();
    assert.equal(journalOf(file), 'delete');
    assert.ok(!existsSync(`${file}-wal`), 'no WAL file is left beside it');
  } finally {
    if (before === undefined) delete process.env.QUEUE_JOURNAL_MODE;
    else process.env.QUEUE_JOURNAL_MODE = before;
    rmSync(dir, { recursive: true, force: true });
  }
});
