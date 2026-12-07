// One crawl at a time (src/crawl.ts): <out>/crawl.lock says which process runs the crawl, on which machine, since when.
//
// On one machine the process id says whether that crawl still runs. Where machines that cannot see each other's
// processes share the output folder (the crawler's tasks in AWS share one file system, docs/CRAWLER-AWS.md), a
// running crawl touches its lock every 30 seconds, and a lock written on another machine counts as held while it was
// touched in the last three minutes.
//
// The lock is made only where there is none: written whole beside it, then linked into place, which fails where a lock
// is, on a network file system such as EFS too. So of two crawls that start together exactly one gets it, and no crawl
// ever reads a half-written lock. A lock that is no longer held is moved aside first, and only if it is still the one
// that was judged: a crawl that took it over meanwhile keeps it.
import { linkSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';

export const LOCK_TOUCH_MS = 30_000;
export const LOCK_STALE_MS = 3 * 60_000;

/** What a lock holds. Locks written before the machine was recorded have no host, and count as this machine's. */
export type Lock = { pid: number; startedAt: string; host?: string };

/**
 * This machine, as a lock names it: its host name and, in an ECS task, the task's container. A new task can get the
 * address, and so the host name, of a task that was killed, and its processes the ids that task's had: by host name
 * alone, the killed task's lock would look held.
 */
export function machineName(env: NodeJS.ProcessEnv = process.env): string {
  const container = env.ECS_CONTAINER_METADATA_URI_V4?.split('/').filter(Boolean).pop();
  return container ? `${hostname()}/${container}` : hostname();
}

/** Whether the crawl that wrote `held` to `file` still runs, as this process sees it. */
export function stillRuns(held: Lock, file: string, here = { pid: process.pid, host: machineName() }, now = Date.now()): boolean {
  if (held.host && held.host !== here.host) {
    try {
      return now - statSync(file).mtimeMs < LOCK_STALE_MS;
    } catch {
      return false;
    }
  }
  // Never this process's own lock, before it has taken one: a container started again gives its crawl the same
  // process id as the one that was killed, which would look alive.
  if (held.pid === here.pid) return false;
  try {
    process.kill(held.pid, 0); // signal 0 only asks "does this process exist?"
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes the lock only if there is none: of two crawls that try at once, exactly one does. Where the file system has no
 * hard links (FAT, say), it is made in place, with O_EXCL.
 */
export function createLock(file: string, text: string): boolean {
  const whole = `${file}.${process.pid}-${Date.now()}.new`;
  writeFileSync(whole, text);
  try {
    linkSync(whole, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    try {
      writeFileSync(file, text, { flag: 'wx' });
      return true;
    } catch (inPlace) {
      if ((inPlace as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw inPlace;
    }
  } finally {
    rmSync(whole, { force: true });
  }
}

/**
 * Removes the lock that was judged no longer held, whose text was `judged`, and only that one. It is moved aside in one
 * step first; if what moved is not that lock, another crawl took over meanwhile, and its lock goes back.
 */
export function takeOver(file: string, judged: string): void {
  const aside = `${file}.${process.pid}-${Date.now()}`;
  try {
    renameSync(file, aside);
  } catch {
    return; // gone already
  }
  try {
    if (readFileSync(aside, 'utf8') !== judged) linkSync(aside, file);
  } catch {
    /* a third crawl made one meanwhile: it holds the lock */
  }
  rmSync(aside, { force: true });
}

export function takeLock(file: string, force: boolean): void {
  const mine = JSON.stringify({ pid: process.pid, host: machineName(), startedAt: new Date().toISOString() } satisfies Lock);
  for (let round = 0; !createLock(file, mine); round++) {
    if (round >= 5) {
      console.error(`Could not take ${file}: other crawls kept taking it. Run again.`);
      process.exit(1);
    }
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue; // gone meanwhile: make it again
    }
    let held: Lock | null = null;
    try {
      held = JSON.parse(text) as Lock;
    } catch {
      /* unreadable lock: take over */
    }
    const alive = held ? stillRuns(held, file) : false;
    const elsewhere = held?.host && held.host !== machineName() ? ` on ${held.host}` : '';
    if (held && alive && !force) {
      console.error(
        elsewhere
          ? `Another crawl is running (pid ${held.pid}${elsewhere}, started ${held.startedAt}). Two crawls on one queue capture the same stores.\nIf it is really gone, run again with --force, or wait: a lock untouched for ${LOCK_STALE_MS / 60_000} minutes is taken over.`
          : `Another crawl is running (pid ${held.pid}, started ${held.startedAt}). Two crawls from one IP get both throttled.\nIf that process is really gone, run again with --force.`,
      );
      process.exit(1);
    }
    if (held) console.log(alive ? `--force: ignoring the lock held by pid ${held.pid}${elsewhere}.` : `The last run (pid ${held.pid}${elsewhere}) ended without cleaning up. Taking over.`);
    takeOver(file, text);
  }
}

/** Tells crawls on other machines that this one still runs (stillRuns): a running crawl calls it every LOCK_TOUCH_MS. */
export function touchLock(file: string): void {
  try {
    const now = new Date();
    utimesSync(file, now, now);
  } catch {
    /* gone: the crawl is ending */
  }
}

export function dropLock(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    /* already gone */
  }
}
