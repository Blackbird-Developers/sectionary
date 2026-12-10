// A blocked store leaves the crawler's machine too (docs/STORE-REMOVAL.md, RM-08). At the start of every crawl, for
// each host on the block list (src/polite.ts: the file and the database, subdomains included):
//   * its queue rows (stores and pages) are deleted, so it is never picked again and its plan is forgotten;
//   * its capture folders under the data folder and its archive (<out>/<host>, <out>/<run>/<host>, ...) are deleted:
//     screenshots, recordings, manifests, images.json;
//   * its lines in the A/B passes' files (<out>/ab-tests/*.jsonl) are dropped.
// A store that is only hidden while its request is checked loses nothing that matters: everything here was already
// imported, and a store shown again is captured afresh. Logs (crawl-log.jsonl) are left as they are.

import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type Forgotten = { queue: string[]; folders: string[]; abLines: number };

const HOSTISH = /^(?=.{4,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** Folders named like a blocked host, up to `depth` levels under `root`. Never `root` itself. */
async function blockedFolders(root: string, blocked: (host: string) => boolean, depth: number): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const full = path.join(root, e.name);
    if (HOSTISH.test(e.name) && blocked(e.name.toLowerCase())) found.push(full);
    else if (depth > 1 && !HOSTISH.test(e.name)) found.push(...await blockedFolders(full, blocked, depth - 1));
  }
  return found;
}

/** Drops the lines of blocked hosts from the A/B passes' files. Returns how many went. */
async function dropAbLines(dir: string, blocked: (host: string) => boolean): Promise<number> {
  let dropped = 0;
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl'));
  } catch {
    return 0;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    const lines = (await readFile(file, 'utf8')).split('\n');
    const kept = lines.filter((line) => {
      if (!line.trim()) return true;
      try {
        const host = (JSON.parse(line) as { host?: unknown }).host;
        return !(typeof host === 'string' && blocked(host));
      } catch {
        return true; // a line cut short when a pass was stopped: not ours to judge
      }
    });
    if (kept.length !== lines.length) {
      dropped += lines.length - kept.length;
      await writeFile(file, kept.join('\n'));
    }
  }
  return dropped;
}

export async function forgetBlocked(o: {
  out: string; archive?: string; blocked: (host: string) => boolean;
  queue: { hosts(): string[]; forget(hosts: string[]): number };
}): Promise<Forgotten> {
  const queue = o.queue.hosts().filter((h) => o.blocked(h));
  if (queue.length) o.queue.forget(queue);
  const roots = [o.out, o.archive ?? `${o.out.replace(/[\\/]+$/, '')}-archive`];
  const folders: string[] = [];
  for (const root of roots) {
    if (!(await stat(root).catch(() => null))?.isDirectory()) continue;
    for (const dir of await blockedFolders(root, o.blocked, 3)) {
      await rm(dir, { recursive: true, force: true });
      folders.push(dir);
    }
  }
  const abLines = await dropAbLines(path.join(o.out, 'ab-tests'), o.blocked);
  return { queue, folders, abLines };
}
