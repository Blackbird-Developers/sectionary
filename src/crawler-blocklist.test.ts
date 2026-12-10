// npm test: the crawler reads the database's block list (migration 0043, docs/STORE-REMOVAL.md, RM-04) and forgets
// blocked stores' local files and queue rows (RM-08).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BlocklistUnavailable, blocklistDatabaseUrl, loadDatabaseLists } from './blocked-hosts.js';
import { forgetBlocked } from './forget-blocked.js';
import { Politeness } from './polite.js';
import { Queue } from './queue.js';

const temp = () => mkdtemp(path.join(tmpdir(), 'blocklist-'));
const exists = async (p: string) => Boolean(await stat(p).catch(() => null));

test('the database to read: BLOCKLIST_DATABASE_URL, then DATABASE_URL, then platform/.env', async () => {
  const dir = await temp();
  try {
    const envFile = path.join(dir, '.env');
    await writeFile(envFile, '# x\nOTHER=1\nDATABASE_URL="postgres://from-file"\n');
    assert.equal(blocklistDatabaseUrl({ BLOCKLIST_DATABASE_URL: 'postgres://a', DATABASE_URL: 'postgres://b' }, envFile), 'postgres://a');
    assert.equal(blocklistDatabaseUrl({ DATABASE_URL: 'postgres://b' }, envFile), 'postgres://b');
    assert.equal(blocklistDatabaseUrl({}, envFile), 'postgres://from-file');
    assert.equal(blocklistDatabaseUrl({}, path.join(dir, 'missing.env')), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a good read is used and saved; a failed one falls back to the saved copy; with neither the run does not start', async () => {
  const dir = await temp();
  try {
    const cacheFile = path.join(dir, 'data', 'blocked-hosts.json');
    const good = await loadDatabaseLists({ url: 'postgres://x', cacheFile, read: async () => ({ blocked: ['anker.com'], abOnly: ['nanit.com'] }) });
    assert.deepEqual([good.source, good.blocked, good.abOnly], ['database', ['anker.com'], ['nanit.com']]);
    assert.ok(await exists(cacheFile));

    const down = await loadDatabaseLists({ url: 'postgres://x', cacheFile, read: async () => { throw new Error('connect ETIMEDOUT'); } });
    assert.deepEqual([down.source, down.blocked], ['saved', ['anker.com']]);
    assert.match(down.note ?? '', /ETIMEDOUT/);

    await assert.rejects(loadDatabaseLists({ url: 'postgres://x', cacheFile: path.join(dir, 'none.json'), read: async () => { throw new Error('down'); } }), BlocklistUnavailable);

    const unset = await loadDatabaseLists({ url: null, cacheFile: path.join(dir, 'none.json') });
    assert.deepEqual([unset.source, unset.blocked], ['none', []]);
    const unsetSaved = await loadDatabaseLists({ url: null, cacheFile });
    assert.deepEqual([unsetSaved.source, unsetSaved.blocked], ['saved', ['anker.com']]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Politeness blocks the file and the database together; A/B-only opt-outs stop A/B passes, not captures', () => {
  const polite = new Politeness({ blocklist: ['beautyrout.com', 'anker.com'], abOnly: ['nanit.com'] });
  assert.equal(polite.isBlocked('www.anker.com'), true);
  assert.equal(polite.isBlocked('shop.beautyrout.com'), true);
  assert.equal(polite.isBlocked('nanit.com'), false, 'an A/B-only opt-out leaves page captures alone');
  assert.equal(polite.isAbBlocked('nanit.com'), true);
  assert.equal(polite.isAbBlocked('anker.com'), true, 'a blocked store has no A/B passes either');
  assert.equal(polite.isAbBlocked('melula.com'), false);
});

test('a crawl forgets blocked stores: queue rows, capture folders anywhere in the data folder, and A/B lines', async () => {
  const dir = await temp();
  try {
    const out = path.join(dir, 'data');
    const files = [
      'anker.com/home/manifest.json', 'rr-2026-11-18/run-3/www.anker.com/home/manifest.json', 'shop.anker.com/home/x.webp',
      'melula.com/home/manifest.json', 'rr-2026-11-18/run-3/melula.com/home/manifest.json',
    ];
    for (const f of files) {
      await mkdir(path.dirname(path.join(out, f)), { recursive: true });
      await writeFile(path.join(out, f), '{}');
    }
    await mkdir(path.join(`${out}-archive`, 'anker.com', 'home'), { recursive: true });
    await mkdir(path.join(out, 'ab-tests'), { recursive: true });
    await writeFile(path.join(out, 'ab-tests', '2026-12-09.jsonl'), [
      JSON.stringify({ host: 'anker.com', status: 'ok' }), JSON.stringify({ host: 'melula.com', status: 'ok' }), '{"host": "cut sh', '',
    ].join('\n'));

    const q = new Queue(path.join(out, 'queue.sqlite'));
    q.enqueue([{ host: 'anker.com' }, { host: 'melula.com' }, { host: 'www.anker.com' }]);
    const polite = new Politeness({ blocklist: ['anker.com'] });
    const forgotten = await forgetBlocked({ out, blocked: (h) => polite.isBlocked(h), queue: q });

    assert.deepEqual(forgotten.queue.sort(), ['anker.com', 'www.anker.com']);
    assert.deepEqual(q.hosts(), ['melula.com']);
    q.close();
    assert.equal(forgotten.folders.length, 4, forgotten.folders.join(', '));
    for (const f of ['anker.com', 'rr-2026-11-18/run-3/www.anker.com', 'shop.anker.com']) assert.equal(await exists(path.join(out, f)), false, f);
    assert.equal(await exists(path.join(`${out}-archive`, 'anker.com')), false);
    for (const f of ['melula.com/home/manifest.json', 'rr-2026-11-18/run-3/melula.com/home/manifest.json', 'queue.sqlite']) assert.equal(await exists(path.join(out, f)), true, f);
    assert.equal(forgotten.abLines, 1);
    const ab = await readFile(path.join(out, 'ab-tests', '2026-12-09.jsonl'), 'utf8');
    const lines = ab.split('\n').filter(Boolean);
    const hosts = lines.flatMap((l) => { try { return [JSON.parse(l).host as string]; } catch { return []; } });
    assert.deepEqual(hosts, ['melula.com'], 'the blocked store\'s line is gone, the other stays');
    assert.ok(lines.some((l) => l.endsWith('cut sh')), 'a cut-off line is kept as it was');

    const again = await forgetBlocked({ out, blocked: (h) => polite.isBlocked(h), queue: { hosts: () => [], forget: () => 0 } });
    assert.deepEqual([again.queue.length, again.folders.length, again.abLines], [0, 0, 0], 'a second run finds nothing');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
