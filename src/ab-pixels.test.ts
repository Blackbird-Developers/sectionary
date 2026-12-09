// Pictures of a block compared pixel by pixel (src/ab-pixels.ts), on pictures made here: what counts as different,
// where, and the survey's verdict on a test's pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { choosePictured, differs, gridDiff, pictureDiff, pixelRow, PIXEL_LIMITS, type PictureBlock, type PixelBlock, type PixelDiff } from './ab-pixels.js';

test('cells that differ on any colour by more than the level, their share, and the box around them', () => {
  const a = Buffer.alloc(4 * 3 * 3, 200);
  const b = Buffer.from(a);
  assert.deepEqual(gridDiff(a, b, 4, 3, 3), { share: 0, box: null });
  // Within the level on every colour: JPEG noise.
  b[0] = 200 + PIXEL_LIMITS.level;
  assert.equal(gridDiff(a, b, 4, 3, 3).share, 0);
  // Red only, cell (1,1); then blue only, cell (2,2).
  b[(1 * 4 + 1) * 3] = 10;
  b[(2 * 4 + 2) * 3 + 2] = 10;
  assert.deepEqual(gridDiff(a, b, 4, 3, 3), { share: 2 / 12, box: { x: 1, y: 1, w: 2, h: 2 } });
  // Short buffers are never read past their end.
  assert.deepEqual(gridDiff(a.subarray(0, 5), b, 4, 3, 3), { share: 0, box: null });
});

test('a picture differs by its share of cells or by its size', () => {
  const d = (over: Partial<PixelDiff>): PixelDiff => ({ size: null, share: 0, box: null, ...over });
  assert.equal(differs(null), false);
  assert.equal(differs(d({})), false);
  assert.equal(differs(d({ share: PIXEL_LIMITS.share })), false);
  assert.equal(differs(d({ share: PIXEL_LIMITS.share * 2 })), true);
  assert.equal(differs(d({ size: ['1440x600', '1440x640'] })), true);
});

