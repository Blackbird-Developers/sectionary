// npm test   (node:test via tsx). Corrlough, BLIMP-92's made-up Irish homepage, without a browser: the three versions
// differ only as their names say, and the local server serves the version asked for and moves on when told.
// `npm run watch-look:irish` runs them through the real browser check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PAGES, VERSIONS, corrloughServer, type Version } from './watch-look-irish.js';

const page = (v: Version) => readFileSync(path.join(PAGES, VERSIONS[v]), 'utf8');
/** The lines of `b` that are not the same line of `a` (the versions have the same lines, in the same order). */
const changed = (a: string, b: string) => {
  const x = a.split('\n'), y = b.split('\n');
  assert.equal(x.length, y.length, 'the versions keep the same lines');
  return y.filter((line, i) => line !== x[i]);
};

test('the button version differs from the page only in the main button\'s words', () => {
  const lines = changed(page('original'), page('button'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /banner__buttons.*>Find your jumper</);
  assert.match(page('original'), /banner__buttons.*>Shop the knits</);
});

test('the copy differs only in what a person never sees: a cache number, a session token and a basket count', () => {
  const lines = changed(page('original'), page('copy'));
  assert.ok(lines.length > 0, 'the copy is not byte for byte the same');
  for (const line of lines) assert.match(line, /base\.css\?v=|window\.__session|cart-count-bubble/, line);
});

test('every version says Ireland and euros the way the look reads them', () => {
  for (const v of Object.keys(VERSIONS) as Version[]) {
    assert.match(page(v), /action="\/localization"[\s\S]*name="country_code" value="IE"/);
    assert.match(page(v), /og:price:currency" content="EUR"/);
  }
});

test('the local server serves the version asked for, and another once told to move on', async () => {
  let version: Version = 'original';
  const server = corrloughServer(() => version, (v) => { version = v; });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.match(await (await fetch(`${at}/`)).text(), />Shop the knits</);
    assert.equal((await fetch(`${at}/robots.txt`)).status, 200);
    assert.equal((await fetch(`${at}/_blimp/version/button`)).status, 200);
    assert.match(await (await fetch(`${at}/`)).text(), />Find your jumper</);
    assert.equal((await fetch(`${at}/_blimp/version/nope`)).status, 404);
    assert.equal(version, 'button', 'an unknown version changes nothing');
    assert.equal((await fetch(`${at}/elsewhere`)).status, 404);
  } finally {
    server.close();
  }
});
