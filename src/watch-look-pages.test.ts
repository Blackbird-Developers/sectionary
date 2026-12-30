// The ten made-up store homepages (fixtures/watch/pages/, BLIMP-67): each platform's edited copy gives what its label
// says a person would see changed, and its no-change copy gives nothing. Served from this computer only; no store is
// contacted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agree, checkPages, labels, summary } from './watch-look-pages.js';

test('ten platforms, each with an edited copy and a no-change copy, are labelled', () => {
  const all = labels();
  assert.equal(all.length, 10);
  assert.equal(new Set(all.map((l) => l.platform)).size, 10, 'one platform a store');
  for (const l of all) {
    assert.equal(l.simulated, true);
    assert.match(l.store, /\.example$/, 'a made-up store has a made-up address');
    assert.ok(l.edited.truth.length > 0, `${l.folder}: the edited copy has a real change`);
    assert.deepEqual(l.copy.truth, [], `${l.folder}: the copy has none`);
  }
  // Between them the edits cover every kind of finding Watch makes.
  const kinds = new Set(all.flatMap((l) => l.edited.truth.map((t) => t.kind)));
  assert.deepEqual([...kinds].sort(), ['button', 'headline', 'offer', 'section-added', 'section-changed', 'section-removed']);
});

test('a finding agrees with a label only by kind and by the words it names', () => {
  const f = (kind: 'headline' | 'offer', before: string | null, after: string | null) => ({ key: kind, kind, before, after, fact: '', interpretation: '', beforeSection: null, afterSection: null });
  const truth = [{ kind: 'offer' as const, before: null, after: '25% off' }];
  assert.deepEqual(agree(truth, [f('offer', null, 'Winter sale: 25% OFF all throws')]).missed, []);
  assert.equal(agree(truth, [f('offer', 'Free delivery', '25% off')]).missed.length, 1, 'an offer that replaced one is not a new offer');
  assert.equal(agree(truth, [f('headline', null, '25% off')]).missed.length, 1);
  assert.equal(agree([], [f('headline', 'a', 'b')]).extra.length, 1, 'a finding nobody would make is reported');
});

test('every store: the edit is found and the no-change copy is unchanged', { timeout: 300_000 }, async () => {
  const results = await checkPages();
  assert.equal(results.length, 10);
  for (const r of results) {
    for (const [name, c] of Object.entries(r.captures)) assert.equal(c.outcome, 'complete', `${r.label.folder} ${name}`);
    for (const p of r.pairs) assert.ok(p.ok, `${r.label.folder}, ${p.version}: ${summary(p)}`);
  }
});