test('two pictures compared: the same, a badge added, another colour, another size', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ab-pixels-'));
  try {
    const make = async (name: string, width: number, height: number, extra: Parameters<ReturnType<typeof sharp>['composite']>[0] = [], background = { r: 246, g: 239, b: 230 }) => {
      const file = path.join(dir, `${name}.jpg`);
      await sharp({ create: { width, height, channels: 3, background } }).composite(extra).jpeg({ quality: 80 }).toFile(file);
      return { file, width, height };
    };
    const box = (w: number, h: number, colour: string) => ({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${colour}"/></svg>`) });
    const button = { ...box(200, 50, '#c8a27a'), left: 100, top: 300 };
    const a = await make('a', 1440, 600, [button]);
    const same = await make('same', 1440, 600, [button]);
    const badge = await make('badge', 1440, 600, [button, { ...box(60, 24, '#d00000'), left: 1200, top: 40 }]);
    const black = await make('black', 1440, 600, [{ ...box(200, 50, '#000000'), left: 100, top: 300 }]);
    const taller = await make('taller', 1440, 640, [button]);

    const s = await pictureDiff(a, same);
    assert.equal(differs(s), false, `same: ${s.share}`);
    assert.equal(s.box, null);

    const g = await pictureDiff(a, badge);
    assert.equal(differs(g), true, `badge: ${g.share}`);
    assert.equal(g.size, null);
    // Where, in the block's CSS pixels: about the badge (one grid cell is 9 pixels).
    assert.ok(g.box && Math.abs(g.box.x - 1200) <= 18 && Math.abs(g.box.y - 40) <= 18 && g.box.w <= 90, JSON.stringify(g.box));

    const k = await pictureDiff(a, black);
    assert.equal(differs(k), true, `black: ${k.share}`);
    assert.ok(k.box && Math.abs(k.box.x - 100) <= 18 && Math.abs(k.box.y - 300) <= 18, JSON.stringify(k.box));

    const t = await pictureDiff(a, taller);
    assert.deepEqual(t.size, ['1440x600', '1440x640']);
    assert.equal(differs(t), true);
    // Within PIXEL_LIMITS.sizePx is the same size.
    assert.equal((await pictureDiff(a, { ...same, height: 600 + PIXEL_LIMITS.sizePx })).size, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the survey's verdict on a test's pictures, and which blocks it names", () => {
  const off = (share: number, size: [string, string] | null = null): PixelDiff => ({ size, share, box: { x: 10, y: 20, w: 30, h: 40 } });
  const still = off(0);
  const block = (index: number, over: Partial<PixelBlock>): PixelBlock => ({ index, typeHint: 'banner', text: `Block ${index} text`, diffs: [null, still], again: still, seen: [false, false], ...over });

  assert.deepEqual(pixelRow([]), { pixels: 'not-compared', verdict: 'not compared: no two versions of a block were pictured', details: [] });
  assert.equal(pixelRow([block(1, { diffs: [null, null] })]).pixels, 'not-compared');

  const same = pixelRow([block(1, {}), block(2, {})]);
  assert.equal(same.pixels, 'same');
  assert.equal(same.verdict, 'no block looks different between the versions on screen');
  assert.deepEqual(same.details, ['2 block(s) compared']);

  // A block the test changes and the reading missed, named first; one that changes on its own, last.
  const r = pixelRow([
    block(1, { diffs: [null, off(0.3)], again: off(0.25) }),
    block(4, { diffs: [null, off(0.05)], seen: [false, true] }),
    block(6, { typeHint: 'product-grid', text: 'Save 20%  on\nlinen', diffs: [null, off(0.004)] }),
  ]);
  assert.equal(r.pixels, 'unseen');
  assert.equal(r.verdict, '1 block(s) look different between the versions on screen and the reading saw no change');
  assert.deepEqual(r.details, [
    'block 6 (product-grid, "Save 20% on linen"): version 2 differs in 0.4% of the picture, at 10,20 30x40, the reading saw no change',
    'block 4 (banner, "Block 4 text"): version 2 differs in 5.0% of the picture, at 10,20 30x40',
    'block 1 (banner, "Block 1 text"): version 2 differs in 30% of the picture, at 10,20 30x40, the reading saw no change; it changes on its own (25% a few seconds later)',
    '3 block(s) compared, 1 of them change on their own',
  ]);

  // Every change seen by the reading; a size change in words; versions 2 and 3 each named.
  const seen = pixelRow([block(2, { diffs: [null, off(0.1, ['1440x600', '1440x640']), off(0.02)], seen: [false, true, true] })]);
  assert.equal(seen.pixels, 'seen');
  assert.equal(seen.details[0], 'block 2 (banner, "Block 2 text"): version 2 is 1440x640 where version 1 is 1440x600 (10% of the picture differs, at 10,20 30x40); version 3 differs in 2.0% of the picture, at 10,20 30x40');

  // Only a slideshow differs.
  assert.equal(pixelRow([block(1, { diffs: [null, off(0.3)], again: off(0.3) }), block(2, {})]).pixels, 'moving');

  // No more than PIXEL_LIMITS.listed blocks named, and the rest counted.
  const many = pixelRow(Array.from({ length: PIXEL_LIMITS.listed + 2 }, (_, i) => block(i, { diffs: [null, off(0.05)] })));
  assert.equal(many.details.length, PIXEL_LIMITS.listed + 1);
  assert.equal(many.details.at(-1), `${PIXEL_LIMITS.listed + 2} block(s) compared; 2 more look different`);
});

test('blocks chosen by their pictures: steady, the capture like one version, never what another test changes, at most two', () => {
  const same: PixelDiff = { size: null, share: 0, box: null };
  const badge: PixelDiff = { size: null, share: 0.009, box: { x: 720, y: 18, w: 216, h: 45 } };
  const taller: PixelDiff = { size: ['390x745', '390x915'], share: 0.51, box: null };
  const moves: PixelDiff = { size: null, share: 0.04, box: null };
  const block = (index: number, over: Partial<PictureBlock> = {}): PictureBlock => ({
    ref: `r${index}`, index, typeHint: 'section', text: '', diffs: [null, badge], again: same, seen: [false, false], capture: [badge, same], hinted: false, other: false, ...over,
  });
  const opts = { hints: false, blocks: 2, unhinted: 3 };
  // Alya, 9 Dec 2026: one badge, the capture shows version 2.
  assert.deepEqual(choosePictured([block(5)], opts), { refs: ['r5'], dealt: 1, note: null });
  // Aurabora: the banner is taller in version 2 and has motion inside; its size holds within version 1, and the
  // capture's banner is version 1's size, though its picture differs.
  const banner = block(2, { diffs: [null, taller], again: moves, capture: [moves, { ...taller, size: ['390x745', '390x915'] }] });
  assert.deepEqual(choosePictured([banner], opts), { refs: ['r2'], dealt: 0, note: null });
  // A block that changes on its own and keeps its size: never, and the note says why.
  const slides = block(4, { diffs: [null, moves], again: moves });
  assert.deepEqual(choosePictured([slides], opts), { refs: [], dealt: null, note: 'on screen 1 block(s) look different between the versions: 1 change on their own' });
  // A slideshow stilled on another slide in each visit: still, but the capture looks like neither version.
  const stilled = block(2, { diffs: [null, { size: null, share: 0.93, box: null }], capture: [moves, moves] });
  assert.match(choosePictured([stilled], opts).note!, /1 look like no version in the capture/);
  // Nothing looks different: no note, the reading's stands.
  assert.deepEqual(choosePictured([block(1, { diffs: [null, same] })], opts), { refs: [], dealt: null, note: null });
  // What another test changes: left out. When the test says what it changes: only blocks that hold it.
  assert.deepEqual(choosePictured([block(1, { other: true }), block(3)], opts).refs, ['r3']);
  assert.deepEqual(choosePictured([block(1), block(3, { hinted: true })], { ...opts, hints: true }).refs, ['r3']);
  // At most two, in page order; more than three and no hint: left alone.
  assert.deepEqual(choosePictured([block(9), block(3), block(6)], opts).refs, ['r3', 'r6']);
  assert.match(choosePictured([block(1), block(2), block(3), block(4)], opts).note!, /4 blocks look different .* left alone/);
  // Blocks that disagree on the version the capture shows are not taken together.
  assert.deepEqual(choosePictured([block(1), block(2, { capture: [same, badge] })], opts), { refs: ['r1'], dealt: 1, note: null });
  // The capture like both versions: chosen, the version it shows unknown.
  assert.deepEqual(choosePictured([block(1, { capture: [same, same] })], opts), { refs: ['r1'], dealt: null, note: null });
});
