// One crawl at a time (src/crawl.ts): <out>/crawl.lock says which process runs the crawl, on which machine, since when.
//
// On one machine the process id says whether that crawl still runs. Where machines that cannot see each other's
// processes share the output folder (the crawler's tasks in AWS share one file system, docs/CRAWLER-AWS.md), a
// running crawl touches its lock every 30 seconds, and a lock written on another machine counts as held while it was
// touched in the last three minutes.
import { existsSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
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

export function takeLock(file: string, force: boolean): void {
  if (existsSync(file)) {
    let held: Lock | null = null;
    try {
      held = JSON.parse(readFileSync(file, 'utf8')) as Lock;
    } catch {
      /* unreadable lock: take over */
    }
    if (held) {
      const alive = stillRuns(held, file);
      const elsewhere = held.host && held.host !== machineName() ? ` on ${held.host}` : '';
      if (alive && !force) {
        console.error(
          elsewhere
            ? `Another crawl is running (pid ${held.pid}${elsewhere}, started ${held.startedAt}). Two crawls on one queue capture the same stores.\nIf it is really gone, run again with --force, or wait: a lock untouched for ${LOCK_STALE_MS / 60_000} minutes is taken over.`
            : `Another crawl is running (pid ${held.pid}, started ${held.startedAt}). Two crawls from one IP get both throttled.\nIf that process is really gone, run again with --force.`,
        );
        process.exit(1);
      }
      console.log(alive ? `--force: ignoring the lock held by pid ${held.pid}${elsewhere}.` : `The last run (pid ${held.pid}${elsewhere}) ended without cleaning up. Taking over.`);
    }
  }
  writeFileSync(file, JSON.stringify({ pid: process.pid, host: machineName(), startedAt: new Date().toISOString() } satisfies Lock));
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
