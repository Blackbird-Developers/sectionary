// The crawler's side of the Watch capture contract (web/src/contracts/watch-capture.ts): the samples in
// fixtures/watch/capture/ are what the crawler must be able to write, and a look that did not work must never pass for
// a page. Imports the contract only, never server code. No browser, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  readWatchCapture,
  watchObservation,
  WATCH_CAPTURE_CONTRACT,
  WATCH_CAPTURE_PROBLEM,
  type WatchCapture,
} from '../web/src/contracts/watch-capture.js';
import { VIEWPORTS } from './capture-page.js';

const DIR = path.join(import.meta.dirname, '..', 'fixtures', 'watch', 'capture');
const sample = (name: string): unknown => JSON.parse(readFileSync(path.join(DIR, `${name}.json`), 'utf8'));
const read = (input: unknown): WatchCapture => {
  const r = readWatchCapture(input);
  assert.ok(r.ok, r.ok ? '' : r.errors.join('; '));
  return r.capture;
};

test('there are exactly the four samples, each simulated and valid', () => {
  assert.deepEqual(readdirSync(DIR).sort(), ['blocked.json', 'complete.json', 'other-market.json', 'partial.json']);
  for (const name of ['complete', 'blocked', 'partial', 'other-market']) {
    const c = read(sample(name));
    assert.equal(c.contract, WATCH_CAPTURE_CONTRACT);
    assert.equal(c.simulated, true, `${name} must say it is simulated`);
    assert.match(c.host, /\.example$/, `${name} must use a made-up store`);
  }
});

test('the samples use the screen sizes the crawler really uses', () => {
  for (const name of ['complete', 'blocked', 'partial', 'other-market']) {
    const { viewport } = read(sample(name));
    assert.equal(viewport.width, VIEWPORTS[viewport.name].width);
    assert.equal(viewport.height, VIEWPORTS[viewport.name].height);
  }
});

test('only the complete page seen from the market asked for may be compared', () => {
  const verdict = (name: string) => {
    const v = watchObservation(read(sample(name)));
    return v.compare ? 'compare' : `skip: ${v.skip}`;
  };
  assert.equal(verdict('complete'), 'compare');
  assert.equal(verdict('blocked'), 'skip: blocked');
  assert.equal(verdict('partial'), 'skip: partial');
  assert.equal(verdict('other-market'), 'skip: other-market');
});

test('the comparison gets the final address, the market, the screen and the time', () => {
  const v = watchObservation(read(sample('complete')));
  assert.ok(v.compare);
  assert.equal(v.observation.url, 'https://beanpost.example/');
  assert.equal(v.observation.market, 'IE');
  assert.equal(v.observation.viewport, 'desktop');
  assert.equal(v.observation.observedAt, '2026-12-21T09:12:41.000Z');
  assert.equal(v.observation.sections.find((s) => s.type === 'hero')?.button, 'Pick your roast');
});

test('a failure can never pass for an empty page that did not change', () => {
  const complete = sample('complete') as Record<string, unknown>;
  const failing = (over: Record<string, unknown>) => {
    const r = readWatchCapture({ ...complete, ...over });
    assert.equal(r.ok, false, JSON.stringify(over));
    return r.ok ? [] : r.errors;
  };
  // No sections, or none with a heading: not a quiet week.
  assert.ok(failing({ sections: [] }).some((e) => e.includes('never a quiet week')));
  failing({ sections: [{ type: 'unknown', headline: null, text: '', button: null }] });
  // A refusal dressed as a page.
  failing({ httpStatus: 403 });
  failing({ failure: 'blocked' });
  // A failed look that carries sections, so a reader could take them for the page.
  const blocked = sample('blocked') as Record<string, unknown>;
  assert.equal(readWatchCapture({ ...blocked, sections: complete.sections }).ok, false);
  // What a partial page did load is never compared, even with a heading in it.
  const partial = read(sample('partial'));
  assert.equal(partial.outcome, 'failed');
  assert.equal(watchObservation(partial).compare, false);
});

