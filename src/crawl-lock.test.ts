// npm test: one crawl at a time (src/crawl-lock.ts), on one machine as before and across machines that share the
// output folder, as the crawler's tasks in AWS do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLock, LOCK_STALE_MS, machineName, stillRuns, takeLock, takeOver, touchLock, type Lock } from './crawl-lock.js';

const withLock = (fn: (file: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'crawl-lock-'));
  try {
    fn(join(dir, 'crawl.lock'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const NO_SUCH_PID = 2 ** 30;

test('on this machine, the process id says whether the crawl runs', () => {
  withLock((file) => {
    writeFileSync(file, '{}');
    const here = { pid: process.pid, host: hostname() };
    assert.equal(stillRuns({ pid: process.ppid, startedAt: 'x', host: here.host }, file), true, 'a live process holds it');
    assert.equal(stillRuns({ pid: process.ppid, startedAt: 'x' }, file), true, 'a lock from before hosts were written counts as this machine\'s');
    assert.equal(stillRuns({ pid: NO_SUCH_PID, startedAt: 'x', host: here.host }, file), false, 'a dead process does not');
  });
});

test('a lock with this process\'s own id is not held: a container started again gets the killed crawl\'s id', () => {
  withLock((file) => {
    writeFileSync(file, '{}');
    assert.equal(stillRuns({ pid: process.pid, startedAt: 'x', host: hostname() }, file), false);
    assert.equal(stillRuns({ pid: process.pid, startedAt: 'x' }, file), false);
  });
});

test('from another machine, only a recent touch says the crawl runs', () => {
  withLock((file) => {
    const held: Lock = { pid: process.pid, startedAt: 'x', host: 'ip-10-0-0-1.eu-west-1.compute.internal' };
    const here = { pid: 7, host: 'ip-10-0-0-2.eu-west-1.compute.internal' };
    writeFileSync(file, JSON.stringify(held));
    assert.equal(stillRuns(held, file, here), true, 'just written');
    const old = new Date(Date.now() - LOCK_STALE_MS - 60_000);
    utimesSync(file, old, old);
    assert.equal(stillRuns(held, file, here), false, 'untouched for longer than LOCK_STALE_MS');
    touchLock(file);
    assert.equal(stillRuns(held, file, here), true, 'touched again');
    rmSync(file);
    assert.equal(stillRuns(held, file, here), false, 'gone');
    touchLock(file); // a lock that is gone stays gone
    assert.equal(stillRuns(held, file, here), false);
  });
});

test('in an ECS task the machine is the task\'s container, as a new task can get the host name of a killed one', () => {
  assert.equal(machineName({}), hostname());
  assert.equal(machineName({ ECS_CONTAINER_METADATA_URI_V4: 'http://169.254.170.2/v4/new-task-1' }), `${hostname()}/new-task-1`);
  withLock((file) => {
    // The killed task's crawl had this host name, and in its container the id of a process that runs here.
    const held: Lock = { pid: process.ppid, startedAt: 'x', host: `${hostname()}/killed-task-1` };
    writeFileSync(file, JSON.stringify(held));
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(file, old, old);
    assert.equal(stillRuns(held, file, { pid: process.pid, host: `${hostname()}/new-task-1` }), false);
  });
});

test('the lock is made only where there is none, whole, and nothing is left beside it', () => {
  withLock((file) => {
    assert.equal(createLock(file, '{"pid":1}'), true);
    assert.equal(createLock(file, '{"pid":2}'), false, 'a second crawl does not get it');
    assert.equal(readFileSync(file, 'utf8'), '{"pid":1}');
    assert.deepEqual(readdirSync(dirname(file)), ['crawl.lock']);
  });
});

test('a lock is taken over only if it is still the one judged gone', () => {
  withLock((file) => {
    writeFileSync(file, 'judged gone');
    takeOver(file, 'judged gone');
    assert.equal(existsSync(file), false);
    // Another crawl took the lock over between the judging and the move: its lock goes back.
    writeFileSync(file, 'another crawl');
    takeOver(file, 'judged gone');
    assert.equal(readFileSync(file, 'utf8'), 'another crawl');
    takeOver(`${file}.none`, 'x'); // nothing there: nothing happens
    assert.deepEqual(readdirSync(dirname(file)), ['crawl.lock']);
  });
});

test('takeLock makes the lock where there is none, and takes over an unreadable one', () => {
  withLock((file) => {
    takeLock(file, false);
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as Lock).pid, process.pid);
    writeFileSync(file, 'not a lock');
    takeLock(file, false);
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as Lock).pid, process.pid);
    assert.deepEqual(readdirSync(dirname(file)), ['crawl.lock']);
  });
});

test('takeLock takes over a lock another machine stopped touching, and writes this machine into it', () => {
  withLock((file) => {
    writeFileSync(file, JSON.stringify({ pid: 12, startedAt: '2026-12-01T00:00:00.000Z', host: 'gone-task' } satisfies Lock));
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    utimesSync(file, old, old);
    takeLock(file, false);
    const now = JSON.parse(readFileSync(file, 'utf8')) as Lock;
    assert.equal(now.pid, process.pid);
    assert.equal(now.host, hostname());
    assert.ok(Date.now() - Date.parse(now.startedAt) < 60_000);
  });
});
