// npx tsx --test src/clip-action.test.ts: what the crawler did to make a clip move (clipAction), no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipAction } from './clips.js';

test('a clip the crawler made move says what it did', () => {
  assert.equal(clipAction({ why: 'hover: product card 2', pressed: true }), 'hover');
  assert.equal(clipAction({ why: 'faq: accordion opened', pressed: true }), 'faq');
  assert.equal(clipAction({ why: 'quickview: button', pressed: true }), 'quickview');
  assert.equal(clipAction({ why: 'filters: drawer', pressed: true }), 'filters');
  assert.equal(clipAction({ why: 'slider', pressed: true }), 'slider');
  assert.equal(clipAction({ why: 'play: poster', pressed: true }), 'play');
  assert.equal(clipAction({ why: 'gallery', pressed: true }), 'gallery');
  assert.equal(clipAction({ why: 'options', pressed: true }), 'options');
  assert.equal(clipAction({ why: 'size guide', pressed: true }), 'size-guide');
});

test('a block that moved by itself, or an unknown press, says nothing', () => {
  assert.equal(clipAction({ why: 'video playing' }), undefined);
  assert.equal(clipAction({ why: 'hover: card', pressed: false }), undefined);
  assert.equal(clipAction({ why: 'something new', pressed: true }), undefined);
});