test('the market must be measured, not assumed: an unverified look has its word and its retry answer (Buna, 21 Dec)', () => {
  const complete = sample('complete') as Record<string, unknown> & { market: Record<string, unknown> };
  // Not measured this time: it may be next time, so the week is tried again.
  const unmeasured = read({ ...complete, market: { ...complete.market, worker: null } });
  assert.deepEqual(watchObservation(unmeasured), { compare: false, skip: 'unverified-market', problem: 'error', retry: true });
  // Measured, and another country: the same worker would look from there again, so the week is missed now.
  const elsewhere = read({ ...complete, market: { ...complete.market, worker: 'US' } });
  assert.deepEqual(watchObservation(elsewhere), { compare: false, skip: 'unverified-market', problem: 'error', retry: false });
});

test('verified: the worker is the market asked for, and the store served the same or did not say (Leke, 21 Dec)', () => {
  const complete = sample('complete') as Record<string, unknown> & { market: Record<string, unknown> };
  // The complete sample says nothing about its market (euros), and is compared on the worker's country alone.
  assert.deepEqual(read(complete).market, { requested: 'IE', worker: 'IE', served: null, servedFrom: 'none' });
  assert.equal(watchObservation(read(complete)).compare, true);
  assert.equal(watchObservation(read({ ...complete, market: { ...complete.market, served: 'IE', servedFrom: 'address' } })).compare, true);
});

test('a page served for another market has one way to be written: failed, other-market (Buna, 21 Dec)', () => {
  const complete = sample('complete') as Record<string, unknown> & { market: Record<string, unknown> };
  const r = readWatchCapture({ ...complete, market: { ...complete.market, served: 'US', servedFrom: 'address' } });
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.errors.some((e) => e.includes('"other-market"')));
  const other = read(sample('other-market'));
  assert.equal(other.outcome, 'failed');
  assert.deepEqual(watchObservation(other), { compare: false, skip: 'other-market', problem: 'other-view', retry: false });
});

test('a complete page always ended on a 2xx answer: no status is not a page (Buna, 21 Dec)', () => {
  const complete = sample('complete') as Record<string, unknown>;
  assert.equal(readWatchCapture({ ...complete, httpStatus: null }).ok, false);
  assert.equal(readWatchCapture({ ...complete, httpStatus: 204 }).ok, true);
});

test('every failure has its word, and a store we chose not to contact is not told as one that refused us', () => {
  const failures = ['refused-by-us', 'redirected-away', 'blocked', 'password', 'not-found', 'timeout', 'partial', 'other-market', 'error'];
  assert.deepEqual(Object.keys(WATCH_CAPTURE_PROBLEM).sort(), [...failures, 'unverified-market'].sort());
  // "blocked" reads "The store did not let us open the page.": true for a 403, not for our block list or a removal.
  assert.equal(WATCH_CAPTURE_PROBLEM['refused-by-us'], 'error');
  assert.equal(WATCH_CAPTURE_PROBLEM.blocked, 'blocked');
  const blocked = sample('blocked') as Record<string, unknown>;
  const refused = read({ ...blocked, failure: 'refused-by-us', detail: 'on the block list', effectiveUrl: null, httpStatus: null });
  assert.deepEqual(watchObservation(refused), { compare: false, skip: 'refused-by-us', problem: 'error', retry: false });
});

test('times are UTC with milliseconds, and retry follows the failure', () => {
  const blocked = sample('blocked') as Record<string, unknown>;
  assert.equal(readWatchCapture({ ...blocked, capturedAt: '2026-12-21 09:14:05' }).ok, false);
  assert.equal(readWatchCapture({ ...blocked, capturedAt: '2026-12-21T10:14:05.000+01:00' }).ok, false);
  assert.equal(readWatchCapture({ ...blocked, retry: true }).ok, false);
  // A partial look is tried again, unless blocks loaded and none has a heading (BLIMP-67): then the look may say not
  // this week, and seen keeps those blocks. Whether the page was still loading is the look's to tell, not the contract's.
  const partial = sample('partial') as { seen: Record<string, unknown>[] };
  assert.ok(partial.seen.length > 0 && partial.seen.every((s) => s.headline === null));
  assert.equal(readWatchCapture({ ...partial, retry: false }).ok, true);
  const headed = [{ ...partial.seen[0], headline: 'Roasted this week' }, ...partial.seen.slice(1)];
  assert.equal(readWatchCapture({ ...partial, seen: headed, retry: false }).ok, false);
  assert.equal(readWatchCapture({ ...partial, seen: headed, retry: true }).ok, true);
  const { seen: _seen, ...nothingSeen } = partial;
  assert.equal(readWatchCapture({ ...nothingSeen, retry: false }).ok, false);
});

test('a store we may not contact leaves no address and no answer', () => {
  const blocked = sample('blocked') as Record<string, unknown>;
  const refused = { ...blocked, failure: 'refused-by-us', detail: 'robots.txt disallows /', effectiveUrl: null, httpStatus: null };
  assert.equal(readWatchCapture(refused).ok, true);
  assert.equal(readWatchCapture({ ...refused, httpStatus: 200 }).ok, false);
});

test('a look cut at its 40 sections says so, only on a complete page, and the comparison is told (Buna, 22 Dec)', () => {
  const complete = sample('complete') as Record<string, unknown>;
  assert.equal('sectionsCut' in read(complete), false, 'the samples were not cut');
  const v = watchObservation(read(complete));
  assert.ok(v.compare && !('sectionsCut' in v.observation), 'an uncut look tells the comparison nothing new');
  // Additive: present and true when the page had more sections than a look keeps, left out otherwise. Never false.
  const cut = read({ ...complete, sectionsCut: true });
  const told = watchObservation(cut);
  assert.ok(told.compare);
  assert.equal(told.observation.sectionsCut, true);
  for (const wrong of [false, 'yes', 1, null]) {
    const r = readWatchCapture({ ...complete, sectionsCut: wrong });
    assert.ok(!r.ok && r.errors.some((e) => e.includes('sectionsCut')), `sectionsCut: ${JSON.stringify(wrong)}`);
  }
  // A failed look has no sections to cut, even when it keeps what loaded in seen.
  for (const name of ['blocked', 'partial']) {
    const r = readWatchCapture({ ...(sample(name) as Record<string, unknown>), sectionsCut: true });
    assert.ok(!r.ok && r.errors.some((e) => e.includes('only a complete capture')), name);
  }
});

test('version 2: a complete capture may name its picture and place its sections on it; nothing else may', () => {
  const base = sample('complete') as Record<string, any>;
  const errors = (c: unknown) => { const r = readWatchCapture(c); return r.ok ? [] : r.errors; };
  const shot = { key: 'watch/3f0c/2026-12-21/desktop.jpg', width: 2880, height: 9000 };
  const boxed = (box: unknown) => ({ ...base, shot, sections: base.sections.map((s: object, i: number) => (i === 0 ? { ...s, box } : s)) });
  assert.deepEqual(errors({ ...base, shot }), []);
  assert.deepEqual(errors(boxed({ top: 0, height: 180 })), []);
  assert.deepEqual(errors({ ...base, contract: 'watch-capture/1' }), [], 'a version 1 capture is still read');
  assert.match(errors({ ...base, contract: 'watch-capture/1', shot }).join(), /watch-capture\/1 capture has no shot/);
  assert.match(errors({ ...base, contract: 'watch-capture/3' }).join(), /contract must be one of/);
  for (const key of ['https://cdn.example/a.jpg', '/watch/a.jpg', 'watch/../a.jpg', 'watch//a.jpg', 'watch/a.png', 'Watch/a.jpg', ''])
    assert.match(errors({ ...base, shot: { ...shot, key } }).join(), /shot\.key/, `"${key}" is not a storage key`);
  assert.match(errors({ ...base, shot: { ...shot, height: 65_001 } }).join(), /shot\.height/);
  assert.match(errors({ ...base, shot: { ...shot, width: 0 } }).join(), /shot\.width/);
  assert.match(errors(boxed({ top: 8900, height: 200 })).join(), /must lie on the picture/);
  assert.match(errors(boxed({ top: -1, height: 20 })).join(), /whole pixels/);
  assert.match(errors({ ...base, sections: base.sections.map((s: object) => ({ ...s, box: { top: 0, height: 10 } })) }).join(), /needs the capture's shot/);
  const blocked = sample('blocked') as Record<string, any>;
  assert.match(errors({ ...blocked, shot }).join(), /a failed capture has no shot/);
  const partial = sample('partial') as Record<string, any>;
  assert.match(errors({ ...partial, seen: partial.seen.map((s: object) => ({ ...s, box: { top: 0, height: 10 } })) }).join(), /needs the capture's shot/);
});
